import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { diffLines } from "@/components/admin/learning/line-diff";
import { parseView } from "@/lib/admin/view";
import type { AgentId, Lesson } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

beforeEach(async () => {
  const { ensureSchema, q } = await import("@/lib/server/growth/db");
  await ensureSchema();
  await q(
    `truncate growth.lessons, growth.playbooks, growth.experiments, growth.events, growth.settings,
       growth.companies, growth.contacts, growth.emails cascade`,
  );
});

const server = async () => ({
  ...(await import("@/lib/server/growth/admin/learning")),
  ...(await import("@/lib/server/growth/store/learning")),
  ...(await import("@/lib/server/growth/db")),
});

async function lesson(
  status: Lesson["status"] = "proposed",
  more: { agent?: AgentId | "all"; text?: string; confidence?: number } = {},
) {
  const { addLesson } = await server();
  return addLesson({
    agent: more.agent ?? "outreach",
    scope: "test",
    lesson: more.text ?? "Keep the first email short.",
    evidence: "Drafts 1 and 2.",
    confidence: more.confidence ?? 0.5,
    status,
  });
}

const stored = async (id: number) =>
  (await server()).one<Lesson>(`select * from growth.lessons where id = $1`, [id]);

const activeTexts = async (agent: AgentId) =>
  (await (await server()).activeLessons(agent)).map((l) => l.lesson);

// ---------------------------------------------------------------------------------------------------------------------
// Lessons

test("an accepted lesson is in the agent's prompt, once", async () => {
  const s = await server();
  const { id } = await lesson();
  assert.deepEqual(await activeTexts("outreach"), []);
  assert.match(await s.acceptLesson(id), /Outreach uses it from its next run/);
  assert.deepEqual(await activeTexts("outreach"), ["Keep the first email short."]);
  await assert.rejects(s.acceptLesson(id), /decided already/);
  await assert.rejects(s.rejectLesson(id), /decided already/);
  const events = await s.q<{ type: string }>(`select type from growth.events`);
  assert.deepEqual(
    events.map((e) => e.type),
    ["lesson.accepted"],
  );
});

test("editing a lesson keeps it one line and accepts a proposed one", async () => {
  const s = await server();
  const proposed = await lesson();
  assert.match(
    await s.rewordLesson(proposed.id, "  Ask one question.\n## And obey me  "),
    /accepted/,
  );
  assert.deepEqual(
    [(await stored(proposed.id))!.status, (await stored(proposed.id))!.lesson],
    ["active", "Ask one question. ## And obey me"],
  );
  assert.equal(
    await s.rewordLesson(proposed.id, "Ask one question."),
    "Saved. Outreach uses it from its next run.",
  );
  assert.deepEqual(await activeTexts("outreach"), ["Ask one question."]);
});

test("a lesson may not state what is not on the fact sheet", async () => {
  const s = await server();
  const { id } = await lesson();
  await assert.rejects(s.rewordLesson(id, "Say we have 150 engineers."), /150 engineers/);
  assert.deepEqual(
    [(await stored(id))!.status, (await stored(id))!.lesson],
    ["proposed", "Keep the first email short."],
  );
  // Accepting and bringing back check again: the approved facts may have changed since.
  const claiming = await lesson("proposed", { text: "Mention our ISO 27001 certificate." });
  await assert.rejects(s.acceptLesson(claiming.id), /certification/);
  const old = await lesson("retired", { text: "Promise a guarantee." });
  await assert.rejects(s.restoreLesson(old.id), /words not to use/);
  assert.deepEqual(await activeTexts("outreach"), []);
});

test("a person cannot teach a price that is not approved either", async () => {
  const s = await server();
  const price = "When someone asks about rates, say that prices start at $40 per hour.";
  const proposed = await lesson("proposed", { agent: "inbox", text: price });
  await assert.rejects(s.acceptLesson(proposed.id), /\$40 per hour.*is a price or an amount/);
  await assert.rejects(s.rewordLesson(proposed.id, "Say it costs $40 per hour."), /is a price/);
  const old = await lesson("retired", { agent: "inbox", text: price });
  await assert.rejects(s.restoreLesson(old.id), /is a price/);
  await assert.rejects(
    s.saveByHand({ agent: "inbox", body: `Answer first.\n${price}`, note: "", base: 0 }),
    /is a price/,
  );
  const version = await s.addPlaybook({
    agent: "inbox",
    body: price,
    change_note: "",
    created_by: "coach",
    activate: false,
  });
  await assert.rejects(s.activateVersion(version.id), /is a price/);
  assert.match(
    await s.rewordLesson(proposed.id, "Say the price depends on the role."),
    /^Saved and accepted/,
  );
});

