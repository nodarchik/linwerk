import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { links, safeReturnPath } from "@/lib/admin/links";
import { record } from "@/lib/server/admin-log";
import { alertTeam } from "@/lib/server/alert";
import { db } from "@/lib/server/db";
import { matchCode } from "@/lib/server/totp";
import { allow, forget, visitorKey } from "@/lib/server/rate-limit";

// a browser only takes a __Secure- cookie over HTTPS
const COOKIE = process.env.NODE_ENV === "production" ? "__Secure-lw_admin" : "lw_admin";
/** A session ends after a working day, however much it is used. */
const HOURS = 12;
const TRIES = 5;
const WAIT = 15 * 60;
/** Wrong passwords from everyone together in an hour that are worth telling the team about. */
const MANY = 50;

const password = () => process.env.ADMIN_PASSWORD ?? "";
export const hasPassword = () => password().length > 0;
const totpSecret = () => process.env.ADMIN_TOTP_SECRET ?? "";
/** Whether signing in also takes a code from an authenticator app. */
export const asksForCode = () => totpSecret().length > 0;

const same = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

// Only this hash is stored. It is keyed with the password, so changing the password signs everyone out.
const hash = (token: string) => createHmac("sha256", password()).update(token).digest("hex");

/** Tries to sign in. Every try is counted before the password is looked at, so parallel guesses do not help. */
export async function signIn(given: string, code: string): Promise<"ok" | "wrong" | "wait"> {
  if (!hasPassword()) return "wrong";
  const key = `login:${visitorKey(await headers())}`;
  if (!(await allow(key, TRIES, WAIT))) return "wait";
  // both are always checked, and the answer never says which one was wrong
  const known = same(given, password());
  const step = asksForCode() ? matchCode(totpSecret(), code) : 0;
  // a code works once, so one read over a shoulder is worth nothing
  const passed =
    known && step !== null && (!asksForCode() || (await allow(`code:${step}`, 1, 120)));
  if (!passed) {
    await record("sign-in refused", null);
    // no lock for everyone: that would let a stranger keep the team out
    if (!(await allow("login:all", MANY, 3600)) && (await allow("login:alert", 1, 3600)))
      await alertTeam(`more than ${MANY} wrong admin passwords in an hour`);
    return "wrong";
  }
  await forget(key);
  const token = randomBytes(32).toString("base64url");
  await (
    await db()
  ).query(
    "insert into admin_sessions (token_hash, expires_at) values ($1, now() + make_interval(hours => $2))",
    [hash(token), HOURS],
  );
  await record("signed in", hash(token).slice(0, 8));
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/admin",
    maxAge: HOURS * 3600,
  });
  return "ok";
}

/** Ends the session on the server too, so a copy of the cookie is worth nothing. */
export async function signOut() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  jar.set(COOKIE, "", {
    path: "/admin",
    maxAge: 0,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  });
  if (!token) return;
  const { rowCount } = await (
    await db()
  ).query("delete from admin_sessions where token_hash = $1", [hash(token)]);
  if (rowCount) await record("signed out", hash(token).slice(0, 8));
}

/** The signed-in session as the log names it, or null when nobody is signed in. */
export async function currentSession(): Promise<string | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!hasPassword() || !token) return null;
  const { rowCount } = await (
    await db()
  ).query("select 1 from admin_sessions where token_hash = $1 and expires_at > now()", [
    hash(token),
  ]);
  return rowCount === 1 ? hash(token).slice(0, 8) : null;
}

/** One look at the database per render, although the layout, the page and its title all ask. */
const sessionOnce = cache(currentSession);

/**
 * Whether this request carries a valid session; for pages, layouts and titles. Server actions and route handlers ask
 * currentSession() themselves: `cache` remembers nothing there, and they need the session for the log.
 *
 * The cookie is read first, whatever the answer will be; currentSession() does so. Reading it is what tells Next that
 * the page depends on the request. An answer given before that, such as "no password is set", would let `next build`
 * prerender the page and keep the answer of the build machine in it.
 */
export async function isSignedIn(): Promise<boolean> {
  return (await sessionOnce()) !== null;
}

/**
 * For pages and layouts: the first line of each. Sends whoever is not signed in to the sign-in page, and back to
 * `returnTo` afterwards, so that a link in the morning email still leads where it should.
 */
export async function requireAdmin(returnTo: string = links.overview): Promise<void> {
  if (await isSignedIn()) return;
  const to = safeReturnPath(returnTo);
  redirect(to === links.overview ? links.login : `${links.login}?to=${encodeURIComponent(to)}`);
}
