import "server-only";
import { z } from "zod";
import { ARTICLES, getArticle } from "@/data/articles";
import { fold, holds, phrasesIn } from "@/lib/growth/fold";
import { blocksText, claimProblems, lintBlog, lintLinkedIn, wordCount } from "@/lib/growth/quality";
import type { FactSheet, Settings } from "@/lib/growth/settings";
import type { ContentItem, ContentSource, GuardVerdict } from "@/lib/growth/types";
import { defineTool, ToolError, type RunCtx, type ToolDef } from "../llm/tools";
import {
  contentSince,
  createContent,
  getContent,
  listContent,
  publishedPost,
  publishedPosts,
  setContentStatus,
  slugTaken,
} from "../store/content";
import { logEvent } from "../store/runs";
import { isKilled } from "../store/settings";
import { reviewArticle } from "./review";
import {
  CLOSING,
  enabledSegments,
  factsBlock,
  json,
  learnedBlock,
  segmentBlock,
  today,
  UNTRUSTED,
  type RunPlan,
  STOPPED_MEANWHILE,
} from "./shared";

type Channel = "blog" | "linkedin";

// ---------------------------------------------------------------------------------------------------------------------
// The calendar. A quota belongs to a calendar week (Monday to Sunday in settings.timezone) rather than to the last
// seven days, so that a job that runs a few minutes earlier than last week does not find last week's work and skip.

const DAY = 86_400_000;
/** Local hour a finished article is scheduled for when no person has to approve it. */
const PUBLISH_HOUR = 10;
/** Local hour proposed for a post: two hours after it is written, so that a person has time to read it. */
const POST_HOUR = 12;

const localParts = (tz: string, at: Date) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(at)
      .map((x) => [x.type, Number(x.value)]),
  );
  return {
    /** Midnight UTC of the local calendar date: a handle for counting days. */
    day: Date.UTC(p.year, p.month - 1, p.day),
    /** The local wall clock read as if it were UTC. */
    clock: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second),
  };
};

/** The moment it is `hour` o'clock in `tz` on a calendar date (midnight UTC of that date). */
function atLocalHour(tz: string, day: number, hour: number): Date {
  const wall = day + hour * 3_600_000;
  let at = wall;
  // Twice, because the first guess may fall on the other side of a clock change.
  for (let i = 0; i < 2; i++) at += wall - localParts(tz, new Date(at)).clock;
  return new Date(at);
}

function weekStart(tz: string, now = new Date()): Date {
  const { day } = localParts(tz, now);
  const sinceMonday = (new Date(day).getUTCDay() + 6) % 7;
  return atLocalHour(tz, day - sinceMonday * DAY, 0);
}

/**
 * When a post is meant to appear: at noon today when that is still an hour away, or on the next weekday, and never on
 * a day that has a post already. More than five posts a week need the weekend too. It is a proposal: the person who approves the post decides.
 */
async function nextPostSlot(settings: Settings, now = new Date()): Promise<Date> {
  const tz = settings.timezone;
  const free = settings.marketing.linkedinPerWeek > 5 ? [] : [0, 6];
  const planned = await listContent({
    channel: "linkedin",
    statuses: ["pending_approval", "approved"],
  });
  const taken = new Set(
    planned.flatMap((c) => (c.scheduled_at ? [localParts(tz, c.scheduled_at).day] : [])),
  );
  const today = localParts(tz, now).day;
  const early = atLocalHour(tz, today, POST_HOUR).getTime() - now.getTime() >= 3_600_000;
  let day = early ? today : today + DAY;
  while (taken.has(day) || free.includes(new Date(day).getUTCDay())) day += DAY;
  return atLocalHour(tz, day, POST_HOUR);
}

/**
 * The next weekday morning without an article already scheduled. Never today: the team sees the article in the
 * morning report and has time to pull it.
 */
async function nextArticleSlot(tz: string, now = new Date()): Promise<Date> {
  const approved = await listContent({ channel: "blog", statuses: ["approved"] });
  const taken = new Set(
    approved.flatMap((c) => (c.scheduled_at ? [localParts(tz, c.scheduled_at).day] : [])),
  );
  let day = localParts(tz, now).day;
  do day += DAY;
  while (taken.has(day) || [0, 6].includes(new Date(day).getUTCDay()));
  return atLocalHour(tz, day, PUBLISH_HOUR);
}

const quotaOf = (settings: Settings, channel: Channel) =>
  channel === "blog" ? settings.marketing.blogPerWeek : settings.marketing.linkedinPerWeek;

/** How many pieces of a channel this calendar week still needs. */
async function missingThisWeek(
  settings: Settings,
  channel: Channel,
  now = new Date(),
): Promise<number> {
  const written = await contentSince(channel, weekStart(settings.timezone, now));
  return Math.max(0, quotaOf(settings, channel) - written);
}

/** The open ideas in the order the team sees and arranges them in: the one at the top comes first. */
const openIdeas = (channel: Channel) => listContent({ channel, statuses: ["idea"] });

// ---------------------------------------------------------------------------------------------------------------------
// Figures. The rule is that no figure appears without a cited source. quality.ts cannot tell a cited figure from an
// invented one, so the writer declares, per source, each figure it relies on together with the sentence it was read in.
// A number written in digits must then be one of those, or part of a statement on Linwerk's fact sheet. A sentence
// about Linwerk itself gets no benefit from a source: there, only the fact sheet counts.

interface Figure {
  raw: string;
  index: number;
  /** Value and unit in one form, so that "40,000" and "40k", or "42%" and "42 per cent", are the same figure. */
  key: string;
}

