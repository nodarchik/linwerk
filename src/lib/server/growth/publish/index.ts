import "server-only";
import { revalidatePath } from "next/cache";
import { getArticle } from "@/data/articles";
import type { Settings } from "@/lib/growth/settings";
import type { ContentItem } from "@/lib/growth/types";
import { kvGet, kvSet } from "../db";
import { DEMO_AUTHOR, dueBy, getContent, holdFailedPublish, markPublished } from "../store/content";
import { acquireLease, logEvent, releaseLease } from "../store/runs";
import { getSettings, isKilled } from "../store/settings";
import { claimsOf } from "./claims";
import { hasLinkedIn, LinkedInError, publishLinkedInPost } from "./linkedin";

/* The publish queue: approved pieces whose time has come. It only publishes; a LinkedIn post is
   approved by a person and never here, because LinkedIn's API terms forbid automated posting. */

const LEASE_SECONDS = 300;
/** A backlog goes out over several runs, not in one burst and not past the function's time limit. */
const MAX_LINKEDIN_PER_RUN = 5;
/** The slugs of articles that went out and whose pages the next run refreshes a second time. */
const REFRESH_OWED = "publish:refresh";

export interface PublishReport {
  blog: number;
  linkedin: number;
  /** LinkedIn posts that are due but have no credentials to go through: a person posts them. */
  waiting: number;
  errors: string[];
  skipped?: string;
}

