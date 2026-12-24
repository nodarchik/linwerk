import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { SettingsPatch } from "@/lib/server/growth/store/settings";
import type { RunPlan } from "@/lib/server/growth/agents/shared";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

before(resetDatabase);
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(
    "truncate growth.content, growth.lessons, growth.playbooks, growth.settings restart identity cascade",
  );
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const load = async () => ({
  marketing: await import("@/lib/server/growth/agents/marketing"),
  store: await import("@/lib/server/growth/store/content"),
  runs: await import("@/lib/server/growth/store/runs"),
});

async function settingsWith(patch: SettingsPatch = {}) {
  const { getSettings, saveSettings } = await import("@/lib/server/growth/store/settings");
  if (Object.keys(patch).length) await saveSettings(patch);
  return getSettings();
}

const auto = { agents: { marketing: { autonomy: "auto" } } } as unknown as SettingsPatch;

/** Runs a plan with one scripted turn per entry (the tool calls of that turn) and a closing sentence. */
async function drive(plan: RunPlan | null, ...turns: [string, unknown][][]) {
  assert.ok(plan, "there is something to do");
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const model = scripted([
    ...turns.map((calls) => reply(calls.map(([name, input]) => call(name, input)))),
    reply("Done."),
  ]);
  const result = await runLoop({
    ...plan,
    deadline: Date.now() + 60_000,
    trigger: "test",
    client: model.client,
  });
  assert.equal(result.status, "ok", result.error);
  const results = turns.flatMap((_, i) => {
    const messages = model.requests[i + 1].messages;
    return messages[messages.length - 1].content as { content: string; is_error?: boolean }[];
  });
  return { result, results, requests: model.requests };
}

const PARAGRAPH =
  "A trial tells you more than an interview because it shows how a person works when the ticket is vague and the reviewer is busy. Give the engineer a real task from the backlog, agree on what done means before the start, and read the pull request the way you would read one from a colleague you already trust.";

const SOURCE = {
  title: "Synthetic delivery survey",
  url: "https://survey.example/report",
  figures: [
    {
      figure: "42%",
      quote: "In the survey, 42% of teams said that a role stayed open for a full quarter.",
    },
  ],
};

const article = (o: Record<string, unknown> = {}) => ({
  idea_id: null,
  title: "How should you run a trial with an outside engineer?",
  slug: "run-a-trial-with-an-outside-engineer",
  summary:
    "What a trial should prove, how long it needs, and the signs that tell you to stop before it costs a quarter.",
  tag: "Buyer guide",
  keyword: "how to run an engineer trial",
  pillar: "buyer-guides",
  blocks: [
    "Run the trial on a real task and decide on the evidence of the work.",
    { h: "Why does the wait matter?" },
    "The synthetic delivery survey of 2026 found that 42% of teams had a role open for a full quarter.",
    { h: "What should the trial prove?" },
    ...Array.from({ length: 16 }, () => PARAGRAPH),
    { list: ["Agree on the task before the start.", "Name the person who reviews the work."] },
    { quote: "Decide on the evidence of the work." },
    "Linwerk engineers start with a risk-free trial, and delivered projects carry a 90-day warranty after launch.",
  ],
  sources: [
    SOURCE,
    { title: "Synthetic contract guide", url: "https://guide.example/trials", figures: [] },
  ],
  ...o,
});

/** The article with one more paragraph. */
const withLine = (line: string, o: Record<string, unknown> = {}) =>
  article({ blocks: [...article().blocks, line], ...o });

const POST = `Most engineer trials test the wrong thing.
They check speed on a small task, and the project fails on questions nobody asked.

Give the person a vague ticket from the real backlog. Then watch what comes back first: code, or a question about what done means.

The question is the better sign, because it is what you will need in the third month.`;

const post = (o: Record<string, unknown> = {}) => ({
  idea_id: null,
  article_slug: null,
  label: "Trials test the wrong thing",
  text: POST,
  pillar: "buyer-guides",
  sources: [],
  ...o,
});