const UNIT = String.raw`\s?%|\s?per\s?cent\b|\s?percentage\s+points?\b|x\b|×|k\b|m\b|bn\b|\s?thousand\b|\s?million\b|\s?billion\b`;
const NUMBER = new RegExp(String.raw`(?<!\d|\d[.,])\d+(?:[.,]\d+)*(${UNIT})?`, "gi");
const RANGE_TAIL = new RegExp(String.raw`^\s?(?:-|–|to)\s?\d+(?:[.,]\d+)*(${UNIT})`, "i");
const SCALE: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  million: 1e6,
  bn: 1e9,
  billion: 1e9,
};

function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const before = text.slice(Math.max(0, m.index - 4), m.index);
    // Part of a name (B2B, Q3, K8s) or of a versioned one (HTTP/2, UTC+4): not a figure.
    if (/\p{L}$/u.test(before) && !/(?:USD|EUR|GBP)$/.test(before)) continue;
    if (!m[1] && /\p{L}[-/+.]$/u.test(before)) continue;
    // In "30-40%" the unit belongs to both ends.
    const written = m[1] ?? text.slice(m.index + m[0].length).match(RANGE_TAIL)?.[1] ?? "";
    const unit = written.trim().toLowerCase().replace(/\s+/g, " ");
    const digits = m[0].slice(0, m[0].length - (m[1]?.length ?? 0));
    // A bare year is a date.
    if (!unit && /^(?:199\d|20[0-3]\d)$/.test(digits)) continue;
    const value =
      Number(digits.replace(/,(?=\d{3}(?!\d))/g, "").replace(",", ".")) * (SCALE[unit] ?? 1);
    const kind = /^(?:%|per ?cent)$/.test(unit)
      ? "%"
      : /^percentage/.test(unit)
        ? "pp"
        : /^[x×]$/.test(unit)
          ? "x"
          : "";
    out.push({ raw: m[0], index: m.index, key: `${Number.isNaN(value) ? digits : value}${kind}` });
  }
  return out;
}

const plain = (s: string) =>
  ` ${fold(s)
    .toLowerCase()
    .replace(/[\s-]+/g, " ")} `;

/** Whether a figure stands in the same words as on the fact sheet ("90-day" is approved there, "90 engineers" is not). */
function onFactSheet(text: string, f: Figure, facts: FactSheet): boolean {
  const phrase = fold(text.slice(f.index, f.index + 200)).match(/^\S+?[\s-]+\p{L}+/u)?.[0];
  if (!phrase) return false;
  return plain([...facts.approvedClaims, ...facts.offers.map((o) => o.pitch)].join(" ")).includes(
    plain(phrase).trimEnd(),
  );
}

const ABOUT_US = /\b(?:[Ll]inwerk|LINWERK|[Ww]e|[Oo]urs?|us)\b/;
const NUMBER_WORD_PERCENT =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)\s+per\s?cent\b/gi;
/**
 * Phrases that introduce a client story. None is confirmed, so each one would be invented. Each speaks of us: "our last
 * project", and not "the last project" of the reader.
 */
const CLIENT_STORY =
  /\b(?:one of our (?:clients|customers|projects)|(?:clients?|customers?) of ours|(?:a|another|our) (?:recent|former|past) (?:client|customer|project)|(?:we|linwerk) (?:recently|just|once|previously) (?:helped|worked|built|delivered|completed|migrated|shipped)|(?:we|linwerk) (?:helped|worked with) (?:a|an|one|another)|our (?:last|latest|previous) (?:client|customer|project)|our (?:clients|customers) (?:usually|often|typically|always|see|saw|tell|told|say|said|report|reported)|a (?:client|customer) in [\w-]+(?: [\w-]+)? (?:asked|told|came to|hired) us|last (?:year|month|quarter|spring|summer|autumn|winter),? (?:we|linwerk) (?:built|rebuilt|moved|migrated|replaced|helped|delivered|shipped))\b/gi;

/** Everything in a text that is stated without support. `cited` holds the figures that come with a source. */
function supportProblems(text: string, facts: FactSheet, cited: ReadonlySet<string>): string[] {
  const prose = text.replace(/https?:\/\/\S+/gi, " ");
  const problems = new Set<string>();
  const figures = figuresIn(prose);

  for (const f of figures) {
    if (cited.has(f.key) || onFactSheet(prose, f, facts)) continue;
    problems.add(
      `The figure "${f.raw}" has no cited source. List it under the source it comes from, or remove it; a number that is only advice or a count is written in words`,
    );
  }
  for (const words of [...phrasesIn(prose, NUMBER_WORD_PERCENT), ...phrasesIn(prose, FRACTION)]) {
    problems.add(
      `"${words}" is a statistic in words. Write it in digits and list it under its source, or remove it`,
    );
  }

  // claimProblems accepts a figure that occurs in the context it is given: that is the cited ones, as written here.
  const known = figures.filter((f) => cited.has(f.key)).map((f) => f.raw);
  // A date such as "since 2018" is a claim only in a sentence about Linwerk, which is checked below.
  for (const p of claimProblems(prose, facts, known.join(" ; "))) {
    if (!p.includes("a founding date")) problems.add(p);
  }

  for (const sentence of prose.split(/(?<=[.!?])\s+|\n+/)) {
    if (!holds(sentence, ABOUT_US)) continue;
    for (const p of claimProblems(sentence, facts)) problems.add(p);
    for (const f of figuresIn(sentence)) {
      if (onFactSheet(sentence, f, facts)) continue;
      problems.add(
        `"${f.raw}" stands in a sentence about Linwerk ("${sentence.trim().slice(0, 90)}"), where it reads as Linwerk's own figure. Give a market figure a sentence of its own that names the source`,
      );
    }
  }
  for (const words of phrasesIn(prose, CLIENT_STORY)) {
    problems.add(
      `"${words}" introduces a client story, and none is confirmed. Describe the situation in general terms`,
    );
  }
  return [...problems];
}

