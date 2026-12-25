import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { ARTICLES } from "@/data/articles";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { ContentStatus } from "@/lib/growth/types";
import { connectTestDatabase, resetDatabase, TEST_DB } from "./helpers";

const TOKEN = "test-secret-token";
const AUTHOR = "urn:li:organization:12345";

function withLinkedIn() {
  process.env.LINKEDIN_ACCESS_TOKEN = TOKEN;
  process.env.LINKEDIN_AUTHOR_URN = AUTHOR;
}

interface Sent {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  body: Record<string, unknown> & { commentary: string };
}

/** A LinkedIn that answers from a script, one answer per call; the last one repeats. */
function fakeLinkedIn(...answers: (() => Response | Promise<Response>)[]) {
  const sent: Sent[] = [];
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    sent.push({
      url: String(url),
      init,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(String(init.body)),
    });
    return answers[Math.min(sent.length, answers.length) - 1]();
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const created =
  (id = "urn:li:share:111") =>
  () =>
    new Response(null, { status: 201, headers: { "x-restli-id": id } });
const refused = (status: number, message: string) => () =>
  new Response(JSON.stringify({ status, message }), { status });

before(resetDatabase);

beforeEach(async () => {
  connectTestDatabase();
  delete process.env.LINKEDIN_ACCESS_TOKEN;
  delete process.env.LINKEDIN_AUTHOR_URN;
  delete process.env.LINKEDIN_API_VERSION;
  const { q } = await import("@/lib/server/growth/db");
  await q("delete from growth.content");
  await q("delete from growth.events");
  await q("delete from growth.kv");
});

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

async function add(
  channel: "blog" | "linkedin",
  o: {
    status?: ContentStatus;
    slug?: string | null;
    title?: string;
    text?: string;
    scheduled_at?: Date;
    author?: string;
  } = {},
) {
  const { createContent } = await import("@/lib/server/growth/store/content");
  return createContent({
    channel,
    status: o.status ?? "approved",
    title: o.title ?? `Test ${channel} piece`,
    slug: o.slug === undefined ? (channel === "blog" ? "test-article" : null) : o.slug,
    body: [o.text ?? "A synthetic paragraph."],
    scheduled_at: o.scheduled_at,
    author: o.author,
  });
}

const row = async (id: number) =>
  (await (await import("@/lib/server/growth/store/content")).getContent(id))!;

const events = async () =>
  (await (await import("@/lib/server/growth/store/runs")).listEvents()).map((e) => e.type);

async function publish(o: Parameters<typeof import("@/lib/server/growth/publish").publishDue>[1]) {
  const { publishDue } = await import("@/lib/server/growth/publish");
  return publishDue(DEFAULT_SETTINGS, o);
}

test("every reserved character of the little text format is escaped", async () => {
  const { escapeLittleText } = await import("@/lib/server/growth/publish/linkedin");
  for (const c of ["|", "{", "}", "@", "[", "]", "(", ")", "<", ">", "#", "\\", "*", "_", "~"]) {
    assert.equal(escapeLittleText(`a ${c} b`), `a \\${c} b`, c);
  }
  assert.equal(escapeLittleText("f(x) = [y]_z"), "f\\(x\\) = \\[y\\]\\_z");
  const plain = "Plain text, with: punctuation! 50% & more?\n\nSecond line. ქართული";
  assert.equal(escapeLittleText(plain), plain);
});

test("hashtags stay hashtags and other # signs stay text", async () => {
  const { escapeLittleText } = await import("@/lib/server/growth/publish/linkedin");
  assert.equal(
    escapeLittleText("#hiring now (#remote) #Node22\n#ქართული"),
    "#hiring now \\(#remote\\) #Node22\n#ქართული",
  );
  assert.equal(escapeLittleText("#open_source"), "{hashtag|\\#|open\\_source}");
  assert.equal(escapeLittleText("C# and ticket #42 ##"), "C\\# and ticket \\#42 \\#\\#");
});

test("a URL is escaped where it must be and its fragment is not taken for a hashtag", async () => {
  const { escapeLittleText } = await import("@/lib/server/growth/publish/linkedin");
  assert.equal(
    escapeLittleText("See https://example.com/a_b/#part?q=(1)"),
    "See https://example.com/a\\_b/\\#part?q=\\(1\\)",
  );
});

test("a post is sent in the shape LinkedIn asks for and its id comes from the header", async () => {
  const { publishLinkedInPost, hasLinkedIn } = await import("@/lib/server/growth/publish/linkedin");
  assert.equal(hasLinkedIn(), false);
  await assert.rejects(publishLinkedInPost("x", { fetch: fakeLinkedIn(created()).fetch }));
  withLinkedIn();
  assert.equal(hasLinkedIn(), true);
  process.env.LINKEDIN_API_VERSION = "202601";

  const li = fakeLinkedIn(created("urn:li:share:999"));
  const post = await publishLinkedInPost("Hello (world) #testing", { fetch: li.fetch });

  assert.deepEqual(post, {
    id: "urn:li:share:999",
    url: "https://www.linkedin.com/feed/update/urn:li:share:999/",
  });
  assert.equal(li.sent[0].url, "https://api.linkedin.com/rest/posts");
  assert.equal(li.sent[0].init.method, "POST");
  assert.deepEqual(li.sent[0].headers, {
    Authorization: `Bearer ${TOKEN}`,
    "LinkedIn-Version": "202601",
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  });
  assert.deepEqual(li.sent[0].body, {
    author: AUTHOR,
    commentary: "Hello \\(world\\) #testing",
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  });
});

test("the default version is a few months old, and an unserved one falls back", async () => {
  const { linkedInVersions, publishLinkedInPost } =
    await import("@/lib/server/growth/publish/linkedin");
  assert.deepEqual(linkedInVersions(new Date("2026-12-31T23:00:00Z")), [
    "202609",
    "202608",
    "202607",
  ]);
  assert.deepEqual(linkedInVersions(new Date("2027-02-01T00:00:00Z")), [
    "202611",
    "202610",
    "202609",
  ]);

  withLinkedIn();
  const li = fakeLinkedIn(refused(426, "Requested version is not active"), created());
  await publishLinkedInPost("x", { fetch: li.fetch });
  const [first, second] = li.sent.map((s) => s.headers["LinkedIn-Version"]);
  assert.deepEqual([first, second], linkedInVersions().slice(0, 2));

  // A version that was chosen on purpose is not swapped for another.
  process.env.LINKEDIN_API_VERSION = "202001";
  const fixed = fakeLinkedIn(refused(426, "Requested version is not active"));
  await assert.rejects(publishLinkedInPost("x", { fetch: fixed.fetch }), /426/);
  assert.equal(fixed.sent.length, 1);
});

test("a refusal carries LinkedIn's status and message but never the token", async () => {
  const { publishLinkedInPost, LinkedInError } =
    await import("@/lib/server/growth/publish/linkedin");
  withLinkedIn();
  const li = fakeLinkedIn(refused(401, `Invalid access token ${TOKEN}`));
  await assert.rejects(publishLinkedInPost("x", { fetch: li.fetch }), (err: unknown) => {
    assert.ok(err instanceof LinkedInError);
    assert.equal(err.status, 401);
    assert.equal(err.maybePosted, false);
    assert.match(err.message, /401.*Invalid access token/);
    assert.ok(!`${err.message}${err.stack}`.includes(TOKEN));
    return true;
  });

  for (const answer of [
    refused(500, "Server error"),
    () => new Response(null, { status: 201 }),
    () => Promise.reject(new Error("socket hang up")),
  ]) {
    await assert.rejects(
      publishLinkedInPost("x", { fetch: fakeLinkedIn(answer).fetch }),
      (err: unknown) => err instanceof LinkedInError && err.maybePosted,
    );
  }
});

test("a due article is published once and its pages are refreshed", async () => {
  const due = await add("blog");
  const later = await add("blog", { slug: "later", scheduled_at: new Date("2999-01-01") });
  const draft = await add("blog", { slug: "draft", status: "pending_approval" });
  const paths: string[] = [];

  const report = await publish({ revalidate: (p) => paths.push(p) });

  assert.deepEqual(report, { blog: 1, linkedin: 0, waiting: 0, errors: [] });
  assert.equal((await row(due.id)).status, "published");
  assert.ok((await row(due.id)).published_at);
  assert.equal((await row(later.id)).status, "approved");
  assert.equal((await row(draft.id)).status, "pending_approval");
  assert.deepEqual(paths, ["/blog/test-article", "/blog", "/"]);
  assert.deepEqual(await events(), ["content.published"]);

  assert.equal((await publish({ revalidate: (p) => paths.push(p) })).blog, 0);

  // The given moment decides what is due.
  assert.equal((await publish({ now: new Date("3000-01-01"), revalidate: () => {} })).blog, 1);
  assert.equal((await row(later.id)).status, "published");
});

test("the run after a publication refreshes the article's pages once more, and then nobody does", async () => {
  const { q } = await import("@/lib/server/growth/db");
  const refreshed = async (report?: { errors: string[] }) => {
    const paths: string[] = [];
    const done = await publish({
      revalidate: (p) => {
        paths.push(p);
        if (report) throw new Error("no cache");
      },
    });
    report?.errors.push(...done.errors);
    return paths;
  };
  const pages = (slug: string) => [`/blog/${slug}`, "/blog", "/"];
  await add("blog");
  await add("blog", { slug: "second-article" });
  await add("blog", { slug: "of-the-demo", status: "published", author: "Demo data" });
  const both = [...pages("test-article"), ...pages("second-article")];
  assert.deepEqual(await refreshed(), both, "as they go out");
  assert.deepEqual(await refreshed(), both, "in case the function was cut off before it answered");
  // An expired page has no copy to show while the database is down, so it must not be expired without need.
  for (let i = 0; i < 3; i++) assert.deepEqual(await refreshed(), []);

  // One that goes out while another is owed does not push it off the list, and a failure is not repeated for ever.
  await add("blog", { slug: "third-article" });
  await refreshed();
  await add("blog", { slug: "fourth-article" });
  assert.deepEqual(await refreshed(), [...pages("third-article"), ...pages("fourth-article")]);
  const report = { errors: [] as string[] };
  await refreshed(report);
  assert.match(report.errors[0], /^fourth-article: published, but \/blog\/fourth-article was not/);
  assert.deepEqual(await refreshed(), []);

  // The list cannot be cleared: the database is in trouble, and nothing is expired.
  await add("blog", { slug: "fifth-article" });
  await refreshed();
  await q(`create function growth.refuse() returns trigger language plpgsql as
    $$ begin raise exception 'read-only'; end $$`);
  await q(`create trigger refuse before update on growth.kv for each row
    when (old.key = 'publish:refresh') execute function growth.refuse()`);
  try {
    assert.deepEqual(await refreshed(), []);
  } finally {
    await q("drop function growth.refuse() cascade");
  }
  assert.deepEqual(await refreshed(), pages("fifth-article"));
});

test("publishing works outside a Next request", async () => {
  const item = await add("blog");
  const report = await publish({});
  assert.deepEqual(report.errors, []);
  assert.equal((await row(item.id)).status, "published");
});

test("an article the site could not show is handed back instead of published", async () => {
  const taken = await add("blog", { slug: ARTICLES[0].slug });
  const nameless = await add("blog", { slug: null });
  const report = await publish({ revalidate: () => {} });
  assert.equal(report.blog, 0);
  assert.equal(report.errors.length, 2);
  for (const item of [taken, nameless]) {
    assert.equal((await row(item.id)).status, "pending_approval");
    assert.match((await row(item.id)).reject_reason!, /slug/);
  }
});

test("a piece whose claim has left the fact sheet since it was approved is handed back", async () => {
  const { getSettings, saveSettings } = await import("@/lib/server/growth/store/settings");
  const { facts } = await getSettings();
  const claim = "Linwerk has 150+ specialists";
  await saveSettings({ facts: { ...facts, approvedClaims: [...facts.approvedClaims, claim] } });
  const text = `${claim}.`;
  withLinkedIn();
  const li = fakeLinkedIn(created());
  const before = await add("blog", { text });
  assert.equal((await publish({ revalidate: () => {} })).blog, 1);
  assert.equal((await row(before.id)).status, "published");

  await saveSettings({ facts });
  const article = await add("blog", { slug: "second", text });
  const post = await add("linkedin", { text });
  const plain = await add("blog", { slug: "third" });
  const report = await publish({ fetch: li.fetch, revalidate: () => {} });
  assert.deepEqual([report.blog, report.linkedin, li.sent.length], [1, 0, 0]);
  assert.equal((await row(plain.id)).status, "published");
  for (const { id } of [article, post]) {
    const held = await row(id);
    assert.equal(held.status, "pending_approval");
    assert.match(held.reject_reason!, /fact sheet no longer carries/);
  }
});

test("without credentials a LinkedIn post waits, and does not hold up articles", async () => {
  const posts = [];
  for (let i = 0; i < 7; i++) posts.push(await add("linkedin"));
  const article = await add("blog");
  const li = fakeLinkedIn(created());

  const report = await publish({ fetch: li.fetch, revalidate: () => {} });

  assert.deepEqual(report, { blog: 1, linkedin: 0, waiting: 7, errors: [] });
  assert.equal(li.sent.length, 0);
  assert.equal((await row(posts[0].id)).status, "approved");
  assert.equal((await row(article.id)).status, "published");
});

test("with credentials an approved post goes out and an unapproved one does not", async () => {
  withLinkedIn();
  const post = await add("linkedin", { text: "Shipping news (test) #engineering" });
  const unapproved = await add("linkedin", { status: "pending_approval" });
  const li = fakeLinkedIn(created("urn:li:share:222"));

  const report = await publish({ fetch: li.fetch });

  assert.deepEqual(report, { blog: 0, linkedin: 1, waiting: 0, errors: [] });
  assert.equal(li.sent.length, 1);
  assert.equal(li.sent[0].body.commentary, "Shipping news \\(test\\) #engineering");
  const stored = await row(post.id);
  assert.equal(stored.status, "published");
  assert.equal(stored.external_id, "urn:li:share:222");
  assert.equal(stored.external_url, "https://www.linkedin.com/feed/update/urn:li:share:222/");
  assert.equal((await row(unapproved.id)).status, "pending_approval");
  assert.deepEqual(await events(), ["content.published"]);
});

test("a failed post is handed back with the reason, the next one still goes out", async () => {
  withLinkedIn();
  const bad = await add("linkedin", { title: "First" });
  const good = await add("linkedin", { title: "Second" });
  const li = fakeLinkedIn(refused(422, "Duplicate content"), created());

  const report = await publish({ fetch: li.fetch });

  assert.equal(report.linkedin, 1);
  assert.equal(report.errors.length, 1);
  assert.match(report.errors[0], /First.*422.*Duplicate content/);
  const failed = await row(bad.id);
  assert.equal(failed.status, "pending_approval");
  assert.match(failed.reject_reason!, /Duplicate content/);
  assert.doesNotMatch(failed.reject_reason!, /check LinkedIn/);
  assert.equal((await row(good.id)).status, "published");
  assert.ok((await events()).includes("content.failed"));

  await publish({ fetch: li.fetch });
  assert.equal(li.sent.length, 2, "it is not tried again until a person approves it");

  const { setContentStatus } = await import("@/lib/server/growth/store/content");
  await setContentStatus(bad.id, "approved");
  assert.equal((await publish({ fetch: li.fetch })).linkedin, 1);
});

test("a post that may have gone through says so", async () => {
  withLinkedIn();
  const item = await add("linkedin");
  const li = fakeLinkedIn(() => Promise.reject(new Error("timeout")));
  await publish({ fetch: li.fetch });
  assert.equal((await row(item.id)).status, "pending_approval");
  assert.match((await row(item.id)).reject_reason!, /check LinkedIn before approving/);
});

test("a run that was cut off mid-post does not post the same piece again", async () => {
  withLinkedIn();
  const item = await add("linkedin");
  const { kvSet } = await import("@/lib/server/growth/db");
  await kvSet(`publish:linkedin:${item.id}`, { startedAt: "2026-12-01T00:00:00Z" });
  const li = fakeLinkedIn(created());

  const report = await publish({ fetch: li.fetch });

  assert.equal(li.sent.length, 0);
  assert.equal(report.errors.length, 1);
  assert.equal((await row(item.id)).status, "pending_approval");
  assert.match((await row(item.id)).reject_reason!, /did not finish/);

  // A person who checked and approved again gets it posted.
  const { setContentStatus } = await import("@/lib/server/growth/store/content");
  await setContentStatus(item.id, "approved");
  assert.equal((await publish({ fetch: li.fetch })).linkedin, 1);
});

test("a post withdrawn while it was going out is reported with its address", async () => {
  withLinkedIn();
  const item = await add("linkedin");
  const li = fakeLinkedIn(async () => {
    const { setContentStatus } = await import("@/lib/server/growth/store/content");
    await setContentStatus(item.id, "rejected");
    return created("urn:li:share:333")();
  });

  const report = await publish({ fetch: li.fetch });

  assert.equal(report.linkedin, 0);
  assert.match(report.errors[0], /urn:li:share:333/);
  assert.equal((await row(item.id)).status, "rejected");
  assert.deepEqual(await events(), ["content.failed"]);
});

test("nothing is published while another run holds the lease or the switch is on", async () => {
  withLinkedIn();
  const article = await add("blog");
  const post = await add("linkedin");
  const li = fakeLinkedIn(created());
  const { acquireLease, releaseLease } = await import("@/lib/server/growth/store/runs");

  assert.ok(await acquireLease("publish", 60));
  const held = await publish({ fetch: li.fetch });
  assert.ok(held.skipped);
  assert.equal(held.blog + held.linkedin, 0);
  await releaseLease("publish");

  const { publishDue } = await import("@/lib/server/growth/publish");
  const killed = await publishDue({ ...DEFAULT_SETTINGS, killSwitch: true }, { fetch: li.fetch });
  assert.match(killed.skipped!, /kill switch/);

  // Thrown in the database after the caller read its settings.
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  await saveSettings({ killSwitch: true });
  assert.match((await publish({ fetch: li.fetch })).skipped!, /kill switch/);
  await saveSettings({ killSwitch: false });

  assert.equal(li.sent.length, 0);
  assert.equal((await row(article.id)).status, "approved");
  assert.equal((await row(post.id)).status, "approved");
  assert.ok(await acquireLease("publish", 60), "the lease is given back");
});

test("the demo's content is never due, never published and never on the site", async () => {
  withLinkedIn();
  const { clearDemoData } = await import("@/lib/server/growth/demo");
  const { q } = await import("@/lib/server/growth/db");
  const store = await import("@/lib/server/growth/store/content");
  const { publishItem } = await import("@/lib/server/growth/publish");
  const li = fakeLinkedIn(created());
  // The worst case: someone approved demo pieces for today, and the article has an address.
  const article = await add("blog", { slug: "demo-article", author: store.DEMO_AUTHOR });
  const post = await add("linkedin", { author: store.DEMO_AUTHOR });
  const real = await add("blog", { slug: "real" });
  const revalidate = () => assert.fail("no page may be refreshed for a demo piece");
  const ids = (items: { id: number }[]) => items.map((i) => i.id);

  assert.deepEqual(ids(await store.dueToPublish(100)), [real.id]);
  assert.deepEqual(ids(await store.dueBy(new Date("2999-01-01"))), [real.id]);

  // Handed over directly, past the queue.
  const report = { blog: 0, linkedin: 0, waiting: 0, errors: [] as string[] };
  for (const item of [article, post]) {
    await publishItem(item, report, { fetch: li.fetch, revalidate });
    assert.equal((await row(item.id)).status, "approved");
  }
  assert.equal(report.blog + report.linkedin, 0);
  assert.equal(report.errors.length, 2);
  assert.match(report.errors[0], /demo content is never published/);
  assert.equal(li.sent.length, 0);

  // Marked as published by some other way, it still does not show on the site.
  await q("update growth.content set status = 'published', published_at = now()");
  assert.deepEqual(ids(await store.publishedPosts()), [real.id]);
  assert.equal(await store.publishedPost("demo-article"), null);

  // The mark is the demo module's own: what it calls demo content is exactly these pieces.
  await clearDemoData();
  assert.deepEqual(ids(await store.listContent()), [real.id]);
});

test("published database articles are listed with the built-in ones, newest first", async () => {
  const { findPost, listArticles } = await import("@/lib/server/growth/blog");
  const { q } = await import("@/lib/server/growth/db");
  const publishedOn = async (slug: string, at: string, title = slug) => {
    const item = await add("blog", { slug, title, status: "published", text: "word ".repeat(660) });
    await q("update growth.content set published_at = $2 where id = $1", [item.id, at]);
  };
  await publishedOn("newest", "2026-12-01T10:00:00Z");
  await publishedOn("oldest", "2026-10-01T10:00:00Z");
  // 22:00 UTC is already the next day in Tbilisi.
  await publishedOn("between", "2026-11-04T22:00:00Z");
  await publishedOn(ARTICLES[0].slug, "2026-12-20T10:00:00Z", "An impostor");
  await add("blog", { slug: "not-yet" });
  await add("linkedin", { status: "published" });

  const all = await listArticles();

  assert.deepEqual(
    all.map((a) => a.slug),
    ["newest", ARTICLES[1].slug, "between", ARTICLES[0].slug, "oldest"],
  );
  assert.ok(!all.some((a) => a.title === "An impostor"));
  const newest = all[0];
  assert.equal(newest.date, "1 December 2026");
  assert.equal(all[2].date, "5 November 2026");
  assert.equal(newest.minutes, 3);
  assert.match(newest.img, /^\/blog\/(agency-launch|going-digital)\.webp$/);
  assert.equal(newest.summary.length, 200);

  const found = await findPost("newest");
  assert.deepEqual(found?.article, newest);
  assert.deepEqual(found?.publishedAt, new Date("2026-12-01T10:00:00Z"));
  assert.equal((await findPost(ARTICLES[0].slug))?.article, ARTICLES[0]);
  assert.equal(await findPost("not-yet"), undefined);
});

test("a database article keeps its own details and drops blocks the page cannot render", async () => {
  const { articleFromContent } = await import("@/lib/server/growth/blog");
  const item = await add("blog", { slug: "shaped" });
  const article = articleFromContent({
    ...item,
    tag: "Audits",
    minutes: 6,
    summary: "Short.",
    published_at: new Date("2026-11-03T08:00:00Z"),
    body: ["Text", { h: "Heading" }, { nonsense: 1 } as never, { list: ["a"] }, { quote: "q" }],
  });
  assert.deepEqual(article.body, ["Text", { h: "Heading" }, { list: ["a"] }, { quote: "q" }]);
  assert.deepEqual(
    [article.tag, article.minutes, article.summary, article.date],
    ["Audits", 6, "Short.", "3 November 2026"],
  );
  assert.equal(articleFromContent(item).img, article.img, "the cover follows from the slug");
});

test("without a database only the built-in articles show", async (t) => {
  const { articlesInAnyCase, findPost, listArticles } = await import("@/lib/server/growth/blog");
  await add("blog", { slug: "hidden", status: "published" });
  const warn = t.mock.method(console, "warn", () => {});
  delete process.env.DATABASE_URL;
  try {
    assert.deepEqual(await listArticles(), [...ARTICLES].reverse());
    assert.deepEqual(await articlesInAnyCase(), [...ARTICLES].reverse());
    assert.equal(await findPost("hidden"), undefined);
    assert.equal(warn.mock.callCount(), 0, "an absent database is not worth a warning");
  } finally {
    process.env.DATABASE_URL = TEST_DB;
  }
});

// Next keeps the last good copy of a page when a refresh throws, and replaces it when the refresh succeeds.
test("a failing database fails the refresh instead of emptying the blog", async (t) => {
  const { articlesInAnyCase, findPost, listArticles } = await import("@/lib/server/growth/blog");
  const { default: sitemap } = await import("@/app/sitemap");
  const { q } = await import("@/lib/server/growth/db");
  await add("blog", { slug: "live", status: "published" });
  await q("update growth.content set published_at = now()");
  const warn = t.mock.method(console, "warn", () => {});

  await q("alter table growth.content rename to content_away");
  try {
    for (const read of [listArticles, sitemap, () => findPost("live")])
      await assert.rejects(async () => read(), /content/);
    assert.equal((await findPost(ARTICLES[0].slug))?.article, ARTICLES[0]);

    // A page that has other things to show opens all the same.
    for (let i = 0; i < 2; i++)
      assert.deepEqual(await articlesInAnyCase(), [...ARTICLES].reverse());
    assert.equal(warn.mock.callCount(), 1, "one warning, not one per request");

    // A build has no older copy to keep, and must not fail with the database.
    process.env.NEXT_PHASE = "phase-production-build";
    assert.deepEqual(await listArticles(), [...ARTICLES].reverse());
  } finally {
    delete process.env.NEXT_PHASE;
    await q("alter table growth.content_away rename to content");
  }
  assert.equal((await listArticles()).length, ARTICLES.length + 1);
});

test("a database that does not answer does not hold the page", async (t) => {
  const { articlesInAnyCase, listArticles } = await import("@/lib/server/growth/blog");
  const { getPool } = await import("@/lib/server/db");
  t.mock.method(console, "warn", () => {});
  const locker = await getPool().connect();
  try {
    await locker.query("begin");
    await locker.query("lock table growth.content in access exclusive mode");
    const started = Date.now();
    const [strict, lenient] = await Promise.allSettled([listArticles(), articlesInAnyCase()]);
    assert.equal(strict.status, "rejected");
    assert.equal(lenient.status === "fulfilled" && lenient.value.length, ARTICLES.length);
    assert.ok(Date.now() - started < 8000);
  } finally {
    await locker.query("rollback");
    locker.release();
  }
});

test("no claim is put together from a title, a summary and the items of a list", async () => {
  const { claimsOf } = await import("@/lib/server/growth/publish/claims");
  const item = await add("blog", { slug: "separate-pieces", title: "Ship with less risk" });
  const { facts } = DEFAULT_SETTINGS;
  const summary = "Free teams from releases";
  const list = { list: ["Less risk", "Free evenings", "A bench of 40", "Engineers who sleep"] };
  assert.deepEqual(await claimsOf({ ...item, summary, body: [list] }, facts), []);
  assert.match(
    (await claimsOf({ ...item, summary, body: ["A trial that is risk\nfree."] }, facts)).join(),
    /"risk free" is on the list/,
  );
});
