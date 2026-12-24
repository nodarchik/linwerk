import "server-only";
import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { links, safeReturnPath } from "@/lib/admin/links";

/*
 * Sign-in for the admin panel: one password, shared by the owners, in ADMIN_PASSWORD. Without it the panel is closed
 * for everyone. The session is a signed cookie that only the /admin paths receive; there is no session table, so
 * signing out clears the cookie in that browser and changing the password signs everyone out.
 */

const COOKIE = "lw_admin";
const DAYS = 7;
const WRONG_PASSWORD_MS = 800;

const password = () => process.env.ADMIN_PASSWORD ?? "";
export const hasPassword = () => password().length > 0;

// Hashed first, so that both sides have the same length and the comparison takes the same time whatever was given.
const same = (a: string, b: string) =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

let derived: { from: string; key: Buffer } | undefined;

/** The signing key. A slow hash of the password, so that a stolen cookie is no quick way to guess the password. */
function key(): Buffer {
  const from = password();
  if (derived?.from !== from)
    derived = { from, key: scryptSync(from, "linwerk.admin.session", 32) };
  return derived.key;
}

const sign = (exp: string) => createHmac("sha256", key()).update(`lw-admin.${exp}`).digest("hex");

export function passwordMatches(given: string) {
  return hasPassword() && same(given, password());
}

/** Signs in when the password is right. A wrong one is answered late, which slows guessing down. */
export async function trySignIn(given: string): Promise<boolean> {
  if (!passwordMatches(given)) {
    await new Promise((r) => setTimeout(r, WRONG_PASSWORD_MS));
    return false;
  }
  const exp = String(Date.now() + DAYS * 86_400_000);
  (await cookies()).set(COOKIE, `${exp}.${sign(exp)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax, not strict: the links in the morning email must open the panel signed in.
    sameSite: "lax",
    path: "/admin",
    maxAge: DAYS * 86_400,
  });
  return true;
}

export async function signOut() {
  (await cookies()).set(COOKIE, "", { path: "/admin", maxAge: 0 });
}

/**
 * Whether this request carries a valid session. adminAction() uses it; pages use requireAdmin.
 *
 * The cookie is read first, whatever the answer will be. Reading it is what tells Next that the page depends on the
 * request. An answer given before that, such as "no password is set", would let `next build` prerender the page and
 * keep the answer of the build machine in it.
 */
export async function isSignedIn() {
  const [exp, mac] = ((await cookies()).get(COOKIE)?.value ?? "").split(".");
  if (!hasPassword()) return false;
  return Boolean(exp && mac) && Number(exp) > Date.now() && same(mac, sign(exp));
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

/**
 * For route handlers: the response to return when nobody is signed in, or null to go on. It is a 404, so that the
 * address does not tell a stranger whether the file exists.
 */
export async function denyUnlessAdmin(): Promise<Response | null> {
  return (await isSignedIn()) ? null : new Response("Not found", { status: 404 });
}
