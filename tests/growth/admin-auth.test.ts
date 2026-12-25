import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { z } from "zod";
import { IDLE } from "@/lib/admin/action-state";
import { links, safeReturnPath } from "@/lib/admin/links";
import { connectTestDatabase, resetDatabase } from "./helpers";

/* Signing in to the panel, and what is written down about it. next/headers, next/navigation and next/cache need a
   request, so they are replaced before admin-auth is loaded: the cookies are a map, and a redirect is an error that
   carries its target. */

const jar = new Map<string, string>();
let written: { name: string; options: Record<string, unknown> }[] = [];
/** What a proxy says about where the visitor comes from. */
let address = "";

const require = createRequire(`${process.cwd()}/package.json`);
const stub = (name: string, exports: Record<string, unknown>) => {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports } as unknown as NodeJS.Module;
};
stub("next/headers", {
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set(name: string, value: string, options: Record<string, unknown>) {
      written.push({ name, options });
      if (options.maxAge === 0) jar.delete(name);
      else jar.set(name, value);
    },
    // As a browser does it: only a cookie of the same path is dropped.
    delete({ name, path }: { name: string; path: string }) {
      if (path === "/admin") jar.delete(name);
    },
  }),
  headers: async () => new Headers(address ? { "x-forwarded-for": address } : {}),
});
class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect to ${to}`);
  }
}
stub("next/navigation", {
  redirect(to: string) {
    throw new Redirect(to);
  },
  unstable_rethrow(err: unknown) {
    if (err instanceof Redirect) throw err;
  },
});
stub("next/cache", { revalidatePath() {} });

const PASSWORD = "a synthetic pass phrase";
const COOKIE = "lw_admin";
const auth = () => import("@/lib/server/admin-auth");
const db = () => import("@/lib/server/db");
const sql = async (text: string, values?: unknown[]) =>
  (await (await db()).db()).query(text, values);
/** The activity log, oldest first. */
const log = async (): Promise<
  { event: string; session: string | null; message: number | null }[]
> =>
  (await sql("select event, session, message_id::int as message from admin_log order by id")).rows;
const events = async () => (await log()).map((l) => l.event);

before(resetDatabase);
beforeEach(async () => {
  connectTestDatabase();
  process.env.ADMIN_PASSWORD = PASSWORD;
  jar.clear();
  written = [];
  address = "";
  delete process.env.TRUST_PROXY;
  delete process.env.ADMIN_TOTP_SECRET;
  await sql("delete from rate_limits; delete from admin_sessions; delete from admin_log");
});
after(async () => {
  connectTestDatabase();
  await (await db()).getPool().end();
});

/** Sends the form of the sign-in page. It always ends in a redirect. */
async function signIn(password: string, to?: string, code?: string) {
  const { login } = await import("@/app/(admin)/admin/login/actions");
  const form = new FormData();
  form.set("password", password);
  if (to !== undefined) form.set("to", to);
  if (code !== undefined) form.set("code", code);
  return login(form);
}
const signedIn = async () => (await auth()).isSignedIn();
/** The target of the redirect that `run` ends in. */
async function target(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    if (err instanceof Redirect) return err.to;
    throw err;
  }
  return assert.fail("there was no redirect");
}

// ---------------------------------------------------------------------------------------------------------------------
// The session

test("the right password opens the panel, for the panel's paths only, until signing out", async () => {
  const { requireAdmin, signOut } = await auth();
  assert.equal(await signedIn(), false);
  assert.equal(
    await target(() => requireAdmin("/admin/inbox?view=done")),
    `/admin/login?to=${encodeURIComponent("/admin/inbox?view=done")}`,
  );

  assert.equal(
    await target(() => signIn(PASSWORD, "/admin/inbox?view=done")),
    "/admin/inbox?view=done",
  );
  assert.equal(await signedIn(), true);
  await requireAdmin();
  const [{ name, options }] = written;
  assert.equal(name, COOKIE);
  assert.deepEqual([options.httpOnly, options.sameSite, options.path], [true, "lax", "/admin"]);

  await signOut();
  assert.equal(await signedIn(), false);
});

test("a wrong or an empty password opens nothing, and the page that was asked for is kept", async () => {
  for (const wrong of ["", "wrong", `${PASSWORD} `])
    assert.equal(await target(() => signIn(wrong)), "/admin/login?wrong=1", wrong);
  assert.equal(
    await target(() => signIn("wrong", "/admin/pipeline/1")),
    `/admin/login?wrong=1&to=${encodeURIComponent("/admin/pipeline/1")}`,
  );
  assert.equal(jar.size, 0);
  assert.equal(await signedIn(), false);
});

test("without a password the panel is closed for everyone", async () => {
  const { hasPassword } = await auth();
  await target(() => signIn(PASSWORD));
  assert.equal(await signedIn(), true);
  for (const password of [undefined, ""]) {
    if (password === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = password;
    assert.equal(hasPassword(), false);
    assert.equal(await signedIn(), false);
    assert.equal(await target(() => signIn(password ?? "")), "/admin/login?wrong=1");
  }
});

test("a session ends after twelve hours, however much it is used", async () => {
  await target(() => signIn(PASSWORD));
  assert.equal(written[0].options.maxAge, 12 * 3600);
  const { rows } = await sql(
    "select round(extract(epoch from expires_at - now()) / 3600)::int as hours from admin_sessions",
  );
  assert.deepEqual(rows, [{ hours: 12 }]);
  assert.equal(await signedIn(), true);
  await sql("update admin_sessions set expires_at = expires_at - interval '12 hours'");
  assert.equal(await signedIn(), false);
});

test("signing out ends the session on the server, and drops the search for a person", async () => {
  const { signOutAction } = await import("@/app/(admin)/admin/(panel)/actions");
  await target(() => signIn(PASSWORD));
  const copy = jar.get(COOKIE)!;
  jar.set("lw_q", "someone@example.com");
  assert.equal(await target(signOutAction), "/admin/login");
  assert.deepEqual([...jar.keys()], []);
  jar.set(COOKIE, copy);
  assert.equal(await signedIn(), false, "a copy of the cookie is worth nothing");
});

test("a new password signs everyone out", async () => {
  await target(() => signIn(PASSWORD));
  process.env.ADMIN_PASSWORD = "another synthetic pass phrase";
  assert.equal(await signedIn(), false);
});

test("the cookie is not what the database stores", async () => {
  await target(() => signIn(PASSWORD));
  const { rows } = await sql("select token_hash from admin_sessions");
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, jar.get(COOKIE));
  jar.set(COOKIE, rows[0].token_hash);
  assert.equal(await signedIn(), false);
});

// ---------------------------------------------------------------------------------------------------------------------
// Guessing

test("five tries, also when they come at the same moment; then not even the right password", async () => {
  const answers = await Promise.all(
    Array.from({ length: 8 }, () => target(() => signIn("a guess"))),
  );
  assert.equal(answers.filter((a) => a === "/admin/login?wrong=1").length, 5);
  assert.equal(answers.filter((a) => a === "/admin/login?wait=1").length, 3);
  assert.equal(await target(() => signIn(PASSWORD)), "/admin/login?wait=1");
  assert.equal(await signedIn(), false);
  await sql("update rate_limits set expires_at = now()");
  assert.equal(await target(() => signIn(PASSWORD)), "/admin");
});

test("a whole IPv6 network is one visitor, and no address is stored", async () => {
  process.env.TRUST_PROXY = "1";
  for (let i = 1; i <= 5; i++) {
    address = `2001:db8:1:2::${i}`;
    assert.equal(await target(() => signIn("a guess")), "/admin/login?wrong=1");
  }
  address = "2001:db8:1:2:ffff:ffff:ffff:ffff";
  assert.equal(await target(() => signIn(PASSWORD)), "/admin/login?wait=1");
  address = "2001:db8:1:3::1";
  assert.equal(await target(() => signIn(PASSWORD)), "/admin", "the network next to it is another");
  address = "192.0.2.7";
  assert.equal(await target(() => signIn("a guess")), "/admin/login?wrong=1");
  const stored = JSON.stringify([
    (await sql("select * from rate_limits")).rows,
    (await sql("select * from admin_log")).rows,
  ]);
  assert.match(stored, /login:/);
  assert.doesNotMatch(stored, /2001|db8|192\.0/);
});

/** What an authenticator app shows now for the secret "ABCDEFGH", which is these five bytes in base32. */
function codeNow() {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const secret = Buffer.from([0x00, 0x44, 0x32, 0x14, 0xc7]);
  const mac = createHmac("sha1", secret).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("with a second factor the password alone is not enough, and a code works once", async () => {
  process.env.ADMIN_TOTP_SECRET = "ABCDEFGH";
  const code = codeNow();
  assert.equal(await target(() => signIn(PASSWORD)), "/admin/login?wrong=1");
  assert.equal(await target(() => signIn("wrong", undefined, code)), "/admin/login?wrong=1");
  assert.equal(await target(() => signIn(PASSWORD, undefined, code)), "/admin");
  jar.clear();
  assert.equal(await target(() => signIn(PASSWORD, undefined, code)), "/admin/login?wrong=1");
  assert.equal(await signedIn(), false);
});

// ---------------------------------------------------------------------------------------------------------------------
// The activity log

test("signing in and out is in the log, under one name for the session", async () => {
  const { signOut } = await auth();
  await target(() => signIn("wrong"));
  await target(() => signIn(PASSWORD));
  await signOut();
  const [refused, start, end] = await log();
  assert.deepEqual(await events(), ["sign-in refused", "signed in", "signed out"]);
  assert.equal(refused.session, null);
  assert.match(start.session!, /^[0-9a-f]{8}$/);
  assert.equal(end.session, start.session);
});

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [name, value] of Object.entries(fields)) f.set(name, value);
  return f;
};

test("an action is in the log before it runs, and does not run without a session or a valid form", async () => {
  const { adminAction } = await import("@/lib/server/growth/admin/action");
  const seen: string[][] = [];
  const act = adminAction("used the kill switch", {
    input: z.object({ word: z.string().min(1, "Write a word") }),
    run: async () => {
      seen.push(await events());
      return "Done";
    },
  });

  const out = await act(IDLE, form({ word: "x" }));
  assert.equal(out.status, "error");
  assert.match(out.message, /^You are signed out/);
  assert.deepEqual([seen, await log()], [[], []]);

  await target(() => signIn(PASSWORD));
  assert.equal((await act(IDLE, form({ word: "" }))).status, "error");
  assert.deepEqual([seen, await events()], [[], ["signed in"]]);

  assert.deepEqual(await act(IDLE, form({ word: "x" })), { status: "ok", message: "Done" });
  assert.deepEqual(seen, [["signed in", "used the kill switch"]]);
  const [start, done] = await log();
  assert.deepEqual([done.session, done.message], [start.session, null]);
});

test("what cannot be written to the log is not done", async (t) => {
  t.mock.method(console, "error", () => {});
  const { adminAction } = await import("@/lib/server/growth/admin/action");
  let ran = 0;
  const act = adminAction("approved an email", {
    input: z.object({}),
    run: async () => `${++ran}`,
  });
  await target(() => signIn(PASSWORD));
  await sql("alter table admin_log rename to admin_log_away");
  try {
    const refused = await act(IDLE, form({}));
    assert.equal(refused.status, "error");
    assert.match(refused.message, /did not finish/);
    assert.equal(ran, 0);
  } finally {
    await sql("alter table admin_log_away rename to admin_log");
  }
  assert.equal((await act(IDLE, form({}))).status, "ok");
  assert.equal(ran, 1);

  // Nor is anything done while nobody can say who is asking.
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.deepEqual(await act(IDLE, form({})), {
      status: "error",
      message: "The database did not answer. Try again in a minute.",
    });
    const { detailTitle } = await import("@/lib/server/growth/admin/title");
    assert.deepEqual(await detailTitle("Company", assert.fail), {});
  } finally {
    process.env.DATABASE_URL = url;
  }
  assert.equal(ran, 1);
});

test("the log names the message an action was about, and downloads need a session and are logged", async () => {
  const { addMessage } = await import("@/lib/server/messages");
  const { markMessageAction, deleteMessageAction } =
    await import("@/app/(admin)/admin/(panel)/messages/actions");
  const cv = await import("@/app/(admin)/admin/cv/[id]/route");
  const exported = await import("@/app/(admin)/admin/export/route");
  const id = await addMessage({
    name: "A",
    email: "a@a.example",
    topic: "application",
    details: [],
    message: "",
    cv: { name: "cv.pdf", data: Buffer.from("a synthetic CV") },
  });
  const getCv = () =>
    cv.GET(new Request("http://localhost"), { params: Promise.resolve({ id: `${id}` }) });
  jar.set("lw_q", "a@a.example");
  assert.deepEqual([(await getCv()).status, (await exported.GET()).status], [404, 404]);
  assert.deepEqual(await log(), []);

  await target(() => signIn(PASSWORD));
  assert.equal(await (await getCv()).text(), "a synthetic CV");
  assert.equal((await (await exported.GET()).json()).length, 1);
  assert.equal((await markMessageAction(IDLE, form({ id: `${id}`, read: "1" }))).status, "ok");
  assert.equal((await deleteMessageAction(IDLE, form({ id: `${id}` }))).status, "ok");
  assert.deepEqual(
    (await log()).map((l) => [l.event, l.message]),
    [
      ["signed in", null],
      ["opened a CV", id],
      ["exported a person's data", null],
      ["marked a message", id],
      ["deleted a message", id],
    ],
  );
  assert.equal(new Set((await log()).map((l) => l.session)).size, 1);
});

test("a search stays in a cookie, is logged without its words, and needs a session", async () => {
  const { searchMessages } = await import("@/app/(admin)/admin/(panel)/messages/actions");
  const search = (q?: string) => target(() => searchMessages(form(q === undefined ? {} : { q })));
  assert.equal(
    await search("someone@example.com"),
    `/admin/login?to=${encodeURIComponent("/admin/messages")}`,
  );
  assert.deepEqual([jar.size, await log()], [0, []]);

  await target(() => signIn(PASSWORD));
  assert.equal(await search("  someone@example.com "), "/admin/messages");
  assert.equal(jar.get("lw_q"), "someone@example.com");
  const { name, options } = written.at(-1)!;
  assert.equal(name, "lw_q");
  assert.deepEqual([options.httpOnly, options.sameSite, options.path], [true, "strict", "/admin"]);
  assert.equal(options.maxAge, undefined, "it ends with the browser");
  assert.equal(await search(), "/admin/messages");
  assert.equal(jar.has("lw_q"), false);
  await search("x".repeat(1000));
  assert.equal(jar.get("lw_q")!.length, 320);
  assert.deepEqual(await events(), ["signed in", "searched", "searched", "searched"]);
  assert.doesNotMatch(JSON.stringify((await sql("select * from admin_log")).rows), /example/);
});

test("erasing removes everything from one address, however it is written, and the search for it", async () => {
  const { addMessage, listMessages } = await import("@/lib/server/messages");
  const { eraseMessagesAction } = await import("@/app/(admin)/admin/(panel)/messages/actions");
  for (const email of ["p@erase.example", "P@Erase.example", "other@erase.example"])
    await addMessage({ name: "P", email, topic: "other", details: [], message: "x" });
  const left = async () => (await listMessages("erase.example", 1)).messages.map((m) => m.email);
  assert.equal(
    (await eraseMessagesAction(IDLE, form({ email: "p@erase.example" }))).status,
    "error",
  );
  assert.equal((await left()).length, 3);

  await target(() => signIn(PASSWORD));
  jar.set("lw_q", "p@erase.example");
  assert.equal((await eraseMessagesAction(IDLE, form({ email: " " }))).status, "error");
  const done = await eraseMessagesAction(IDLE, form({ email: "p@erase.example" }));
  assert.equal(done.status, "ok");
  assert.doesNotMatch(done.message, /erase\.example/);
  assert.deepEqual(await left(), ["other@erase.example"]);
  assert.equal(jar.has("lw_q"), false);
  assert.deepEqual(await events(), ["signed in", "erased a person's data"]);
});

test("the log is read newest first, a hundred a page, and sign-ins and personal data can be read alone", async () => {
  const { readLog, record, PERSONAL_DATA_EVENTS } = await import("@/lib/server/admin-log");
  assert.deepEqual(await readLog(), { entries: [], total: 0 });
  await record("opened a CV", "abcd1234", 7);
  await sql(
    `insert into admin_log (event, session)
     select 'approved an email', 'abcd1234' from generate_series(1, 120)`,
  );
  await record("erased a contact", "abcd1234");
  const first = await readLog();
  assert.deepEqual([first.entries.length, first.total], [100, 122]);
  assert.equal(first.entries[0].event, "erased a contact");
  const second = await readLog({ page: 2 });
  assert.equal(second.entries.length, 22);
  const cv = second.entries.at(-1)!;
  assert.deepEqual([cv.event, cv.session, cv.messageId], ["opened a CV", "abcd1234", "7"]);
  assert.ok(cv.at instanceof Date);
  const personal = await readLog({ events: PERSONAL_DATA_EVENTS });
  assert.deepEqual(
    [personal.entries.map((e) => e.event), personal.total],
    [["erased a contact", "opened a CV"], 2],
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// Where signing in leads

test("the address after signing in stays inside the panel, however it is written", async () => {
  for (const ok of [
    "/admin",
    "/admin?x=1",
    "/admin/inbox?view=replies",
    "/admin/pipeline?q=a//b",
    "/admin/pipeline/3",
  ])
    assert.equal(safeReturnPath(ok), ok);
  assert.equal(safeReturnPath("/admin/x/../inbox"), "/admin/inbox", "resolved, not repeated");

  for (const bad of [
    "/admin/..//evil.example/phish",
    "/admin/%2e%2e//evil.example",
    "/admin/.%2E//evil.example",
    "/admin/x/../..//evil.example",
    "/admin/../api/growth/tick",
    "/admin//evil.example",
    "//evil.example",
    "//evil.example/admin",
    "//",
    "///admin",
    "/\\evil.example",
    "/admin/..\\\\evil.example",
    "/admin/..\\/evil.example",
    "/\t/evil.example",
    "/admin/.\n.//evil.example",
    "/admin/\u0000",
    "/admin\u007f",
    "https://evil.example/admin",
    "http://panel.invalid/admin",
    "javascript:alert(1)",
    "/admin/login",
    "/admin/x/../login?to=/admin",
    "/administrator",
    "",
  ])
    assert.equal(safeReturnPath(bad), "/admin", JSON.stringify(bad));

  assert.equal(await target(() => signIn(PASSWORD, "/admin/..//evil.example/phish")), "/admin");
});

test("signing in never leads to a download, which would be logged although nobody asked for it", async () => {
  for (const file of [
    links.export,
    links.cv(5),
    "/admin/export/",
    "/admin/export?x=1",
    "/admin/x/../cv/5",
    "/admin/%65xport",
    "/admin/c%76/5",
    "/admin/%",
    "/admin/export.rsc",
    "/admin/cv/5.rsc",
    "/admin/cv.rsc",
    "/admin/export;a",
    "/admin/export%3Ba",
    "/admin/export.segments/_tree.segment.rsc",
    "/admin/export,a",
    "/admin/export%20",
    "/admin/export~",
    "/admin/cv;a/5",
    "/admin/login.rsc",
    "/admin/inbox;/../export",
    "/admin/inbox?q=a;b",
    // An encoded slash, dot or per cent sign: whoever decodes the path once more, or twice, arrives at the file.
    "/admin/%2Fexport",
    "/admin/%2fcv/1",
    "/admin/%2F%2Fexport",
    "/admin/%2565xport",
    "/admin/%252Fexport",
    "/admin/.%2Fexport",
    "/admin/x%2F..%2Fexport",
    "/admin/inbox/%2e%2e%2fcv/1",
    "/admin/%09export",
    "/admin/%5Cexport",
  ])
    assert.equal(safeReturnPath(file), "/admin", file);
  // No page of the panel is refused with them, nor one whose name only begins like theirs.
  const pages = Object.values(links).flatMap((to) =>
    typeof to === "string" ? [to] : [(to as (part: string) => string)("1")],
  );
  for (const page of [...pages, "/admin/exports", "/admin/export-list", "/admin/pipeline/new"]) {
    if ([links.login, links.export, links.cv(1)].includes(page)) continue;
    assert.equal(safeReturnPath(page), page);
  }
  assert.equal(await target(() => signIn(PASSWORD, links.cv(5))), "/admin");
  assert.equal(await target(() => signIn("wrong", links.export)), "/admin/login?wrong=1");
});