const FRACTION =
  /\b(?:half|(?:a|one)[ -](?:third|quarter|fifth)|two[ -]thirds|three[ -]quarters)\s+of\s+(?:all\s+|the\s+)?(?:\w+\s+)?(?:projects|teams|companies|firms|startups|start-ups|buyers|engineers|developers|hires|roles|migrations|vendors|clients|customers|organi[sz]ations)\b|\b(?:one|two|three|four|five|six|seven|eight|nine)\s+(?:out\s+of|in)\s+(?:every\s+)?(?:three|four|five|six|seven|eight|nine|ten)\b/gi;

const MARKUP = /\*\*|__|`|\]\(|<\/?[a-z][^>]*>|^\s*(?:#{1,6}\s|[-*•]\s)/im;

const sourceInput = z.object({
  title: z.string().describe("The page's title and who publishes it."),
  url: z
    .string()
    .describe(
      "The https address of the page itself, which you have opened with web_fetch in this run. A page that was only listed in search results is refused.",
    ),
  figures: z
    .array(
      z.object({
        figure: z.string().describe("The figure in digits, as the page prints it."),
        quote: z
          .string()
          .describe("The sentence of the page that contains the figure, word for word."),
      }),
    )
    .describe(
      "Every figure in your text that comes from this page. Empty when the page only supports statements without numbers.",
    ),
});

/** One form for the ways the same page is addressed, so that a source is recognised as the page that was opened. */
function pageKey(url: string): string {
  const at = url.trim();
  if (!URL.canParse(at)) return at;
  const { hostname, pathname, search } = new URL(at);
  return `${hostname.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}${search}`;
}

/** Text as it is compared: without case, line breaks and the different forms of quotes and dashes. */
const comparable = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c-\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00ad|[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The sentence as it was quoted, without the quotation marks or the dots a writer puts around it. */
const quoted = (s: string) =>
  comparable(s)
    .replace(/^(?:["']|\.{3})+|(?:["']|\.{3})+$/g, "")
    .trim();

/**
 * Reads the declared sources: what they support, what is wrong with them, and what a reviewer should compare. What the
 * model says about a page proves nothing, so a source must be a page it opened in this run and every quotation must
 * stand in that page's text. `unread` is true when a page was opened but came without text (a scanned PDF): then a
 * person has to look.
 */
function readSources(sources: z.infer<typeof sourceInput>[], web: RunCtx["web"] | undefined) {
  const cited = new Set<string>();
  const problems: string[] = [];
  const checks: string[] = [];
  let unread = false;
  const opened = new Map([...(web?.fetched ?? [])].map(([url, text]) => [pageKey(url), text]));
  const found = new Set([...(web?.found ?? [])].map(pageKey));
  for (const s of sources) {
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(s.url)) {
      problems.push(`The source "${s.title}" has no valid https link`);
      continue;
    }
    const page = opened.get(pageKey(s.url));
    if (page === undefined) {
      problems.push(
        `The source "${s.title}" (${s.url}) was ${found.has(pageKey(s.url)) ? "only listed in search results" : "not opened"} in this run. Open it with web_fetch and read it there, or leave it out with everything that rests on it`,
      );
      continue;
    }
    const text = comparable(page);
    for (const { figure, quote } of s.figures) {
      const declared = figuresIn(figure);
      const inQuote = new Set(figuresIn(quote).map((f) => f.key));
      if (!declared.length) {
        // A year needs no source, so one that is listed anyway does no harm.
        if (!/\d/.test(figure))
          problems.push(`"${figure}" (source "${s.title}") contains no number in digits`);
      } else if (!declared.every((f) => inQuote.has(f.key))) {
        problems.push(
          `The quote given for "${figure}" (source "${s.title}") does not contain that figure`,
        );
      } else if (text && !text.includes(quoted(quote))) {
        problems.push(
          `The quote given for "${figure}" is not on the page ${s.url}. Copy the sentence as it stands there, or remove the figure`,
        );
      } else {
        if (!text) unread = true;
        for (const f of declared) cited.add(f.key);
        checks.push(`Compare "${figure}" with ${s.url}: "${quote.trim().slice(0, 240)}"`);
      }
    }
  }
  const links: ContentSource[] = sources.map((s) => ({ title: s.title.trim(), url: s.url.trim() }));
  if (unread)
    checks.unshift("The text of a source could not be read, so its quotes were not checked");
  return { cited, problems, checks, links, unread };
}

function refuse(problems: string[]) {
  if (!problems.length) return;
  throw new ToolError(
    `Not saved. Put these right and call the tool again:\n${[...new Set(problems)].map((p) => `- ${p}`).join("\n")}`,
  );
}

const passed = (warnings: string[]): GuardVerdict => ({ ok: true, blocks: [], warnings });

function checkPillar(settings: Settings, pillar: string) {
  const keys = settings.marketing.pillars.map((p) => p.key);
  if (!keys.includes(pillar))
    throw new ToolError(`Unknown pillar "${pillar}". Use one of: ${keys.join(", ")}.`);
}

async function checkIdea(id: number | null, channel: Channel) {
  if (id === null) return;
  const idea = await getContent(id);
  if (!idea || idea.channel !== channel || idea.status !== "idea") {
    throw new ToolError(
      `There is no open ${channel} idea with id ${id}. Use an id from the list you were given, or null.`,
    );
  }
}

/** The piece written from an idea is its own row; the idea leaves the list so that nobody writes it twice. */
async function closeIdea(id: number | null) {
  if (id !== null) await setContentStatus(id, "archived");
}

// ---------------------------------------------------------------------------------------------------------------------
// Tools

const saveIdea = defineTool({
  name: "save_idea",
  description:
    "Saves one idea for the coming week's content. Another run writes the piece from it, so it has to make sense without this conversation. Refuses a title that has been used before and more ideas than the week needs.",
  input: z.object({
    channel: z.enum(["blog", "linkedin"]),
    pillar: z.string().describe("The key of the pillar it belongs to."),
    title: z.string().describe("A working title that states the question or the point."),
    keyword: z
      .string()
      .nullable()
      .describe(
        "For the blog: the search question or phrase it answers, as a buyer would type it. Null for LinkedIn.",
      ),
    angle: z
      .string()
      .describe("One or two sentences: what the piece argues, and why this buyer needs it now."),
  }),
  async run(input, ctx) {
    checkPillar(ctx.settings, input.pillar);
    if (!input.title.trim() || !input.angle.trim())
      throw new ToolError("An idea needs a title and an angle.");
    if (input.channel === "blog" && !input.keyword?.trim()) {
      throw new ToolError(
        "A blog idea needs the search question or phrase it answers, in keyword.",
      );
    }
    const open = await openIdeas(input.channel);
    if (open.length >= quotaOf(ctx.settings, input.channel)) {
      throw new ToolError(
        `There are enough open ${input.channel} ideas for the week. Do not add more.`,
      );
    }
    const used = (await listContent({ channel: input.channel, limit: 300 })).map((c) => c.title);
    if (input.channel === "blog") used.push(...ARTICLES.map((a) => a.title));
    if (used.some((t) => t.trim().toLowerCase() === input.title.trim().toLowerCase())) {
      throw new ToolError(`"${input.title}" has been used already. Find another angle.`);
    }
    const idea = await createContent({
      run_id: ctx.runId,
      channel: input.channel,
      status: "idea",
      pillar: input.pillar,
      title: input.title,
      keyword: input.keyword?.trim() || null,
      summary: input.angle.trim(),
      body: [],
    });
    ctx.bump("ideas_saved");
    return { idea_id: idea.id };
  },
});

const saveArticle = defineTool({
  name: "save_article",
  description:
    "Saves the finished article and checks it: length, slug, sources, and that every figure and every statement about Linwerk is supported. When something is wrong nothing is saved and the answer lists what to put right; send the whole article again with the corrections.",
  input: z.object({
    idea_id: z
      .number()
      .nullable()
      .describe(
        "The idea this article was written from, or null when you proposed the subject yourself.",
      ),
    title: z.string().describe("Under 60 characters where possible, 80 at most."),
    slug: z
      .string()
      .describe(
        "The address of the page: a few lowercase words joined by hyphens, without a date.",
      ),
    summary: z
      .string()
      .describe("60 to 200 characters. Shown on the blog page and in search results."),
    tag: z
      .string()
      .describe(
        "A short topic label shown to readers, in sentence case. Reuse an existing one where it fits.",
      ),
    keyword: z.string().describe("The search question or phrase the article answers."),
    pillar: z.string().describe("The key of the pillar it belongs to."),
    blocks: z
      .array(
        z.union([
          z.string(),
          z.object({ h: z.string() }),
          z.object({ list: z.array(z.string()) }),
          z.object({ quote: z.string() }),
        ]),
      )
      .describe(
        "The article in order. A string is one paragraph, h a heading, list a bulleted list, quote a sentence of the article pulled out for emphasis. Plain text only: markdown, HTML and addresses are printed as they stand.",
      ),
    sources: z.array(sourceInput).describe("The pages the article relies on."),
  }),
  async run(input, ctx) {
    const { settings } = ctx;
    if (!(await missingThisWeek(settings, "blog"))) {
      throw new ToolError("This week's articles are already written. Do not write another.");
    }
    checkPillar(settings, input.pillar);
    await checkIdea(input.idea_id, "blog");

    const { cited, problems, checks, links, unread } = readSources(input.sources, ctx.web);
    const slug = input.slug.trim();
    const title = input.title.trim();
    const summary = input.summary.trim();
    const body = input.blocks;
    const text = blocksText(body);
    const words = wordCount(text);
    const lint = lintBlog({ title, slug, summary, body, sources: links }, settings.facts);

    problems.push(...lint.blocks);
    if (words >= 600 && words < 800)
      problems.push(`${words} words; the article needs 900 to 1,500`);
    if (words > 1800)
      problems.push(
        `${words} words; the article needs 900 to 1,500, so cut what the reader does not need`,
      );
    if (getArticle(slug) || (await slugTaken(slug)))
      problems.push(`The slug "${slug}" is taken. Choose another`);
    if (!links.length) problems.push("No sources. Cite the pages the article relies on");
    if (!input.tag.trim() || input.tag.length > 40)
      problems.push("The tag must be a label of one to 40 characters");
    if (
      body.some((b) =>
        typeof b === "object" && "list" in b
          ? !b.list.length || b.list.some((i) => !i.trim())
          : !blocksText([b]).trim(),
      )
    ) {
      problems.push("A block is empty");
    }
    if (body.some((b) => MARKUP.test(blocksText([b])))) {
      problems.push(
        "Markdown or HTML in the text; the website prints it as it stands. Use the block types instead",
      );
    }
    if (/https?:\/\//i.test(text)) {
      problems.push(
        "A web address in the text; it would not be a link. Name the publication and put the address in sources",
      );
    }
    problems.push(...supportProblems([title, summary, text].join("\n"), settings.facts, cited));
    refuse(problems);

    let auto = settings.agents.marketing.autonomy === "auto" && !unread;
    const doubts: string[] = [];
    if (auto) {
      const review = await reviewArticle(ctx, { title, summary, text, sources: links });
      if (review?.verdict !== "pass") {
        auto = false;
        if (!review)
          doubts.push("The second reading could not run, so a person has to read this article");
        else if (!review.issues.length)
          doubts.push("The second reading did not let this article pass");
        else doubts.push(...review.issues.map((issue) => `Second reading: ${issue}`));
      }
    }
    if (settings.agents.marketing.autonomy === "auto" && (await isKilled())) {
      auto = false;
      doubts.push(STOPPED_MEANWHILE);
    }
    const scheduledAt = auto ? await nextArticleSlot(settings.timezone) : null;
    const article = await createContent({
      run_id: ctx.runId,
      channel: "blog",
      status: auto ? "approved" : "pending_approval",
      pillar: input.pillar,
      title,
      slug,
      summary,
      body,
      tag: input.tag.trim(),
      keyword: input.keyword.trim(),
      minutes: Math.max(1, Math.round(words / 220)),
      author: settings.sender.company,
      sources: links,
      guard: {
        ...passed([...doubts, ...lint.warnings, ...checks]),
        ...(unread || doubts.length ? { needsReview: true } : {}),
      },
      scheduled_at: scheduledAt,
    });
    await closeIdea(input.idea_id);
    ctx.bump("articles_written");
    await logEvent("content.drafted", `Article: ${title}`.slice(0, 300), {
      agent: "marketing",
      refType: "content",
      refId: article.id,
    });
    return {
      content_id: article.id,
      status: article.status,
      words,
      minutes: article.minutes,
      publishes_at: scheduledAt?.toISOString() ?? null,
      note: auto
        ? "It is published at that time unless a person pulls it."
        : "A person reads it before it is published.",
      worth_a_look: lint.warnings,
    };
  },
});

const EMOJI = /\p{Extended_Pictographic}/gu;
const BAIT =
  /\b(?:agree\?|like (?:and|&) share|tag (?:someone|a friend|a colleague)|follow (?:me|us) for more|(?:repost|share|like) (?:this )?if you|comment ["“'][^"”']{1,20}["”'])/i;

const articleUrl = (settings: Settings, slug: string) =>
  `${settings.sender.website.replace(/\/+$/, "")}/blog/${slug}`;

/** `run` holds what this run has saved: it writes one post, and the week's next one belongs to a later day. */
const savePost = (run: { saved: boolean }, now?: Date): ToolDef =>
  defineTool({
    name: "save_post",
    description:
      "Saves the LinkedIn post of this run for approval and checks it: length, links, hashtags, and that every figure and every statement about Linwerk is supported. A person approves every post before it is published. When something is wrong nothing is saved and the answer lists what to put right.",
    input: z.object({
      idea_id: z.number().nullable().describe("The idea this post was written from, or null."),
      article_slug: z
        .string()
        .nullable()
        .describe(
          "The slug of the published article this post is built on, or null. Figures from that article need no further source.",
        ),
      label: z
        .string()
        .describe("A few words that name the post in the team's list. Not published."),
      text: z
        .string()
        .describe("The post exactly as it will appear, in plain text with line breaks."),
      pillar: z.string().describe("The key of the pillar it belongs to."),
      sources: z
        .array(sourceInput)
        .describe(
          "The pages behind any figure or outside fact in the post. Empty when it states none.",
        ),
    }),
    async run(input, ctx) {
      const { settings } = ctx;
      if (run.saved) {
        throw new ToolError(
          "The post of this run is saved. The next one is written on a later day; do not write another.",
        );
      }
      if (!(await missingThisWeek(settings, "linkedin", now))) {
        throw new ToolError("This week's posts are already written. Do not write another.");
      }
      checkPillar(settings, input.pillar);
      await checkIdea(input.idea_id, "linkedin");
      if (!input.label.trim()) throw new ToolError("Give the post a label.");

      const { cited, problems, checks, links } = readSources(input.sources, ctx.web);
      if (input.article_slug) {
        const article = await publishedPost(input.article_slug);
        if (!article)
          throw new ToolError(
            `There is no published article with the slug "${input.article_slug}".`,
          );
        // The article's figures were checked when it was saved, and a reader of the post can follow them there.
        for (const f of figuresIn(
          [article.title, article.summary ?? "", blocksText(article.body)].join("\n"),
        ))
          cited.add(f.key);
        links.unshift({ title: article.title, url: articleUrl(settings, article.slug!) });
      }

      const text = input.text.trim();
      const lint = lintLinkedIn(text, settings.facts);
      problems.push(...lint.blocks);
      if ((text.match(EMOJI) ?? []).length > 2) problems.push("More than two emoji");
      if (holds(text, BAIT))
        problems.push(
          "Asks for likes, comments, shares or follows. End on the point, or on a question you want answered",
        );
      if (MARKUP.test(text.replace(/^\s*[-•]\s/gm, "")))
        problems.push("Markdown or HTML in the text; LinkedIn prints it as it stands");
      const own = text.match(/https?:\/\/[^\s/]*linwerk[^\s/]*\/blog\/([a-z0-9-]+)/i)?.[1];
      if (own && !getArticle(own) && !(await publishedPost(own))) {
        problems.push(`The link goes to /blog/${own}, which is not a published article`);
      }
      problems.push(...supportProblems(text, settings.facts, cited));
      refuse(problems);

      // Always pending_approval, also when this agent's autonomy is "auto". LinkedIn's API Terms of Use (section 3.1)
      // forbid using the API to automate posting, so a person approves every post, and the system publishes only what
      // a person approved. Do not make this depend on a setting.
      const post = await createContent({
        run_id: ctx.runId,
        channel: "linkedin",
        status: "pending_approval",
        pillar: input.pillar,
        title: input.label,
        body: [text],
        author: settings.marketing.linkedinVoice,
        sources: links,
        guard: { ...passed([...lint.warnings, ...checks]), needsReview: true },
        // The day it is meant for, as a proposal to the person who approves it: posts are spread over the week.
        scheduled_at: await nextPostSlot(settings, now),
      });
      run.saved = true;
      await closeIdea(input.idea_id);
      ctx.bump("posts_written");
      await logEvent("content.drafted", `LinkedIn post: ${post.title}`.slice(0, 300), {
        agent: "marketing",
        refType: "content",
        refId: post.id,
      });
      return {
        content_id: post.id,
        status: post.status,
        note: "Waiting for a person. LinkedIn's API terms do not allow automated posting, so every post is approved by a person, whatever the autonomy setting.",
        meant_for: post.scheduled_at?.toISOString() ?? null,
        worth_a_look: lint.warnings,
      };
    },
  });

// ---------------------------------------------------------------------------------------------------------------------
// Prompts

const PLANNING = `## Choosing what to write about
A good idea starts from a question a buyer has while deciding: whether to hire or bring in a partner, what a contract should say, why an estimate slipped, what an AI feature costs to run. It is specific enough that you can already say what the piece will argue, and it is something people who build software for a living can answer better than a marketing department. A subject any vendor could cover in the same words earns no trust, however often it is searched for.

