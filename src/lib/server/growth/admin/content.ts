import "server-only";
import { z } from "zod";
import { getArticle } from "@/data/articles";
import { id, optionalText, text } from "@/lib/admin/fields";
import { exactTime, plural } from "@/lib/admin/format";
import { statusOf } from "@/lib/admin/status";
import type { View } from "@/lib/admin/view";
import { splitWarnings, textToBlocks, type FigureCheck } from "@/lib/growth/article-text";
import { blocksText, lintBlog, lintLinkedIn, wordCount } from "@/lib/growth/quality";
import type { FactSheet, Settings } from "@/lib/growth/settings";
import type { ArticleBlock, ContentItem, ContentStatus } from "@/lib/growth/types";
import { one, q } from "../db";
import { stoppedBy } from "../orchestrator/runner";
import { citedBy, citedFigures, claimsIn, statedBy } from "../publish/claims";
import { hasLinkedIn } from "../publish/linkedin";
import { DEMO_AUTHOR, getContent, listContent, setMetrics, slugTaken } from "../store/content";
import { logEvent } from "../store/runs";
import { getSettings } from "../store/settings";
import { explain, Refusal, refuseWhileStopped } from "./perform";
import { logFailure } from "../redact";

/* The content section of the panel: the lists, one piece with its checks, and what a person may do with it. Every
   change is conditional on the row being as the person saw it, because another tab or the publisher may have moved it. */

const DEMO_REFUSAL =
  "This is demo content. It is never published to the website or to LinkedIn, so it cannot be approved or marked as posted.";
const CHANGED = "This was changed elsewhere a moment ago. Reload the page and look again.";
/** The states in which the words can still be changed. An idea has none yet. */
export const EDITABLE: ContentStatus[] = ["draft", "pending_approval", "approved"];

// ---------------------------------------------------------------------------------------------------------------------
// Lists

export const CONTENT_VIEWS = [
  "approve",
  "drafts",
  "ideas",
  "approved",
  "published",
  "rejected",
  "archived",
] as const;
export type ContentView = (typeof CONTENT_VIEWS)[number];

export const CONTENT_FILTERS = {
  view: ["drafts", "ideas", "approved", "published", "rejected", "archived"],
  channel: ["blog", "linkedin"],
} as const;
export const CONTENT_SORTS = ["title", "written", "when"] as const;

const STATUS_OF_VIEW: Record<ContentView, ContentStatus> = {
  approve: "pending_approval",
  drafts: "draft",
  ideas: "idea",
  approved: "approved",
  published: "published",
  rejected: "rejected",
  archived: "archived",
};

/** The date a view is about: when it goes out, went out or was refused. */
const WHEN: Record<ContentView, string> = {
  approve: "created_at",
  drafts: "created_at",
  ideas: "coalesce(scheduled_at, created_at)",
  approved: "scheduled_at",
  published: "published_at",
  rejected: "updated_at",
  archived: "updated_at",
};

const DEFAULT_ORDER: Record<ContentView, string> = {
  approve: "created_at desc",
  drafts: "created_at desc",
  // The order the marketing agent reads them in.
  ideas: "coalesce(published_at, scheduled_at, created_at) desc",
  approved: "scheduled_at asc nulls first",
  published: "published_at desc",
  rejected: "updated_at desc",
  archived: "updated_at desc",
};

/** An idea has a title and an angle and no text yet, also after it was archived. */
export const isIdea = (item: Pick<ContentItem, "body">) => item.body.length === 0;

export interface ContentRow extends ContentItem {
  /** Approved, and its time has come: it goes out at the next run. */
  due: boolean;
  /** What would stop it as it stands, by the rules in force now: what its own page says too. */
  problems: string[];
}

