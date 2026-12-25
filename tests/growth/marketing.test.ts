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

let fetches = 0;
/** A page opened with web_fetch, as it stands in the model's own message. */
const opened = (url: string, text: string) => {
  const id = `srvtoolu_${++fetches}`;
  return [
    { type: "server_tool_use", id, name: "web_fetch", input: { url } },
    {
      type: "web_fetch_tool_result",
      tool_use_id: id,
      content: {
        type: "web_fetch_result",
        url,
        retrieved_at: null,
        content: {
          type: "document",
          title: null,
          citations: null,
          source: { type: "text", media_type: "text/plain", data: text },
        },
      },
    },
  ];
};

/** The pages the sources of these tests stand for. */
const PAGES = [
  ...opened(
    "https://survey.example/report",
    "Synthetic delivery survey\n\nIn the survey, 42% of teams said that a role\nstayed open for a full quarter. The median cost was €40,000 per role. Estimates ranged from 30-45% across sectors.",
  ),
  ...opened("https://guide.example/trials", "Synthetic contract guide\n\nHow trials are agreed."),
];

/** What the second reading of an article answers in a test, and what it was given. */
const reader = {
  answer: () => reply(JSON.stringify({ verdict: "pass", issues: [] })),
  seen: [] as string[],
};

/** Runs a plan with one scripted turn per entry (the tool calls of that turn) and a closing sentence. */
const drive = (plan: RunPlan | null, ...turns: [string, unknown][][]) =>
  driveWith(PAGES, plan, ...turns);

