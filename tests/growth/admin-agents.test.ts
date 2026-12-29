import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { parseView } from "@/lib/admin/view";
import { AGENT_IDS } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

// A key that is not one, and an address nothing listens on: no test here may reach the model.
process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-a-real-key";
process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
delete process.env.ANTHROPIC_AUTH_TOKEN;

before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const load = async () => ({
  ...(await import("@/lib/server/growth/admin/agents")),
  ...(await import("@/lib/server/growth/store/runs")),
  ...(await import("@/lib/server/growth/store/settings")),
  ...(await import("@/lib/server/growth/db")),
});

beforeEach(async () => {
  const { q, saveSettings } = await load();
  await q(`delete from growth.jobs`);
  await q(`delete from growth.kv`);
  await saveSettings({ killSwitch: false, dailyBudgetUsd: 25 });
});

const jobs = async () => {
  const { q } = await load();
  return q<{
    agent: string;
    kind: string;
    status: string;
    trigger: string;
    priority: number;
    payload: Record<string, unknown>;
  }>(`select agent, kind, status, trigger, priority, payload from growth.jobs order by id`);
};

// ---------------------------------------------------------------------------------------------------------------------
// Run now

test("run now is refused, with the reason, while nothing may run", async () => {
  const { startRun, saveSettings, getSettings, q } = await load();
  const ask = () => startRun({ agent: "outreach", kind: "draft" });
  const prospect = () => startRun({ agent: "scout", kind: "prospect" });

  await saveSettings({ killSwitch: true });
  await assert.rejects(ask(), /kill switch is on/);
  await saveSettings({ killSwitch: false });

  const { agents } = await getSettings();
  await saveSettings({ agents: { outreach: { ...agents.outreach, enabled: false } } as never });
  await assert.rejects(ask(), /Outreach is switched off/);
  await saveSettings({ agents: { outreach: agents.outreach } as never });

  const key = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  await assert.rejects(ask(), /ANTHROPIC_API_KEY is not set/);
  process.env.ANTHROPIC_API_KEY = key;

  await q(
    `insert into growth.companies (name, domain, is_demo) values ('Demo', 'demo.example', true)`,
  );
  await assert.rejects(ask(), /Demo data is loaded/);
  assert.deepEqual(await jobs(), [], "a refusal queues nothing");

  // The backend hands back a waiting prospecting job without looking whether it may run; the panel does look.
  await q(`insert into growth.jobs (agent, kind, payload) values ('scout', 'prospect', '{}')`);
  await assert.rejects(prospect(), /Demo data is loaded/);
  await q(`delete from growth.companies where is_demo`);
});

test("a start whose result leaves the system without an approval asks first", async () => {
  const { MANUAL_RUNS } = await load();
  const { runQuestion, WRITE_REPORT } = await import("@/lib/admin/run-question");
  const asked = (autonomy: "review" | "auto") =>
    AGENT_IDS.flatMap((agent) =>
      MANUAL_RUNS[agent]
        .filter((kind) => runQuestion(agent, kind, autonomy))
        .map((kind) => `${agent}/${kind}`),
    );
  assert.deepEqual(asked("review"), ["chief/daily"]);
  assert.deepEqual(asked("auto"), ["marketing/blog", "chief/daily"]);
  // The button on Agents asks through the same words as the one on Reports.
  assert.equal(runQuestion("chief", "daily", "auto"), WRITE_REPORT);
  for (const file of ["agents/run-buttons.tsx", "reports/report-buttons.tsx"])
    assert.match(
      readFileSync(`src/components/admin/${file}`, "utf8"),
      /confirm=\{(?:WRITE_REPORT|runQuestion\(agent, kind, autonomy\))\}/,
      file,
    );
  // It is asked as well while the day's budget is used up. From Reports the chief then files the numbers at once.
  assert.ok(
    String(WRITE_REPORT.description).includes(
      "It can take a few minutes, or longer while the agents are busy or today's model budget is used up. While the budget is used up, you may get a report with the key numbers only.",
    ),
  );
  // What stands there after the press has the same two reasons for a wait.
  for (const page of ["reports/page.tsx", "reports/[id]/page.tsx"])
    assert.match(
      readFileSync(`src/app/(admin)/admin/(panel)/${page}`, "utf8"),
      /can take a few minutes, or longer while the agents are busy or today's model budget is used up\. It appears here by itself\./,
      page,
    );
});

