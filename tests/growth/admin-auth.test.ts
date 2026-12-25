import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { safeReturnPath } from "@/lib/admin/links";
import { connectTestDatabase, resetDatabase } from "./helpers";

/* Signing in to the panel. next/headers and next/navigation need a request, so both are replaced before admin-auth is
   loaded: the cookies are a map, and a redirect is an error that carries its target. */

const jar = new Map<string, string>();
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
  headers: async () => new Headers(),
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
const db = () => import("@/lib/server/db");

before(resetDatabase);
beforeEach(async () => {
  connectTestDatabase();
  process.env.ADMIN_PASSWORD = PASSWORD;
  jar.clear();
  written = [];
  await (await (await db()).db()).query("delete from rate_limits; delete from admin_sessions");
});
after(async () => {
  connectTestDatabase();
  await (await db()).getPool().end();
});

/** Sends the form of the sign-in page. It always ends in a redirect. */
async function signIn(password: string, to?: string) {
  const { login } = await import("@/app/(admin)/admin/login/actions");
  const form = new FormData();
  form.set("password", password);
  if (to !== undefined) form.set("to", to);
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