/** The same, with the web results given that stand in front of the first turn's calls. */
async function driveWith(web: unknown[], plan: RunPlan | null, ...turns: [string, unknown][][]) {
  assert.ok(plan, "there is something to do");
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const model = scripted([
    ...turns.map((calls, i) =>
      reply([...(i ? [] : web), ...calls.map(([name, input]) => call(name, input))] as Parameters<
        typeof reply
      >[0]),
    ),
    reply("Done."),
  ]);
  const result = await runLoop({
    ...plan,
    deadline: Date.now() + 60_000,
    trigger: "test",
    client: {
      // The second reading asks for a fixed form; everything else is the writer's own conversation.
      async send(req) {
        if (!req.format) return model.client.send(req);
        reader.seen.push(`${req.system}\n${req.messages[0].content}`);
        return reader.answer();
      },
    },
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
    "Linwerk engineers start with a trial period, and delivered projects carry a 90-day warranty after launch.",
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
    [
      "save_article",
      // Pieces that end and start with the halves of a listed word.
      article({
        slug: "second-article",
        title: "How do you hire with less risk",
        summary:
          "Free capacity is rare. What a trial should prove, and the signs that tell you to stop it early.",
        blocks: [...article().blocks, { list: ["Less risk", "Free evenings"] }],
      }),
    ],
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
    ["a forbidden term", withLine("We offer a world-class service."), /world class/],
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
    ["a share in words", withLine("Nine out of ten migrations slip."), /statistic in words/],
    ["a fraction", withLine("Half of all projects run late."), /statistic in words/],
    [
      "a fraction with another hyphen",
      withLine("Two\u2011thirds of projects run late."),
      /"Two\u2011thirds of projects" is a statistic in words/,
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
        "Since the survey of 2026, the cost is put at 40k euros and the range at 30% to 45%, or 42 per cent in B2B teams on HTTP/2. A 90-day warranty is common. The rule has applied since 2018. Few have a 90\u2011day warranty, with 30\u201345% behind it.",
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

test("LinkedIn posts wait for a person even in auto mode: one a run, on days of their own, the article's first", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith(auto);
  // A Monday, ten in the morning in Tbilisi. The database's clock runs apart from it, which the quota allows for.
  const monday = new Date("2026-06-01T06:00:00Z");
  const day = (n: number) => new Date(monday.getTime() + n * 86_400_000);
  const first = await store.createContent({
    channel: "linkedin",
    status: "idea",
    title: "The team's first choice",
    summary: "Angle",
    body: [],
  });

  // Nothing has been published yet, so Monday's post comes from the ideas, and there is only one.
  const plan = await marketing.linkedinRun(settings, monday);
  assert.match(plan!.task, /Write one LinkedIn post/);
  assert.match(plan!.task, /Take the first one/);
  assert.doesNotMatch(plan!.task, /most recently published article/);
  assert.match(plan!.system, /the Linwerk company page/);
  const one = await drive(plan, [
    ["save_post", post({ idea_id: first.id })],
    ["save_post", post({ label: "Second in the same run" })],
  ]);
  assert.deepEqual(
    one.results.map((r) => Boolean(r.is_error)),
    [false, true],
  );
  assert.match(one.results[0].content, /approved by a person, whatever the autonomy/);
  assert.match(one.results[1].content, /written on a later day/);
  assert.equal((await store.getContent(first.id))?.status, "archived");

  // The article has appeared on Tuesday: Wednesday's post is built on it, although ideas are open.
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
  await store.createContent({ channel: "linkedin", status: "idea", title: "Another", body: [] });
  const wednesday = await marketing.linkedinRun(settings, day(2));
  assert.match(wednesday!.task, /https:\/\/linwerk\.com\/blog\/vacant-role-cost/);
  const cited = `${POST}\n\nThe survey put it at 42% of teams.\n\nhttps://linwerk.com/blog/vacant-role-cost`;
  const two = await drive(wednesday, [
    ["save_post", post({ text: cited })],
    ["save_post", post({ text: cited, article_slug: "vacant-role-cost" })],
  ]);
  assert.deepEqual(
    two.results.map((r) => Boolean(r.is_error)),
    [true, false],
  );
  assert.match(
    two.results[0].content,
    /"42%" has no cited source/,
    "the figure is supported only by the article",
  );

  // Friday: the article has had its post.
  const friday = await marketing.linkedinRun(settings, day(4));
  assert.doesNotMatch(friday!.task, /most recently published article/);
  await drive(friday, [["save_post", post({ label: "Third" })]]);
  assert.equal(await marketing.linkedinRun(settings, day(4)), null, "the week's posts are written");

  const posts = (
    await store.listContent({
      channel: "linkedin",
      statuses: ["pending_approval", "approved", "published"],
    })
  ).sort((a, b) => a.id - b.id);
  assert.ok(posts.every((p) => p.status === "pending_approval" && p.guard?.needsReview));
  assert.deepEqual(
    posts.map((p) => p.scheduled_at?.toISOString()),
    ["2026-06-01T08:00:00.000Z", "2026-06-03T08:00:00.000Z", "2026-06-05T08:00:00.000Z"],
    "each is meant for noon of the day it was written on",
  );
  assert.deepEqual(posts[1].body, [cited]);
  assert.equal(posts[1].sources[0].url, "https://linwerk.com/blog/vacant-role-cost");
});

test("two posts are never meant for the same day, nor one for a weekend", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith();
  const save = async (now: string) => {
    const { results } = await drive(await marketing.linkedinRun(settings, new Date(now)), [
      ["save_post", post()],
    ]);
    assert.ok(!results[0].is_error, results[0].content);
    const [{ id }] = await store
      .listContent({ channel: "linkedin", limit: 500 })
      .then((all) => all.sort((a, b) => b.id - a.id));
    return (await store.getContent(id))!.scheduled_at!.toISOString();
  };
  // Friday afternoon, twice: noon has passed, so Monday and, that being taken, Tuesday.
  assert.equal(await save("2026-06-05T12:00:00Z"), "2026-06-08T08:00:00.000Z");
  assert.equal(await save("2026-06-05T12:00:00Z"), "2026-06-09T08:00:00.000Z");
  // A post for every day of the week has to use the weekend.
  Object.assign(settings.marketing, { linkedinPerWeek: 7 });
  assert.equal(await save("2026-06-06T06:00:00Z"), "2026-06-06T08:00:00.000Z");
});

test("a source is a page that was opened in this run, and a quote stands on it", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith(auto);
  const survey = "https://survey.example/report";
  const invented = article({
    sources: [{ ...SOURCE, url: "https://never-opened.example/report" }],
  });
  const { results } = await driveWith(
    [
      ...opened("https://survey.example/report/", "In the survey, 42% of teams left a role open."),
      {
        type: "server_tool_use",
        id: "srvtoolu_search",
        name: "web_search",
        input: { query: "trials" },
      },
      {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_search",
        content: [
          {
            type: "web_search_result",
            url: "https://guide.example/trials",
            title: "Guide",
            encrypted_content: "x",
            page_age: null,
          },
        ],
      },
      {
        type: "server_tool_use",
        id: "srvtoolu_gone",
        name: "web_fetch",
        input: { url: "https://gone.example/page" },
      },
      {
        type: "web_fetch_tool_result",
        tool_use_id: "srvtoolu_gone",
        content: { type: "web_fetch_tool_result_error", error_code: "url_not_accessible" },
      },
    ],
    await marketing.blogRun(settings),
    [
      ["save_article", invented],
      ["save_article", article()],
      [
        "save_article",
        article({
          sources: [{ title: "Gone", url: "https://gone.example/page", figures: SOURCE.figures }],
        }),
      ],
      [
        "save_article",
        article({
          sources: [
            {
              ...SOURCE,
              // Another case, line break and dash than on the page: still the same sentence.
              figures: [
                { figure: "42%", quote: "“In the survey,  42% of teams left a role open.”" },
              ],
            },
          ],
        }),
      ],
    ],
  );
  assert.match(results[0].content, /never-opened\.example\/report\) was not opened in this run/);
  assert.match(results[1].content, new RegExp(`is not on the page ${survey}`));
  assert.match(results[1].content, /guide\.example\/trials\) was only listed in search results/);
  assert.match(
    results[2].content,
    /was not opened/,
    "a page that could not be opened is no source",
  );
  assert.ok(!results[3].is_error, results[3].content);
  assert.equal((await store.listContent({ channel: "blog" })).length, 1);

  // The same holds for a post.
  const { results: posts } = await driveWith([], await marketing.linkedinRun(settings), [
    ["save_post", post({ text: `${POST}\n\nA survey found 42%.`, sources: [SOURCE] })],
  ]);
  assert.match(posts[0].content, /was not opened/);
});