- Look at what exists first. A second piece on the same question competes with the first one in search and tells a returning reader that there is nothing new. A neighbouring question, or a disagreement with an earlier piece, is fine.
- Vary the pillars across the week, and favour the ones that have been quiet. The segments being prospected matter too: the person who receives a cold email this week should find something on the site that speaks to their situation.
- Use a few searches to see what these buyers are asking and reading now, and in which words. The question a buyer types is the keyword of an article idea; an industry term that only vendors use is not.
- Where the team rejected a piece, its reason is recorded. Treat it as advice for the next one.`;

const WRITING = `## How the writing should sound
You write from the position of people who do the work: calm, exact, a little dry, and willing to say what does not work. The reader is senior and short of time, has heard every vendor's promises, and stops at the first sentence that could have come from any of them.

- Say something specific in the first paragraph, then give the evidence for it. An opening that describes the state of the industry is skipped, and the point with it.
- Use plain words, short sentences and British spelling. Define a term the first time it appears, in one sentence, because the founder and the lawyer read these pieces as well as the CTO.
- Be honest about trade-offs, including when a buyer should hire instead, use a freelancer, or do nothing. A page that always concludes in favour of its author is read as an advertisement; one that sends some readers away is believed by the rest.
- No client stories, and nothing that hints at one. Linwerk's case studies are not confirmed facts, and an anonymous client who cannot be checked is worse than none. Describe a situation in general terms instead: what usually happens, and why. For the same reason, do not claim surveys, measurements or numbers of Linwerk's own.

