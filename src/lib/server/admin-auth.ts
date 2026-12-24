import "server-only";
import { createHash, createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { links, safeReturnPath } from "@/lib/admin/links";
import { admitAttempt, forgetAttempts, noteWrongPassword } from "./sign-in-limit";

/*
 * Sign-in for the admin panel: one password, shared by the owners, in ADMIN_PASSWORD. Without it the panel is closed
 * for everyone. The session is a signed cookie that only the /admin paths receive; there is no session table, so
 * signing out clears the cookie in that browser and changing the password signs everyone out.
 */

const COOKIE = "lw_admin";
const DAYS = 7;
const WRONG_PASSWORD_MS = 800;

/** One password protects everything here, so a short one does not count as a password at all. */
export const MIN_PASSWORD_LENGTH = 10;

const password = () => process.env.ADMIN_PASSWORD ?? "";

/** Why nobody can sign in at the moment, or null. */
export function passwordProblem(): "missing" | "short" | null {
  if (!password()) return "missing";
  return password().length < MIN_PASSWORD_LENGTH ? "short" : null;
}
export const hasPassword = () => passwordProblem() === null;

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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What stands for an address in the count of attempts: enough to know it again, not enough to read it. */
export function addressId(address: string): string {
  let from = address.trim().toLowerCase();
  // An IPv4 address in IPv6 dress is the same address.
  if (from.includes(".")) from = from.slice(from.lastIndexOf(":") + 1);
  else if (from.includes(":")) {
    // One IPv6 connection has 2^64 addresses to choose from: the first half names the connection.
    const [head, tail = ""] = from.split("::");
    const parts = head.split(":").filter(Boolean);
    const rest = tail.split(":").filter(Boolean);
    const zeros = from.includes("::") ? Math.max(0, 8 - parts.length - rest.length) : 0;
    from = [...parts, ...Array<string>(zeros).fill("0"), ...rest]
      .slice(0, 4)
      .map((p) => p.replace(/^0+(?=.)/, ""))
      .join(":");
  }
  return createHmac("sha256", key()).update(`lw-admin.address.${from}`).digest("hex").slice(0, 24);
}

/** The address of the visitor. The hosting platform sets both headers itself; the last entry is the nearest hop. */
async function visitor(): Promise<string> {
  const h = await headers();
  return h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",").at(-1) || "unknown";
}

export type SignIn = { ok: true } | { ok: false; /** 0 for a wrong password. */ waitMs: number };

/**
 * Signs in when the password is right. A wrong one is answered late, and after several from one address the next is
 * refused for a while without being looked at, so that the answer tells a guesser nothing.
 */
export async function trySignIn(given: string): Promise<SignIn> {
  const wrong = { ok: false, waitMs: 0 } as const;
  if (!hasPassword()) {
    await pause(WRONG_PASSWORD_MS);
    return wrong;
  }
  const from = addressId(await visitor());
  const { waitMs, delayMs } = await admitAttempt(from);
  if (waitMs) return { ok: false, waitMs };
  if (delayMs) await pause(delayMs);
  if (!passwordMatches(given)) {
    await Promise.all([pause(WRONG_PASSWORD_MS), noteWrongPassword()]);
    return wrong;
  }
  await forgetAttempts(from);
  const exp = String(Date.now() + DAYS * 86_400_000);
  (await cookies()).set(COOKIE, `${exp}.${sign(exp)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax, not strict: the links in the morning email must open the panel signed in.
    sameSite: "lax",
    path: "/admin",
    maxAge: DAYS * 86_400,
  });
  return { ok: true };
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