test("in auto mode an article is scheduled only when the second reading lets it pass", async () => {
  const { marketing, store } = await load();
  const pass = reader.answer;
  const readings: [string, () => ReturnType<typeof reply>, RegExp][] = [
    [
      "revise",
      () => reply(JSON.stringify({ verdict: "revise", issues: ["It tells of a retailer."] })),
      /Second reading: It tells of a retailer\./,
    ],
    ["no reason", () => reply('{"verdict":"reject","issues":[]}'), /did not let this article pass/],
    ["not json", () => reply("no form"), /could not run/],
    [
      "failed",
      () => {
        throw new Error("overloaded");
      },
      /could not run/,
    ],
  ];
  try {
    for (const [i, [name, answer, warning]] of readings.entries()) {
      const settings = await settingsWith({ ...auto, marketing: { blogPerWeek: 9 } });
      reader.answer = answer;
      reader.seen = [];
      const slug = `trial-number-${"abcd"[i]}`;
      const { results } = await drive(await marketing.blogRun(settings), [
        ["save_article", article({ slug })],
      ]);
      assert.ok(!results[0].is_error, results[0].content);
      assert.equal(reader.seen.length, 1, name);
      assert.match(reader.seen[0], /onto Linwerk's public website without a person reading it/);
      assert.match(reader.seen[0], /What you may state as fact about Linwerk/);
      assert.match(reader.seen[0], /A trial tells you more than an interview/);
      const saved = (await store.listContent({ channel: "blog" })).find((c) => c.slug === slug)!;
      assert.equal(saved.status, "pending_approval", name);
      assert.equal(saved.scheduled_at, null, name);
      assert.equal(saved.guard?.needsReview, true, name);
      assert.match(saved.guard!.warnings.join("\n"), warning, name);
    }
  } finally {
    reader.answer = pass;
  }
  // A person reads it anyway in review mode, so it is not paid for.
  reader.seen = [];
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  await saveSettings({ agents: { marketing: { autonomy: "review" } } } as unknown as SettingsPatch);
  await drive(await marketing.blogRun(await settingsWith()), [
    ["save_article", article({ slug: "trial-in-review" })],
  ]);
  assert.equal(reader.seen.length, 0);
});

test("a client story told as ours is refused, and the reader's own project is not", async () => {
  const { marketing } = await load();
  const settings = await settingsWith();
  const stories = [
    "Last year we rebuilt a warehouse system for a retailer.",
    "In our last project the discovery took a week.",
    "A client in insurance asked us for a second opinion.",
    "Our clients usually see the first release early.",
    "One of our cli\u00adents asked for a second opinion.",
  ];
  const fine =
    "Think of the last project your team finished, and of what your customers usually see of it.";
  const { results } = await drive(await marketing.blogRun(settings), [
    ...stories.map((line): [string, unknown] => ["save_article", withLine(line)]),
    ["save_article", withLine(fine)],
  ]);
  for (const [i, line] of stories.entries())
    assert.match(results[i].content, /introduces a client story/, line);
  assert.match(results[stories.length].content, /"status":"pending_approval"/);
});

test("when an opened page came without text, a person checks the article even in auto mode", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith(auto);
  const { results } = await driveWith(
    [...opened(SOURCE.url, ""), ...opened("https://guide.example/trials", "Guide")],
    await marketing.blogRun(settings),
    [["save_article", article()]],
  );
  assert.ok(!results[0].is_error, results[0].content);
  const [saved] = await store.listContent({ channel: "blog" });
  assert.equal(saved.status, "pending_approval");
  assert.equal(saved.scheduled_at, null);
  assert.equal(saved.guard?.needsReview, true);
  assert.match(saved.guard!.warnings.join(), /could not be read/);
});

