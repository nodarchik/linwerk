import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetDatabase } from "./helpers";

before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("migrations create the schema once and are safe to run concurrently", async () => {
  const { ensureSchema, q } = await import("@/lib/server/growth/db");
  await Promise.all([ensureSchema(), ensureSchema()]);
  const tables = await q<{ n: number }>(
    "select count(*)::int as n from information_schema.tables where table_schema = 'growth'",
  );
  assert.equal(tables[0].n, 19);
  const applied = await q<{ id: number }>("select id from growth.migrations order by id");
  assert.deepEqual(
    applied.map((r) => r.id),
    [1, 2, 3, 4, 5],
  );
});

test("settings merge saved changes over the defaults", async () => {
  const { getSettings, saveSettings, isKilled } =
    await import("@/lib/server/growth/store/settings");
  const first = await getSettings();
  assert.equal(first.sending.mode, "off");
  assert.equal(first.agents.outreach.autonomy, "review");
  assert.equal(await isKilled(), false);

  await saveSettings({ sending: { mode: "dry_run" } as never });
  await saveSettings({ killSwitch: true, sender: { name: "Test Sender" } as never });
  const next = await getSettings();
  assert.equal(next.sending.mode, "dry_run");
  assert.equal(
    next.sending.dailyCapPerMailbox,
    first.sending.dailyCapPerMailbox,
    "untouched fields keep defaults",
  );
  assert.equal(next.sender.name, "Test Sender");
  assert.equal(next.sender.company, "Linwerk");
  assert.equal(await isKilled(), true);
  await saveSettings({ killSwitch: false });
  assert.equal(await isKilled(), false);
});

test("companies are keyed by domain and research is merged, not duplicated", async () => {
  const crm = await import("@/lib/server/growth/store/crm");
  assert.equal(crm.normalizeDomain("https://www.Example.com/about?x=1"), "example.com");
  assert.equal(crm.normalizeDomain("not a domain"), "");

  const a = await crm.upsertCompany({
    name: "Example",
    domain: "https://www.example.com/",
    country: "gb",
    signals: [
      {
        type: "funding",
        detail: "Raised 10M",
        url: "https://example.com/news",
        date: "2026-11-01",
      },
    ],
  });
  assert.equal(a.created, true);
  assert.equal(a.company.domain, "example.com");
  assert.equal(a.company.country, "GB");
  assert.equal(a.company.region, "UK");
  assert.equal(a.company.stage, "new");

  const b = await crm.upsertCompany({
    name: "Example Ltd",
    domain: "example.com",
    fit_score: 80,
    fit_reason: "Hiring six engineers",
    qualify: true,
    signals: [
      {
        type: "funding",
        detail: "Raised 10M",
        url: "https://example.com/news",
        date: "2026-11-01",
      },
      {
        type: "hiring",
        detail: "6 engineering roles open",
        url: "https://example.com/careers",
        date: null,
      },
    ],
  });
  assert.equal(b.created, false);
  assert.equal(b.company.id, a.company.id);
  assert.equal(b.company.stage, "qualified");
  assert.equal(b.company.country, "GB", "a missing value does not erase a known one");
  assert.equal(b.company.signals.length, 2, "the same signal is not stored twice");

  const known = await crm.knownDomains(["example.com", "www.other.io", "junk"]);
  assert.deepEqual(known.known, ["example.com"]);
  assert.equal(await crm.countCompanies({ search: "exam" }), 1);
  assert.equal((await crm.listCompanies({ stage: "qualified" })).length, 1);
});

test("contacts are keyed by address; suppression covers the address and the domain", async () => {
  const crm = await import("@/lib/server/growth/store/crm");
  const { company } = await crm.upsertCompany({
    name: "Acme",
    domain: "acme.example",
    country: "US",
    fit_score: 90,
    qualify: true,
  });
  const a = await crm.upsertContact({
    company_id: company.id,
    full_name: "Dana Reyes",
    title: "CTO",
    email: "Dana@Acme.example",
    email_kind: "named",
  });
  assert.equal(a.created, true);
  assert.equal(a.contact.email, "dana@acme.example");
  assert.equal(a.contact.first_name, "Dana");
  const b = await crm.upsertContact({
    company_id: company.id,
    full_name: "Dana Reyes",
    email: "dana@acme.example",
    linkedin_url: "https://www.linkedin.com/in/x",
  });
  assert.equal(b.created, false);
  assert.equal(b.contact.title, "CTO");
  assert.equal(b.contact.linkedin_url, "https://www.linkedin.com/in/x");

  const first = await crm.contactsForFirstTouch(65, 10);
  assert.equal(first.length, 1);
  assert.equal(first[0].company.id, company.id);
  assert.ok(first[0].contact.created_at instanceof Date, "rows keep real dates");

  assert.equal(await crm.isSuppressed("dana@acme.example"), null);
  await crm.suppress("email", "DANA@acme.example", "unsubscribed");
  await crm.suppress("email", "dana@acme.example", "unsubscribed");
  assert.equal(await crm.isSuppressed("dana@acme.example"), "unsubscribed");
  await crm.suppress("domain", "https://blocked.example/", "manual");
  assert.equal(await crm.isSuppressed("anyone@blocked.example"), "manual");
});