test("the plan saves ideas with pillars, up to what the week needs", async () => {
  const { marketing, store, runs } = await load();
  const settings = await settingsWith();
  await store.createContent({
    channel: "linkedin",
    status: "idea",
    title: "Already open",
    pillar: "delivery-craft",
    body: [],
  });
  await store.createContent({
    channel: "blog",
    status: "published",
    title: "An earlier article",
    slug: "earlier",
    body: ["x"],
  });

  const idea = (channel: string, title: string, o = {}) => ({
    channel,
    pillar: "hiring-economics",
    title,
    keyword: channel === "blog" ? "cost of a vacant engineering role" : null,
    angle: "Argues that the wait costs more than the fee.",
    ...o,
  });
  const { result, results, requests } = await drive(
    await marketing.planRun(settings),
    [
      ["save_idea", idea("blog", "What does an open role cost?", { pillar: "unknown" })],
      ["save_idea", idea("blog", "What does an open role cost?", { keyword: null })],
      ["save_idea", idea("blog", "An earlier article")],
      ["save_idea", idea("blog", "What does an open role cost?")],
      ["save_idea", idea("blog", "One idea too many")],
    ],
    [
      ["save_idea", idea("linkedin", "Second")],
      ["save_idea", idea("linkedin", "Third")],
      ["save_idea", idea("linkedin", "Fourth")],
    ],
  );
  assert.deepEqual(
    results.map((r) => Boolean(r.is_error)),
    [true, true, true, false, true, false, false, true],
  );
  assert.match(results[0].content, /Unknown pillar.*hiring-economics/);
  assert.match(results[1].content, /search question/);
  assert.match(results[2].content, /used already/);
  assert.deepEqual(result.stats, { ideas_saved: 3 });

  const ideas = await store.listContent({ statuses: ["idea"] });
  assert.equal(ideas.length, 4);
  const blog = ideas.find((c) => c.channel === "blog")!;
  assert.equal(blog.pillar, "hiring-economics");
  assert.equal(blog.keyword, "cost of a vacant engineering role");
  assert.equal(blog.summary, "Argues that the wait costs more than the fee.");
  assert.equal(blog.run_id, result.runId);
  assert.equal((await runs.getRun(result.runId))?.kind, "plan");

  // The model sees what exists and only the gap to fill, and the web is available to it.
  const task = requests[0].messages[0].content as string;
  assert.match(task, /1 article idea .*2 post ideas/);
  assert.match(task, /An earlier article/);
  assert.match(task, /Already open/);
  assert.ok(requests[0].tools!.some((t) => "name" in t && t.name === "web_search"));
  assert.match(requests[0].system, /Funded scale-ups hiring engineers/);
  assert.match(requests[0].system, /"ai-in-production"/);

  assert.equal(await marketing.planRun(settings), null, "enough ideas are open");
});

test("the system prompt is the same between runs and carries the playbook; dates stay in the task", async () => {
  const { marketing, store } = await load();
  const { addPlaybook } = await import("@/lib/server/growth/store/learning");
  const settings = await settingsWith();
  await addPlaybook({
    agent: "marketing",
    body: marketing.seedPlaybook,
    change_note: "",
    created_by: "seed",
    activate: true,
  });
  const first = await marketing.blogRun(settings);
  await store.createContent({ channel: "blog", status: "idea", title: "New since then", body: [] });
  const second = await marketing.blogRun(settings);
  assert.equal(first!.system, second!.system);
  assert.notEqual(first!.task, second!.task);
  assert.ok(first!.system.includes(marketing.seedPlaybook));
  assert.ok(!first!.system.includes(String(new Date().getUTCFullYear())));
  assert.ok(marketing.seedPlaybook.split(/\s+/).length < 500);
  assert.doesNotMatch(marketing.seedPlaybook, /%/);
});