test("run now queues exactly one job, however often it is pressed", async () => {
  const { startRun } = await load();
  const first = await startRun({ agent: "outreach", kind: "draft" });
  assert.equal(first.runNow, true);
  assert.match(first.message, /^Starting now/);
  const again = await startRun({ agent: "outreach", kind: "draft" });
  assert.equal(again.jobId, first.jobId);
  assert.match(again.message, /queued already/);
  assert.deepEqual(await jobs(), [
    {
      agent: "outreach",
      kind: "draft",
      status: "queued",
      trigger: "manual",
      priority: 9,
      payload: {},
    },
  ]);
});

test("a prospecting run takes the chosen segment, or the next in the rotation", async () => {
  const { startRun, getSettings } = await load();
  const { segments } = await getSettings();

  const chosen = await startRun({ agent: "scout", kind: "prospect", segment: segments[2].key });
  assert.deepEqual((await jobs())[0].payload, { segment: segments[2].key });
  const same = await startRun({ agent: "scout", kind: "prospect", segment: segments[2].key });
  assert.equal(same.jobId, chosen.jobId);
  // Without a choice, a prospecting job that waits anyway is the one that runs.
  const next = await startRun({ agent: "scout", kind: "prospect", segment: "next" });
  assert.equal(next.jobId, chosen.jobId);
  assert.equal((await jobs()).length, 1);

  const { q } = await load();
  await q(`delete from growth.jobs`);
  await startRun({ agent: "scout", kind: "prospect", segment: "next" });
  assert.deepEqual((await jobs())[0].payload, { segment: segments[0].key });

  await assert.rejects(
    startRun({ agent: "scout", kind: "prospect", segment: "nowhere" }),
    /switched off or no longer exists/,
  );
  await assert.rejects(startRun({ agent: "inbox", kind: "triage" }), /cannot be asked/);
  await assert.rejects(startRun({ agent: "coach", kind: "draft" }), /cannot be asked/);
  assert.equal((await jobs()).length, 1);
});

test("a job that cannot start now is queued and left to the scheduler", async () => {
  const { startRun, saveSettings, q } = await load();

  await q(
    `insert into growth.jobs (agent, kind, status, locked_at) values ('coach', 'nightly', 'running', now())`,
  );
  const behind = await startRun({ agent: "coach", kind: "nightly" });
  assert.equal(behind.runNow, false);
  assert.match(behind.message, /scheduler starts this one/);

  await saveSettings({ dailyBudgetUsd: 0 });
  const broke = await startRun({ agent: "chief", kind: "daily" });
  assert.equal(broke.runNow, false);
  assert.match(broke.message, /budget is used up/);
  assert.equal((await jobs()).filter((j) => j.status === "queued").length, 2);
});