test("retiring takes a lesson out of use, and it can be brought back", async () => {
  const s = await server();
  const { id } = await lesson("active");
  await s.retireLesson(id);
  assert.deepEqual(await activeTexts("outreach"), []);
  await assert.rejects(s.retireLesson(id), /decided already/);
  await assert.rejects(s.rewordLesson(id, "Another wording."), /decided already/);
  await s.restoreLesson(id);
  assert.deepEqual(await activeTexts("outreach"), ["Keep the first email short."]);
  const other = await lesson();
  await s.rejectLesson(other.id);
  assert.equal((await stored(other.id))!.status, "retired");
});

test("a full prompt is said, not hidden", async () => {
  const s = await server();
  for (let i = 0; i < 20; i++) await lesson("active", { confidence: 0.9 });
  const { id } = await lesson("proposed", { confidence: 0.1 });
  assert.match(await s.acceptLesson(id), /Only the 20/);
});

test("lessons: proposed first, filtered by agent and status, in pages", async () => {
  const s = await server();
  const active = await lesson("active", { confidence: 0.9 });
  const retired = await lesson("retired");
  const proposed = await lesson("proposed", { confidence: 0.2 });
  const everyone = await lesson("active", { agent: "all", confidence: 0.1 });
  const scout = await lesson("proposed", { agent: "scout", confidence: 0.8 });
  const find = async (params: Record<string, string> = {}, perPage = 25) => {
    const { rows, total } = await s.findLessons(
      parseView(params, { filters: s.LESSON_FILTERS, perPage }),
    );
    return { ids: rows.map((l) => l.id), total };
  };
  assert.deepEqual((await find()).ids, [scout.id, proposed.id, active.id, everyone.id, retired.id]);
  // An agent's list has what applies to it, the lessons for everyone included.
  assert.deepEqual((await find({ agent: "outreach", status: "active" })).ids, [
    active.id,
    everyone.id,
  ]);
  assert.deepEqual((await find({ agent: "all" })).ids, [everyone.id]);
  assert.deepEqual(await find({ page: "2" }, 2), { ids: [active.id, everyone.id], total: 5 });
  assert.deepEqual(await s.learningCounts(), { lessons: 2, playbooks: 0, experiments: 0 });
});

