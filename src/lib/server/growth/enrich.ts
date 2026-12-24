import "server-only";
import { resolveMx } from "node:dns/promises";

/** Whether a domain can receive mail at all. Unknown (a DNS timeout) counts as yes: only a clear "no" rejects. */
export async function acceptsMail(domain: string): Promise<boolean> {
  try {
    const records = await Promise.race([
      resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
    return records.some((r) => r.exchange && r.exchange !== ".");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return !(code === "ENOTFOUND" || code === "ENODATA");
  }
}

export const hasEmailFinder = () => Boolean(process.env.HUNTER_API_KEY);

export interface FoundEmail {
  email: string;
  /** The finder's confidence, 0 to 100. */
  score: number;
  status: "valid" | "risky" | "unverified";
  source: string;
}

async function hunter(
  path: string,
  params: Record<string, string>,
): Promise<Record<string, unknown> | null> {
  const key = process.env.HUNTER_API_KEY;
  if (!key) return null;
  const res = await fetch(`https://api.hunter.io/v2/${path}?${new URLSearchParams(params)}`, {
    headers: { "X-API-KEY": key },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new Error(`The email finder answered ${res.status}`);
  const body = (await res.json()) as { data?: Record<string, unknown> };
  return body.data ?? null;
}

const statusOf = (s: unknown): FoundEmail["status"] =>
  s === "valid"
    ? "valid"
    : s === "accept_all" || s === "unknown" || s === "webmail"
      ? "risky"
      : "unverified";

/**
 * Looks up a named person's business address with Hunter (optional: needs HUNTER_API_KEY). Hunter builds its index
 * from addresses published on the web and says where each was seen, which is what lets us name the source to the
 * person if they ask.
 */
export async function findEmail(
  domain: string,
  firstName: string,
  lastName: string,
): Promise<FoundEmail | null> {
  const data = await hunter("email-finder", { domain, first_name: firstName, last_name: lastName });
  const email = typeof data?.email === "string" ? data.email.toLowerCase() : "";
  if (!email) return null;
  const verification = data?.verification as { status?: unknown } | undefined;
  const sources = Array.isArray(data?.sources) ? (data.sources as { uri?: string }[]) : [];
  return {
    email,
    score: typeof data?.score === "number" ? data.score : 0,
    status: statusOf(verification?.status),
    source: sources.find((s) => typeof s.uri === "string")?.uri ?? "https://hunter.io",
  };
}

/** Checks one address with Hunter. Null when no finder is configured. */
export async function verifyEmail(email: string): Promise<"valid" | "risky" | "invalid" | null> {
  const data = await hunter("email-verifier", { email });
  if (!data) return null;
  if (data.status === "valid") return "valid";
  if (data.status === "invalid" || data.status === "disposable" || data.result === "undeliverable")
    return "invalid";
  return "risky";
}