export async function findContent(view: View<"view" | "channel">, now = new Date()) {
  const current = (view.filters.view ?? "approve") as ContentView;
  const channel = view.filters.channel ?? null;
  const columns: Record<string, string> = {
    title: "lower(title)",
    written: "created_at",
    when: WHEN[current],
  };
  const order = view.sort
    ? `${columns[view.sort]} ${view.desc ? "desc" : "asc"} nulls last`
    : DEFAULT_ORDER[current];
  const [rows, byStatus] = await Promise.all([
    q<ContentItem>(
      `select * from growth.content where status = $1 and ($2::text is null or channel = $2)
       order by ${order}, id desc limit $3 offset $4`,
      [STATUS_OF_VIEW[current], channel, view.perPage, view.offset],
    ),
    q<{ status: ContentStatus; n: number }>(
      `select status, count(*)::int as n from growth.content
       where ($1::text is null or channel = $1) group by status`,
      [channel],
    ),
  ]);
  const counts = Object.fromEntries(
    CONTENT_VIEWS.map((v) => [v, byStatus.find((r) => r.status === STATUS_OF_VIEW[v])?.n ?? 0]),
  ) as Record<ContentView, number>;
  // The fact sheet may have changed since the checks ran, so the verdict that is stored does not say enough.
  const open = EDITABLE.includes(STATUS_OF_VIEW[current]);
  const settings = open && rows.length ? await getSettings() : null;
  const problems = await Promise.all(rows.map((r) => (settings ? problemsOf(r, settings) : [])));
  return {
    view: current,
    rows: rows.map((r, i): ContentRow => ({ ...r, due: isDue(r, now), problems: problems[i] })),
    total: counts[current],
    counts,
    linkedInReady: hasLinkedIn(),
  };
}

const isDue = (item: ContentItem, now: Date) => !item.scheduled_at || item.scheduled_at <= now;

// ---------------------------------------------------------------------------------------------------------------------
// The checks: the ones agents/marketing.ts applies when the agent saves, applied again to a person's words.