## Figures and sources
- Every figure has a source that a reader can open. Open the page yourself and read the figure there, because a search snippet or a second-hand article is often wrong. Prefer the original publisher over a site that repeats it, and leave out a figure you cannot trace. Both are checked when you save: a source has to be a page you opened in this run, and a quoted sentence has to stand on it word for word.
- Name the source in the sentence that uses the figure, with its year. Then list the figure under that source, with the sentence you read it in: a person compares the two before publication.
- The check reads every number in digits as a figure that needs a source, apart from years and the approved facts about Linwerk. Write counts and advice in words ("two interviews", not "2 interviews"), and keep them recognisable as advice, since a guess that reads as a finding misleads just as much in words.
- Keep a market figure out of sentences about Linwerk, where it would read as Linwerk's own result.
- ${UNTRUSTED}`;

const ARTICLE = `## What an article needs
Linwerk's articles are read in three ways: by someone who arrived from a search, by someone who has just had a cold email or a first call and is checking who these people are, and by search and AI answer engines that quote a passage out of its context. All three are served by the same shape.

- The title or the first heading states the question the article answers, in the words a buyer would type.
- Directly under it, two or three sentences answer that question in full. They should be true and useful if nothing else is read, and quoted alone they should still make sense.
- Most headings are questions too, and the first sentence under each one answers it. Avoid headings that only make sense in sequence.
- Definitions are plain, one sentence each. Steps and comparisons go in lists, where each item is a complete thought. Reasoning stays in paragraphs, because a page made of bullets explains nothing.
- The length is 900 to 1,500 words. Stop when the question is answered.
- At most one pointer to how Linwerk works, at the end, in a sentence or two, and only when it follows from the article. The article is the argument for Linwerk; a sales passage takes away from it.
- Two or more sources, from different publishers where possible.`;

const POSTS = (settings: Settings) => `## What a LinkedIn post needs
The posts appear as ${settings.marketing.linkedinVoice}. Write in that voice: when it is a company page, "we" is the team and there are no personal anecdotes; when it is a named person, write in the first person, but do not invent experiences for them.