test("in review mode an article waits for approval, with slug, minutes and sources, and its idea is used up", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith();
  const idea = await store.createContent({
    channel: "blog",
    status: "idea",
    title: "Trials",
    pillar: "buyer-guides",
    keyword: "engineer trial",
    summary: "The angle of the idea",
    body: [],
  });
  const { results, requests } = await drive(await marketing.blogRun(settings), [
    ["save_article", article({ idea_id: idea.id })],
  ]);
  assert.ok(!results[0].is_error, results[0].content);
  assert.match(requests[0].messages[0].content as string, /The angle of the idea/);

  const [saved] = await store.listContent({ channel: "blog", statuses: ["pending_approval"] });
  assert.equal(saved.slug, "run-a-trial-with-an-outside-engineer");
  const { words } = JSON.parse(results[0].content) as { words: number };
  assert.ok(words > 900 && words < 1100, `${words} words`);
  assert.equal(saved.minutes, 5, "about a thousand words is a five-minute read");
  assert.equal(saved.tag, "Buyer guide");
  assert.equal(saved.pillar, "buyer-guides");
  assert.equal(saved.scheduled_at, null);
  assert.deepEqual(saved.body, article().blocks);
  assert.deepEqual(saved.sources, [
    { title: SOURCE.title, url: SOURCE.url },
    { title: "Synthetic contract guide", url: "https://guide.example/trials" },
  ]);
  assert.equal(saved.guard?.ok, true);
  assert.ok(
    saved.guard!.warnings.some((w) => w.includes("42%") && w.includes(SOURCE.url)),
    "the reviewer is told which figure to compare with which page",
  );
  assert.equal((await store.getContent(idea.id))?.status, "archived");
  assert.equal(await marketing.blogRun(settings), null, "the week's article is written");
});

test("in auto mode an article is approved and scheduled on a later weekday morning without another article", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith({ ...auto, marketing: { blogPerWeek: 2 } });
  const { results } = await drive(await marketing.blogRun(settings), [
    ["save_article", article()],
    ["save_article", article({ slug: "second-article" })],
    ["save_article", article({ slug: "third-article" })],
  ]);
  assert.deepEqual(
    results.map((r) => Boolean(r.is_error)),
    [false, false, true],
  );
  assert.match(results[2].content, /already written/);

  const saved = await store.listContent({ channel: "blog", statuses: ["approved"] });
  assert.equal(saved.length, 2);
  const local = (d: Date, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, ...o }).format(d);
  for (const c of saved) {
    assert.ok(c.scheduled_at! > new Date());
    assert.equal(
      local(c.scheduled_at!, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      "10:00",
    );
    assert.doesNotMatch(local(c.scheduled_at!, { weekday: "short" }), /Sat|Sun/);
  }
  assert.notEqual(saved[0].scheduled_at!.getTime(), saved[1].scheduled_at!.getTime());
  assert.deepEqual(await store.dueToPublish(), [], "nothing goes out before its time");
});

test("an article with unsupported statements is refused with the reason, and a corrected one is saved", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith(auto);
  const cases: [string, unknown, RegExp][] = [
    ["a forbidden term", withLine("We offer a world-class service."), /world-class/],
    ["a company figure", withLine("Linwerk has 150 engineers on its bench."), /150 engineers/],
    [
      "a cited figure turned into Linwerk's own",
      withLine("At Linwerk, 42% of trials end early."),
      /sentence about Linwerk/,
    ],
    ["a founding date", withLine("Linwerk was founded in 2021."), /founded in 2021/],
    ["a certification", withLine("Linwerk is ISO 27001 certified."), /iso 27001/],
    [
      "a figure without a source",
      withLine("Another 37% never recover."),
      /"37%" has no cited source/,
    ],
    [
      "a figure in the title",
      article({ title: "Why do 63% of trials fail?" }),
      /"63%" has no cited source/,
    ],
    [
      "a statistic in words",
      withLine("Some seventy per cent of projects slip."),
      /statistic in words/,
    ],
    [
      "a client story",
      withLine("We recently helped a fintech replace its ledger."),
      /client story/,
    ],
    [
      "a quote that does not contain the figure",
      article({
        sources: [
          { ...SOURCE, figures: [{ figure: "42%", quote: "Many teams said a role stayed open." }] },
        ],
      }),
      /does not contain that figure/,
    ],
    [
      "a figure close to the cited one",
      withLine("In the worst case it was 142% over."),
      /"142%" has no cited source/,
    ],
    ["no sources", article({ sources: [] }), /No sources/],
    ["markdown", withLine("This is **important** to know."), /Markdown/],
    ["too short", article({ blocks: article().blocks.slice(0, 6) }), /at least 600/],
  ];
  const { results } = await drive(
    await marketing.blogRun(settings),
    cases.map(([, input]) => ["save_article", input] as [string, unknown]),
    [["save_article", article()]],
  );
  cases.forEach(([what, , expected], i) => {
    assert.equal(results[i].is_error, true, what);
    assert.match(results[i].content, expected, what);
  });
  assert.ok(!results[cases.length].is_error, results[cases.length].content);
  assert.equal((await store.listContent()).length, 1, "nothing was kept from the refused ones");
});