test("a job is added once per dedupe key and claimed by one worker", async () => {
  const runs = await import("@/lib/server/growth/store/runs");
  const a = await runs.enqueueJob({
    agent: "scout",
    kind: "prospect",
    dedupeKey: "scout:slot-1",
    payload: { segment: "x" },
  });
  const b = await runs.enqueueJob({ agent: "scout", kind: "prospect", dedupeKey: "scout:slot-1" });
  assert.ok(a);
  assert.equal(b, null);
  await runs.enqueueJob({ agent: "system", kind: "send", priority: 5 });
  await runs.enqueueJob({
    agent: "chief",
    kind: "later",
    runAfter: new Date(Date.now() + 3_600_000),
  });

  const claimed = await Promise.all([runs.claimJob(), runs.claimJob(), runs.claimJob()]);
  const ids = claimed.filter(Boolean).map((j) => j!.id);
  assert.equal(ids.length, 2, "the job due in an hour is not claimed");
  assert.equal(new Set(ids).size, 2, "no job is claimed twice");
  assert.equal(claimed.find((j) => j?.kind === "send")?.attempts, 1);

  const scout = claimed.find((j) => j?.agent === "scout")!;
  assert.deepEqual(scout.payload, { segment: "x" });
  await runs.retryJob(scout, "boom", 0);
  const again = await runs.claimJob();
  assert.equal(again?.id, scout.id);
  assert.equal(again?.attempts, 2);
  await runs.retryJob(again!, "boom again", 0);
  const failed = (await runs.listJobs({ status: "failed" }))[0];
  assert.equal(failed.id, scout.id, "a job out of tries is failed, not retried for ever");
});

test("a lease is held by one caller until it is released or runs out", async () => {
  const runs = await import("@/lib/server/growth/store/runs");
  const got = await Promise.all([runs.acquireLease("send", 60), runs.acquireLease("send", 60)]);
  assert.equal(got.filter(Boolean).length, 1);
  assert.equal(await runs.acquireLease("send", 60), null);
  await runs.releaseLease("send");
  assert.ok(await runs.acquireLease("send", 60));
});

test("runs record their steps, totals and spend", async () => {
  const runs = await import("@/lib/server/growth/store/runs");
  const run = await runs.createRun({
    agent: "scout",
    kind: "prospect",
    trigger: "test",
    model: "m",
    title: "t",
  });
  await runs.addStep(run.id, 1, { type: "model", output: { text: "x".repeat(50_000) }, ms: 12.4 });
  await runs.addStep(run.id, 2, { type: "tool", name: "save_company", input: { a: 1 }, ok: false });
  await runs.saveRunProgress(run.id, {
    turns: 2,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 3,
    costUsd: 0.1234,
  });
  await runs.finishRun(run.id, { status: "ok", summary: "done", stats: { companies: 2 } });
  const saved = await runs.getRun(run.id);
  assert.equal(saved?.status, "ok");
  assert.equal(saved?.cost_usd, 0.1234);
  assert.deepEqual(saved?.stats, { companies: 2 });
  const steps = await runs.listSteps(run.id);
  assert.equal(steps.length, 2);
  assert.equal(
    (steps[0].output as { clipped: boolean }).clipped,
    true,
    "a huge trace value is cut",
  );
  assert.equal(steps[1].ok, false);
  assert.ok((await runs.spendToday()) >= 0.1234);
});

test("what a person asked for is given out once when it is over, with what came of it", async () => {
  const runs = await import("@/lib/server/growth/store/runs");
  const { q } = await import("@/lib/server/growth/db");
  const { briefFor, storeEmail } = await import("./stored-email");
  const crm = await import("@/lib/server/growth/store/crm");
  const end = async (
    agent: "outreach" | "inbox",
    kind: string,
    payload: object,
    status: string,
  ) => {
    const [{ id }] = await q<{ id: number }>(
      `insert into growth.jobs (agent, kind, payload, status, finished_at)
       values ($1, $2, $3, $4, case when $4 in ('done', 'failed', 'cancelled') then now() end) returning id`,
      [agent, kind, payload, status],
    );
    return id;
  };
  const wrote = await end("outreach", "draft", { contactId: 1 }, "done");
  const failed = await end("outreach", "brief", { companyId: 1 }, "failed");
  const answer = await end("inbox", "answer", { email_id: 1 }, "cancelled");
  // Not a request, not over, or over for too long.
  await end("outreach", "draft", {}, "done");
  await end("inbox", "triage", { email_id: 1 }, "done");
  await end("outreach", "draft", { contactId: 2 }, "queued");
  const old = await end("outreach", "draft", { contactId: 3 }, "done");
  await q("update growth.jobs set finished_at = now() - interval '8 days' where id = $1", [old]);

  const { company } = await crm.upsertCompany({ name: "Asked", domain: "asked.example" });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: "info@asked.example",
  });
  const [run] = await q<{ id: number }>(
    "insert into growth.runs (agent, kind, job_id) values ('outreach', 'draft', $1) returning id",
    [wrote],
  );
  const brief = await briefFor({ contact_id: contact.id, company_id: company.id });
  await q("update growth.research_briefs set run_id = $1", [run.id]);
  await storeEmail({
    contact_id: contact.id,
    company_id: company.id,
    run_id: run.id,
    step: 0,
    subject: "Hello",
    body_text: "Hello",
    to_addr: "info@asked.example",
    research_brief_id: brief.id,
    guard: { ok: true, blocks: [], warnings: [] },
  });

  // Two ticks at once share them out; neither gets one twice.
  const both = await Promise.all([runs.takeEndedRequests(), runs.takeEndedRequests()]);
  const taken = both.flat().sort((a, b) => a.id - b.id);
  assert.deepEqual(
    taken.map((j) => [j.id, j.emails, j.handoffs, j.briefs]),
    [
      [wrote, 1, 0, 1],
      [failed, 0, 0, 0],
      [answer, 0, 0, 0],
    ],
  );
  assert.deepEqual(await runs.takeEndedRequests(), []);
});
