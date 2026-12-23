import "server-only";

/* Posting to LinkedIn through the Posts API (POST /rest/posts).
   https://learn.microsoft.com/linkedin/marketing/community-management/shares/posts-api
   https://learn.microsoft.com/linkedin/marketing/community-management/shares/little-text-format */

const POSTS_URL = "https://api.linkedin.com/rest/posts";

/** LinkedIn releases a version each month and keeps it for at least a year, so one that is a few
    months old is certainly out and nowhere near its end. The later entries are fallbacks for a month
    LinkedIn skipped or retired early. LINKEDIN_API_VERSION overrides all of them. */
const MONTHS_BACK = [3, 4, 5];

const TIMEOUT_MS = 15_000;

export const hasLinkedIn = () =>
  Boolean(process.env.LINKEDIN_ACCESS_TOKEN && process.env.LINKEDIN_AUTHOR_URN);

export class LinkedInError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** True when LinkedIn may have created the post all the same, so posting again could double it. */
    readonly maybePosted: boolean,
  ) {
    super(message);
    this.name = "LinkedInError";
  }
}

/** The versions to try, in order, as YYYYMM. */
export function linkedInVersions(now = new Date()): string[] {
  const fixed = process.env.LINKEDIN_API_VERSION?.trim();
  if (fixed) return [fixed];
  return MONTHS_BACK.map((back) => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return month.toISOString().slice(0, 7).replace("-", "");
  });
}

/** A hashtag that starts a word, or any one character the little text format reserves. Built from a
    string because the compile target rejects these regular-expression features in a literal. */
const HASHTAG_OR_RESERVED = new RegExp(
  "(?<=^|[\\s(\\[{\"'“‘«])#([\\p{L}\\p{M}\\p{N}_]+)|[|{}@\\[\\]()<>#\\\\*_~]",
  "gu",
);
const HAS_LETTER = new RegExp("\\p{L}", "u");

/**
 * Plain text as LinkedIn's "little text format" wants it in `commentary`. Every reserved character
 * takes a backslash, or LinkedIn cuts the post off there or refuses it. A hashtag is left as it is so
 * that it stays a hashtag; one with an underscore needs the template form, since the underscore itself
 * has to be escaped.
 */
export function escapeLittleText(text: string): string {
  return text.replace(HASHTAG_OR_RESERVED, (match: string, tag: string | undefined) => {
    if (tag === undefined) return `\\${match}`;
    const escaped = tag.replace(/_/g, "\\_");
    // "#42" is a number in a sentence, not a topic.
    if (!HAS_LETTER.test(tag)) return `\\#${escaped}`;
    return tag.includes("_") ? `{hashtag|\\#|${escaped}}` : match;
  });
}

/** What LinkedIn said about a refusal. */
async function refusal(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const body = JSON.parse(raw) as { message?: unknown };
    if (typeof body.message === "string") return body.message.slice(0, 500);
  } catch {
    // Not JSON: the text itself is the message.
  }
  return raw.slice(0, 300) || res.statusText || "no message";
}

/** Publishes a text post as LINKEDIN_AUTHOR_URN. `text` is plain text; it is escaped here. */
export async function publishLinkedInPost(
  text: string,
  o: { fetch?: typeof fetch } = {},
): Promise<{ id: string; url: string }> {
  const token = process.env.LINKEDIN_ACCESS_TOKEN;
  const author = process.env.LINKEDIN_AUTHOR_URN;
  if (!token || !author) throw new Error("LinkedIn is not configured");
  const doFetch = o.fetch ?? fetch;
  // Errors are stored and shown in the admin panel, so the token must not travel in one.
  const safe = (s: string) => s.split(token).join("***");
  const body = JSON.stringify({
    author,
    commentary: escapeLittleText(text),
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  });

  const versions = linkedInVersions();
  for (let i = 0; ; i++) {
    let res: Response;
    try {
      res = await doFetch(POSTS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "LinkedIn-Version": versions[i],
          "X-Restli-Protocol-Version": "2.0.0",
          "Content-Type": "application/json",
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new LinkedInError(safe(`LinkedIn did not answer: ${why}`), null, true);
    }
    // 426 means this version is not served; nothing was posted, so an earlier one can be tried.
    if (res.status === 426 && i + 1 < versions.length) continue;
    if (!res.ok) {
      const message = safe(`LinkedIn refused the post (${res.status}): ${await refusal(res)}`);
      throw new LinkedInError(message, res.status, res.status >= 500);
    }
    const id = res.headers.get("x-restli-id");
    if (!id) {
      const message = `LinkedIn answered ${res.status} without a post id`;
      throw new LinkedInError(message, res.status, true);
    }
    return { id, url: `https://www.linkedin.com/feed/update/${id}/` };
  }
}