test("figures are recognised however they are written; names, years and approved facts are not figures", async () => {
  const { marketing } = await load();
  const settings = await settingsWith();
  const source = {
    ...SOURCE,
    figures: [
      ...SOURCE.figures,
      { figure: "€40,000", quote: "The median cost was €40,000 per role." },
      { figure: "30-45%", quote: "Estimates ranged from 30-45% across sectors." },
    ],
  };
  const { results } = await drive(await marketing.blogRun(settings), [
    [
      "save_article",
      withLine(
        "Since the survey of 2026, the cost is put at 40k euros and the range at 30% to 45%, or 42 per cent in B2B teams on HTTP/2. A 90-day warranty is common. The rule has applied since 2018.",
        { sources: [source] },
      ),
    ],
  ]);
  assert.ok(!results[0].is_error, results[0].content);
});

test("a taken or malformed slug is refused", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith();
  await store.createContent({
    channel: "blog",
    status: "archived",
    title: "Old",
    slug: "old-article",
    body: ["x"],
  });
  const { results } = await drive(await marketing.blogRun(settings), [
    ["save_article", article({ slug: "old-article" })],
    ["save_article", article({ slug: "agency-launch" })],
    ["save_article", article({ slug: "Not A Slug" })],
    ["save_article", article({ idea_id: 9999 })],
  ]);
  assert.ok(results.every((r) => r.is_error));
  assert.match(results[0].content, /"old-article" is taken/);
  assert.match(
    results[1].content,
    /"agency-launch" is taken/,
    "the articles built into the website count too",
  );
  assert.match(results[2].content, /lowercase words/);
  assert.match(results[3].content, /no open blog idea/);
  assert.equal(await store.contentSince("blog", new Date(0)), 0);
});

test("LinkedIn posts wait for a person even in auto mode, and one is built on the latest article", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith(auto);
  const written = await store.createContent({
    channel: "blog",
    status: "approved",
    title: "What does a vacant role cost?",
    slug: "vacant-role-cost",
    summary: "Summary",
    body: ["The survey found that 42% of teams wait a quarter."],
    sources: [{ title: SOURCE.title, url: SOURCE.url }],
  });
  await store.markPublished(written.id);
  const idea = await store.createContent({
    channel: "linkedin",
    status: "idea",
    title: "An idea",
    summary: "Angle",
    body: [],
  });

  const plan = await marketing.linkedinRun(settings);
  assert.match(plan!.task, /Write 3 LinkedIn posts/);
  assert.match(plan!.task, /https:\/\/linwerk\.com\/blog\/vacant-role-cost/);
  assert.match(plan!.system, /the Linwerk company page/);

  const cited = `${POST}\n\nThe survey put it at 42% of teams.\n\nhttps://linwerk.com/blog/vacant-role-cost`;
  const { results } = await drive(plan, [
    ["save_post", post({ text: cited })],
    ["save_post", post({ text: cited, article_slug: "vacant-role-cost" })],
    ["save_post", post({ idea_id: idea.id })],
    ["save_post", post({ label: "Third" })],
    ["save_post", post({ label: "Fourth" })],
  ]);
  assert.deepEqual(
    results.map((r) => Boolean(r.is_error)),
    [true, false, false, false, true],
  );
  assert.match(
    results[0].content,
    /"42%" has no cited source/,
    "the figure is supported only by the article",
  );
  assert.match(results[1].content, /approved by a person, whatever the autonomy/);

  const posts = await store.listContent({
    channel: "linkedin",
    statuses: ["pending_approval", "approved", "published"],
  });
  assert.equal(posts.length, 3);
  assert.ok(
    posts.every(
      (p) => p.status === "pending_approval" && p.scheduled_at === null && p.guard?.needsReview,
    ),
  );
  const built = posts.find((p) => p.sources.length)!;
  assert.deepEqual(built.body, [cited]);
  assert.equal(built.sources[0].url, "https://linwerk.com/blog/vacant-role-cost");
  assert.equal((await store.getContent(idea.id))?.status, "archived");
  assert.equal(await marketing.linkedinRun(settings), null, "the week's posts are written");

  // Next week, with no newer article, the same one is not used again.
  const { q } = await import("@/lib/server/growth/db");
  await q(
    "update growth.content set created_at = created_at - interval '8 days' where channel = 'linkedin'",
  );
  const next = await marketing.linkedinRun(settings);
  assert.ok(next);
  assert.doesNotMatch(next.task, /most recently published article/);
});