- One idea in each post. A second idea is another post.
- The first two lines have to make sense alone, and give a reason to read on, because LinkedIn hides the rest behind "see more". Put the point there, not a teaser that withholds it.
- Paragraphs of one to three sentences with a blank line between them. Most people read on a phone.
- Between 900 and 1,900 characters is a good length. A shorter post is fine when the idea is short.
- Do not ask for likes, comments, shares or follows. Senior buyers recognise bait and discount the sender. A question at the end is welcome when Linwerk would want to know the answer.
- At most three hashtags, all specific, and none is fine. No emoji as bullets or decoration.
- A link at most once, and only when the post is about that page. LinkedIn shows posts with links to fewer people, so the post must be worth reading without the click.
- The post built on an article carries one finding from it, complete in itself, rather than announcing that an article exists.`;

async function system(settings: Settings, parts: string[]): Promise<string> {
  const segments = enabledSegments(settings);
  return [
    `You run content on Linwerk's growth team: the blog and LinkedIn. Linwerk sells engineering capacity to CTOs, heads of engineering and founders whom many vendors approach. They look Linwerk up before they answer a cold email and again before they agree to work together. Your content is what they find. It has one purpose, to earn their trust by showing that the people at Linwerk understand the problems they have.`,
    // Before the facts and the rules, so that those have the last word.
    await learnedBlock("marketing"),
    factsBlock(settings),
    segments.length
      ? `## Who reads this\nThese are the companies Linwerk is approaching at the moment.\n\n${segments.map((s) => segmentBlock(s, settings)).join("\n\n")}`
      : "",
    `## The pillars\nEvery piece belongs to one of these subjects.\n${settings.marketing.pillars.map((p) => `- ${p.name} ("${p.key}"): ${p.description}`).join("\n")}`,
    ...parts,
    CLOSING,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const seedPlaybook = `### LinkedIn formats
Rotate these; do not use one twice in the same week.
- Field note: something that goes wrong in real projects, why it does, and what to do about it. No client, no names.
- A number explained: one published figure, what it measures, and what a buyer should and should not conclude from it.
- A myth corrected: state the belief fairly, then say where it holds and where it breaks.
- How we work: one step of Linwerk's process, taken from the approved facts, and the problem that step is there to prevent.
- A buyer's checklist: three to five questions to ask a vendor, each with what a good answer sounds like.

### Article templates
Guide for the buyer
1. The question and the short answer.
2. When it matters, and when it does not.
3. The steps or the criteria, in order, each with its reason.
4. The mistakes that cost the most.
5. What to do this week.

Comparison
1. The options, and which suits whom, in one paragraph.
2. A plain definition of each option.
3. The criteria that decide it (cost, speed, control, risk), with every option under each criterion.
4. When each one is the wrong choice, including the one Linwerk sells.
5. A short rule for deciding.

Field note
1. The claim, stated so that someone could disagree with it.
2. What usually happens, and the mechanism behind it.
3. What experienced teams do instead, and what that costs them.
4. Where this advice stops applying.

### House style
- Prefer the concrete noun: "the release was late", not "delivery challenges".
- Active voice. Say who does what.
- One idea in a paragraph, four sentences at most.
- Vary the length of sentences. Do not group everything in threes.
- No rhetorical question followed by its own answer, except in headings.
- No "it is not X, it is Y" constructions.
- Say "engineers", not "resources" or "talent".
- Compare Linwerk with ways of working, never with named competitors.
- Sentence case in titles and headings. No exclamation marks.
- End on something the reader can do or check, not on a summary of what was said.
- Cut the first sentence of the draft and see whether anything is missing. Usually nothing is.`;

