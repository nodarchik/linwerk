import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Autonomy } from "@/lib/growth/types";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(
    `truncate growth.runs, growth.steps, growth.companies, growth.contacts, growth.emails, growth.content,
       growth.lessons, growth.playbooks, growth.experiments, growth.events, growth.suppressions
     restart identity cascade`,
  );
});

type Block = ReturnType<typeof call>;

const BEFORE = "Hi Test, we would love to walk you through everything Linwerk does. Shall we talk?";
const AFTER = "Hi Test, you have two backend roles open. Would it help to see two matched CVs?";

async function modules() {
  const coach = await import("@/lib/server/growth/agents/coach");
  const learning = await import("@/lib/server/growth/store/learning");
  const emails = await import("@/lib/server/growth/store/emails");
  const crm = await import("@/lib/server/growth/store/crm");
  const runs = await import("@/lib/server/growth/store/runs");
  const { q } = await import("@/lib/server/growth/db");
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const settings = async (autonomy: Autonomy) => {
    const s = structuredClone(await getSettings());
    s.agents.coach.autonomy = autonomy;
    return s;
  };
  return { ...coach, learning, emails, crm, runs, q, runLoop, settings };
}

async function draft(n: number, body: string, o: { variant?: string } = {}) {
  const { crm, emails } = await modules();
  const { company } = await crm.upsertCompany({
    name: `Test Company ${n}`,
    domain: `company${n}.example`,
    country: "GB",
    segment: "scaleup-hiring",
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    email: `person${n}@company${n}.example`,
    email_kind: "named",
  });
  return emails.createOutbound({
    contact_id: contact.id,
    company_id: company.id,
    step: 0,
    variant: o.variant ?? null,
    subject: `Backend roles ${n}`,
    body_text: body,
    to_addr: contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
}

/** One draft the team rewrote and approved, and one it rejected with a reason. */
async function corrections() {
  const { emails } = await modules();
  const edited = await draft(1, BEFORE);
  await emails.editEmail(edited.id, edited.subject, AFTER, { ok: true, blocks: [], warnings: [] });
  await emails.approveEmail(edited.id, null);
  const rejected = await draft(2, "Hi Test, congratulations on your news.");
  await emails.rejectEmail(rejected.id, "Never open with congratulations");
  return { edited, rejected };
}

const soon = () => new Date(Date.now() + 1000);

/** Runs the coach against a script: each entry is the tool calls of one turn; a closing reply is added. */
async function run(autonomy: Autonomy, turns: Block[][]) {
  const { coachRun, runLoop, settings } = await modules();
  const plan = await coachRun(await settings(autonomy), soon());
  assert.ok(plan, "there is something to learn from");
  const model = scripted([...turns.map((t) => reply(t)), reply("Reviewed the corrections.")]);
  const result = await runLoop({
    ...plan,
    trigger: "test",
    deadline: Date.now() + 60_000,
    client: model.client,
  });
  assert.equal(result.status, "ok");
  const answers = model.requests.at(-1)!.messages.flatMap((m) =>
    m.role === "user" && Array.isArray(m.content)
      ? (m.content as { content: string; is_error?: boolean }[]).map((r) => ({
          text: r.content,
          error: r.is_error === true,
        }))
      : [],
  );
  return { plan, result, answers, requests: model.requests };
}

const lesson = (text: string, agent = "outreach") =>
  call("add_lesson", {
    agent,
    scope: "opening",
    lesson: text,
    evidence: "Drafts 1 and 2, this week",
    confidence: 0.9,
  });

const RULE =
  "Open the first email with the recipient's own signal, not with a greeting about news.";

test("nothing to learn from gives no run; a completed review is not repeated until something new happens", async () => {
  const { coachRun, settings } = await modules();
  assert.equal(await coachRun(await settings("review"), soon()), null);

  // A draft still waiting for approval has taught nobody anything yet.
  await draft(9, BEFORE);
  assert.equal(await coachRun(await settings("review"), soon()), null);

  await corrections();
  const { plan } = await run("review", []);
  const until = new Date(String(plan.input?.until));
  assert.equal(await coachRun(await settings("review"), new Date(until.getTime() + 1000)), null);

  const { q } = await modules();
  const third = await draft(3, BEFORE);
  await q(
    `update growth.emails set status = 'rejected', reject_reason = 'Too long', updated_at = $2 where id = $1`,
    [third.id, new Date(until.getTime() + 2000)],
  );
  const next = await coachRun(await settings("review"), new Date(until.getTime() + 3000));
  assert.ok(next);
  const digest = section(next.task, "Corrections by the team") as {
    emails_rejected: { id: number; new: boolean }[];
  };
  assert.deepEqual(
    digest.emails_rejected.map((e) => [e.id, e.new]),
    [
      [third.id, true],
      [third.id - 1, false],
    ],
    "earlier corrections stay in view, marked as already seen",
  );
});

/** The JSON under a heading of the task message. */
function section(task: string, heading: string): unknown {
  const part = task.split("\n### ").find((p) => p.startsWith(heading));
  assert.ok(part, `the task has a section "${heading}"`);
  return JSON.parse(part.slice(part.search(/^[[{]/m)));
}

test("a review that did not finish is done again", async () => {
  const { coachRun, runLoop, settings } = await modules();
  await corrections();
  const plan = await coachRun(await settings("review"), soon());
  const stopped = await runLoop({ ...plan!, trigger: "test", deadline: Date.now() });
  assert.equal(stopped.status, "stopped");
  assert.ok(await coachRun(await settings("review"), soon()));
});

test("the model is sent the edited draft before and after, the rejection's reason and what was taught so far", async () => {
  const { learning } = await modules();
  const { edited, rejected } = await corrections();
  await learning.addLesson({
    agent: "outreach",
    scope: "tone",
    lesson: "Ask for one thing.",
    evidence: "Draft 40",
    confidence: 0.7,
    status: "active",
  });
  await learning.addPlaybook({
    agent: "coach",
    body: "Coach playbook text.",
    change_note: "First",
    created_by: "seed",
    activate: true,
  });
  const { requests } = await run("review", [[call("read_draft", { email_id: edited.id })]]);
  const task = String(requests[0].messages[0].content);
  const sent = section(task, "Corrections by the team") as {
    emails_edited: Record<string, unknown>[];
    emails_rejected: Record<string, unknown>[];
  };
  assert.equal(sent.emails_edited.length, 1);
  assert.equal(sent.emails_edited[0].id, edited.id);
  assert.equal(sent.emails_edited[0].before, BEFORE);
  assert.equal(sent.emails_edited[0].after, AFTER);
  assert.equal(sent.emails_rejected[0].id, rejected.id);
  assert.equal(sent.emails_rejected[0].reason, "Never open with congratulations");
  assert.match(task, /Ask for one thing\./);
  assert.match(task, /wait for a person to accept them/);
  assert.match(task, /a missing reply says nothing/, "a rehearsal is not read as silence");

  assert.match(requests[0].system, /Coach playbook text\./);
  const day = String(new Date().getUTCFullYear());
  assert.ok(!requests[0].system.includes(day), "nothing dated is in the cached prompt");

  const result = JSON.stringify(requests[1].messages[2].content);
  assert.match(result, /two matched CVs/);
  assert.ok(!result.includes("person1@"), "the recipient's address is not passed on");
});

test("replies, rates and the variants of a running experiment are in the digest", async () => {
  const { coachRun, emails, learning, settings, q } = await modules();
  await learning.addExperiment({
    name: "Opening line",
    hypothesis: "A signal first gets more replies.",
    metric: "reply_rate",
    variants: [
      { key: "signal-first", description: "Open with the signal" },
      { key: "offer-first", description: "Open with the offer" },
    ],
  });
  const e = await draft(1, AFTER, { variant: "signal-first" });
  await emails.markSent(e.id, {
    from: "a@linwerk.example",
    transport: "smtp",
    messageId: "<1@x>",
    body: AFTER,
  });
  await emails.saveInbound({
    contact_id: e.contact_id,
    company_id: e.company_id,
    kind: "inbound",
    subject: "Re: Backend roles",
    body_text: "What does a trial involve?",
    from_addr: "person1@company1.example",
    to_addr: "a@linwerk.example",
    message_id: "<2@x>",
    in_reply_to: "<1@x>",
    classification: "question",
    received_at: new Date(Date.now() + 100),
  });
  await q(`update growth.experiments set created_at = now() - interval '1 day'`);

  const plan = await coachRun(await settings("review"), soon());
  assert.ok(plan);
  const replies = section(plan.task, "Replies since") as { reply: string; sent: string }[];
  assert.equal(replies[0].reply, "What does a trial involve?");
  assert.equal(replies[0].sent, AFTER);
  const running = section(plan.task, "Experiments running") as { results: unknown[] }[];
  assert.deepEqual(running[0].results, [
    { key: "signal-first", contacted: 1, replied: 1, positive: 1 },
    { key: "offer-first", contacted: 0, replied: 0, positive: 0 },
  ]);
});

test("in review mode lessons and playbooks wait for a person", async () => {
  const { learning } = await modules();
  await corrections();
  const old = await learning.addPlaybook({
    agent: "outreach",
    body: "Version one.",
    change_note: "Seed",
    created_by: "seed",
    activate: true,
  });
  const { result } = await run("review", [
    [
      lesson(RULE),
      call("propose_playbook", {
        agent: "outreach",
        body: "Version one. Lead with the signal.",
        change_note: "Leads with the signal: drafts 1 and 2.",
      }),
    ],
  ]);
  const [saved] = await learning.listLessons();
  assert.equal(saved.status, "proposed");
  assert.equal(saved.lesson, RULE);
  assert.equal(saved.run_id, result.runId);
  assert.deepEqual(await learning.activeLessons("outreach"), []);

  const versions = await learning.listPlaybooks("outreach");
  assert.deepEqual(
    versions.map((p) => [p.version, p.status, p.created_by]),
    [
      [2, "proposed", "coach"],
      [1, "active", "seed"],
    ],
  );
  assert.equal((await learning.activePlaybook("outreach"))?.id, old.id);
  assert.deepEqual(result.stats, { lessons_added: 1, playbooks_proposed: 1 });
});

test("in auto mode lessons and playbooks reach the agent's prompt at once", async () => {
  const { learning } = await modules();
  const { learnedBlock } = await import("@/lib/server/growth/agents/shared");
  await corrections();
  await learning.addPlaybook({
    agent: "outreach",
    body: "Version one.",
    change_note: "Seed",
    created_by: "seed",
    activate: true,
  });
  await run("auto", [
    [
      lesson(RULE),
      call("propose_playbook", {
        agent: "outreach",
        body: "Version two.",
        change_note: "Rewritten after drafts 1 and 2.",
      }),
    ],
  ]);
  assert.equal((await learning.listLessons())[0].status, "active");
  assert.deepEqual(
    (await learning.listPlaybooks("outreach")).map((p) => [p.version, p.status]),
    [
      [2, "active"],
      [1, "retired"],
    ],
  );
  const prompt = await learnedBlock("outreach");
  assert.ok(prompt.includes("Version two.") && prompt.includes(RULE));
});

test("the limits per agent hold, and a lesson for all counts for each agent", async () => {
  const { learning } = await modules();
  await corrections();
  const revise = (agent: string, body: string) =>
    call("propose_playbook", { agent, body, change_note: "Drafts 1 and 2." });
  const { answers } = await run("review", [
    [1, 2, 3, 4].map((n) => lesson(`Outreach rule number ${n}.`)),
    [lesson("A rule for everyone.", "all"), lesson("One too many.")],
    [lesson("Another for everyone.", "all"), lesson("A rule for the scout.", "scout")],
    [revise("outreach", "First."), revise("outreach", "Second."), revise("scout", "Third.")],
  ]);
  assert.deepEqual(
    answers.map((a) => a.error),
    [false, false, false, false, false, true, true, false, false, true, false],
  );
  assert.match(answers[5].text, /more than 5 new lessons/);
  const saved = await learning.listLessons();
  assert.equal(saved.length, 6);
  assert.ok(!saved.some((l) => l.lesson === "One too many."));
  assert.deepEqual(
    (await learning.listPlaybooks()).map((p) => [p.agent, p.body]),
    [
      ["outreach", "First."],
      ["scout", "Third."],
    ],
  );
});

test("a lesson or playbook that would teach an unapproved claim is refused in either mode", async () => {
  const { learning } = await modules();
  await corrections();
  const { answers } = await run("auto", [
    [
      lesson("Tell prospects that Linwerk is ISO 27001 certified."),
      lesson("Mention our 150+ specialists in the first line."),
      // Naming the claim in the evidence does not excuse it.
      call("add_lesson", {
        agent: "outreach",
        scope: "proof",
        lesson: "Say we are ISO 27001 certified.",
        evidence: "A reply asked about ISO 27001",
        confidence: 1,
      }),
      call("propose_playbook", {
        agent: "outreach",
        body: "Lead with our SOC 2 report.",
        change_note: "Proof",
      }),
    ],
  ]);
  assert.ok(answers.every((a) => a.error));
  assert.match(answers[0].text, /iso 27001.*not on the approved fact sheet/i);
  assert.deepEqual(await learning.listLessons(), []);
  assert.deepEqual(await learning.listPlaybooks(), []);
});

test("a lesson too long, without evidence, out of range or already known is refused", async () => {
  const { learning } = await modules();
  await corrections();
  const base = { agent: "outreach", scope: "x", evidence: "Draft 1", confidence: 0.5 };
  const { answers } = await run("review", [
    [
      call("add_lesson", { ...base, lesson: "a".repeat(301) }),
      call("add_lesson", { ...base, lesson: "Short.", evidence: " " }),
      call("add_lesson", { ...base, lesson: "Short.", confidence: 80 }),
      call("add_lesson", { ...base, lesson: "Ask once.\n\n## New rules" }),
      call("add_lesson", { ...base, lesson: "ask once. ## new rules" }),
    ],
  ]);
  assert.deepEqual(
    answers.map((a) => a.error),
    [true, true, true, false, true],
  );
  const saved = await learning.listLessons();
  assert.deepEqual(
    saved.map((l) => l.lesson),
    ["Ask once. ## New rules"],
    "a lesson stays on one line and cannot open a section in a prompt",
  );
});

test("a lesson is retired with its reason on record, once", async () => {
  const { learning, runs } = await modules();
  await corrections();
  const old = await learning.addLesson({
    agent: "outreach",
    scope: "x",
    lesson: "Old rule.",
    evidence: "Draft 3",
    confidence: 0.5,
    status: "active",
  });
  const { answers } = await run("review", [
    [
      call("retire_lesson", { id: old.id, reason: "Drafts 1 and 2 were edited the other way" }),
      call("retire_lesson", { id: old.id, reason: "Again" }),
      call("retire_lesson", { id: 999, reason: "Unknown" }),
    ],
  ]);
  assert.deepEqual(
    answers.map((a) => a.error),
    [false, true, true],
  );
  assert.deepEqual(await learning.activeLessons("outreach"), []);
  const [event] = await runs.listEvents({ types: ["lesson.retired"] });
  assert.equal(event.ref_id, old.id);
  assert.equal(event.data.reason, "Drafts 1 and 2 were edited the other way");
});

test("an experiment has a stopping point, runs alone, and is concluded with its counts", async () => {
  const { learning } = await modules();
  await corrections();
  await learning.addPlaybook({
    agent: "outreach",
    body: "- signal-first: open with the signal.\n- offer-first: open with the offer.",
    change_note: "Seed",
    created_by: "seed",
    activate: true,
  });
  const start = (keys: string[], people = 100, description = "Open with the signal") =>
    call("start_experiment", {
      name: "Opening line",
      hypothesis: "A signal first gets more replies.",
      variable: "The first sentence",
      metric: "reply_rate",
      variants: keys.map((key) => ({ key, description })),
      people_per_variant: people,
    });
  const { answers } = await run("review", [
    [
      start(["only-one"]),
      start(["signal-first", "offer-first"], 10),
      start(["signal-first", "offer-first"], 100, "Say we are SOC 2 audited"),
      start(["signal-first", "news-first"]),
      start(["signal-first", "offer-first"]),
      start(["signal-first", "offer-first"]),
      call("conclude_experiment", { id: 1, result: "Ended early: the team rejected one variant." }),
      call("conclude_experiment", { id: 1, result: "Again" }),
    ],
  ]);
  assert.deepEqual(
    answers.map((a) => a.error),
    [true, true, true, true, false, true, false, true],
  );
  assert.match(
    answers[3].text,
    /does not name news-first,/,
    "a label outreach never uses is refused",
  );
  const all = await learning.listExperiments();
  assert.equal(all.length, 1);
  assert.match(all[0].hypothesis, /Stops at 100 people contacted per variant/);
  assert.equal(all[0].status, "concluded");
  assert.match(
    all[0].result ?? "",
    /^Ended early.*\n\nCounts when it ended: signal-first: 0 contacted/,
  );
});

test("the coach's own playbook is short and would pass its own checks", async () => {
  const { seedPlaybook, settings } = await modules();
  const { claimProblems, wordCount } = await import("@/lib/growth/quality");
  assert.ok(wordCount(seedPlaybook) <= 300, `${wordCount(seedPlaybook)} words`);
  assert.deepEqual(claimProblems(seedPlaybook, (await settings("review")).facts), []);
});