test("a LinkedIn post that breaks a rule is refused with the reason", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith();
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ text: `${POST}\n\n#one #two #three #four` }, /hashtags/],
    [{ text: `${POST}\n\nLinwerk has delivered 300 projects.` }, /300 projects/],
    [{ text: `${POST}\n\nOne of our clients learned this late.` }, /client story/],
    [{ text: `${POST}\n\nRepost this if you agree.` }, /likes, comments/],
    [{ text: `${POST}\n\n🚀🚀🚀` }, /emoji/],
    [{ text: `${POST}\n\nhttps://linwerk.com/blog/does-not-exist` }, /not a published article/],
    [{ article_slug: "does-not-exist" }, /no published article/],
    [{ pillar: "nope" }, /Unknown pillar/],
  ];
  const { results } = await drive(
    await marketing.linkedinRun(settings),
    cases.map(([o]) => ["save_post", post(o)] as [string, unknown]),
  );
  cases.forEach(([, expected], i) => {
    assert.equal(results[i].is_error, true);
    assert.match(results[i].content, expected);
  });
  assert.equal((await store.listContent({ channel: "linkedin" })).length, 0);
});

test("a rejected piece reopens the week, and its reason reaches the next run", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith();
  const c = await store.createContent({
    channel: "blog",
    status: "pending_approval",
    title: "Too salesy",
    slug: "a",
    body: ["x"],
  });
  assert.equal(await marketing.blogRun(settings), null);
  await store.setContentStatus(c.id, "rejected", { reason: "Reads like a brochure" });
  const plan = await marketing.blogRun(settings);
  assert.match(plan!.task, /Reads like a brochure/);

  const none = {
    ...settings,
    marketing: { ...settings.marketing, blogPerWeek: 0, linkedinPerWeek: 0 },
  };
  assert.equal(await marketing.planRun(none), null);
  assert.equal(await marketing.blogRun(none), null);
  assert.equal(await marketing.linkedinRun(none), null);
});

test("a quota belongs to the calendar week in the team's time zone", async () => {
  const { marketing, store } = await load();
  const { q } = await import("@/lib/server/growth/db");
  for (const timezone of ["Asia/Tbilisi", "America/New_York"]) {
    const settings = { ...(await settingsWith()), timezone };
    const c = await store.createContent({
      channel: "blog",
      status: "published",
      title: "This week",
      slug: null,
      body: ["x"],
    });
    const move = (offset: string) =>
      q(
        `update growth.content set created_at = (date_trunc('week', now() at time zone $2) at time zone $2) + $3::interval where id = $1`,
        [c.id, timezone, offset],
      );
    await move("0 seconds");
    assert.equal(
      await marketing.blogRun(settings),
      null,
      "written on Monday at midnight counts for this week",
    );
    await move("-1 second");
    assert.ok(await marketing.blogRun(settings), "written a second earlier belongs to last week");
  }
});

test("the tools' schemas are closed, including the article's blocks", async () => {
  const { marketing } = await load();
  const { strictSchema } = await import("@/lib/server/growth/llm/tools");
  const settings = await settingsWith();
  const plans = [
    await marketing.planRun(settings),
    await marketing.blogRun(settings),
    await marketing.linkedinRun(settings),
  ];
  const open: string[] = [];
  const walk = (node: unknown, path: string) => {
    if (typeof node !== "object" || node === null) return;
    const o = node as Record<string, unknown>;
    if (o.type === "object") {
      const keys = Object.keys(o.properties as object);
      if (o.additionalProperties !== false || (o.required as string[]).length !== keys.length)
        open.push(path);
    }
    for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
  };
  for (const tool of plans.flatMap((p) => p!.tools)) walk(strictSchema(tool.input), tool.name);
  assert.deepEqual(open, []);
});