test("the ideas come in the team's order, and the writer is told to take the first", async () => {
  const { marketing, store } = await load();
  const { q } = await import("@/lib/server/growth/db");
  const settings = await settingsWith();
  const idea = (channel: "blog" | "linkedin", title: string) =>
    store.createContent({ channel, status: "idea", title, body: [] });
  for (const channel of ["blog", "linkedin"] as const) {
    const top = await idea(channel, `${channel}: moved to the top`);
    await idea(channel, `${channel}: written later`);
    // What "Move to top" does in the panel.
    await q("update growth.content set scheduled_at = now() + interval '1 second' where id = $1", [
      top.id,
    ]);
    const plan = await (channel === "blog" ? marketing.blogRun : marketing.linkedinRun)(settings);
    assert.match(plan!.task, /in the order the team wants them written\. Take the first one\./);
    assert.match(plan!.task, /closing words which idea you passed over and why/);
    assert.ok(plan!.task.indexOf("moved to the top") < plan!.task.indexOf("written later"));
  }
});

test("a LinkedIn post that breaks a rule is refused with the reason", async () => {
  const { marketing, store } = await load();
  const settings = await settingsWith();
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ text: `${POST}\n\n#one #two #three #four` }, /hashtags/],
    [{ text: `${POST}\n\nLinwerk has delivered 300 projects.` }, /300 projects/],
    [{ text: `${POST}\n\nOne of our clients learned this late.` }, /client story/],
    [{ text: `${POST}\n\nRepost this if you agree.` }, /likes, comments/],
    [{ text: `${POST}\n\nFollow us\u00a0for more.` }, /likes, comments/],
    [{ text: `${POST}\n\nTag a col\u00adleague.` }, /likes, comments/],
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
  // A fixed Wednesday, and Monday's midnight in each zone: on a Sunday evening the two zones are in different weeks.
  const wednesday = new Date("2026-06-03T12:00:00Z");
  for (const [timezone, monday] of [
    ["Asia/Tbilisi", "2026-05-31T20:00:00Z"],
    ["America/New_York", "2026-06-01T04:00:00Z"],
  ]) {
    const settings = { ...(await settingsWith()), timezone };
    const c = await store.createContent({
      channel: "blog",
      status: "published",
      title: "This week",
      slug: null,
      body: ["x"],
    });
    const writtenAt = (at: number) =>
      q("update growth.content set created_at = $2 where id = $1", [c.id, new Date(at)]);
    await writtenAt(Date.parse(monday));
    assert.equal(
      await marketing.blogRun(settings, wednesday),
      null,
      "written on Monday at midnight counts for this week",
    );
    await writtenAt(Date.parse(monday) - 1000);
    assert.ok(
      await marketing.blogRun(settings, wednesday),
      "written a second earlier belongs to last week",
    );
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

test("in auto mode an article written while everything is being stopped waits for a person", async () => {
  const { marketing, store } = await load();
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  try {
    for (const [slug, during, readings] of [
      ["stopped-before-the-reading", false, 0],
      ["stopped-during-the-reading", true, 1],
    ] as const) {
      await saveSettings({ killSwitch: false });
      const settings = await settingsWith({ ...auto, marketing: { blogPerWeek: 9 } });
      const plan = await marketing.blogRun(settings);
      let read = 0;
      const result = await runLoop({
        ...plan!,
        deadline: Date.now() + 60_000,
        trigger: "test",
        client: {
          async send(req) {
            if (Boolean(req.format) === during) await saveSettings({ killSwitch: true });
            if (!req.format)
              return reply([...PAGES, call("save_article", article({ slug }))] as Parameters<
                typeof reply
              >[0]);
            read += 1;
            return reader.answer();
          },
        },
      });
      assert.equal(result.status, "stopped", slug);
      assert.equal(read, readings, `${slug}: no model call after the stop`);
      const saved = (await store.listContent({ channel: "blog" })).find((c) => c.slug === slug)!;
      assert.deepEqual([saved.status, saved.scheduled_at], ["pending_approval", null], slug);
      assert.match(saved.guard!.warnings.join(), /Everything was stopped while this was written/);
    }
  } finally {
    await saveSettings({ killSwitch: false });
  }
});
