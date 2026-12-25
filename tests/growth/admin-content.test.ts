import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { blocksToText, splitWarnings, textToBlocks } from "@/lib/growth/article-text";
import type { ArticleBlock, ContentItem, GuardVerdict } from "@/lib/growth/types";
import type { ContentInput } from "@/lib/server/growth/store/content";
import { parseView } from "@/lib/admin/view";
import { resetDatabase } from "./helpers";

before(resetDatabase);
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q("truncate growth.content, growth.settings, growth.events restart identity cascade");
  delete process.env.LINKEDIN_ACCESS_TOKEN;
  delete process.env.LINKEDIN_AUTHOR_URN;
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

// ---------------------------------------------------------------------------------------------------------------------
// The text form of an article

test("the text form reads the way it is described", () => {
  const text = [
    "First paragraph,",
    "still the first.",
    "",
    "",
    "## A heading",
    "Right under it.",
    "- one",
    "- two",
    "  and more of two",
    "> Said once.",
    "> Said twice.",
    "",
    "- a second list",
  ].join("\r\n");
  const blocks: ArticleBlock[] = [
    "First paragraph,\nstill the first.",
    { h: "A heading" },
    "Right under it.",
    { list: ["one", "two\nand more of two"] },
    { quote: "Said once.\nSaid twice." },
    { list: ["a second list"] },
  ];
  assert.deepEqual(textToBlocks(text), blocks);
  assert.deepEqual(textToBlocks(blocksToText(blocks)), blocks);
  assert.deepEqual(textToBlocks(""), []);
  assert.deepEqual(textToBlocks(" \n\n  \n"), []);
});

test("blocks survive the way there and back, also when their text looks like markup", () => {
  const blocks: ArticleBlock[] = [
    "## not a heading",
    "- not a list",
    "> not a quote",
    ">",
    "\\ a backslash",
    "",
    "line\n\nafter a blank line\n## and a marker\n  indented",
    "trailing space ",
    "  leading space",
    { h: "Heading - with > marks ##" },
    { h: "two\nlines" },
    { h: "" },
    { list: ["## in a list", "- dash", "", "three\n\nlines", "\\slash\n\\again"] },
    { list: ["another list"] },
    { quote: "> nested\n\nwith a gap" },
    { quote: "another quote" },
    "last",
  ];
  assert.deepEqual(textToBlocks(blocksToText(blocks)), blocks);
});

test("random blocks survive the way there and back", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const pieces = ["a", "b", " ", "  ", "\n", "#", "## ", "-", "- ", ">", "> ", "\\", "."];
  const word = () =>
    Array.from({ length: random(6) }, () => pieces[random(pieces.length)]).join("");
  const block = (): ArticleBlock => {
    const kind = random(4);
    if (kind === 0) return word();
    if (kind === 1) return { h: word() };
    if (kind === 2) return { list: Array.from({ length: 1 + random(3) }, word) };
    return { quote: word() };
  };
  for (let i = 0; i < 20_000; i++) {
    const blocks = Array.from({ length: random(5) }, block);
    const text = blocksToText(blocks);
    assert.deepEqual(textToBlocks(text), blocks, JSON.stringify({ blocks, text }));
  }
});

