import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { parseView } from "@/lib/admin/view";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

/** Ten in the morning of 10 March 2026 in Tbilisi: today's report is on 9 March. */
const NOW = new Date("2026-03-10T06:00:00Z");
const DAY_START = new Date("2026-03-08T20:00:00Z");

before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  const { ensureSchema } = await import("@/lib/server/growth/db");
  await ensureSchema();
  await q(
    `truncate growth.reports, growth.jobs, growth.settings, growth.events, growth.companies, growth.kv cascade`,
  );
  // A key that is only there to be counted as configured: no test sends a request with it.
  process.env.ANTHROPIC_API_KEY = "test-not-a-key";
  process.env.RESEND_API_KEY = "test-not-a-key";
});

const server = async () => ({
  ...(await import("@/lib/server/growth/admin/reports")),
  ...(await import("@/lib/server/growth/store/reports")),
  ...(await import("@/lib/server/growth/store/settings")),
  ...(await import("@/lib/server/growth/db")),
});

const jobs = async () =>
  (await server()).q<{
    id: number;
    agent: string;
    kind: string;
    status: string;
    trigger: string;
    payload: Record<string, unknown>;
  }>(`select id, agent, kind, status, trigger, payload from growth.jobs order by id`);

/** A pipeline with a fictional company in it is demo data. */
async function loadDemoCompany() {
  const { q } = await server();
  await q(`insert into growth.companies (name, domain, is_demo) values ('D', 'd.example', true)`);
}

const daily = (more: { body_md?: string; metrics?: Record<string, unknown> } = {}) => ({
  kind: "daily" as const,
  title: "9 March",
  body_md: "## Yesterday\nNothing.",
  period_start: DAY_START,
  period_end: new Date("2026-03-09T20:00:00Z"),
  ...more,
});

test("asking stores the question and queues its answer", async () => {
  const s = await server();
  const { reportId, jobId } = await s.askQuestion("How many replies\ncame from Germany?");
  const report = (await s.getReport(reportId))!;
  assert.deepEqual(
    [report.kind, report.title, report.question, report.body_md],
    ["ask", "How many replies came from Germany?", "How many replies\ncame from Germany?", ""],
  );
  assert.deepEqual(await jobs(), [
    {
      id: jobId,
      agent: "chief",
      kind: "ask",
      status: "queued",
      trigger: "manual",
      payload: { report_id: reportId },
    },
  ]);
  assert.deepEqual(await s.answerProgress(reportId), { status: "queued", held: null });
});

test("a question is refused, with the reason and nothing left behind", async () => {
  const s = await server();
  const refused = async (reason: RegExp) => {
    await assert.rejects(s.askQuestion("Anything?"), reason);
    assert.match((await s.whyNoChief())!, reason);
    assert.deepEqual(await s.listReports(), []);
    assert.deepEqual(await jobs(), []);
  };

  await s.saveSettings({ killSwitch: true });
  await refused(/kill switch is on/);
  await s.saveSettings({ killSwitch: false });

  delete process.env.ANTHROPIC_API_KEY;
  await refused(/ANTHROPIC_API_KEY is not set/);
  process.env.ANTHROPIC_API_KEY = "test-not-a-key";

  const { chief } = (await s.getSettings()).agents;
  await s.saveSettings({
    agents: { ...(await s.getSettings()).agents, chief: { ...chief, enabled: false } },
  });
  await refused(/switched off/);
  await s.saveSettings({ agents: { ...(await s.getSettings()).agents, chief } });

  await loadDemoCompany();
  await refused(/Demo data is loaded/);
});

test("the time the panel gives a run is enough to start a question and a report", async () => {
  const { tooLongFor } = await import("@/lib/server/growth/orchestrator/runner");
  // The budget of reports/actions.ts.
  const excluded = tooLongFor(270_000);
  assert.equal(excluded.includes("ask"), false);
  assert.equal(excluded.includes("daily"), false);
});

test("the queued job answers the question", async () => {
  const s = await server();
  const { runQueuedJob } = await import("@/lib/server/growth/orchestrator/api");
  const { reportId, jobId } = await s.askQuestion("How many replies came in?");
  const model = scripted([
    reply([call("submit_answer", { title: "No replies yet", markdown: "None came in." })]),
    reply("Done."),
  ]);
  const outcome = await runQueuedJob(jobId, 270_000, { client: model.client });
  assert.equal(outcome?.result, "done");
  assert.equal((await s.getReport(reportId))!.body_md, "None came in.");
});

test("while the day's budget is used up, Reports gives the numbers alone and no answer, and says so before", async () => {
  const s = await server();
  const { runQueuedJob } = await import("@/lib/server/growth/orchestrator/api");
  const { WRITE_REPORT } = await import("@/lib/admin/run-question");
  await s.saveSettings({
    dailyBudgetUsd: 0,
    report: { ...(await s.getSettings()).report, email: false },
  });
  const { reportId, jobId } = await s.askQuestion("How many replies came in?");
  const model = scripted([]);
  await runQueuedJob(jobId, 270_000, { client: model.client });
  assert.match(
    (await s.getReport(reportId))!.body_md,
    /^This question could not be answered\. .*budget.* used up\. You can ask it again\.$/,
  );
  const job = await s.requestTodaysReport();
  await runQueuedJob(job.id, 270_000, { client: model.client });
  assert.match(
    (await s.latestMorningReport())!.title,
    /^Key numbers for .* \(no written summary\)$/,
  );

  assert.ok(
    String(WRITE_REPORT.description).includes(
      "While the budget is used up, you may get a report with the key numbers only.",
    ),
  );
  assert.ok(
    readFileSync("src/app/(admin)/admin/(panel)/reports/page.tsx", "utf8").includes(
      "The answer usually takes about a minute, and longer while the agents are busy. While today's model budget is used up, you may get no answer before 00:00 UTC.",
    ),
  );
});

