import type { NextRequest } from "next/server";
import { hasDatabase } from "@/lib/server/db";
import { hasSecret, unsubscribeByToken } from "@/lib/server/growth/mail/unsubscribe";
import { logFailure } from "@/lib/server/growth/redact";

/* The unsubscribe endpoint. A mail client's own "Unsubscribe" button posts here (RFC 8058, one click), and so does the
   form on /unsubscribe, which adds from=page to be sent back to that page. The signed token in the link is the only
   authorisation, and it is in the URL in both cases, so the body is not read. */

/** The page for this link. The address is relative: behind a proxy the server does not know its public one. */
function toPage(status: 303 | 307, token: string, failed = false) {
  const query = new URLSearchParams({ ...(token && { t: token }), ...(failed && { failed: "1" }) });
  return new Response(null, {
    status,
    headers: {
      Location: `/unsubscribe${query.size ? `?${query}` : ""}`,
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const token = searchParams.get("t") ?? "";
  const fromPage = searchParams.get("from") === "page";

  let valid: boolean;
  try {
    // Without these a genuine token cannot be told from a forged one, so it must not be called invalid.
    if (!hasDatabase() || !hasSecret()) throw new Error("DATABASE_URL or GROWTH_SECRET is not set");
    valid = await unsubscribeByToken(token, fromPage ? "unsubscribe page" : "one-click");
  } catch (err) {
    logFailure("unsubscribe: the request was not processed", err);
    return fromPage ? toPage(303, token, true) : new Response(null, { status: 503 });
  }
  if (fromPage) return toPage(303, token);
  // Says nothing about who is on record: a genuine link is accepted also after the person's details were erased.
  return new Response(null, { status: valid ? 200 : 400 });
}

/** Changes nothing: mail scanners open every link in a message, and that must not unsubscribe anyone. */
export function GET(request: NextRequest) {
  return toPage(307, request.nextUrl.searchParams.get("t") ?? "");
}