const MARKUP = /\*\*|__|`|\]\(|<\/?[a-z][^>]*>|^\s*(?:#{1,6}\s|[-*•]\s)/im;

interface Verdict {
  blocks: string[];
  warnings: string[];
}

interface ArticleDraft {
  title: string;
  slug: string;
  summary: string;
  tag: string;
  body: ArticleBlock[];
}

/** Everything that stops an article, apart from a slug that is taken (which has its own place in the form). */
function reviewArticle(item: ContentItem, draft: ArticleDraft, facts: FactSheet): Verdict {
  const lint = lintBlog({ ...draft, sources: item.sources }, facts);
  const body = blocksText(draft.body);
  const blocks = [...lint.blocks];
  if (
    draft.body.some((b) =>
      typeof b === "object" && "list" in b
        ? !b.list.length || b.list.some((i) => !i.trim())
        : !blocksText([b]).trim(),
    )
  ) {
    blocks.push("A block is empty");
  }
  if (draft.body.some((b) => MARKUP.test(blocksText([b])))) {
    blocks.push("Markdown or HTML in the text; the website prints it as it stands");
  }
  if (/https?:\/\//i.test(body)) {
    blocks.push(
      "A web address in the text; it would not be a link. Name the publication and leave the address to the sources",
    );
  }
  if (!draft.tag.trim() || draft.tag.length > 40) {
    blocks.push("The tag must be a label of one to 40 characters");
  }
  const all = [draft.title, draft.summary, body].join("\n");
  blocks.push(...claimsIn(all, facts, citedFigures(item)));
  return { blocks: [...new Set(blocks)], warnings: lint.warnings };
}

async function reviewPost(item: ContentItem, post: string, facts: FactSheet): Promise<Verdict> {
  const lint = lintLinkedIn(post, facts);
  return {
    blocks: [...new Set([...lint.blocks, ...claimsIn(post, facts, await citedBy(item))])],
    warnings: lint.warnings,
  };
}

const takenSlug = async (slug: string, exceptId: number) =>
  getArticle(slug) || (await slugTaken(slug, exceptId))
    ? `The slug "${slug}" is taken. Choose another`
    : null;

export const postText = (item: Pick<ContentItem, "body">) =>
  item.body.filter((b) => typeof b === "string").join("\n\n");

/** What would stop a piece as it stands. The fact sheet may have changed since it was written. */
async function problemsOf(item: ContentItem, settings: Settings): Promise<string[]> {
  if (item.channel === "linkedin")
    return (await reviewPost(item, postText(item), settings.facts)).blocks;
  const slug = item.slug ?? "";
  const { blocks } = reviewArticle(
    item,
    {
      title: item.title,
      slug,
      summary: item.summary ?? "",
      tag: item.tag ?? "",
      body: item.body,
    },
    settings.facts,
  );
  const taken = slug ? await takenSlug(slug, item.id) : null;
  return taken ? [...blocks, taken] : blocks;
}

// ---------------------------------------------------------------------------------------------------------------------
// One piece

export async function contentDetail(contentId: number, now = new Date()) {
  const item = await getContent(contentId);
  if (!item) return null;
  const settings = await getSettings();
  const editable = EDITABLE.includes(item.status);
  const [problems, stopped] = await Promise.all([
    editable ? problemsOf(item, settings) : [],
    stoppedBy(settings),
  ]);
  const demo = item.author === DEMO_AUTHOR;
  const { figures, other } = splitWarnings(item.guard?.warnings ?? []);
  const words = [item.title, item.summary ?? "", blocksText(item.body)].join("\n");
  return {
    item,
    demo,
    /** For a published piece: what it says that the fact sheet does not carry now, unless a person accepted it. */
    stated: item.status === "published" && !demo ? await statedBy(item, settings.facts) : null,
    linkedInReady: hasLinkedIn(),
    due: isDue(item, now),
    problems,
    /** Why it cannot be approved now, or null. */
    cannotApprove: demo
      ? DEMO_REFUSAL
      : stopped
        ? `${stopped}.`
        : problems.length
          ? "Fix what the rules stop before approving."
          : null,
    figures: figures.map((f: FigureCheck) => ({
      ...f,
      title: item.sources.find((s) => s.url === f.url)?.title ?? null,
      inText: words.includes(f.figure),
    })),
    notes: other,
    edited:
      item.original_body !== null &&
      JSON.stringify(item.body) !== JSON.stringify(item.original_body),
    timezone: settings.timezone,
    pillar: settings.marketing.pillars.find((p) => p.key === item.pillar)?.name ?? item.pillar,
    /** The name shown over a post. */
    company: settings.sender.company,
  };
}

export type ContentDetail = NonNullable<Awaited<ReturnType<typeof contentDetail>>>;

// ---------------------------------------------------------------------------------------------------------------------
// Changes

async function current(contentId: number, allowed: ContentStatus[], version?: string) {
  const item = await getContent(contentId);
  if (!item) throw new Refusal("This piece does not exist any more.");
  if (!allowed.includes(item.status)) {
    const now = statusOf("content", item.status).label.toLowerCase();
    throw new Refusal(`This cannot be done any more: it is now "${now}". Reload the page.`);
  }
  if (version !== undefined && item.updated_at.toISOString() !== version) {
    throw new Refusal(CHANGED);
  }
  return item;
}

/** Writes to the row only if it is still the one that was read. `set` numbers its parameters from $4. */
async function change(item: ContentItem, set: string, params: unknown[] = []) {
  const row = await one(
    `update growth.content set ${set}, updated_at = now()
     where id = $1 and status = $2 and date_trunc('milliseconds', updated_at) = $3 returning id`,
    [item.id, item.status, item.updated_at, ...params],
  );
  if (!row) throw new Refusal(CHANGED);
}

const log = (item: ContentItem, type: string, summary: string) =>
  logEvent(type, summary, { refType: "content", refId: item.id });

/** The moment a wall clock in `tz` shows "YYYY-MM-DDTHH:mm", or null when there is no such time. */
export function zonedTime(local: string, tz: string): Date | null {
  const wall = Date.parse(`${local}:00Z`);
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 16) !== local) return null;
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const shown = (at: number) => {
    const p = Object.fromEntries(clock.formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  let at = wall;
  // Twice, because the first guess may fall on the other side of a clock change.
  for (let i = 0; i < 2; i++) at += wall - shown(at);
  return new Date(at);
}

const MINUTE = 60_000;

function publicationTime(local: string, tz: string, now: Date): Date {
  if (!local) return now;
  const at = zonedTime(local, tz);
  if (!at) throw new Refusal("That is not a date and time.");
  if (at.getTime() < now.getTime() - 5 * MINUTE) {
    throw new Refusal("That time has passed. Leave the field empty to publish now.");
  }
  if (at.getTime() > now.getTime() + 366 * 24 * 60 * MINUTE) {
    throw new Refusal("That is more than a year away.");
  }
  return at;
}

async function approve({ id: contentId, version, at }: z.output<typeof approveInput>) {
  const item = await current(contentId, EDITABLE, version);
  if (item.status === "approved") throw new Refusal("This has been approved already.");
  return schedule(item, at);
}

/** Another time for an article that is approved and not out yet. It is checked again as for the approval. */
async function changeTime({ id: contentId, version, at }: z.output<typeof approveInput>) {
  const item = await current(contentId, ["approved"], version);
  if (item.channel !== "blog") throw new Refusal("Only an article has a time to choose.");
  return schedule(item, at);
}

async function schedule(item: ContentItem, at: string) {
  const again = item.status === "approved";
  if (item.author === DEMO_AUTHOR) throw new Refusal(DEMO_REFUSAL);
  await refuseWhileStopped();
  const settings = await getSettings();
  const problems = await problemsOf(item, settings);
  if (problems.length) throw new Refusal(`The rules stop this: ${problems.join(". ")}.`);

  const now = new Date();
  const when = publicationTime(at, settings.timezone, now);
  await change(item, "status = 'approved', scheduled_at = $4, reject_reason = null", [when]);
  if (again) await log(item, "content.rescheduled", `Time changed: "${item.title}"`);
  else await log(item, "content.approved", `Approved: "${item.title}"`);
  const done = again ? "Time saved" : "Approved";
  if (when > now && (item.channel === "blog" || hasLinkedIn()))
    return `${done}. It is published ${exactTime(when, settings.timezone)}.`;
  if (item.channel === "blog") {
    return `${done}. It goes on the website at the next run, within five minutes.`;
  }
  return hasLinkedIn()
    ? "Approved. It is posted to LinkedIn at the next run, within five minutes."
    : "Approved. Copy the text, post it on LinkedIn, then mark it as posted.";
}

async function reject({ id: contentId, version, reason }: z.output<typeof rejectInput>) {
  const item = await current(contentId, EDITABLE, version);
  await change(item, "status = 'rejected', scheduled_at = null, reject_reason = $4", [reason]);
  await log(item, "content.rejected", `Rejected: "${item.title}"`);
  return "Rejected. The coach reads your reason.";
}

async function archive({ id: contentId, version }: z.output<typeof versionInput>) {
  const item = await current(contentId, EDITABLE, version);
  await change(item, "status = 'archived', scheduled_at = null");
  await log(item, "content.archived", `Archived: "${item.title}"`);
  return "Archived";
}

/** Takes an article off the website and back to approval. The caller refreshes the site's pages. */
export async function unpublishArticle({ id: contentId, version }: z.output<typeof versionInput>) {
  const item = await current(contentId, ["published"], version);
  if (item.channel !== "blog") {
    throw new Refusal("A LinkedIn post can only be removed on LinkedIn itself.");
  }
  await change(
    item,
    "status = 'pending_approval', published_at = null, scheduled_at = null, reject_reason = $4",
    ["Taken off the website. Approve it again to publish it again."],
  );
  await log(item, "content.unpublished", `Taken off the website: "${item.title}"`);
  return { slug: item.slug, message: "Taken off the website. It waits for approval again." };
}

async function markPosted({ id: contentId, url }: z.output<typeof postedInput>) {
  // "Pending with a reason" is a post the publisher could not finish; it may be on LinkedIn all the same.
  const item = await current(contentId, ["approved", "pending_approval"]);
  if (item.channel !== "linkedin") throw new Refusal("Only a LinkedIn post is marked as posted.");
  if (item.status === "pending_approval" && !item.reject_reason) {
    throw new Refusal("Approve the post first.");
  }
  if (item.author === DEMO_AUTHOR) throw new Refusal(DEMO_REFUSAL);
  if (item.status === "approved" && hasLinkedIn()) {
    throw new Refusal("The system posts this one itself at the next run.");
  }
  await change(
    item,
    "status = 'published', published_at = now(), external_url = $4, reject_reason = null",
    [url || null],
  );
  await log(item, "content.published", `LinkedIn post marked as posted: "${item.title}"`);
  return "Marked as posted";
}

/** Brings back what was rejected or archived: a piece waits for approval again, an idea joins the open ideas. */
async function restore({ id: contentId, version }: z.output<typeof versionInput>) {
  const item = await current(contentId, ["rejected", "archived"], version);
  const idea = isIdea(item);
  // The reason goes with the rejection: on a waiting piece it would read as why the publisher gave it back.
  await change(item, "status = $4, scheduled_at = null, reject_reason = null", [
    idea ? "idea" : "pending_approval",
  ]);
  await log(item, "content.restored", `Brought back: "${item.title}"`);
  return idea ? "It is among the ideas again" : "It waits for approval again";
}

/** What can be entered about a published piece, under the names the coach reads and the demo data uses. */
export const METRICS: Record<
  ContentItem["channel"],
  { name: MetricName; label: string; one: string; many: string }[]
> = {
  blog: [{ name: "views", label: "Views", one: "view", many: "views" }],
  linkedin: [
    { name: "impressions", label: "Impressions", one: "impression", many: "impressions" },
    { name: "reactions", label: "Reactions", one: "reaction", many: "reactions" },
    { name: "comments", label: "Comments", one: "comment", many: "comments" },
    { name: "clicks", label: "Clicks", one: "click", many: "clicks" },
  ],
};
type MetricName = "views" | "impressions" | "reactions" | "comments" | "clicks";

/** "300 impressions, 1 comment", in the order of the form. A name nobody here knows is shown as it is. */
export function resultWords(metrics: Record<string, number>): string {
  const known = [...METRICS.blog, ...METRICS.linkedin];
  const names = new Set<string>(known.map((m) => m.name));
  return [
    ...known.filter((m) => m.name in metrics).map((m) => plural(metrics[m.name], m.one, m.many)),
    ...Object.entries(metrics)
      .filter(([name]) => !names.has(name))
      .map(([name, value]) => plural(value, name, name)),
  ].join(", ");
}

/** Nothing reads the figures from LinkedIn or from the website's statistics, so a person enters them for the coach. */
async function saveResults({ id: contentId, ...entered }: z.output<typeof resultsInput>) {
  const item = await current(contentId, ["published"]);
  const metrics = { ...item.metrics };
  for (const { name } of METRICS[item.channel]) {
    // An empty field means that the figure is not known, which is not the same as zero.
    if (entered[name] === "") delete metrics[name];
    else metrics[name] = Number(entered[name]);
  }
  if (!Object.keys(metrics).length && !Object.keys(item.metrics).length)
    throw new Refusal("Enter at least one number.");
  await setMetrics(item.id, metrics);
  await log(item, "content.results", `Results entered: "${item.title}"`);
  return "Saved. The coach reads them at its next review.";
}

async function promoteIdea({ id: contentId }: z.output<typeof ideaInput>) {
  const item = await current(contentId, ["idea"]);
  const [top] = await listContent({ statuses: ["idea"], limit: 1 });
  if (top?.id === item.id) return "It is at the top already";
  // The lists order ideas by scheduled_at before created_at, so the date it was written stays true.
  await change(
    item,
    `scheduled_at = greatest(now(), (select max(coalesce(scheduled_at, created_at)) + interval '1 second'
       from growth.content where status = 'idea'))`,
  );
  return "Moved to the top. The writer takes the first idea for its channel next, unless it has a reason not to.";
}

async function discardIdea({ id: contentId }: z.output<typeof ideaInput>) {
  const item = await current(contentId, ["idea"]);
  await change(item, "status = 'archived'");
  await log(item, "content.archived", `Idea discarded: "${item.title}"`);
  return "Idea discarded";
}

// ---------------------------------------------------------------------------------------------------------------------
// Editing

async function editable(contentId: number, channel: ContentItem["channel"], version: string) {
  const item = await current(contentId, EDITABLE);
  if (item.channel !== channel) throw new Refusal("This piece does not exist any more.");
  if (item.updated_at.toISOString() !== version) {
    throw new Refusal(
      "This was changed since you opened it. Reload to see that version; saving again replaces it.",
    );
  }
  return item;
}

/** The new verdict, keeping the figures a person still has to compare. */
const savedGuard = (item: ContentItem, warnings: string[]) =>
  JSON.stringify({
    ...item.guard,
    ok: true,
    blocks: [],
    warnings: [
      ...warnings,
      ...(item.guard?.warnings ?? []).filter((w) => splitWarnings([w]).figures.length),
    ],
  });

const savedWords = (item: ContentItem) =>
  item.status === "approved" ? "Saved. This is what will be published." : "Saved";

const articleFields = z.object({
  id,
  version: text(40, "the version"),
  title: text(200, "a title"),
  slug: text(200, "a slug"),
  summary: text(400, "a summary"),
  tag: text(40, "a tag"),
  body: z.string().max(60_000, "Keep it under 60,000 characters"),
});

async function saveArticle(input: z.output<typeof articleFields>) {
  const item = await editable(input.id, "blog", input.version);
  const settings = await getSettings();
  const body = textToBlocks(input.body);
  const { blocks, warnings } = reviewArticle(item, { ...input, body }, settings.facts);
  const taken = await takenSlug(input.slug, item.id);
  if (taken) blocks.push(taken);
  if (blocks.length) throw new Refusal(`${blocks.join(". ")}.`);
  const minutes = Math.max(1, Math.round(wordCount(blocksText(body)) / 220));
  await change(
    item,
    "title = $4, slug = $5, summary = $6, tag = $7, body = $8::jsonb, minutes = $9, guard = $10::jsonb",
    [
      input.title,
      input.slug,
      input.summary,
      input.tag,
      JSON.stringify(body),
      minutes,
      savedGuard(item, warnings),
    ],
  );
  return savedWords(item);
}

const postFields = z.object({
  id,
  version: text(40, "the version"),
  text: text(10_000, "the post"),
});

async function savePost(input: z.output<typeof postFields>) {
  const item = await editable(input.id, "linkedin", input.version);
  const settings = await getSettings();
  const { blocks, warnings } = await reviewPost(item, input.text, settings.facts);
  if (blocks.length) throw new Refusal(`${blocks.join(". ")}.`);
  await change(item, "body = $4::jsonb, guard = $5::jsonb", [
    JSON.stringify([input.text]),
    savedGuard(item, warnings),
  ]);
  return savedWords(item);
}

/* The rules are part of the input's check, so that each complaint reaches the form whole and in its own place:
   the slug under its field, everything else in the list of problems next to the form. */
type Complain = (path: "slug" | "checks", message: string) => void;

async function checking(complain: Complain, work: () => Promise<void>) {
  try {
    await work();
  } catch (err) {
    logFailure("[admin] the content checks failed", err);
    complain("checks", explain(err));
  }
}

const complainTo =
  (ctx: z.core.$RefinementCtx): Complain =>
  (path, message) =>
    ctx.addIssue({ code: "custom", path: [path], message });

const articleInput = articleFields.superRefine(async (input, ctx) => {
  const complain = complainTo(ctx);
  await checking(complain, async () => {
    const item = await getContent(input.id);
    // A row that is gone or moved on is refused by the save itself.
    if (item?.channel !== "blog" || !EDITABLE.includes(item.status)) return;
    const settings = await getSettings();
    const { blocks } = reviewArticle(
      item,
      { ...input, body: textToBlocks(input.body) },
      settings.facts,
    );
    if (blocks.length) complain("checks", blocks.join("\n"));
    const taken = await takenSlug(input.slug, item.id);
    if (taken) complain("slug", `${taken}.`);
  });
});

const postInput = postFields.superRefine(async (input, ctx) => {
  const complain = complainTo(ctx);
  await checking(complain, async () => {
    const item = await getContent(input.id);
    if (item?.channel !== "linkedin" || !EDITABLE.includes(item.status)) return;
    const settings = await getSettings();
    const { blocks } = await reviewPost(item, input.text, settings.facts);
    if (blocks.length) complain("checks", blocks.join("\n"));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// What the panel's actions are made of: the input each takes and the work it does.

const versionInput = z.object({ id, version: text(40, "the version") });
const approveInput = versionInput.extend({
  /** "YYYY-MM-DDTHH:mm" in the settings time zone, as a datetime-local field sends it; empty means now. */
  at: optionalText(16),
});
const rejectInput = versionInput.extend({ reason: text(1000, "a reason") });
const postedInput = z.object({
  id,
  url: optionalText(500).refine(
    (v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v),
    "Paste the whole link, starting with https://",
  ),
});
const ideaInput = z.object({ id });
const metric = optionalText(20).refine(
  (v) => v === "" || /^\d{1,9}$/.test(v),
  "Enter a whole number, zero or more, without separators",
);
const resultsInput = z.object({
  id,
  views: metric,
  impressions: metric,
  reactions: metric,
  comments: metric,
  clicks: metric,
});

export const approveSpec = { input: approveInput, run: approve };
export const changeTimeSpec = { input: approveInput, run: changeTime };
export const rejectSpec = { input: rejectInput, run: reject };
export const archiveSpec = { input: versionInput, run: archive };
export const restoreSpec = { input: versionInput, run: restore };
export const saveResultsSpec = { input: resultsInput, run: saveResults };
export const unpublishInput = versionInput;
export const markPostedSpec = { input: postedInput, run: markPosted };
export const saveArticleSpec = { input: articleInput, run: saveArticle };
export const savePostSpec = { input: postInput, run: savePost };
export const promoteIdeaSpec = { input: ideaInput, run: promoteIdea };
export const discardIdeaSpec = { input: ideaInput, run: discardIdea };
