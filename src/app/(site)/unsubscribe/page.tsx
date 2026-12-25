import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageScope } from "@/components/layout/PageScope";
import { hasDatabase } from "@/lib/server/db";
import { findToken, hasSecret } from "@/lib/server/growth/mail/unsubscribe";
import { logFailure } from "@/lib/server/growth/redact";
import { getContact, isSuppressed } from "@/lib/server/growth/store/crm";

export const metadata: Metadata = {
  title: "Unsubscribe",
  description: "Stop receiving emails from Linwerk.",
  robots: { index: false, follow: false },
};

const READ_TIMEOUT_MS = 8000;

type State = { is: "ready" | "done"; address: string } | { is: "invalid" | "failed" };

/** Enough for a person to recognise their address, too little for anyone else who has the link to learn it. */
const masked = (email: string) => email.replace(/^(.)[^@]*/, "$1***");

async function look(token: string): Promise<State> {
  const who = await findToken(token);
  if (!who) return { is: "invalid" };
  const addresses = [who.email, ...(who.other ? [who.other] : [])];
  // Both, because the button records both: an address can be on the list for another reason (a bounce, a blocked
  // domain), and then the person has not yet told us anything. Of someone who is no longer on record only the list
  // is left.
  const [contact, ...suppressed] = await Promise.all([
    getContact(who.contactId),
    ...addresses.map((address) => isSuppressed(address)),
  ]);
  const done =
    (!contact || contact.status === "unsubscribed") && suppressed.every((why) => why !== null);
  return { is: done ? "done" : "ready", address: addresses.map(masked).join(" and ") };
}

async function readState(token: string): Promise<State> {
  if (!hasDatabase() || !hasSecret()) return { is: "failed" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The database did not answer in time")),
      READ_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([look(token), timeout]);
  } catch (err) {
    logFailure("unsubscribe: the link could not be checked", err);
    return { is: "failed" };
  } finally {
    clearTimeout(timer);
  }
}

/** Writing to us always works, whatever is wrong with the link or the server. */
function WriteToUs({ children }: { children: ReactNode }) {
  return (
    <p className="rq-alt">
      {children} <a href="mailto:info@linwerk.com?subject=Unsubscribe">info@linwerk.com</a> and we
      will take you off our list.
    </p>
  );
}

function Content({ state, token }: { state: State; token: string }) {
  switch (state.is) {
    case "ready":
      return (
        <>
          <h1 id="us-title">Unsubscribe</h1>
          <h2>Stop all emails from Linwerk to {state.address}?</h2>
          {/* A plain form, so it works without JavaScript and on a page left open across a deployment. */}
          <form
            method="post"
            action={`/api/growth/unsubscribe?${new URLSearchParams({ t: token, from: "page" })}`}
          >
            <div className="ctas">
              <button type="submit" className="btn btn-primary">
                Unsubscribe
              </button>
            </div>
          </form>
        </>
      );
    case "done":
      return (
        <>
          <h1 id="us-title">You are unsubscribed</h1>
          <h2>You will not hear from us again.</h2>
          <p className="rq-alt">We have taken {state.address} off our list.</p>
        </>
      );
    case "invalid":
      return (
        <>
          <h1 id="us-title">This link does not work</h1>
          <h2>The unsubscribe link is incomplete or no longer valid.</h2>
          <WriteToUs>Write to</WriteToUs>
        </>
      );
    case "failed":
      return (
        <>
          <h1 id="us-title">Something went wrong</h1>
          <h2>Your request could not be processed.</h2>
          {token && (
            <div className="ctas">
              <Link
                className="btn btn-primary"
                href={`/unsubscribe?${new URLSearchParams({ t: token })}`}
              >
                Try again
              </Link>
            </div>
          )}
          <WriteToUs>If it keeps happening, write to</WriteToUs>
        </>
      );
  }
}

/** Where the link in every outreach email leads. Opening it changes nothing; the button does. */
export default async function UnsubscribePage({ searchParams }: PageProps<"/unsubscribe">) {
  const { t, failed } = await searchParams;
  const token = typeof t === "string" ? t : "";
  const state: State = failed ? { is: "failed" } : await readState(token);

  return (
    <>
      <PageScope page="request" />
      <main>
        <section className="svc-sec rq-page" id="unsubscribe" aria-labelledby="us-title">
          <div className="wrap">
            <nav className="crumbs" aria-label="Breadcrumb">
              <ol>
                <li>
                  <Link href="/">Home</Link>
                </li>
                <li>
                  <span aria-current="page">Unsubscribe</span>
                </li>
              </ol>
            </nav>
            <div className="rq-side">
              <Content state={state} token={token} />
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