interface Options {
  now?: Date;
  fetch?: typeof fetch;
  revalidate?: (path: string) => void;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function revalidateSite(path: string) {
  try {
    revalidatePath(path);
  } catch (err) {
    // Outside a Next request (a script, a test) there is no page cache to refresh.
    if (!message(err).includes("static generation store missing")) throw err;
  }
}

function note(item: ContentItem, type: string, summary: string, data?: Record<string, unknown>) {
  return logEvent(type, summary, { agent: "marketing", refType: "content", refId: item.id, data });
}

async function hold(item: ContentItem, reason: string, report: PublishReport) {
  await holdFailedPublish(item.id, reason);
  report.errors.push(`${item.title}: ${reason}`);
  await note(item, "content.failed", `Not published: "${item.title}". ${reason}`);
}

/** Its own page, which may be cached as a 404, and the two that list it. */
function refreshArticle(slug: string, title: string, report: PublishReport, o: Options) {
  for (const path of [`/blog/${slug}`, "/blog", "/"]) {
    try {
      (o.revalidate ?? revalidateSite)(path);
    } catch (err) {
      report.errors.push(`${title}: published, but ${path} was not refreshed: ${message(err)}`);
    }
  }
}

const owedRefreshes = async () => (await kvGet<string[]>(REFRESH_OWED)) ?? [];

/**
 * Next carries a refresh out only when the request that asked for it returns. A function that was cut off before that
 * leaves an article that is published and does not show, so the next run asks a second time. Once, and no more: an
 * expired page has no copy to fall back on, and with the database down at its next visit it is an error page. For the
 * same reason the list is cleared first: when that fails, the database is in trouble, and nothing is expired.
 */
async function refreshAgain(report: PublishReport, o: Options) {
  const slugs = await owedRefreshes();
  if (!slugs.length) return;
  await kvSet(REFRESH_OWED, []);
  for (const slug of slugs) refreshArticle(slug, slug, report, o);
}

async function publishArticle(item: ContentItem, report: PublishReport, o: Options) {
  const { slug } = item;
  // Either way the website would never show it, so "published" would not be true.
  if (!slug) return hold(item, "The article has no slug, so it has no address.", report);
  if (getArticle(slug)) {
    return hold(item, `The slug "${slug}" belongs to an article built into the site.`, report);
  }
  // Before it is marked: a run that is cut off right after that must leave the note behind.
  await kvSet(REFRESH_OWED, [...new Set([...(await owedRefreshes()), slug])]);
  if (!(await markPublished(item.id))) return;
  report.blog++;
  refreshArticle(slug, item.title, report, o);
  await note(item, "content.published", `Article published: "${item.title}"`);
}

async function publishPost(item: ContentItem, report: PublishReport, o: Options) {
  // The list was read before the earlier posts went out; a person may have pulled this one since.
  const fresh = await getContent(item.id);
  if (fresh?.status !== "approved") return;

  // Set before the call and cleared once its outcome is stored. Finding it set means a run was cut
  // off in between, and the post may be live: posting it again is for a person to decide.
  const marker = `publish:linkedin:${item.id}`;
  if (await kvGet(marker)) {
    const reason =
      "An earlier attempt did not finish. Check LinkedIn before approving this post again.";
    await hold(fresh, reason, report);
    return kvSet(marker, null);
  }

  const text = fresh.body.filter((block) => typeof block === "string").join("\n\n");
  if (!text.trim()) return hold(fresh, "The post has no text.", report);

  await kvSet(marker, { startedAt: new Date().toISOString() });
  let post: { id: string; url: string };
  try {
    post = await publishLinkedInPost(text, { fetch: o.fetch });
  } catch (err) {
    const unsure = err instanceof LinkedInError && err.maybePosted;
    const check = unsure
      ? " It may have been posted all the same: check LinkedIn before approving it again."
      : "";
    await hold(fresh, `${message(err)}${check}`, report);
    return kvSet(marker, null);
  }

  const marked = await markPublished(item.id, { externalId: post.id, externalUrl: post.url });
  await kvSet(marker, null);
  if (!marked) {
    const reason = `Posted to LinkedIn (${post.url}), but it was no longer approved here.`;
    report.errors.push(`${item.title}: ${reason}`);
    return note(item, "content.failed", `"${item.title}": ${reason}`, { url: post.url });
  }
  report.linkedin++;
  await note(item, "content.published", `LinkedIn post published: "${item.title}"`, {
    url: post.url,
  });
}

/**
 * Publishes one approved piece and adds the outcome to the report. publishDue is the way in: it holds the lease and
 * checks the kill switch. This is exported because it is the last gate before the site and LinkedIn, and the refusal
 * of demo content must hold whoever calls it.
 */
export async function publishItem(item: ContentItem, report: PublishReport, o: Options = {}) {
  if (item.author === DEMO_AUTHOR) {
    report.errors.push(`${item.title}: demo content is never published`);
    return;
  }
  return item.channel === "blog" ? publishArticle(item, report, o) : publishPost(item, report, o);
}

/** Publishes what is due. A failure is reported and logged, and the other pieces still go out. */
export async function publishDue(settings: Settings, o: Options = {}): Promise<PublishReport> {
  const report: PublishReport = { blog: 0, linkedin: 0, waiting: 0, errors: [] };
  const stopped = "The kill switch is on";
  if (settings.killSwitch) return { ...report, skipped: stopped };
  const lease = await acquireLease("publish", LEASE_SECONDS);
  if (!lease) return { ...report, skipped: "Another run is publishing" };
  try {
    // First, so that what goes out below is not refreshed twice.
    await refreshAgain(report, o).catch((err) => {
      report.errors.push(`The latest articles were not refreshed again: ${message(err)}`);
    });
    let posts = 0;
    for (const item of await dueBy(o.now ?? new Date())) {
      try {
        if (item.channel === "linkedin") {
          if (!hasLinkedIn()) {
            report.waiting++;
            continue;
          }
          if (posts >= MAX_LINKEDIN_PER_RUN) continue;
        }
        // Read again for each piece: the switch may be thrown while a run is under way.
        if (await isKilled()) return { ...report, skipped: stopped };
        const claims =
          item.author === DEMO_AUTHOR ? [] : await claimsOf(item, (await getSettings()).facts);
        if (claims.length) {
          const reason = `The fact sheet no longer carries what it says: ${claims.join("; ")}`;
          await hold(item, reason, report);
          continue;
        }
        if (item.channel === "linkedin") posts++;
        await publishItem(item, report, o);
      } catch (err) {
        report.errors.push(`${item.title}: ${message(err)}`);
        await note(item, "content.failed", `Publishing "${item.title}" failed: ${message(err)}`)
          // The database may be what failed; the report still carries the error.
          .catch(() => {});
      }
    }
    return report;
  } finally {
    await releaseLease("publish", lease);
  }
}
