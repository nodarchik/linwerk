import "server-only";
import { createHmac } from "node:crypto";
import { db } from "@/lib/server/db";

/**
 * Counts one more hit on `key` and says whether it is within `max` for the current window. The count is one atomic
 * statement, so parallel requests cannot slip past it.
 */
export async function allow(key: string, max: number, windowSeconds: number): Promise<boolean> {
  const { rows } = await (
    await db()
  ).query(
    `insert into rate_limits as r (key, hits, expires_at)
     values ($1, 1, now() + make_interval(secs => $2))
     on conflict (key) do update set
       hits = case when r.expires_at <= now() then 1 else r.hits + 1 end,
       expires_at = case when r.expires_at <= now() then excluded.expires_at else r.expires_at end
     returning hits`,
    [key, windowSeconds],
  );
  return rows[0].hits <= max;
}

export async function forget(key: string) {
  await (await db()).query("delete from rate_limits where key = $1", [key]);
}

/** Drops counters whose window is over; the privacy policy promises they do not linger. */
export async function forgetExpired() {
  await (await db()).query("delete from rate_limits where expires_at <= now()");
}

/**
 * A stand-in for the visitor's address: a keyed hash, so the address itself is never stored. The headers are only
 * believed where a proxy we trust sets them (Vercel overwrites what the client sends); elsewhere everyone shares one
 * key, which is strict but cannot be dodged. TRUST_PROXY=1 says another trusted proxy sets x-forwarded-for.
 */
export function visitorKey(headers: Headers): string {
  const trusted = process.env.ON_VERCEL === "1" || process.env.TRUST_PROXY === "1";
  const ip = trusted ? (headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "") : "";
  return keyed(network(ip));
}

/** A keyed hash, for counting something by a value that must not be stored itself. */
export const keyed = (value: string) =>
  createHmac("sha256", process.env.DATABASE_URL ?? "")
    .update(value)
    .digest("hex")
    .slice(0, 32);

/** One IPv6 customer holds a whole /64, so those addresses count as one visitor. */
function network(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill("0"), ...right]
    .slice(0, 4)
    .map((part) => part.toLowerCase().replace(/^0+(?=.)/, ""))
    .join(":");
}