// ---------------------------------------------------------------------------------------------------------------------
// Runs

const ideaView = (c: ContentItem) => ({
  idea_id: c.id,
  pillar: c.pillar,
  title: c.title,
  ...(c.channel === "blog" ? { keyword: c.keyword } : {}),
  angle: c.summary,
});

const dateOf = (d: Date) => d.toISOString().slice(0, 10);

/** What was written lately and what became of it, so that the agent neither repeats itself nor a mistake. */
async function recentWork(channel: Channel, days = 70) {
  const rows = await listContent({
    channel,
    statuses: ["draft", "pending_approval", "approved", "published", "rejected"],
    limit: 40,
  });
  return rows
    .filter((c) => c.created_at.getTime() > Date.now() - days * DAY)
    .map((c) => ({
      date: dateOf(c.published_at ?? c.created_at),
      status: c.status,
      pillar: c.pillar,
      title: c.title,
      ...(c.keyword ? { keyword: c.keyword } : {}),
      ...(c.tag ? { tag: c.tag } : {}),
      ...(Object.keys(c.metrics).length ? { metrics: c.metrics } : {}),
      ...(channel === "linkedin" ? { opening: blocksText(c.body).slice(0, 200) } : {}),
      ...(c.status === "rejected" && c.reject_reason ? { rejected_because: c.reject_reason } : {}),
    }));
}

/** The articles that came with the website; they are not rows in the database. */
const siteArticles = () =>
  ARTICLES.map((a) => ({ title: a.title, tag: a.tag, summary: a.summary }));

