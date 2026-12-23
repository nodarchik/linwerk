import "server-only";

/**
 * Checks a Cloudflare Turnstile token. Off until TURNSTILE_SECRET_KEY is set. When Cloudflare itself cannot be
 * reached the message is let through (the rate limits still hold): a lead is worth more than the check.
 */
export async function isHuman(token: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;
  try {
    const res = await fetch(
      process.env.TURNSTILE_VERIFY_URL ||
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: new URLSearchParams({ secret, response: token }),
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!res.ok) throw new Error(`status ${res.status}`);
    return (await res.json()).success === true;
  } catch (err) {
    console.error("turnstile: could not check a token", err);
    return true;
  }
}