test("figure checks are told apart from other warnings", () => {
  const { figures, other } = splitWarnings([
    'Compare "42%" with https://survey.example/report: "In the survey, 42% said "yes"."',
    "The title is long",
  ]);
  assert.deepEqual(figures, [
    {
      figure: "42%",
      url: "https://survey.example/report",
      quote: 'In the survey, 42% said "yes".',
    },
  ]);
  assert.deepEqual(other, ["The title is long"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Fixtures

const SENTENCE =
  "A trial shows how a person works when the ticket is vague and the reviewer is busy, so agree on what done means before the first day.";
const BODY: ArticleBlock[] = [
  { h: "What should a trial prove?" },
  "In the survey, 42% of teams said that a role stayed open for a full quarter.",
  ...Array.from({ length: 26 }, () => SENTENCE),
];
const COMPARE =
  'Compare "42%" with https://survey.example/report: "42% of teams said that a role stayed open."';
const GUARD: GuardVerdict = { ok: true, blocks: [], warnings: [COMPARE, "A stock phrase"] };

const POST =
  "A handover is a feature of the work, and it deserves the same care as the code. Write down who owns each service, how it is deployed, what breaks most often and whom to call. Then ask somebody new to follow the page on their first day and fix every step that stopped them.";

async function make(o: Partial<ContentInput> = {}): Promise<ContentItem> {
  const { createContent } = await import("@/lib/server/growth/store/content");
  const post = o.channel === "linkedin";
  return createContent({
    channel: "blog",
    status: "pending_approval",
    title: "How should you run a trial?",
    slug: post ? null : "how-to-run-a-trial",
    summary: post
      ? null
      : "What a trial should prove, how long it needs, and the signs that tell you to stop early.",
    tag: post ? null : "Buyer guide",
    body: post ? [POST] : BODY,
    author: "Linwerk",
    sources: post
      ? []
      : [
          { title: "Survey", url: "https://survey.example/report" },
          { title: "Another", url: "https://other.example/notes" },
        ],
    guard: GUARD,
    ...o,
  });
}

const load = async () => ({
  content: await import("@/lib/server/growth/admin/content"),
  store: await import("@/lib/server/growth/store/content"),
  perform: await import("@/lib/server/growth/admin/perform"),
  settings: await import("@/lib/server/growth/store/settings"),
});

/** Runs one of the panel's actions as its form would. */
async function act(name: keyof typeof specs, fields: Record<string, string | number>) {
  const { content, perform } = await load();
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, String(v));
  const spec = content[specs[name]];
  return perform.performAction(spec as Parameters<typeof perform.performAction>[0], form);
}

const specs = {
  approve: "approveSpec",
  changeTime: "changeTimeSpec",
  reject: "rejectSpec",
  archive: "archiveSpec",
  posted: "markPostedSpec",
  saveArticle: "saveArticleSpec",
  savePost: "savePostSpec",
  promote: "promoteIdeaSpec",
  discard: "discardIdeaSpec",
  restore: "restoreSpec",
  results: "saveResultsSpec",
} as const;

const read = async (id: number) => (await (await load()).store.getContent(id))!;
const version = (item: ContentItem) => ({ id: item.id, version: item.updated_at.toISOString() });

const edit = (item: ContentItem, o: Record<string, string> = {}) => ({
  ...version(item),
  title: item.title,
  slug: item.slug!,
  summary: item.summary!,
  tag: item.tag!,
  body: blocksToText(item.body),
  ...o,
});

// ---------------------------------------------------------------------------------------------------------------------
// Decisions

test("approve sets the status and the time, in the settings time zone", async () => {
  const { content } = await load();
  assert.equal(
    content.zonedTime("2027-01-15T10:00", "Asia/Tbilisi")!.toISOString(),
    "2027-01-15T06:00:00.000Z",
  );
  assert.equal(
    content.zonedTime("2027-07-15T10:00", "Europe/Berlin")!.toISOString(),
    "2027-07-15T08:00:00.000Z",
  );
  assert.equal(content.zonedTime("2027-02-30T10:00", "UTC"), null);

  const now = await make();
  const started = Date.now();
  const done = await act("approve", { ...version(now), at: "" });
  assert.equal(done.status, "ok", done.message);
  assert.match(done.message, /next run/);
  const approved = await read(now.id);
  assert.equal(approved.status, "approved");
  assert.ok(approved.scheduled_at!.getTime() >= started - 1000);
  assert.ok(approved.scheduled_at!.getTime() <= Date.now() + 1000);

  const later = await make({ slug: "a-later-one" });
  const at = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 16);
  assert.equal((await act("approve", { ...version(later), at })).status, "ok");
  assert.equal(
    (await read(later.id)).scheduled_at!.toISOString(),
    content.zonedTime(at, "Asia/Tbilisi")!.toISOString(),
  );

  // Another time is no second approval, and does not stand in the records as one.
  const next = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 16);
  const waiting = await read(later.id);
  assert.match(
    (await act("approve", { ...version(waiting), at: next })).message,
    /approved already/,
  );
  const moved = await act("changeTime", { ...version(waiting), at: next });
  assert.match(moved.message, /^Time saved\. It is published /);
  assert.equal(
    (await read(later.id)).scheduled_at!.toISOString(),
    content.zonedTime(next, "Asia/Tbilisi")!.toISOString(),
  );
  const { q } = await import("@/lib/server/growth/db");
  const events = await q<{ type: string }>(
    `select type from growth.events where ref_type = 'content' and ref_id = $1 order by id`,
    [later.id],
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["content.approved", "content.rescheduled"],
  );
  const unapproved = await make({ slug: "a-waiting-one" });
  assert.equal((await act("changeTime", { ...version(unapproved), at: next })).status, "error");
  assert.equal((await read(unapproved.id)).status, "pending_approval");

  const past = await make({ slug: "a-past-one" });
  const refused = await act("approve", { ...version(past), at: "2020-01-01T10:00" });
  assert.match(refused.message, /time has passed/);
  assert.equal((await read(past.id)).status, "pending_approval");
});

test("approve is refused when the piece changed, the rules stop it, or the kill switch is on", async () => {
  const { store, settings } = await load();
  const item = await make();
  await store.setContentStatus(item.id, "pending_approval");
  const stale = await act("approve", { ...version(item), at: "" });
  assert.match(stale.message, /changed elsewhere/);

  const bad = await make({ slug: "bad-one", body: [...BODY, "We have 200 engineers."] });
  assert.match((await act("approve", { ...version(bad), at: "" })).message, /rules stop this/);

  await settings.saveSettings({ killSwitch: true });
  const fresh = await read(item.id);
  assert.match((await act("approve", { ...version(fresh), at: "" })).message, /kill switch is on/);
  assert.equal((await read(item.id)).status, "pending_approval");
});

test("approving a held piece clears the publisher's reason", async () => {
  const item = await make({ status: "approved" });
  const { store } = await load();
  await store.holdFailedPublish(item.id, "The site did not answer.");
  assert.equal((await act("approve", { ...version(await read(item.id)), at: "" })).status, "ok");
  assert.equal((await read(item.id)).reject_reason, null);
});

test("reject needs a reason, and keeps it for the coach", async () => {
  const item = await make();
  const without = await act("reject", { ...version(item), reason: "   " });
  assert.equal(without.status, "error");
  assert.deepEqual(without.fields, { reason: "Write a reason" });
  assert.equal((await read(item.id)).status, "pending_approval");

  assert.equal((await act("reject", { ...version(item), reason: "Too vague" })).status, "ok");
  const rejected = await read(item.id);
  assert.deepEqual([rejected.status, rejected.reject_reason], ["rejected", "Too vague"]);
  const again = await act("reject", { ...version(rejected), reason: "Still" });
  assert.match(again.message, /now "rejected"/);
});

test("archive, and unpublish which sends an article back to approval", async () => {
  const { content, store } = await load();
  const item = await make();
  assert.equal((await act("archive", version(item))).status, "ok");
  assert.equal((await read(item.id)).status, "archived");

  const live = await make({ slug: "a-live-one", status: "approved" });
  await assert.rejects(content.unpublishArticle(version(live)), /now "approved"/);
  await store.markPublished(live.id);
  const out = await content.unpublishArticle(version(await read(live.id)));
  assert.equal(out.slug, "a-live-one");
  const back = await read(live.id);
  assert.deepEqual([back.status, back.published_at], ["pending_approval", null]);
  assert.match(back.reject_reason!, /Taken off the website/);
  assert.equal(await store.publishedPost("a-live-one"), null);

  const post = await make({ channel: "linkedin", status: "approved" });
  await store.markPublished(post.id);
  await assert.rejects(content.unpublishArticle(version(await read(post.id))), /on LinkedIn/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Editing

test("an edit is saved with its blocks, its reading time and the figures still to compare", async () => {
  const item = await make({ status: "approved" });
  const body = `${blocksToText(item.body)}\n\n- one more\n- and another`;
  const saved = await act(
    "saveArticle",
    edit(item, { title: "A new title", tag: "Guide", slug: "a-new-slug", body }),
  );
  assert.deepEqual(saved, { status: "ok", message: "Saved. This is what will be published." });
  const next = await read(item.id);
  assert.deepEqual(
    [next.title, next.tag, next.slug, next.status],
    ["A new title", "Guide", "a-new-slug", "approved"],
  );
  assert.deepEqual(next.body.at(-1), { list: ["one more", "and another"] });
  assert.deepEqual(next.original_body, BODY, "the agent's text is kept");
  assert.equal(next.minutes, 3);
  assert.deepEqual(next.guard!.warnings, [COMPARE]);

  const old = await act("saveArticle", edit(item, { title: "From an old tab" }));
  assert.match(old.message, /changed since you opened it/);
});

test("an edit that adds an unapproved claim is refused, with every rule it breaks", async () => {
  const item = await make();
  const body = `${blocksToText(item.body)}\n\nWe have 200 engineers and are ISO 27001 certified.`;
  const refused = await act("saveArticle", edit(item, { body }));
  assert.equal(refused.status, "error");
  assert.match(refused.fields!.checks, /"200 engineers"/);
  assert.match(refused.fields!.checks, /"iso 27001"/);
  assert.deepEqual((await read(item.id)).body, BODY);

  // A percentage with no source of its own, and a text that is too short.
  const figure = await act(
    "saveArticle",
    edit(item, { body: `${blocksToText(item.body)}\n\nRoughly 70% of projects slip.` }),
  );
  assert.match(figure.fields!.checks, /"70%"/);
  assert.doesNotMatch(figure.fields!.checks, /"42%"/, "the cited figure stays allowed");
  const short = await act("saveArticle", edit(item, { body: "## Too short\n\nOne line." }));
  assert.match(short.fields!.checks, /at least 600/);
});

test("a taken slug is refused, and so is a badly formed one", async () => {
  const item = await make();
  await make({ slug: "used-already", status: "archived" });
  for (const slug of ["used-already", "agency-launch"]) {
    const refused = await act("saveArticle", edit(item, { slug }));
    assert.equal(refused.fields?.slug, `The slug "${slug}" is taken. Choose another.`);
  }
  const malformed = await act("saveArticle", edit(item, { slug: "Not A Slug" }));
  assert.match(malformed.fields!.checks, /lowercase words/);
  assert.equal((await read(item.id)).slug, "how-to-run-a-trial");
});

test("a post is checked like the writer's and saved as one string", async () => {
  const item = await make({ channel: "linkedin", guard: { ...GUARD, needsReview: true } });
  const bad = await act("savePost", { ...version(item), text: `${POST} We have 90 engineers.` });
  assert.match(bad.fields!.checks, /"90 engineers"/);
  const short = await act("savePost", { ...version(item), text: "Hello" });
  assert.match(short.fields!.checks, /too short/);

  const done = await act("savePost", { ...version(item), text: `${POST}\n\nOne more line.` });
  assert.equal(done.status, "ok", done.message);
  const next = await read(item.id);
  assert.deepEqual(next.body, [`${POST}\n\nOne more line.`]);
  assert.equal(next.guard!.needsReview, true);
});

// ---------------------------------------------------------------------------------------------------------------------
// LinkedIn by hand

test("mark as posted records the link", async () => {
  const item = await make({ channel: "linkedin", status: "approved" });
  const bad = await act("posted", { id: item.id, url: "javascript:alert(1)" });
  assert.match(bad.fields!.url, /https/);

  const url = "https://www.linkedin.com/feed/update/urn:li:share:1/";
  assert.equal((await act("posted", { id: item.id, url })).status, "ok");
  const posted = await read(item.id);
  assert.deepEqual([posted.status, posted.external_url], ["published", url]);
  assert.ok(posted.published_at);

  const bare = await make({ channel: "linkedin", status: "approved" });
  assert.equal((await act("posted", { id: bare.id, url: "" })).status, "ok");
  assert.equal((await read(bare.id)).external_url, null);
});

test("with LinkedIn connected only a post the publisher gave back is marked by hand", async () => {
  process.env.LINKEDIN_ACCESS_TOKEN = "token-for-the-test";
  process.env.LINKEDIN_AUTHOR_URN = "urn:li:organization:1";
  const { store } = await load();
  const item = await make({ channel: "linkedin", status: "approved" });
  assert.match((await act("posted", { id: item.id })).message, /posts this one itself/);
  await store.holdFailedPublish(item.id, "LinkedIn did not answer. Check before approving again.");
  assert.equal((await act("posted", { id: item.id })).status, "ok");
  assert.equal((await read(item.id)).status, "published");

  const waiting = await make({ channel: "linkedin" });
  assert.match((await act("posted", { id: waiting.id })).message, /Approve the post first/);
  const article = await make({ status: "approved" });
  assert.match((await act("posted", { id: article.id })).message, /Only a LinkedIn post/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Ideas and lists

test("an idea moves to the top without losing when it was written, or is discarded", async () => {
  const { store } = await load();
  const idea = (title: string) =>
    make({ status: "idea", title, slug: null, body: [], guard: null });
  const first = await idea("First");
  const second = await idea("Second");
  const order = async () => (await store.listContent({ statuses: ["idea"] })).map((c) => c.title);
  assert.deepEqual(await order(), ["Second", "First"]);

  assert.equal((await act("promote", { id: first.id })).status, "ok");
  assert.deepEqual(await order(), ["First", "Second"], "the order the marketing agent reads");
  assert.deepEqual((await read(first.id)).created_at, first.created_at);
  assert.match((await act("promote", { id: first.id })).message, /at the top already/);

  assert.equal((await act("discard", { id: second.id })).status, "ok");
  assert.equal((await read(second.id)).status, "archived");
  assert.match((await act("promote", { id: second.id })).message, /now "archived"/);
});

test("each view lists its own status, filtered by channel and counted", async () => {
  const { content } = await load();
  const find = (params: Record<string, string> = {}) =>
    content.findContent(
      parseView(params, { filters: content.CONTENT_FILTERS, sorts: content.CONTENT_SORTS }),
    );
  await make();
  await make({ channel: "linkedin" });
  await make({ slug: "soon", status: "approved", scheduled_at: new Date(Date.now() + 86_400_000) });
  await make({ channel: "linkedin", status: "approved", scheduled_at: new Date(0) });

  const needs = await find();
  assert.deepEqual([needs.view, needs.total, needs.counts.approved], ["approve", 2, 2]);
  const blog = await find({ channel: "blog" });
  assert.deepEqual([blog.total, blog.rows[0].channel, blog.counts.approved], [1, "blog", 1]);
  const approved = await find({ view: "approved" });
  assert.deepEqual(
    approved.rows.map((r) => [r.channel, r.due]),
    [
      ["linkedin", true],
      ["blog", false],
    ],
    "what goes out first comes first",
  );
  for (const view of ["ideas", "published", "rejected"]) {
    for (const sort of ["title", "-written", "when"])
      assert.equal((await find({ view, sort })).total, 0);
  }
});

test("a piece's page says what stops it and which figures to compare", async () => {
  const { content } = await load();
  const item = await make({ body: [...BODY, "We have 200 engineers."] });
  const detail = (await content.contentDetail(item.id))!;
  assert.match(detail.problems.join(" "), /200 engineers/);
  assert.match(detail.cannotApprove!, /Fix what the rules stop/);
  assert.deepEqual(
    detail.figures.map((f) => [f.figure, f.title, f.inText]),
    [["42%", "Survey", true]],
  );
  assert.deepEqual(detail.notes, ["A stock phrase"]);
  assert.equal(detail.edited, false);
  assert.equal(await content.contentDetail(999_999), null);
});

test("the list says what the page of the piece says: a rule that stops it, and the current fact sheet", async () => {
  const { content } = await load();
  const find = async () =>
    (await content.findContent(parseView({}, { filters: content.CONTENT_FILTERS }))).rows;
  // Passed when it was written, as far as the stored verdict knows.
  const short = await make({ channel: "linkedin", body: ["Too short to say anything."] });
  const fine = await make();
  const rows = await find();
  const of = (id: number) => rows.find((r) => r.id === id)!.problems;
  assert.match(of(short.id).join(), /too short/);
  assert.deepEqual(of(short.id), (await content.contentDetail(short.id))!.problems);
  assert.deepEqual(of(fine.id), []);
});

test("rejected and archived pieces have a tab and can be brought back", async () => {
  const { content } = await load();
  const tab = async (view: string) =>
    content.findContent(parseView({ view }, { filters: content.CONTENT_FILTERS }));
  const item = await make({ scheduled_at: new Date(Date.now() + 86_400_000) });
  await act("reject", { ...version(item), reason: "Too vague" });
  const rejected = await read(item.id);
  assert.match((await act("restore", version(item))).message, /changed elsewhere/);
  assert.match((await act("restore", version(rejected))).message, /waits for approval again/);
  const back = await read(item.id);
  assert.deepEqual(
    [back.status, back.reject_reason, back.scheduled_at],
    ["pending_approval", null, null],
    "without the reason, which would read as why the publisher gave it back",
  );
  assert.match((await act("restore", version(back))).message, /now "needs approval"/);

  await act("archive", version(back));
  const idea = await make({ status: "idea", title: "An idea", slug: null, body: [], guard: null });
  await act("discard", { id: idea.id });
  await make({ status: "draft", slug: "a-draft" });
  const archived = await tab("archived");
  assert.deepEqual([archived.view, archived.total, archived.counts.drafts], ["archived", 2, 1]);
  assert.equal((await tab("drafts")).rows[0].slug, "a-draft");
  assert.match((await act("restore", version(await read(idea.id)))).message, /among the ideas/);
  assert.equal((await read(idea.id)).status, "idea", "an idea has no text that could be approved");
  await act("restore", version(await read(item.id)));
  assert.equal((await read(item.id)).status, "pending_approval");
});

test("the results of a published piece are entered by hand, in whole numbers, for the coach", async () => {
  const { content, store } = await load();
  const { feedback } = await import("@/lib/server/growth/store/metrics");
  const post = await make({ channel: "linkedin", status: "approved" });
  assert.match((await act("results", { id: post.id, clicks: "1" })).message, /now "approved"/);
  await store.markPublished(post.id);
  for (const bad of ["-1", "1.5", "1,200", "many", "9999999999"]) {
    const refused = await act("results", { id: post.id, clicks: bad });
    assert.match(refused.fields!.clicks, /whole number/, bad);
  }
  assert.match((await act("results", { id: post.id })).message, /at least one number/);

  const entered = { impressions: "1200", reactions: "0", comments: "1", clicks: "", views: "7" };
  assert.equal((await act("results", { id: post.id, ...entered })).status, "ok");
  const saved = await read(post.id);
  assert.deepEqual(
    saved.metrics,
    { impressions: 1200, reactions: 0, comments: 1 },
    "zero is a figure, an empty field is not, and a post has no views",
  );
  assert.equal(content.resultWords(saved.metrics), "1,200 impressions, 0 reactions, 1 comment");
  const { contentResults } = await feedback(new Date(Date.now() - 60_000));
  assert.deepEqual(
    contentResults.map((r) => [r.id, r.metrics]),
    [[post.id, saved.metrics]],
    "the coach reads it",
  );
  await act("results", { id: post.id, impressions: "1500", comments: "2" });
  assert.deepEqual((await read(post.id)).metrics, { impressions: 1500, comments: 2 });
});

// ---------------------------------------------------------------------------------------------------------------------
// Demo content. Last, because it fills the database.

test("a demo item cannot be approved, marked as posted or published", async () => {
  const { content, store } = await load();
  const { loadDemoData, clearDemoData } = await import("@/lib/server/growth/demo");
  await loadDemoData();
  try {
    const pending = await store.listContent({ statuses: ["pending_approval"] });
    assert.ok(pending.length >= 2 && pending.every((c) => c.author === store.DEMO_AUTHOR));
    for (const item of pending) {
      const refused = await act("approve", { ...version(item), at: "" });
      assert.match(refused.message, /demo content/);
      assert.equal((await read(item.id)).status, "pending_approval");
    }
    const [post] = await store.listContent({ channel: "linkedin", statuses: ["approved"] });
    assert.match((await act("posted", { id: post.id })).message, /demo content/);
    assert.equal((await read(post.id)).status, "approved");
    assert.match((await content.contentDetail(post.id))!.cannotApprove!, /demo content/);

    // While it is loaded, nothing else goes out either.
    const real = await make({ slug: "a-real-one" });
    const refused = await act("approve", { ...version(real), at: "" });
    assert.match(refused.message, /Demo data is loaded/);

    const { publishItem } = await import("@/lib/server/growth/publish");
    const report = { blog: 0, linkedin: 0, waiting: 0, errors: [] as string[] };
    await publishItem(await read(post.id), report);
    assert.deepEqual([report.linkedin, report.errors.length], [0, 1]);
  } finally {
    await clearDemoData();
  }
});