test("today's report: missing, queued once, then written", async () => {
  const s = await server();
  assert.deepEqual(await s.todaysReport(await s.getSettings(), NOW), { written: null, job: null });

  const job = await s.requestTodaysReport(NOW);
  assert.deepEqual([job.agent, job.kind, job.status], ["chief", "daily", "queued"]);
  // A second click runs the waiting job; it does not add one.
  assert.equal((await s.requestTodaysReport(NOW)).id, job.id);
  assert.equal((await jobs()).length, 1);
  assert.equal((await s.todaysReport(await s.getSettings(), NOW)).job, "queued");

  await s.q(`update growth.jobs set status = 'running'`);
  await assert.rejects(s.requestTodaysReport(NOW), /being written now/);
  await s.q(`delete from growth.jobs`);

  // A plain report built from the numbers does not count as written.
  await s.addReport(daily({ metrics: { fallback: true } }));
  await s.requestTodaysReport(NOW);
  await s.q(`delete from growth.jobs`);

  const written = await s.addReport(daily());
  assert.equal((await s.todaysReport(await s.getSettings(), NOW)).written?.id, written.id);
  await assert.rejects(s.requestTodaysReport(NOW), /written already/);
  assert.deepEqual(await jobs(), []);
});

test("no report is asked for while demo data is loaded or the kill switch is on", async () => {
  const s = await server();
  await s.saveSettings({ killSwitch: true });
  await assert.rejects(s.requestTodaysReport(NOW), /kill switch is on/);
  await s.saveSettings({ killSwitch: false });
  await loadDemoCompany();
  await assert.rejects(s.requestTodaysReport(NOW), /Demo data is loaded/);
  assert.deepEqual(await jobs(), []);
});

test("a report is emailed to the team once", async () => {
  const s = await server();
  const sent: string[] = [];
  const send = async (m: { subject: string }) => void sent.push(m.subject);
  const report = await s.addReport(daily());

  assert.equal(await s.emailToTeam(report.id, send), "Emailed to the team");
  assert.deepEqual(sent, ["Linwerk growth: 9 March"]);
  assert.ok((await s.getReport(report.id))!.emailed_at);
  await assert.rejects(s.emailToTeam(report.id, send), /emailed already/);
  assert.equal(sent.length, 1);
});

test("emailing says why it cannot", async (t) => {
  const s = await server();
  t.mock.method(console, "error", () => {});
  const sent: unknown[] = [];
  const send = async (m: unknown) => void sent.push(m);
  const report = await s.addReport(daily());
  const empty = await s.addReport({ kind: "ask", title: "Q", question: "Q?", body_md: "" });

  await assert.rejects(s.emailToTeam(999_999, send), /deleted/);
  await assert.rejects(s.emailToTeam(empty.id, send), /no text to send/);

  delete process.env.RESEND_API_KEY;
  await assert.rejects(s.emailToTeam(report.id, send), /RESEND_API_KEY is not set/);
  process.env.RESEND_API_KEY = "test-not-a-key";

  const { report: reportSettings } = await s.getSettings();
  await s.saveSettings({ report: { ...reportSettings, email: false } });
  await assert.rejects(s.emailToTeam(report.id, send), /switched off in Settings/);
  await s.saveSettings({ report: reportSettings });

  await s.saveSettings({ killSwitch: true });
  await assert.rejects(s.emailToTeam(report.id, send), /kill switch is on/);
  await s.saveSettings({ killSwitch: false });

  const failing = async () => {
    throw new Error("Resend answered 500");
  };
  await assert.rejects(s.emailToTeam(report.id, failing), /did not go out/);
  assert.equal((await s.getReport(report.id))!.emailed_at, null);

  await loadDemoCompany();
  await assert.rejects(s.emailToTeam(report.id, send), /Demo data is loaded/);
  assert.equal(sent.length, 0);
});

test("the list filters, searches, pages and leaves out the report shown above it", async () => {
  const s = await server();
  const first = await s.addReport(daily({ body_md: "A bounce in Berlin." }));
  const second = await s.addReport(daily());
  const asked = await s.addReport({
    kind: "ask",
    title: "Germany?",
    question: "Germany?",
    body_md: "",
  });
  await s.q(`update growth.reports set created_at = now() - make_interval(days => 10 - id % 10)`);
  await s.q(`update growth.reports set created_at = created_at + interval '1 hour' where id = $1`, [
    asked.id,
  ]);

  const find = (params: Record<string, string> = {}, without: number | null = null, perPage = 25) =>
    s.findReports(parseView(params, { filters: s.REPORT_FILTERS, perPage }), without);
  const ids = async (...args: Parameters<typeof find>) =>
    (await find(...args)).rows.map((r) => r.id).sort((a, b) => a - b);

  assert.deepEqual(await ids(), [first.id, second.id, asked.id]);
  assert.deepEqual(await ids({ kind: "ask" }), [asked.id]);
  assert.deepEqual(await ids({ q: "berlin" }), [first.id]);
  assert.deepEqual(await ids({ q: "%" }), [], "% is a character, not a wildcard");
  assert.deepEqual(await ids({}, second.id), [first.id, asked.id]);
  const page = await find({ page: "2" }, null, 2);
  assert.deepEqual([page.rows.length, page.total], [1, 3]);
  const answered = Object.fromEntries((await find()).rows.map((r) => [r.id, r.answered]));
  assert.deepEqual(answered, { [first.id]: true, [second.id]: true, [asked.id]: false });
});
