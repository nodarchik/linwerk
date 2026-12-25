import { SITE } from "@/lib/site";

// Made at build time, so every release renews the date; a site nobody releases for a year should lapse.
export const dynamic = "force-static";

/** Where to report a security problem (RFC 9116). */
export function GET() {
  const expires = new Date(Date.now() + 364 * 86_400_000).toISOString();
  return new Response(
    `Contact: mailto:info@linwerk.com\nExpires: ${expires}\nPreferred-Languages: en\nCanonical: ${SITE}/.well-known/security.txt\n`,
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}