test("a run that finds nothing to do leaves a note that the card shows", async () => {
  const { startRun, runNow, recentNotes, activeWork } = await load();
  const started = await startRun({ agent: "outreach", kind: "draft" });
  await runNow(started.jobId); // nobody is in the pipeline: no model is asked
  assert.deepEqual(await activeWork(), []);
  const [note] = await recentNotes("outreach");
  assert.deepEqual(
    [note.kind, note.status, note.note],
    ["draft", "done", "Nobody is due for a message"],
  );
  assert.deepEqual(await recentNotes("scout"), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Lists

const NOW = new Date("2026-12-23T09:00:00Z"); // 13:00 in Tbilisi

/** Writes a run that started `hoursAgo` before NOW and lasted `seconds`. */
async function seedRun(
  agent: "scout" | "outreach",
  kind: string,
  status: "ok" | "error" | "stopped",
  hoursAgo: number,
  seconds: number,
  cost: number,
) {
  const { q } = await load();
  const at = new Date(NOW.getTime() - hoursAgo * 3_600_000);
  const rows = await q<{ id: number }>(
    `insert into growth.runs (agent, kind, status, started_at, finished_at, cost_usd)
     values ($1, $2, $3, $4, $4::timestamptz + make_interval(secs => $5), $6) returning id`,
    [agent, kind, status, at, seconds, cost],
  );
  return rows[0].id;
}

test("an agent's runs are filtered, sorted, paged and counted", async () => {
  const { findRuns, runKinds, q, RUN_SORTS } = await load();
  await q(`delete from growth.runs`);
  const a = await seedRun("scout", "prospect", "ok", 1, 30, 0.5);
  const b = await seedRun("scout", "enrich", "error", 30, 90, 0.2);
  const c = await seedRun("scout", "prospect", "ok", 50, 10, 0.9);
  await seedRun("outreach", "draft", "ok", 1, 5, 1);

  const find = async (params: Record<string, string>, perPage = 25) => {
    const view = parseView(params, {
      filters: { status: null, kind: null },
      sorts: RUN_SORTS,
      defaultSort: "-started",
      perPage,
    });
    const { rows, total } = await findRuns("scout", view);
    return { ids: rows.map((r) => r.id), total };
  };
  assert.deepEqual(await find({}), { ids: [a, b, c], total: 3 });
  assert.deepEqual(await find({ sort: "-cost" }), { ids: [c, a, b], total: 3 });
  assert.deepEqual(await find({ sort: "duration" }), { ids: [c, a, b], total: 3 });
  assert.deepEqual(await find({ status: "error" }), { ids: [b], total: 1 });
  assert.deepEqual(await find({ kind: "prospect" }), { ids: [a, c], total: 2 });
  assert.deepEqual(await find({ page: "2" }, 2), { ids: [c], total: 3 });
  assert.deepEqual(await find({ status: "'; drop table x" }), { ids: [], total: 0 });
  assert.deepEqual(await runKinds("scout"), ["prospect", "enrich"]);
});

test("a run ended by the kill switch is not said to have met a limit", async () => {
  const { findRuns, q } = await load();
  const { statusOf, runState } = await import("@/lib/admin/status");
  const { agentStatsBetween } = await import("@/lib/server/growth/store/metrics");
  await q(`delete from growth.runs`);
  const limit = await seedRun("scout", "prospect", "stopped", 1, 30, 0.5);
  const killed = await seedRun("scout", "prospect", "stopped", 2, 30, 0.5);
  await q(`update growth.runs set error = 'Reached the limit of 24 turns' where id = $1`, [limit]);
  await q(`update growth.runs set error = 'Stopped by the kill switch' where id = $1`, [killed]);
  const find = async (params: Record<string, string>) =>
    (await findRuns("scout", parseView(params, { filters: { status: null, kind: null } }))).rows;
  assert.deepEqual((await find({})).map((r) => [r.id, statusOf("run", runState(r)).label]).sort(), [
    [limit, "Stopped at a limit"],
    [killed, "Stopped by the kill switch"],
  ]);
  assert.deepEqual(
    (await find({ status: "stopped" })).map((r) => r.id),
    [limit],
  );
  assert.deepEqual(
    (await find({ status: "killed" })).map((r) => r.id),
    [killed],
  );
  const [scout] = await agentStatsBetween(new Date(0), new Date(Date.now() + 1000));
  assert.deepEqual([scout.stopped_by_a_limit, scout.stopped_by_kill_switch], [1, 1]);
});

test("the chart has 30 local days, empty ones included", async () => {
  const { agentDays, q } = await load();
  await q(`delete from growth.runs`);
  await seedRun("scout", "prospect", "ok", 1, 30, 0.5);
  await seedRun("scout", "prospect", "ok", 12, 30, 0.25); // 01:00 on the 23rd in Tbilisi, 21:00 UTC on the 22nd
  await seedRun("scout", "prospect", "ok", 24 * 29, 30, 1); // the first day shown
  await seedRun("scout", "prospect", "ok", 24 * 31, 30, 9); // before it
  await seedRun("outreach", "draft", "ok", 1, 5, 1);
  const days = await agentDays("scout", "Asia/Tbilisi", NOW);
  assert.equal(days.length, 30);
  assert.deepEqual(days.at(-1), { day: "2026-12-23", runs: 2, spend: 0.75 });
  assert.deepEqual(days[0], { day: "2026-11-24", runs: 1, spend: 1 });
  assert.equal(
    days.reduce((n, d) => n + d.runs, 0),
    3,
  );
});

test("the six agents: last run, week, queue, next slot and the scheduler's last call", async () => {
  const { agentsOverview, getSettings, q, kvSet, logEvent } = await load();
  await q(`delete from growth.runs`);
  await seedRun("scout", "prospect", "error", 2, 30, 0.5);
  const latest = await seedRun("scout", "prospect", "ok", 1, 30, 0.25);
  await seedRun("scout", "prospect", "ok", 24 * 20, 30, 9); // older than the week
  await q(
    `insert into growth.jobs (agent, kind, status, locked_at) values ('scout', 'enrich', 'running', now())`,
  );
  await q(`insert into growth.jobs (agent, kind) values ('outreach', 'draft')`);
  const settings = await getSettings();

  const never = await agentsOverview(settings, NOW);
  assert.deepEqual(
    never.cards.map((c) => c.agent),
    ["scout", "outreach", "inbox", "marketing", "coach", "chief"],
  );
  const scout = never.cards[0];
  assert.equal(scout.last?.id, latest);
  assert.deepEqual(scout.week, { runs: 2, failed: 1, spend: 0.75 });
  assert.deepEqual(
    scout.work.map((w) => [w.kind, w.status, w.delayed]),
    [["enrich", "running", false]],
  );
  assert.equal(scout.blocked, null);
  assert.equal(scout.next?.at.toISOString(), "2026-12-23T12:30:00.000Z", "16:30 in Tbilisi");
  assert.equal(never.cards[1].work.length, 1);
  assert.equal(never.cards[2].next, null, "the inbox agent has no timetable");
  assert.equal(never.tick, null);
  assert.equal(never.tickLate, true);

  const tick = (minutesAgo: number) => {
    const at = new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
    return {
      startedAt: at,
      finishedAt: at,
      ms: 1200,
      stopped: null,
      held: "The daily budget of $25 is used up",
      steps: {
        send: { ms: 5, result: { sent: 2, postponed: 0, cancelled: 0, failed: 1 } },
        plan: { ms: 2, result: { queued: ["scout/prospect"] } },
        inbox: { ms: 3, error: "connect ECONNREFUSED" },
      },
      jobs: [
        {
          jobId: 7,
          agent: "scout",
          kind: "prospect",
          result: "done",
          runId: latest,
          costUsd: 0.2,
          ms: 9,
        },
      ],
    };
  };
  await kvSet("tick:last", tick(5));
  const fresh = await agentsOverview(settings, NOW);
  assert.equal(fresh.tickLate, false);
  assert.deepEqual(
    fresh.tick?.steps.map((s) => [s.label, s.text, s.failed]),
    [
      ["Read mail", "connect ECONNREFUSED", true],
      ["Send email", "2 emails sent, 1 failed", false],
      ["Plan work", "Queued: find companies", false],
    ],
  );
  assert.deepEqual(
    [fresh.tick?.jobs[0].label, fresh.tick?.jobs[0].result, fresh.tick?.jobs[0].runId],
    ["Find companies", "Done", latest],
  );

  await kvSet("tick:last", tick(20));
  assert.equal((await agentsOverview(settings, NOW)).tickLate, true);
  // Stopped on purpose is not a fault of the scheduler.
  await q(
    `insert into growth.companies (name, domain, is_demo) values ('Demo', 'demo.example', true)`,
  );
  const stopped = await agentsOverview(settings, NOW);
  assert.equal(stopped.tickLate, false);
  assert.match(stopped.cards[0].blocked!, /Demo data/);
  await q(`delete from growth.companies`);
  await logEvent("test", "unused");
});

test("a used-up budget says until when the agents wait, for planned and for queued work", async () => {
  const a = await load();
  await a.q(`delete from growth.runs`);
  await a.q(`insert into growth.jobs (agent, kind) values ('outreach', 'draft')`);
  const view = parseView({}, { filters: { status: null, kind: null } });
  const settings = await a.getSettings();
  assert.equal((await a.agentsOverview(settings)).heldUntil, null);
  assert.equal((await a.agentDetail("scout", settings, view)).heldUntil, null);

  await seedRun("scout", "prospect", "ok", 0, 1, 25);
  // Seeded against a fixed clock; the budget counts from today's midnight.
  await a.q(`update growth.runs set started_at = now()`);
  const { heldUntil } = await a.agentsOverview(settings);
  const midnight = new Date();
  midnight.setUTCHours(24, 0, 0, 0);
  assert.equal(heldUntil?.getTime(), midnight.getTime());
  assert.equal(
    (await a.agentDetail("scout", settings, view)).heldUntil?.getTime(),
    midnight.getTime(),
  );

  const hour = 3_600_000;
  const before = new Date(midnight.getTime() - hour);
  const later = new Date(midnight.getTime() + hour);
  assert.equal(a.waitsForBudget(before, heldUntil), heldUntil, "a slot of today waits");
  assert.equal(a.waitsForBudget(null, heldUntil), heldUntil, "and so does what is queued");
  assert.equal(a.waitsForBudget(later, heldUntil), null, "tomorrow's slot is not affected");
  assert.equal(a.waitsForBudget(before, null), null);
  await a.q(`delete from growth.runs`);
});

test("a run shows the effort it had, and an old title no credential", async () => {
  const a = await load();
  await a.q(`delete from growth.runs`);
  const id = await seedRun("scout", "prospect", "ok", 1, 30, 0.1);
  assert.equal(a.effortOf((await a.runTrace(id))!.run), "Not recorded");
  await a.q(
    `update growth.runs set effort = 'high', title = 'Key sk-ant-test-not-a-real-key' where id = $1`,
    [id],
  );
  assert.equal(a.effortOf((await a.runTrace(id))!.run), "High");
  const view = parseView({}, { filters: { status: null, kind: null } });
  const { rows } = await a.findRuns("scout", view);
  assert.equal(rows[0].title, "Key [hidden]");
  assert.ok(rows[0].started_at instanceof Date);
});

// ---------------------------------------------------------------------------------------------------------------------
// The trace

test("the trace keeps the order of events, links what was made and hides credentials", async () => {
  const { runTrace, createRun, addStep, finishRun, enqueueJob } = await load();
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");

  const job = await enqueueJob({
    agent: "outreach",
    kind: "draft",
    payload: { segment: "ai-product" },
  });
  const run = await createRun({
    jobId: job!.id,
    agent: "outreach",
    kind: "draft",
    trigger: "manual",
    model: "claude-opus-5-6",
    title: "Write to 1 person",
    input: { contacts: 1 },
  });
  const { company } = await upsertCompany({
    name: "Acme",
    domain: "acme.example",
    source: `scout run ${run.id}`,
  });
  const { contact } = await upsertContact({ company_id: company.id, email: "info@acme.example" });
  const email = await storeEmail({
    contact_id: contact.id,
    company_id: company.id,
    run_id: run.id,
    kind: "sequence",
    step: 0,
    subject: "Your open roles",
    body_text: "Hello",
    to_addr: "info@acme.example",
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });

  process.env.TEST_SECRET_TOKEN = "tok-very-secret-value";
  await addStep(run.id, 1, {
    type: "model",
    output: { text: "Writing.", calls: [{ tool: "save_draft" }] },
  });
  // A second reading is stored with a high number, as agents/review.ts does, between the call and its answer.
  await addStep(run.id, 500_000, {
    type: "guard",
    name: "review",
    output: { verdict: "pass", issues: [] },
  });
  await addStep(run.id, 2, {
    type: "tool",
    name: "save_draft",
    input: { contact_id: contact.id },
    output: { email_id: email.id, status: "pending_approval", warnings: [] },
  });
  await addStep(run.id, 3, {
    type: "tool",
    name: "read_companies",
    output: { company_id: company.id },
  });
  await addStep(run.id, 4, {
    type: "tool",
    name: "save_company",
    ok: false,
    output: { error: "tok-very-secret-value at postgres://user:hunter22@db.example/x" },
  });
  await addStep(run.id, 5, {
    type: "tool",
    name: "handoff",
    output: { handoff_id: 999_999 },
  });
  await finishRun(run.id, {
    status: "error",
    error: "Refused key tok-very-secret-value",
    summary: "Wrote one.",
    stats: { drafts_written: 1 },
  });

  const trace = (await runTrace(run.id))!;
  delete process.env.TEST_SECRET_TOKEN;
  assert.deepEqual(
    trace.steps.map((s) => [s.type, s.name]),
    [
      ["model", null],
      ["guard", "review"],
      ["tool", "save_draft"],
      ["tool", "read_companies"],
      ["tool", "save_company"],
      ["tool", "handoff"],
    ],
  );
  assert.deepEqual(
    trace.steps[2].made.map((p) => [p.what, p.title, p.href, p.status?.value]),
    [["Email", "Your open roles, Acme", `/admin/pipeline/${company.id}`, "pending_approval"]],
  );
  assert.deepEqual(trace.steps[3].made, [], "reading is not making");
  assert.deepEqual(trace.steps[5].made, [], "a row that is not there gives no link");
  assert.deepEqual(
    trace.made.map((p) => p.what),
    ["Company", "Email"],
  );
  assert.equal(trace.segment, "ai-product");
  assert.equal(trace.run.error, "Refused key [hidden]");
  assert.deepEqual(trace.steps[4].output, {
    error: "[hidden] at postgres://[hidden]@db.example/x",
  });
  assert.equal(trace.job?.attempts, 0);
  assert.ok(trace.run.started_at instanceof Date);

  assert.equal(await runTrace(run.id + 1000), null);
  assert.equal(await runTrace(9_999_999_999), null);
});