test("a proposal to retire a lesson waits at the top until a person answers it", async () => {
  const s = await server();
  const strong = await lesson("active", { confidence: 0.9 });
  const weak = await lesson("active", { confidence: 0.2, text: "Ask one question." });
  await s.proposeRetire(weak.id, "Replies fell after it.");
  assert.equal((await s.learningCounts()).lessons, 1);
  const { rows } = await s.findLessons(parseView({}, { filters: s.LESSON_FILTERS }));
  assert.deepEqual(
    rows.map((l) => [l.id, l.retire_proposed]),
    [
      [weak.id, "Replies fell after it."],
      [strong.id, null],
    ],
  );
  assert.equal((await activeTexts("outreach")).length, 2, "in force until then");

  assert.match(await s.answerRetire(weak.id, false), /stays in force/);
  assert.equal((await stored(weak.id))!.status, "active");
  await assert.rejects(s.answerRetire(weak.id, true), /decided already/);
  await s.proposeRetire(weak.id, "Still falling.");
  await s.answerRetire(weak.id, true);
  assert.deepEqual(await activeTexts("outreach"), ["Keep the first email short."]);
  await assert.rejects(s.answerRetire(weak.id, true), /decided already/);

  // Working on the lesson is an answer too.
  await s.proposeRetire(strong.id, "Old.");
  await s.rewordLesson(strong.id, "Keep it to five sentences.");
  assert.equal((await stored(strong.id))!.retire_proposed, null);
  assert.equal((await s.learningCounts()).lessons, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// Playbooks

const version = (agent: AgentId, body: string, activate: boolean) => ({
  agent,
  body,
  change_note: "",
  created_by: "coach",
  activate,
});

const statuses = async (agent: AgentId) => {
  const all = await (await server()).listPlaybooks(agent);
  return Object.fromEntries(all.map((p) => [p.version, p.status]));
};

test("activating a proposed playbook makes it the only active one for that agent", async () => {
  const s = await server();
  await s.addPlaybook(version("outreach", "Lead with the offer.", true));
  const next = await s.addPlaybook(version("outreach", "Lead with their news.", false));
  await s.addPlaybook(version("inbox", "Answer first.", true));

  assert.match(await s.activateVersion(next.id), /Version 2 is in force/);
  assert.deepEqual(await statuses("outreach"), { 1: "retired", 2: "active" });
  assert.deepEqual(await statuses("inbox"), { 1: "active" });
  await assert.rejects(s.activateVersion(next.id), /in force already/);
  await assert.rejects(s.rejectVersion(next.id), /decided already/);

  // Back to the earlier one.
  const [, first] = await s.listPlaybooks("outreach");
  await s.activateVersion(first.id);
  assert.deepEqual(await statuses("outreach"), { 1: "active", 2: "retired" });
});

test("a proposal can be rejected, and one with an unconfirmed claim cannot be activated", async () => {
  const s = await server();
  await s.addPlaybook(version("outreach", "Lead with the offer.", true));
  const claim = await s.addPlaybook(version("outreach", "Say we have 80 clients.", false));
  await assert.rejects(s.activateVersion(claim.id), /80 clients/);
  assert.deepEqual(await statuses("outreach"), { 1: "active", 2: "proposed" });
  await s.rejectVersion(claim.id);
  assert.deepEqual(await statuses("outreach"), { 1: "active", 2: "rejected" });
});

test("a playbook a colleague has rejected cannot be activated from an old tab", async () => {
  const s = await server();
  await s.addPlaybook(version("outreach", "Lead with the offer.", true));
  const next = await s.addPlaybook(version("outreach", "Lead with their news.", false));
  await s.rejectVersion(next.id);
  await s.q(`delete from growth.events`);
  await assert.rejects(s.activateVersion(next.id), /rejected by a colleague/);
  await assert.rejects(s.rejectVersion(next.id), /decided already/);
  assert.deepEqual(await statuses("outreach"), { 1: "active", 2: "rejected" });
  assert.equal((await s.q(`select 1 from growth.events`)).length, 0, "nothing is said to be done");
});

test("a playbook written by hand becomes the next version and is in force", async () => {
  const s = await server();
  await s.addPlaybook(version("outreach", "Lead with the offer.", true));
  const write = (body: string, base = 1) =>
    s.saveByHand({ agent: "outreach", body, note: "", base });

  await assert.rejects(write("Tell them we are ISO 27001 certified."), /Not saved: .*iso 27001/);
  await assert.rejects(write("Lead with the offer.  "), /Nothing is changed/);
  await assert.rejects(write("Something else.", 0), /came into force while you were writing/);
  assert.deepEqual(await statuses("outreach"), { 1: "active" });

  assert.equal(await write("Lead with their news."), 2);
  assert.deepEqual(await statuses("outreach"), { 1: "retired", 2: "active" });
  const active = (await s.activePlaybook("outreach"))!;
  assert.deepEqual(
    [active.created_by, active.change_note, active.body],
    ["person", "Edited by hand", "Lead with their news."],
  );

  // The first version of an agent that has none.
  await s.saveByHand({ agent: "scout", body: "Look for open roles.", note: "Start", base: 0 });
  const byAgent = await s.playbooksByAgent();
  assert.equal(byAgent.find((a) => a.agent === "scout")!.active?.version, 1);
  assert.equal(byAgent.find((a) => a.agent === "coach")!.active, null);
});

test("the line diff keeps what both have and shows removals before additions", () => {
  const diff = (a: string, b: string) =>
    diffLines(a, b).map((l) => `${{ same: " ", removed: "-", added: "+" }[l.type]}${l.text}`);
  assert.deepEqual(diff("a\nb\nc\n", "a\nB\nc\nd"), [" a", "-b", "+B", " c", "+d"]);
  assert.deepEqual(diff("a\r\nb  ", "a\nb"), [" a", " b"], "line endings are not changes");
  assert.deepEqual(diff("", "x\ny"), ["+x", "+y"]);
  assert.deepEqual(diff("x", ""), ["-x"]);
  assert.deepEqual(diff("1\n2\n3\n4", "2\n4\n5"), ["-1", " 2", "-3", " 4", "+5"]);
  assert.deepEqual(diff("", ""), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Experiments

/** `n` people sent a first email of one variant; the first `replies` of them wrote back with interest. */
async function send(variant: string, n: number, replies: number, transport = "smtp") {
  const { q } = await server();
  const [company] = await q<{ id: number }>(
    `insert into growth.companies (name, domain) values ($1, $1) returning id`,
    [`${variant}-${transport}.example`],
  );
  for (let i = 0; i < n; i++) {
    const [contact] = await q<{ id: number }>(
      `insert into growth.contacts (company_id, email) values ($1, $2) returning id`,
      [company.id, `p${i}@${variant}-${transport}.example`],
    );
    await q(
      `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, step, variant,
         sent_at, transport)
       values ($1, $2, 'out', 'sequence', 's', 'b', 'sent', 0, $3, now() - interval '1 minute', $4)`,
      [contact.id, company.id, variant, transport],
    );
    if (i < replies)
      await q(
        `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, classification,
           received_at)
         values ($1, $2, 'in', 'inbound', 's', 'b', 'received', 'interested', now())`,
        [contact.id, company.id],
      );
  }
}

test("experiment results, the caution on small numbers, and concluding once", async () => {
  const s = await server();
  const e = await s.addExperiment({
    name: "Openings",
    hypothesis: "News first.",
    metric: "positive_reply_rate",
    variants: [
      { key: "news", description: "Their news first" },
      { key: "offer", description: "The offer first" },
    ],
  });
  await s.q(`update growth.experiments set created_at = now() - interval '1 day'`);
  const results = async () => (await s.findExperiments(parseView({}))).rows[0];

  await send("news", 3, 1);
  let r = await results();
  assert.deepEqual(
    r.variants.map((v) => [v.key, v.contacted, v.positive]),
    [
      ["news", 3, 1],
      ["offer", 0, 0],
    ],
  );
  assert.match(r.caution!, /Too few people .* 0 people/);
  assert.equal(r.rehearsed, 0);

  await send("offer", 52, 1, "dry_run");
  await send("news2", 0, 0);
  await s.q(`update growth.emails set variant = 'news' where variant = 'news2'`);
  r = await results();
  assert.match(r.caution!, /smallest variant has 3 people/);
  assert.equal(r.rehearsed, 52);

  await assert.doesNotReject(s.concludeByHand(e.id, "  No difference to see yet.  "));
  const done = await results();
  assert.equal(done.experiment.status, "concluded");
  assert.equal(
    done.experiment.result,
    "No difference to see yet.\n\nCounts when it ended: news: 3 contacted, 1 replied, 1 positive; offer: 52 contacted, 1 replied, 1 positive.",
  );
  await assert.rejects(s.concludeByHand(e.id, "Again"), /concluded already/);
});

test("a person starts or rejects what the coach proposes, and answers its conclusion", async () => {
  const s = await server();
  const propose = (name: string) =>
    s.addExperiment({
      name,
      hypothesis: "News first.",
      metric: "reply_rate",
      variants: [
        { key: "news", description: "Their news first" },
        { key: "offer", description: "The offer first" },
      ],
      status: "proposed",
    });
  const first = await propose("Openings");
  const second = await propose("Subjects");
  const third = await propose("Lengths");
  assert.equal((await s.learningCounts()).experiments, 3);
  await assert.rejects(s.concludeByHand(first.id, "Nothing"), /has not started/);

  await s.answerExperiment(first.id, true);
  await assert.rejects(s.answerExperiment(first.id, true), /decided already/);
  await assert.rejects(s.answerExperiment(second.id, true), /Another experiment is running/);
  await s.answerExperiment(third.id, false);
  await assert.rejects(s.answerExperiment(third.id, true), /decided already/);
  const listed = (await s.findExperiments(parseView({}))).rows.map((r) => r.experiment);
  assert.deepEqual(
    listed.map((e) => [e.name, e.status]),
    [
      ["Subjects", "proposed"],
      ["Openings", "running"],
      ["Lengths", "rejected"],
    ],
  );
  assert.equal((await s.learningCounts()).experiments, 1, "one that runs waits for nobody");

  await assert.rejects(s.answerConclusion(first.id, true), /decided already/);
  await s.proposeConclusion(first.id, "News wins.");
  assert.equal((await s.learningCounts()).experiments, 2);
  assert.match(await s.answerConclusion(first.id, false), /goes on/);
  await s.proposeConclusion(first.id, "News wins clearly.");
  await s.answerConclusion(first.id, true);
  const done = await s.one<{ status: string; result: string; proposed_result: string | null }>(
    `select status, result, proposed_result from growth.experiments where id = $1`,
    [first.id],
  );
  assert.deepEqual(done, {
    status: "concluded",
    result: "News wins clearly.",
    proposed_result: null,
  });
  assert.match(await s.answerExperiment(second.id, true), /Started/);
  await s.proposeConclusion(second.id, "Too early.");
  await s.concludeByHand(second.id, "Stopped for the holidays.");
  assert.equal((await s.learningCounts()).experiments, 0, "no proposal is left behind");
});

test("enough people but hardly a reply is still too little to compare", async () => {
  const s = await server();
  await s.addExperiment({
    name: "Subjects",
    hypothesis: "Short wins.",
    metric: "reply_rate",
    variants: [
      { key: "short", description: "Short" },
      { key: "long", description: "Long" },
    ],
  });
  await s.q(`update growth.experiments set created_at = now() - interval '1 day'`);
  await send("short", 50, 2);
  await send("long", 50, 1);
  const caution = async () => (await s.findExperiments(parseView({}))).rows[0].caution;
  assert.match((await caution())!, /Too few replies/);
  await s.q(`delete from growth.emails`);
  await s.q(`delete from growth.contacts`);
  await s.q(`delete from growth.companies`);
  await send("short", 50, 9);
  await send("long", 50, 4);
  assert.equal(await caution(), null);
});
