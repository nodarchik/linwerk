import type { Metadata } from "next";
import { PageScope } from "@/components/layout/PageScope";
import { topicLabel } from "@/lib/contact";
import { hasPassword, isSignedIn } from "@/lib/server/admin-auth";
import { hasDatabase } from "@/lib/server/db";
import { listMessages, PAGE_SIZE } from "@/lib/server/messages";
import { erase, login, logout, markRead, remove } from "./actions";
import css from "./admin.module.css";

export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Tbilisi",
});

/** The admin panel: the messages from the contact, request and apply forms, newest first, behind one password. */
export default async function AdminPage({ searchParams }: PageProps<"/admin">) {
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");
  let signedIn = false;
  let down = false;
  try {
    signedIn = await isSignedIn();
  } catch (err) {
    console.error("admin: the session could not be checked", err);
    down = true;
  }
  return (
    <>
      <PageScope page="request" />
      <main>
        <section className="svc-sec rq-page" aria-labelledby="adm-title">
          <div className="wrap">
            {signedIn ? (
              <Inbox
                q={one(params.q).trim()}
                page={Math.min(10_000, Math.max(1, Math.trunc(Number(one(params.page))) || 1))}
              />
            ) : (
              <SignIn
                problem={
                  down
                    ? "The database cannot be reached. Try again soon."
                    : "wait" in params
                      ? "Too many tries. Wait 15 minutes."
                      : "wrong" in params
                        ? "Wrong password."
                        : ""
                }
              />
            )}
          </div>
        </section>
      </main>
    </>
  );
}

function SignIn({ problem }: { problem: string }) {
  return (
    <div className={css.login}>
      <h1 id="adm-title">Admin</h1>
      <div className="rq-card">
        {hasPassword() ? (
          <form className="rq-form" action={login}>
            <label className={problem ? "rq-f is-bad" : "rq-f"}>
              Password
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                autoFocus
                aria-describedby="m-password"
                aria-invalid={problem ? true : undefined}
              />
              <span className="rq-msg" id="m-password">
                {problem}
              </span>
            </label>
            <button type="submit" className="btn btn-primary">
              Sign in
            </button>
          </form>
        ) : (
          <p className={css.note}>
            The panel is off: set the ADMIN_PASSWORD environment variable and redeploy.
          </p>
        )}
      </div>
    </div>
  );
}

async function Inbox({ q, page }: { q: string; page: number }) {
  let result: Awaited<ReturnType<typeof listMessages>> = { messages: [], total: 0, unread: 0 };
  let failed = "";
  if (!hasDatabase()) failed = "No database: set the DATABASE_URL environment variable.";
  else
    try {
      result = await listMessages(q, page);
    } catch (err) {
      console.error("admin: the messages could not be read", err);
      failed = "The messages could not be read from the database.";
    }
  const { messages, total, unread } = result;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const to = (n: number) => `/admin?${new URLSearchParams({ q, page: String(n) })}`;
  const oneAddress =
    q.includes("@") && messages.some((m) => m.email.toLowerCase() === q.toLowerCase());

  return (
    <>
      <header className={css.head}>
        <div>
          <h1 id="adm-title">Messages</h1>
          <p className={css.count}>
            {total} {q ? "found" : "in all"}, {unread} unread
          </p>
        </div>
        <form action={logout}>
          <button type="submit" className="btn btn-ghost">
            Sign out
          </button>
        </form>
      </header>
      <form className={css.search} action="/admin" role="search">
        <label>
          Name or email
          <input type="search" name="q" defaultValue={q} />
        </label>
        <button type="submit" className="btn btn-ghost">
          Search
        </button>
        {q && <a href="/admin">Show all</a>}
      </form>
      {oneAddress && (
        <div className={css.acts}>
          <a href={`/admin/export?email=${encodeURIComponent(q)}`} download>
            Export everything from this address
          </a>
          <details>
            <summary className={css.del}>Erase everything from this address</summary>
            <form action={erase}>
              <input type="hidden" name="email" value={q} />
              <button type="submit" className={css.del}>
                Yes, erase it all for good
              </button>
            </form>
          </details>
        </div>
      )}
      {failed ? (
        <p className={css.note}>{failed}</p>
      ) : messages.length === 0 ? (
        <p className={css.note}>{q ? "Nothing found." : "No messages yet."}</p>
      ) : (
        <ul className={css.list}>
          {messages.map((m) => (
            <li key={m.id} className={m.read ? css.item : `${css.item} ${css.unread}`}>
              <div className={css.meta}>
                <b>{m.name}</b>
                <a href={`mailto:${m.email}`}>{m.email}</a>
                <span className={css.topic}>{topicLabel(m.topic)}</span>
                <time dateTime={m.createdAt.toISOString()}>{WHEN.format(m.createdAt)}</time>
              </div>
              {m.details.length > 0 && (
                <dl className={css.details}>
                  {m.details.map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {m.message && <p className={css.text}>{m.message}</p>}
              {m.cvName && (
                <p>
                  <a href={`/admin/cv/${m.id}`} download>
                    Download CV ({m.cvName})
                  </a>
                </p>
              )}
              {!m.emailed && (
                <p className={css.warn}>
                  The notification email was not sent
                  {m.emailPending ? "; it will be tried again." : "."}
                </p>
              )}
              <p className={css.small}>
                {m.deleteAfter
                  ? `Kept until ${WHEN.format(m.deleteAfter)}`
                  : "No deletion date: delete it by hand when it is no longer needed"}
              </p>
              <div className={css.acts}>
                <form action={markRead}>
                  <input type="hidden" name="id" value={m.id} />
                  <input type="hidden" name="read" value={m.read ? "0" : "1"} />
                  <button type="submit">{m.read ? "Mark unread" : "Mark read"}</button>
                </form>
                <details>
                  <summary className={css.del}>Delete</summary>
                  <form action={remove}>
                    <input type="hidden" name="id" value={m.id} />
                    <button type="submit" className={css.del}>
                      Yes, delete it for good
                    </button>
                  </form>
                </details>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className={css.acts} aria-label="Pages">
          {page > 1 && <a href={to(page - 1)}>Newer</a>}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages && <a href={to(page + 1)}>Older</a>}
        </nav>
      )}
    </>
  );
}
