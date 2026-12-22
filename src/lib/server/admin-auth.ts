import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { alertTeam } from "@/lib/server/alert";
import { db } from "@/lib/server/db";
import { allow, forget, visitorKey } from "@/lib/server/rate-limit";

const COOKIE = "lw_admin";
const DAYS = 7;
const TRIES = 5;
const WAIT = 15 * 60;
/** Wrong passwords from everyone together in an hour that are worth telling the team about. */
const MANY = 50;

const password = () => process.env.ADMIN_PASSWORD ?? "";
export const hasPassword = () => password().length > 0;

const same = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

// Only this hash is stored. It is keyed with the password, so changing the password signs everyone out.
const hash = (token: string) => createHmac("sha256", password()).update(token).digest("hex");

/** Tries to sign in. Every try is counted before the password is looked at, so parallel guesses do not help. */
export async function signIn(given: string): Promise<"ok" | "wrong" | "wait"> {
  if (!hasPassword()) return "wrong";
  const key = `login:${visitorKey(await headers())}`;
  if (!(await allow(key, TRIES, WAIT))) return "wait";
  if (!same(given, password())) {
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
    "insert into admin_sessions (token_hash, expires_at) values ($1, now() + make_interval(days => $2))",
    [hash(token), DAYS],
  );
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/admin",
    maxAge: DAYS * 86_400,
  });
  return "ok";
}

/** Ends the session on the server too, so a copy of the cookie is worth nothing. */
export async function signOut() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  jar.set(COOKIE, "", { path: "/admin", maxAge: 0 });
  if (token)
    await (await db()).query("delete from admin_sessions where token_hash = $1", [hash(token)]);
}

export async function isSignedIn(): Promise<boolean> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!hasPassword() || !token) return false;
  const { rowCount } = await (
    await db()
  ).query("select 1 from admin_sessions where token_hash = $1 and expires_at > now()", [
    hash(token),
  ]);
  return rowCount === 1;
}
