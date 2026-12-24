import assert from "node:assert/strict";
import { createHmac, scryptSync } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { IDLE } from "@/lib/admin/action-state";
import { safeReturnPath } from "@/lib/admin/links";
import { connectTestDatabase, resetDatabase } from "./helpers";

/* Signing in to the panel. next/headers and next/navigation need a request, so both are replaced before admin-auth is
   loaded: the cookies are a map, and a redirect is an error that carries its target. */

const jar = new Map<string, string>();
let from = "203.0.113.1";
let forwarded: Record<string, string> | undefined;
let written: { name: string; options: Record<string, unknown> }[] = [];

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
  }),
  headers: async () => new Headers(forwarded ?? { "x-real-ip": from }),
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
});

const PASSWORD = "a synthetic pass phrase";
const COOKIE = "lw_admin";
const auth = () => import("@/lib/server/admin-auth");
const db = () => import("@/lib/server/growth/db");

let address = 0;
before(resetDatabase);
beforeEach(async () => {
  connectTestDatabase();
  process.env.ADMIN_PASSWORD = PASSWORD;
  jar.clear();
  written = [];
  forwarded = undefined;
  from = `203.0.113.${++address}`;
  await (await db()).q("delete from growth.kv");
  await (await db()).q("delete from growth.events");
});
after(async () => {
  connectTestDatabase();
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

async function signIn(password: string, to?: string) {
  const { signInAction } = await import("@/app/(admin)/admin/login/actions");
  const form = new FormData();
  form.set("password", password);
  if (to !== undefined) form.set("to", to);
  return signInAction(IDLE, form);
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
  const { denyUnlessAdmin, requireAdmin, signOut } = await auth();
  assert.equal(await signedIn(), false);
  assert.equal((await denyUnlessAdmin())?.status, 404);
  assert.equal(
    await target(() => requireAdmin("/admin/inbox?view=done")),
    `/admin/login?to=${encodeURIComponent("/admin/inbox?view=done")}`,
  );

  assert.equal(
    await target(() => signIn(PASSWORD, "/admin/inbox?view=done")),
    "/admin/inbox?view=done",
  );
  assert.equal(await signedIn(), true);
  assert.equal(await denyUnlessAdmin(), null);
  await requireAdmin();
  const [{ name, options }] = written;
  assert.equal(name, COOKIE);
  assert.deepEqual([options.httpOnly, options.sameSite, options.path], [true, "lax", "/admin"]);

  await signOut();
  assert.equal(await signedIn(), false);
});

test("a wrong or an empty password opens nothing", async () => {
  for (const wrong of ["", "wrong", `${PASSWORD} `, PASSWORD.toUpperCase()]) {
    const { status, fields } = await signIn(wrong);
    assert.deepEqual([status, fields], ["error", { password: "Wrong password" }], wrong);
  }
  assert.equal(jar.size, 0);
  assert.equal(await signedIn(), false);
});

test("a cookie with a changed signature or a later end is refused", async () => {
  await target(() => signIn(PASSWORD));
  const [exp, mac] = jar.get(COOKIE)!.split(".");
  const other = (c: string) => (c === "0" ? "1" : "0");
  for (const forged of [
    `${exp}.${other(mac[0])}${mac.slice(1)}`,
    `${exp}.${mac.slice(0, -1)}${other(mac.at(-1)!)}`,
    `${Number(exp) + 86_400_000}.${mac}`,
    `${exp}.`,
    exp,
    "",
  ]) {
    jar.set(COOKIE, forged);
    assert.equal(await signedIn(), false, forged);
  }
  jar.set(COOKIE, `${exp}.${mac}`);
  assert.equal(await signedIn(), true);
});

test("a session ends after seven days, and at once when the password is changed", async (t) => {
  await target(() => signIn(PASSWORD));
  const start = Date.now();
  const clock = t.mock.method(Date, "now", () => start + 7 * 86_400_000 - 60_000);
  assert.equal(await signedIn(), true);
  clock.mock.mockImplementation(() => start + 7 * 86_400_000 + 60_000);
  assert.equal(await signedIn(), false, "the cookie is still correctly signed, but over");
  clock.mock.restore();

  assert.equal(await signedIn(), true);
  process.env.ADMIN_PASSWORD = "another synthetic phrase";
  assert.equal(await signedIn(), false);
});

test("without a password, or with a short one, the panel is closed for everyone", async () => {
  const { hasPassword, MIN_PASSWORD_LENGTH, passwordProblem } = await auth();
  const short = "x".repeat(MIN_PASSWORD_LENGTH - 1);
  for (const [password, problem] of [
    [undefined, "missing"],
    ["", "missing"],
    [short, "short"],
  ] as const) {
    if (password === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = password;
    assert.deepEqual([hasPassword(), passwordProblem()], [false, problem]);
    // Anybody can sign with a password that everybody knows, such as the empty one.
    const exp = String(Date.now() + 86_400_000);
    const key = scryptSync(password ?? "", "linwerk.admin.session", 32);
    jar.set(COOKIE, `${exp}.${createHmac("sha256", key).update(`lw-admin.${exp}`).digest("hex")}`);
    assert.equal(await signedIn(), false);
    assert.equal((await signIn(password ?? "")).status, "error");
  }
  process.env.ADMIN_PASSWORD = `${short}x`;
  assert.equal(passwordProblem(), null);
  await target(() => signIn(`${short}x`));
  assert.equal(await signedIn(), true);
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

// ---------------------------------------------------------------------------------------------------------------------
// Guessing

test("an address that keeps guessing waits longer each time, at most minutes", async () => {
  const { LONGEST_WAIT_MS, nextAttempt } = await import("@/lib/server/sign-in-limit");
  let now = 1_000_000;
  let series: Parameters<typeof nextAttempt>[0] = null;
  const waits: number[] = [];
  for (let i = 0; i < 5000; i++) {
    const next = nextAttempt(series, now);
    assert.equal(next.waitMs, 0, "after its wait an attempt always goes on");
    series = next.series;
    waits.push(series.until - now);
    if (series.until > now) {
      const early = nextAttempt(series, series.until - 1);
      assert.deepEqual(early, { series, waitMs: 1 }, "an early attempt is refused, not counted");
    }
    now = series.until;
  }
  assert.deepEqual(waits.slice(0, 8), [0, 0, 0, 0, 5000, 10_000, 20_000, 40_000]);
  assert.equal(Math.max(...waits), LONGEST_WAIT_MS);
  assert.ok(LONGEST_WAIT_MS <= 10 * 60_000);
  assert.equal(nextAttempt(series, now + 3_600_000).series.n, 1, "and it is forgotten");
});

test("guesses sent side by side do not get past the count, and the right one among them neither", async () => {
  const { trySignIn } = await auth();
  const tries = await Promise.all(
    Array.from({ length: 40 }, (_, i) => trySignIn(i === 30 ? PASSWORD : `guess ${i}`)),
  );
  const looked = tries.filter((r) => !r.ok && r.waitMs === 0).length;
  assert.ok(looked <= 5, `${looked} guesses were looked at`);
  assert.ok(tries.every((r) => !r.ok));
  assert.match((await signIn(PASSWORD)).fields!.password, /Too many attempts\. Wait \d+ seconds/);

  // Another address is let in at once.
  from = "198.51.100.7";
  assert.equal(await target(() => signIn(PASSWORD)), "/admin");
});

test("the count is shared between functions, and the right password clears it", async () => {
  const { addressId, trySignIn } = await auth();
  const { kvGet, kvSet } = await db();
  const key = `signin:from:${addressId(from)}`;
  // As another function has left it.
  await kvSet(key, { n: 6, until: Date.now() + 60_000, at: Date.now() });
  const refused = await trySignIn(PASSWORD);
  assert.ok(!refused.ok && refused.waitMs > 50_000);

  from = "198.51.100.8";
  const mine = `signin:from:${addressId(from)}`;
  await trySignIn("wrong");
  assert.equal((await kvGet<{ n: number }>(mine))!.n, 1);
  assert.deepEqual(await trySignIn(PASSWORD), { ok: true });
  assert.equal(await kvGet(mine), null);
});

test("no address is stored, and what stands for one is deleted soon", async () => {
  const { trySignIn } = await auth();
  const { q } = await db();
  await trySignIn("wrong");
  const stored = async () =>
    (await q<{ row: string }>("select t::text as row from growth.kv t")).map((r) => r.row);
  const first = await stored();
  assert.ok(first.some((r) => r.includes("signin:from:")));
  assert.ok(!first.join().includes(from));

  await q("update growth.kv set updated_at = now() - interval '1 hour'");
  from = "198.51.100.9";
  await trySignIn("wrong");
  assert.equal((await stored()).filter((r) => r.includes("signin:from:")).length, 1);
});

test("one home connection is one address, whichever of its IPv6 addresses it uses", async () => {
  const { addressId } = await auth();
  const same = (a: string, b: string) => assert.equal(addressId(a), addressId(b), `${a} ${b}`);
  same("2001:db8:1:2::1", "2001:0db8:0001:0002:ffff:1:2:3");
  same("2001:db8::1", "2001:db8:0:0:9::");
  same("::ffff:192.0.2.1", "192.0.2.1");
  assert.notEqual(addressId("2001:db8:1:2::1"), addressId("2001:db8:1:3::1"));
  assert.notEqual(addressId("192.0.2.1"), addressId("192.0.2.2"));

  // What a visitor writes in front of the forwarding header is not taken for the address.
  const { trySignIn } = await auth();
  const { kvGet } = await db();
  forwarded = { "x-forwarded-for": "10.9.9.9, 192.0.2.77" };
  await trySignIn("wrong");
  assert.ok(await kvGet(`signin:from:${addressId("192.0.2.77")}`));
});

test("guesses from many addresses are answered later, and leave one line in the activity list", async (t) => {
  const { admitAttempt, noteWrongPassword } = await import("@/lib/server/sign-in-limit");
  const { one, q } = await db();
  const events = async () =>
    (await one<{ n: number }>("select count(*)::int as n from growth.events"))!.n;
  assert.deepEqual(await admitAttempt("many-1"), { waitMs: 0, delayMs: 0 });
  for (let i = 0; i < 9; i++) await noteWrongPassword();
  assert.equal(await events(), 0);
  await Promise.all(Array.from({ length: 21 }, () => noteWrongPassword()));
  assert.equal(await events(), 1);
  const [{ type, summary }] = await q<{ type: string; summary: string }>(
    "select * from growth.events",
  );
  assert.equal(type, "signin.failed");
  assert.match(summary, /wrong passwords/);

  // Later, but never refused: a stranger must not be able to lock the owners out.
  assert.deepEqual(await admitAttempt("many-2"), { waitMs: 0, delayMs: 3000 });
  for (let i = 0; i < 100; i++) await noteWrongPassword();
  assert.deepEqual(await admitAttempt("many-3"), { waitMs: 0, delayMs: 8000 });
  assert.equal(await events(), 1);

  // Quarter of an hour of quiet ends the series.
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 16 * 60_000);
  assert.deepEqual(await admitAttempt("many-4"), { waitMs: 0, delayMs: 0 });
});

test("without the database signing in still works, slower, and guessing is still counted", async (t) => {
  const { trySignIn } = await auth();
  t.mock.method(console, "error", () => {});
  delete process.env.DATABASE_URL;
  const { getPool } = await import("@/lib/server/db");
  assert.throws(getPool);
  const started = Date.now();
  assert.deepEqual(await trySignIn(PASSWORD), { ok: true });
  assert.ok(Date.now() - started >= 1900);

  from = "198.51.100.10";
  const tries = await Promise.all(Array.from({ length: 30 }, () => trySignIn("wrong")));
  assert.equal(tries.filter((r) => !r.ok && r.waitMs === 0).length, 5);
});