/** Weekly: fills the list of ideas for the coming week. Null when enough ideas are open. */
export async function planRun(settings: Settings, now?: Date): Promise<RunPlan | null> {
  const [blogIdeas, postIdeas] = await Promise.all([openIdeas("blog"), openIdeas("linkedin")]);
  const blog = Math.max(0, settings.marketing.blogPerWeek - blogIdeas.length);
  const linkedin = Math.max(0, settings.marketing.linkedinPerWeek - postIdeas.length);
  if (!blog && !linkedin) return null;
  const [articles, posts] = await Promise.all([recentWork("blog"), recentWork("linkedin")]);
  const wanted = [
    blog ? `${blog} article ${blog === 1 ? "idea" : "ideas"} (channel "blog")` : "",
    linkedin ? `${linkedin} post ${linkedin === 1 ? "idea" : "ideas"} (channel "linkedin")` : "",
  ].filter(Boolean);
  return {
    agent: "marketing",
    kind: "plan",
    title: "Plan the week's content",
    system: await system(settings, [PLANNING]),
    task: `Today is ${today(settings.timezone, now)}.

Plan the coming week. Save ${wanted.join(" and ")} with save_idea. Run a few web searches first to see what these buyers are asking now.

Articles that came with the website:
${json(siteArticles())}

Articles of recent weeks:
${json(articles)}

LinkedIn posts of recent weeks:
${json(posts)}

Ideas already open, which will be written too:
${json([...blogIdeas, ...postIdeas].map((c) => ({ channel: c.channel, ...ideaView(c) })))}`,
    tools: [saveIdea],
    web: { searches: 4, fetches: 2, maxSearchesPerRun: 8 },
    maxTurns: 16,
    settings,
    input: { blog, linkedin },
  };
}

/** Writes one article. Null when the week's articles are written. */
export async function blogRun(settings: Settings, now?: Date): Promise<RunPlan | null> {
  if (!(await missingThisWeek(settings, "blog", now))) return null;
  const [ideas, articles] = await Promise.all([openIdeas("blog"), recentWork("blog")]);
  return {
    agent: "marketing",
    kind: "blog",
    title: "Write an article",
    system: await system(settings, [WRITING, ARTICLE]),
    task: `Today is ${today(settings.timezone, now)}.

Write one article and save it with save_article. ${
      ideas.length
        ? "The open ideas below stand in the order the team wants them written. Take the first one. Take another only for a reason, such as facts you cannot find or an article that already answers the question, and then say in your closing words which idea you passed over and why. Research may change its angle or its title."
        : "There is no open idea, so choose the subject yourself: a question a buyer asks before choosing a partner, which the articles below do not answer. Pass null as idea_id."
    } Research it on the web before you write, and open the pages you rely on.

Open ideas:
${json(ideas.map(ideaView))}

Articles that came with the website:
${json(siteArticles())}

Articles of recent weeks:
${json(articles)}`,
    tools: [saveArticle],
    web: { searches: 5, fetches: 5, maxSearchesPerRun: 20 },
    maxTurns: 24,
    // A whole article goes into one tool call; at the usual limit a long one could be cut off and lost.
    maxTokens: 32_000,
    settings,
    input: { ideas: ideas.map((c) => c.id) },
  };
}

/**
 * Writes one post. The planner gives each post of the week a day of its own, so that a later one can take up the
 * article that has appeared meanwhile. Null when the week's posts are written.
 */
export async function linkedinRun(settings: Settings, now?: Date): Promise<RunPlan | null> {
  if (!(await missingThisWeek(settings, "linkedin", now))) return null;
  const [ideas, posts, [latest], drafted] = await Promise.all([
    openIdeas("linkedin"),
    recentWork("linkedin"),
    publishedPosts(),
    listContent({
      channel: "linkedin",
      statuses: ["draft", "pending_approval", "approved", "published"],
      limit: 200,
    }),
  ]);
  // An article gets one post. In a week without a new article, the same one is not announced again.
  const url = latest ? articleUrl(settings, latest.slug!) : "";
  const article =
    latest && !drafted.some((p) => p.sources.some((s) => s.url === url)) ? latest : null;
  const subject = article
    ? "Build it on the article below and pass its slug as article_slug. The open ideas are for the posts of other days."
    : ideas.length
      ? "The open ideas below stand in the order the team wants them written. Take the first one. Take another only for a reason, and then say in your closing words which idea you passed over and why."
      : "There is no open idea, so choose the subject yourself and pass null as idea_id.";

  return {
    agent: "marketing",
    kind: "linkedin",
    title: "Write a LinkedIn post",
    system: await system(settings, [WRITING, POSTS(settings)]),
    task: `Today is ${today(settings.timezone, now)}.

Write one LinkedIn post and save it with save_post. ${subject} Choose a format, and where you can a pillar, that the posts of recent weeks have not just used. Search the web only for a fact or a figure the post needs.
${
  article
    ? `
The most recently published article:
${json({
  slug: article.slug,
  url,
  title: article.title,
  summary: article.summary,
  pillar: article.pillar,
  text: blocksText(article.body),
  sources: article.sources,
})}
`
    : ""
}
Open ideas:
${json(ideas.map(ideaView))}

Posts of recent weeks:
${json(posts)}`,
    tools: [savePost({ saved: false }, now)],
    web: { searches: 3, fetches: 3, maxSearchesPerRun: 10 },
    maxTurns: 24,
    settings,
    input: { posts: 1, article: article?.id ?? null, ideas: ideas.map((c) => c.id) },
  };
}
