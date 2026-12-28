import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { AGENT_IDS, type AgentId, type Email, type Handoff, type Job } from "@/lib/growth/types";
import type { Settings } from "@/lib/growth/settings";
import type { RawMail } from "@/lib/growth/inbound";
import type { ModelClient, ModelRequest } from "@/lib/server/growth/llm/model";
import type { Mailbox } from "@/lib/server/growth/mail/mailboxes";
import type { OutgoingMail } from "@/lib/server/growth/mail/smtp";
import { briefInput, call, NEWS, page, reply, researchFor, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

/** Every variable that could lead to a real service. None of them may be set in this file by accident. */
const SERVICES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OUTREACH_MAILBOXES",
  "GROWTH_SECRET",
  "CRON_SECRET",
  "RESEND_API_KEY",
  "LINKEDIN_ACCESS_TOKEN",
  "LINKEDIN_AUTHOR_URN",
  "HUNTER_API_KEY",
];
const clearServices = () => SERVICES.forEach((name) => delete process.env[name]);

before(resetDatabase);
after(async () => {
  clearServices();
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  clearServices();
  const { q } = await import("@/lib/server/growth/db");
  const tables = await q<{ name: string }>(
    `select quote_ident(tablename) as name from pg_tables where schemaname = 'growth' and tablename <> 'migrations'`,
  );
  await q(`truncate ${tables.map((t) => `growth.${t.name}`).join(", ")} restart identity cascade`);
});

const load = async () => ({
  ...(await import("@/lib/server/growth/orchestrator/tick")),
  ...(await import("@/lib/server/growth/orchestrator/runner")),
  api: await import("@/lib/server/growth/orchestrator/api"),
  db: await import("@/lib/server/growth/db"),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
  runs: await import("@/lib/server/growth/store/runs"),
  reports: await import("@/lib/server/growth/store/reports"),
  settings: await import("@/lib/server/growth/store/settings"),
});

/** Tuesday 22 December 2026 in Tbilisi, the default time zone. */
const tuesday = (time: string) => new Date(`2026-12-22T${time}:00+04:00`);
/** A time without a single slot, for tests about jobs that are queued by hand. */
const QUIET = tuesday("01:00");

/** Saves settings in which only the named agents are on. */
async function only(agents: AgentId[], patch: Record<string, unknown> = {}) {
  const { settings } = await load();
  return settings.saveSettings({
    sender: { name: "Test Sender", title: "Director", postalAddress: "1 Test Street, Testville" },
    // These tests are about the orchestrator; writing to a named person needs the setting that allows it.
    outreach: { llmReview: false, namedContacts: true },
    ...patch,
    agents: Object.fromEntries(
      AGENT_IDS.map((a) => [
        a,
        { enabled: agents.includes(a), ...(patch.agents as Record<string, object>)?.[a] },
      ]),
    ),
  } as never);
}

const jobs = async () => (await load()).db.q<Job>("select * from growth.jobs order by id");
const nobody = () => scripted([]);

let n = 0;
/** A company with a decision maker who is due for a first email. */
async function prospect() {
  const { crm } = await load();
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({
    name: `Sample ${n}`,
    domain,
    country: "GB",
    industry: "Logistics software",
    size: "51-200",
    legal_form: "Ltd",
    legal_form_source: `https://${domain}/legal`,
    summary:
      "Sells route planning software to hauliers. It is moving its planner to a new platform.",
    segment: "scaleup-hiring",
    signals: [
      {
        type: "hiring",
        detail: "Four backend roles are open",
        url: `https://${domain}/jobs`,
        date: "2026-12-01",
      },
    ],
    fit_score: 80,
    fit_reason: "Hiring ahead of a platform move",
    qualify: true,
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    title: "CTO",
    email: `test.person@${domain}`,
    email_kind: "named",
  });
  return { company, contact };
}

const BODY = `Hello Test,

I saw that you have four backend roles open while the planner is moving to a new platform. I suppose that leaves the current team covering both the move and the everyday work.

We place senior engineers in a client's team, under its own management. Each one starts with a trial period, and there is no recruitment fee.

Would a pair of extra hands be useful while you hire?`;

const draft = (contactId: number) =>
  reply([
    ...researchFor(contactId, 0, { person_findings: [] }),
    call("save_draft", {
      contact_id: contactId,
      step: 0,
      subject: "Backend roles and the planner move",
      body: BODY,
      variant: "Fact first",
      why: "Four open roles during a platform move.",
    }),
  ]);

const BOX: Mailbox = {
  address: "team@outreach.example",
  name: "Test Sender",
  user: "team@outreach.example",
  pass: "synthetic",
  smtp: { host: "smtp.example", port: 465 },
  imap: { host: "imap.example", port: 993 },
};

/** A prospect who was sent a first email, and the answer they wrote, as the mailbox would hand it over. */
async function answeredProspect(text: string) {
  const { emails } = await load();
  const p = await prospect();
  const first = await storeEmail({
    contact_id: p.contact.id,
    company_id: p.company.id,
    step: 0,
    subject: "Backend hiring",
    body_text: "We could help with the backend roles.",
    to_addr: p.contact.email!,
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  const messageId = `<out-${p.contact.id}@outreach.example>`;
  await emails.markSent(first.id, {
    from: BOX.address,
    transport: "smtp",
    messageId,
    body: "We could help with the backend roles.",
  });
  const mail: RawMail = {
    messageId: `<in-${p.contact.id}@prospect.example>`,
    inReplyTo: messageId,
    references: [],
    from: p.contact.email!,
    fromName: "Test Person",
    to: BOX.address,
    subject: "Re: Backend hiring",
    text,
    headers: {},
    date: new Date(),
  };
  return { ...p, mail };
}

/** A mailbox that holds these messages, in place of the IMAP server. */
const mailbox = (...mails: RawMail[]) => ({
  mailboxes: [BOX],
  fetch: async () => ({ mails, cursor: { uidValidity: "1", lastUid: mails.length } }),
});

const classify = (over: Record<string, unknown> = {}) =>
  reply([
    call("classify", {
      classification: "not_now",
      summary: "They ask to be left alone until spring.",
      brief: null,
      wants_call: false,
      referred_person: null,
      days: 90,
      ...over,
    }),
  ]);

const taskOf = (r: ModelRequest) => r.messages[0].content as string;

/** A call that must not reach the outside world: fails the test when it does. */
const never = async (): Promise<never> => assert.fail("nothing may be fetched or sent here");

// ---------------------------------------------------------------------------------------------------------------------
// The whole way through

test("a morning tick plans the outreach slot, runs the agent and leaves a draft for approval", async () => {
  const { tick, api, db, runs } = await load();
  await only(["outreach"], {
    agents: { outreach: { autonomy: "review", model: "claude-test-model", effort: "low" } },
  });
  const { contact } = await prospect();
  const model = scripted([draft(contact.id), reply("One draft is waiting.")]);

  const report = await tick({ now: tuesday("07:02"), client: model.client });

  assert.equal(report.stopped, null);
  assert.equal(report.held, null);
  assert.deepEqual(report.steps.setup?.result?.seededPlaybooks, [...AGENT_IDS]);
  assert.deepEqual(report.steps.plan?.result?.queued, ["outreach/draft"]);
  assert.deepEqual(
    report.jobs.map((j) => [j.agent, j.kind, j.result, j.runStatus]),
    [["outreach", "draft", "done", "ok"]],
  );
  assert.ok(report.jobs[0].costUsd > 0);
  for (const [name, step] of Object.entries(report.steps)) {
    assert.equal(step.error, undefined, name);
    assert.ok(step.ms >= 0);
  }

  const [email] = await db.q<Email>("select * from growth.emails");
  assert.equal(email.status, "pending_approval");
  assert.equal(email.contact_id, contact.id);
  const [job] = await jobs();
  assert.equal(job.status, "done");
  const run = await runs.getRun(report.jobs[0].runId!);
  assert.equal(run?.job_id, job.id);
  assert.equal(run?.trigger, "schedule");

  assert.equal(model.requests[0].model, "claude-test-model", "the agent's own model is used");
  assert.equal(model.requests[0].effort, "low");
  const { seedPlaybook } = await import("@/lib/server/growth/agents/outreach");
  assert.ok(
    JSON.stringify(model.requests[0]).includes(
      JSON.stringify(seedPlaybook.slice(0, 80)).slice(1, -1),
    ),
    "the first playbook is in force from the first run",
  );
  assert.deepEqual(await api.lastTick(), JSON.parse(JSON.stringify(report)));

  // The next tick finds the slot used and the playbooks in place.
  const second = await tick({ now: tuesday("07:07"), client: nobody().client });
  assert.deepEqual(second.steps.setup?.result?.seededPlaybooks, []);
  assert.deepEqual(second.steps.plan?.result?.queued, []);
  assert.deepEqual(second.jobs, []);
});

test("a reply is filed and read by the inbox agent before anything else runs", async () => {
  const { tick, emails } = await load();
  await only(["inbox", "outreach"]);
  const { contact } = await prospect();
  const { mail, contact: writer } = await answeredProspect("Not this winter. Try again in spring.");
  const model = scripted([
    classify(),
    reply("Done."),
    draft(contact.id),
    reply("One draft is waiting."),
  ]);

  const report = await tick({
    now: tuesday("07:02"),
    client: model.client,
    inbox: mailbox(mail),
  });

  assert.equal(report.steps.inbox?.result?.replies, 1);
  assert.deepEqual(
    report.jobs.map((j) => `${j.agent}/${j.kind} ${j.result}`),
    ["inbox/triage done", "outreach/draft done"],
  );
  assert.match(taskOf(model.requests[0]), /Try again in spring/);
  const filed = await emails.findByMessageId(mail.messageId!);
  assert.equal(filed?.classification, "not_now");
  assert.equal(report.steps.leftovers?.result?.repliesHandedOver, 0);
  const { crm } = await load();
  const { status, next_step_at } = (await crm.getContact(writer.id))!;
  assert.equal(status, "replied", "their sequence is stopped");
  const days = (new Date(next_step_at!).getTime() - Date.now()) / 86_400_000;
  assert.ok(Math.abs(days - 90) < 1, "and their return is noted");

  // Reading the same mailbox again does not start a second run for the reply.
  const again = await tick({
    now: tuesday("07:07"),
    client: nobody().client,
    inbox: mailbox(mail),
  });
  assert.deepEqual(again.jobs, []);
});

test("the chief's daily run stores the report and mails it once", async () => {
  const { tick, reports } = await load();
  await only(["chief"], { report: { recipients: ["owner@team.example"] } });
  const mails: string[] = [];
  const o = { sendTeam: async (m: { subject: string }) => void mails.push(m.subject) };
  const model = scripted([
    reply([
      call("submit_report", {
        title: "21 December: a quiet day",
        markdown: "## What needs you today\n\nNothing.",
      }),
    ]),
    reply("Submitted."),
  ]);

  const early = await tick({ now: tuesday("07:55"), client: nobody().client, ...o });
  assert.deepEqual(early.jobs, [], "not before the hour in the settings");
  const report = await tick({ now: tuesday("08:01"), client: model.client, ...o });
  assert.deepEqual(
    report.jobs.map((j) => [j.kind, j.result]),
    [["daily", "done"]],
  );
  const [stored] = await reports.listReports();
  assert.equal(stored.title, "21 December: a quiet day");
  assert.equal(stored.kind, "daily");
  assert.equal(stored.run_id, report.jobs[0].runId);
  assert.equal(mails.length, 1);
});

test("approved mail and content whose time has come go out", async () => {
  const { tick, emails, crm } = await load();
  const { createContent, getContent } = await import("@/lib/server/growth/store/content");
  process.env.GROWTH_SECRET = "synthetic-secret-for-this-test";
  await only([], { sending: { mode: "live" } });
  const { company, contact } = await prospect();
  const email = await storeEmail({
    contact_id: contact.id,
    company_id: company.id,
    step: 0,
    subject: "Backend hiring",
    body_text: BODY,
    to_addr: contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  assert.ok(await emails.approveEmail(email.id, email, new Date("2026-12-22T08:00:00Z")));
  const article = await createContent({
    channel: "blog",
    status: "approved",
    title: "Test article",
    slug: "test-article",
    body: ["A synthetic paragraph."],
  });

  const sent: OutgoingMail[] = [];
  const paths: string[] = [];
  const report = await tick({
    now: new Date("2026-12-22T10:00:00Z"), // ten in the morning where the recipient works
    client: nobody().client,
    inbox: mailbox(),
    send: {
      mailboxes: [BOX],
      transport: async (_box, mail) => {
        sent.push(mail);
        return { messageId: "<synthetic-1@outreach.example>", response: "250 ok" };
      },
    },
    publish: { fetch: never, revalidate: (p) => void paths.push(p) },
  });

  assert.equal(report.steps.send?.result?.sent, 1);
  assert.deepEqual(
    sent.map((m) => m.to),
    [contact.email],
  );
  assert.equal((await emails.getEmail(email.id))?.status, "sent");
  assert.equal((await crm.getContact(contact.id))?.sequence_step, 1);
  assert.equal(report.steps.publish?.result?.blog, 1);
  assert.ok(paths.includes("/blog/test-article"));
  assert.equal((await getContent(article.id))?.status, "published");
  assert.deepEqual(report.jobs, []);
});

test("the first part of a tick does the mail and the publishing, and finish() runs the agents", async () => {
  const { startTick, api } = await load();
  const { createContent } = await import("@/lib/server/growth/store/content");
  await only(["outreach"]);
  const { contact } = await prospect();
  for (const [slug, status] of [
    ["test-article", "approved"],
    ["still-a-draft", "pending_approval"],
  ] as const) {
    await createContent({ channel: "blog", status, title: slug, slug, body: ["A paragraph."] });
  }
  const model = scripted([draft(contact.id), reply("One draft is waiting.")]);
  const { report, finish } = await startTick({
    now: tuesday("11:01"),
    client: model.client,
    inbox: mailbox(),
    publish: { fetch: never, revalidate: () => {} },
  });
  assert.deepEqual(report.published, ["test-article"]);
  assert.deepEqual(Object.keys(report.steps), [
    "setup",
    "recover",
    "inbox",
    "send",
    "publish",
    "retention",
    "comeBacks",
    "alerts",
  ]);
  assert.equal(model.requests.length, 0);
  assert.equal(await api.lastTick(), null, "a tick counts once it has come to its end");

  const [whole, again] = await Promise.all([finish(), finish()]);
  assert.equal(whole, again);
  assert.deepEqual(
    whole.jobs.map((j) => j.result),
    ["done"],
  );
  assert.deepEqual(Object.keys(whole.steps).slice(8), ["plan", "run", "report", "leftovers"]);
  assert.deepEqual((await api.lastTick())?.published, ["test-article"]);
});

test("an opt-out that arrives with a due follow-up stops it in the same tick", async () => {
  const { tick, emails, db } = await load();
  process.env.GROWTH_SECRET = "synthetic-secret-for-this-test";
  await only([], { sending: { mode: "live" } });
  const followUp = async (text: string) => {
    const p = await answeredProspect(text);
    await emails.advanceSequence(p.contact.id, 0, new Date("2026-12-22T00:00:00Z"));
    const email = await storeEmail({
      contact_id: p.contact.id,
      company_id: p.company.id,
      step: 1,
      subject: "Re: Backend hiring",
      body_text: BODY,
      to_addr: p.contact.email!,
      status: "pending_approval",
      guard: { ok: true, blocks: [], warnings: [] },
    });
    assert.ok(await emails.approveEmail(email.id, email, new Date("2026-12-22T08:00:00Z")));
    return { ...p, email };
  };
  const leaving = await followUp("Please remove me from your list.");
  const silent = await followUp("never delivered");
  await db.q("update growth.emails set sent_at = '2026-12-17T10:00:00Z' where status = 'sent'");
  const sent: OutgoingMail[] = [];
  const report = await tick({
    now: new Date("2026-12-22T10:00:00Z"),
    client: nobody().client,
    inbox: mailbox(leaving.mail),
    send: {
      mailboxes: [BOX],
      transport: async (_box, mail) => {
        sent.push(mail);
        return { messageId: "<synthetic-2@outreach.example>", response: "250 ok" };
      },
    },
  });
  assert.equal(report.steps.inbox?.result?.unsubscribes, 1);
  assert.deepEqual(
    sent.map((m) => m.to),
    [silent.contact.email],
    `only the one who said nothing hears from us again (${report.steps.send?.result?.skipped})`,
  );
  assert.equal((await emails.getEmail(leaving.email.id))?.status, "cancelled");
});

// ---------------------------------------------------------------------------------------------------------------------
// The report that always comes

/** Settings with the chief on, and a system that was there yesterday. */
async function chiefSince(patch: Record<string, unknown> = {}) {
  const { db } = await load();
  const s = await only(["chief"], { report: { recipients: ["owner@team.example"] }, ...patch });
  await db.q(
    "insert into growth.events (type, summary, created_at) values ('test', 'Something', '2026-12-20T08:00:00Z')",
  );
  return s;
}

function team(fail = 0) {
  const mails: { subject: string; text: string; html: string; key?: string }[] = [];
  let tries = 0;
  return {
    mails,
    tries: () => tries,
    sendTeam: async (m: (typeof mails)[number]) => {
      if (++tries <= fail) throw new Error("Resend answered 500: synthetic-resend-key-1");
      mails.push(m);
    },
  };
}

test("without a key, or with the budget spent, the owners get the key numbers at the usual hour", async () => {
  const { tick, reports, runs } = await load();
  await chiefSince({ dailyBudgetUsd: 5 });
  const box = team();
  await tick({ now: tuesday("07:55"), ...box });
  assert.equal((await reports.listReports()).length, 0, "not before the hour");
  const first = await tick({ now: tuesday("08:01"), ...box });
  assert.match(first.held!, /ANTHROPIC_API_KEY/);
  assert.deepEqual(first.steps.report?.result, { plain: true, emailed: true });
  const [plain] = await reports.listReports();
  assert.match(plain.body_md, /could not be produced today\. ANTHROPIC_API_KEY is not set\./);
  assert.equal(plain.metrics.fallback, true);
  assert.equal(plain.period_start?.toISOString(), "2026-12-20T20:00:00.000Z");
  await tick({ now: tuesday("08:06"), ...box });
  assert.equal(box.mails.length, 1);
  assert.equal((await reports.listReports()).length, 1);

  // The next morning there is a key, but no money.
  const { id } = await runs.createRun({
    agent: "scout",
    kind: "prospect",
    trigger: "test",
    model: "m",
    title: "t",
  });
  await runs.saveRunProgress(id, {
    turns: 1,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
    costUsd: 5,
  });
  const wednesday = new Date(tuesday("08:01").getTime() + 86_400_000);
  await tick({ now: wednesday, client: nobody().client, ...box });
  assert.equal(box.mails.length, 2);
  assert.match(box.mails[1].text, /The daily budget of \$5 is used up\./);
});

test("a chief that does not finish in time is not waited for all day, and a written report still counts", async () => {
  const { tick, reports, db } = await load();
  await chiefSince();
  const box = team();
  const at = (time: string, client = nobody().client) =>
    tick({ now: tuesday(time), client, ...box });
  // Every try to build the job's plan fails, so not even the run that would leave the plain report exists.
  await db.q(
    `insert into growth.jobs (agent, kind, status, attempts, dedupe_key, finished_at)
     values ('chief', 'daily', 'failed', 2, 'slot:chief:daily:2026-12-22:1', now())`,
  );
  await at("08:30");
  assert.equal(box.mails.length, 0);
  await db.q("update growth.jobs set status = 'running', locked_at = now()");
  await at("09:05");
  assert.equal(box.mails.length, 0, "it is being written");
  await db.q("update growth.jobs set status = 'failed'");
  await at("09:10");
  assert.equal(box.mails.length, 1);
  assert.match(box.mails[0].text, /did not finish it in time/);

  await db.q("delete from growth.jobs");
  await (await load()).runs.enqueueJob({ agent: "chief", kind: "daily" });
  const model = scripted([
    reply([call("submit_report", { title: "A day", markdown: "Nothing." })]),
    reply("Submitted."),
  ]);
  await at("09:15", model.client);
  assert.deepEqual(
    box.mails.map((m) => m.subject.replace("Linwerk growth: ", "")),
    ["Key numbers for 2026-12-21 (no written summary)", "A day"],
  );
  await at("09:20");
  assert.equal(box.mails.length, 2);
  assert.equal((await reports.listReports()).length, 2);
});

test("a report whose email failed is sent again the same day, once", async () => {
  const { tick, reports, runs } = await load();
  process.env.RESEND_API_KEY = "synthetic-resend-key-1";
  await chiefSince();
  const box = team(2);
  const at = (time: string) => tick({ now: tuesday(time), ...box });
  await at("08:01");
  assert.equal(box.tries(), 1);
  await at("08:06");
  assert.equal(box.tries(), 1, "not on every tick");
  await at("08:17");
  assert.equal(box.tries(), 2);
  await at("08:33");
  assert.equal(box.tries(), 2, "the waits grow");
  await at("08:48");
  await at("09:55");
  assert.equal(box.mails.length, 1);
  assert.equal(box.tries(), 3);
  assert.match(box.mails[0].key!, /^report-1-/);
  assert.ok((await reports.listReports())[0].emailed_at);
  const failures = await runs.listEvents({ types: ["report.email_failed"] });
  assert.equal(failures.length, 1, "one line in the log, not one per try");
  assert.match(failures[0].summary, /Resend answered 500: \[hidden\]/);
});

/** 23:00 on Tuesday, when the report on Monday is due, and the hours after it. */
const LATE = { report: { hour: 23, recipients: ["owner@team.example"] } };
const MONDAY = "2026-12-20T20:00:00.000Z";
const wednesday = (time: string) => new Date(`2026-12-23T${time}:00+04:00`);
const daysOf = (reports: { period_start: Date | null }[]) =>
  reports.map((r) => r.period_start?.toISOString());

test("with the report at 23:00, a chief that never writes is made up for after midnight", async () => {
  const { tick, reports, db } = await load();
  await chiefSince(LATE);
  const box = team();
  await db.q(
    `insert into growth.jobs (agent, kind, status, attempts, dedupe_key, finished_at)
     values ('chief', 'daily', 'failed', 2, 'slot:chief:daily:2026-12-22:1', now())`,
  );
  const at = (now: Date) => tick({ now, client: nobody().client, ...box });
  await at(tuesday("23:05"));
  await at(tuesday("23:55"));
  assert.equal(box.mails.length, 0, "it still has time");
  await at(wednesday("00:01"));
  assert.deepEqual(
    box.mails.map((m) => m.subject),
    ["Linwerk growth: Key numbers for 2026-12-21 (no written summary)"],
  );
  await at(wednesday("00:06"));
  await at(wednesday("12:00"));
  assert.equal(box.mails.length, 1);
  assert.deepEqual(daysOf(await reports.listReports()), [MONDAY]);
});

test("with the report at 23:00, an email that fails is tried again after midnight", async () => {
  const { tick, reports } = await load();
  await chiefSince(LATE);
  const box = team(3);
  for (const now of [tuesday("23:01"), tuesday("23:17"), tuesday("23:48")])
    await tick({ now, ...box });
  assert.deepEqual([box.tries(), box.mails.length], [3, 0]);
  await tick({ now: wednesday("00:49"), ...box });
  assert.equal(box.mails.length, 1);
  assert.deepEqual(daysOf(await reports.listReports()), [MONDAY]);
});

test("a report job that gets its turn after midnight reports on the day of its slot, once", async () => {
  const { tick, reports, db } = await load();
  await chiefSince(LATE);
  const box = team();
  const written = (day: string) =>
    scripted([
      (req) => {
        assert.match(
          String(req.messages[0].content),
          new RegExp(`morning report on .*\\(${day}\\)`),
        );
        return reply([call("submit_report", { title: "Monday", markdown: "Nothing." })]);
      },
      reply("Submitted."),
    ]).client;
  await db.q(
    `insert into growth.jobs (agent, kind, status, priority, dedupe_key)
     values ('chief', 'daily', 'queued', 6, 'slot:chief:daily:2026-12-22:1')`,
  );
  const first = await tick({ now: wednesday("00:10"), client: written("2026-12-21"), ...box });
  assert.deepEqual(
    first.jobs.map((j) => [j.kind, j.result]),
    [["daily", "done"]],
  );
  assert.deepEqual(first.steps.report?.result, { plain: false, emailed: false });
  assert.deepEqual(
    box.mails.map((m) => m.subject),
    ["Linwerk growth: Monday"],
  );
  assert.deepEqual(daysOf(await reports.listReports()), [MONDAY]);

  // The slot of the next evening finds its own day without a report, and writes it.
  await tick({ now: wednesday("23:01"), client: written("2026-12-22"), ...box });
  assert.deepEqual(daysOf(await reports.listReports()).sort(), [
    MONDAY,
    "2026-12-21T20:00:00.000Z",
  ]);
});

test("no report is made up by a chief that is off, or on the system's first day", async () => {
  const { tick, reports } = await load();
  await only(["chief"]);
  await tick({ now: tuesday("10:00"), ...team() });
  assert.equal((await reports.listReports()).length, 0);
  await chiefSince({ agents: { chief: { enabled: false } } });
  await tick({ now: tuesday("10:00"), ...team() });
  assert.equal((await reports.listReports()).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// Warnings

test("the owners are told once a day of each kind of trouble, without a prospect's details", async () => {
  const { tick, db, settings } = await load();
  await only([]);
  const box = team();
  const at = (time: string) =>
    tick({ now: tuesday(time), client: nobody().client, inbox: mailbox(), ...box });
  await at("12:00");
  assert.equal(box.mails.length, 0, "nothing is wrong, and nothing was before the first tick");

  await db.q(
    `update growth.kv set value = value || '{"finishedAt":"2026-12-22T01:00:00.000Z"}' where key = 'tick:last'`,
  );
  await db.kvSet("mailbox:team@outreach.example:trouble", {
    since: tuesday("11:00").toISOString(),
    reason: "550 no such user test.person@prospect.example",
    nextTry: null,
    side: "send",
  });
  await db.q(
    "insert into growth.events (type, summary) values ('sending.paused', 'Sending paused itself: 3 of 30 emails bounced')",
  );
  const failed = (kind: string) =>
    db.q(
      `insert into growth.jobs (agent, kind, status, attempts, last_error, finished_at)
       values ('scout', $1, 'failed', 2, 'No answer about test.person@prospect.example', now())`,
      [kind],
    );
  await failed("prospect");
  await failed("prospect");
  await at("12:05");
  assert.deepEqual(
    box.mails.map((m) => m.subject),
    [
      "Linwerk growth: no round of work was completed for more than an hour",
      "Linwerk growth: sending has switched itself off",
      "Linwerk growth: a mailbox does not work",
    ],
    "two failures are not three in a row",
  );
  assert.match(box.mails[2].text, /team@outreach\.example, since 2026-12-22 11:00.*\[an address\]/);

  await failed("enrich");
  await at("12:10");
  await at("12:15");
  assert.equal(box.mails.length, 4);
  assert.match(box.mails[3].text, /- Scout: enrich\n- Scout: prospect/);
  assert.ok(!JSON.stringify(box.mails).includes("prospect.example"));

  // A day later the mailbox is still broken; nothing new has happened to the rest.
  const wednesday = new Date(tuesday("12:00").getTime() + 86_400_000);
  await tick({ now: wednesday, client: nobody().client, inbox: mailbox(), ...box });
  assert.deepEqual(
    box.mails.slice(4).map((m) => m.subject),
    ["Linwerk growth: a mailbox does not work"],
  );

  await settings.saveSettings({ report: { email: false } } as never);
  const thursday = new Date(wednesday.getTime() + 86_400_000);
  await tick({ now: thursday, client: nobody().client, inbox: mailbox(), ...box });
  assert.equal(box.mails.length, 5, "who wants no email gets none");
});

test("overlapping ticks send a warning once, and one that did not leave is tried again", async () => {
  const { tick, db } = await load();
  await only([]);
  const trouble = () =>
    db.kvSet("mailbox:team@outreach.example:trouble", {
      since: tuesday("11:00").toISOString(),
      reason: "refused",
      nextTry: null,
      side: "send",
    });
  await trouble();
  const o = { now: tuesday("12:00"), client: nobody().client, inbox: mailbox() };
  const broken = team(1);
  await tick({ ...o, ...broken });
  assert.equal(broken.mails.length, 0);
  await Promise.all([tick({ ...o, ...broken }), tick({ ...o, ...broken })]);
  assert.equal(broken.mails.length, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// What holds the system back

test("the kill switch and demo data stop the tick before it touches anything", async () => {
  const { tick, api, runs, settings } = await load();
  const { loadDemoData, clearDemoData } = await import("@/lib/server/growth/demo");
  const s = await settings.saveSettings({ killSwitch: true });
  await runs.enqueueJob({ agent: "chief", kind: "daily" });
  const o = {
    now: tuesday("08:01"),
    client: nobody().client,
    inbox: { mailboxes: [BOX], fetch: never },
    send: { mailboxes: [BOX], transport: never },
    publish: { fetch: never },
  };

  const killed = await tick(o);
  assert.match(killed.stopped!, /kill switch/);
  assert.deepEqual(Object.keys(killed.steps), ["setup"]);
  assert.equal((await api.lastTick())?.stopped, killed.stopped, "the panel can show why");
  assert.match((await api.whyNot("chief"))!, /kill switch/);

  await settings.saveSettings({ ...s, killSwitch: false });
  await loadDemoData();
  const demo = await tick(o);
  assert.match(demo.stopped!, /[Dd]emo data/);
  assert.deepEqual(Object.keys(demo.steps), ["setup"]);
  assert.equal((await jobs()).filter((j) => j.kind === "daily")[0].attempts, 0);
  await clearDemoData();
});

test("a job claimed as the kill switch is thrown goes back untouched", async () => {
  const { runJob, runs, settings } = await load();
  await runs.enqueueJob({ agent: "outreach", kind: "draft" });
  const job = await runs.claimRunnable({ maxRunning: 2, parallel: [] });
  await settings.saveSettings({ killSwitch: true });
  const outcome = await runJob(job!, { deadline: Date.now() + 600_000, client: nobody().client });
  assert.equal(outcome.result, "held");
  const [back] = await jobs();
  assert.deepEqual([back.status, back.attempts], ["queued", 0]);
});

test("without an API key the mail is still handled and nothing is planned or run", async () => {
  const { tick, runs } = await load();
  await only(["chief", "inbox"]);
  await runs.enqueueJob({ agent: "chief", kind: "daily" });
  const { mail } = await answeredProspect("Tell me more.");
  const report = await tick({ now: tuesday("08:01"), inbox: mailbox(mail) });
  assert.equal(report.stopped, null);
  assert.match(report.held!, /ANTHROPIC_API_KEY is not set/);
  assert.equal(report.steps.inbox?.result?.replies, 1);
  assert.equal(report.steps.plan, undefined);
  assert.deepEqual(
    (await jobs()).map((j) => [j.kind, j.status]),
    [
      ["daily", "queued"],
      ["triage", "queued"],
    ],
  );
  assert.equal(report.steps.leftovers?.result?.repliesHandedOver, 0, "it has just come in");

  // A prospect must not wait for the key to be set: after an hour a person is asked to read the reply.
  const { db } = await load();
  await db.q("update growth.emails set created_at = now() - interval '61 minutes'");
  const later = await tick({ now: tuesday("09:02"), inbox: mailbox() });
  assert.equal(later.steps.leftovers?.result?.repliesHandedOver, 1);
});

test("every kind of job leads to a plan of its agent or a reason to skip it", async () => {
  const { runs, crm, reports, db, emails } = await load();
  const { JOB_KINDS, planFor } = await import("@/lib/server/growth/agents/registry");
  const { ingest } = await import("@/lib/server/growth/mail/inbound");
  const s = await only([...AGENT_IDS]);
  const sendTeam = async () => {};
  const plan = async (agent: AgentId, kind: string, payload = {}) =>
    planFor((await runs.enqueueJob({ agent, kind, payload }))!, s, { now: QUIET, sendTeam });

  const skipped = async (agent: AgentId, kind: string, payload = {}) => {
    const p = await plan(agent, kind, payload);
    assert.ok("skip" in p && p.skip, `${agent}/${kind}`);
  };
  await skipped("scout", "prospect", { segment: "no-such-segment" });
  await skipped("scout", "enrich");
  await skipped("outreach", "draft");
  await skipped("outreach", "brief", { companyId: 999 });
  await skipped("inbox", "answer", { email_id: 999 });
  await skipped("inbox", "triage", { email_id: 999 });
  await skipped("inbox", "triage", { email_id: "1; drop table" });
  await skipped("coach", "nightly");
  await skipped("chief", "ask");

  await crm.upsertCompany({ name: "Sample Import", domain: "import.example", country: "GB" });
  const known = await prospect();
  const { mail } = await answeredProspect("Tell me more.");
  await ingest(mail, {
    read: 0,
    replies: 0,
    bounces: 0,
    autoReplies: 0,
    unsubscribes: 0,
    unmatched: 0,
    errors: [],
  });
  const filed = (await emails.findByMessageId(mail.messageId!))!;
  const ask = await reports.addReport({ kind: "ask", title: "t", question: "How?", body_md: "" });
  await db.q("update growth.emails set received_at = $1, sent_at = $1, created_at = $1", [
    new Date(QUIET.getTime() - 3_600_000),
  ]);
  const payloads: Record<string, object> = {
    prospect: { segment: "ai-product" },
    triage: { email_id: filed.id },
    brief: { companyId: known.company.id },
    ask: { report_id: ask.id },
  };
  // What an answer needs is tested with the inbox agent.
  const planned = AGENT_IDS.flatMap((agent) =>
    JOB_KINDS[agent].filter((kind) => kind !== "answer").map((kind) => ({ agent, kind })),
  );
  for (const { agent, kind } of planned) {
    const p = await plan(agent, kind, payloads[kind]);
    assert.ok("task" in p, `${agent}/${kind}: ${"skip" in p ? p.skip : ""}`);
    assert.equal(p.agent, agent);
    assert.ok(p.system.length > 200 && p.tools.length > 0, `${agent}/${kind}`);
  }
});

test("a disabled agent's jobs are cancelled, and a reply it would have read goes to a person", async () => {
  const { tick, runs, db } = await load();
  await only([]);
  await runs.enqueueJob({ agent: "outreach", kind: "draft" });
  await prospect();
  const { mail, contact } = await answeredProspect("Can we talk on Thursday?");

  const report = await tick({
    now: tuesday("08:01"),
    client: nobody().client,
    inbox: mailbox(mail),
  });
  assert.deepEqual(report.steps.plan?.result?.queued, []);
  assert.deepEqual(
    report.jobs.map((j) => [j.kind, j.result]),
    [
      ["triage", "cancelled"],
      ["draft", "cancelled"],
    ],
  );
  assert.match((await jobs())[0].last_error!, /switched off/);

  assert.equal(report.steps.leftovers?.result?.repliesHandedOver, 1);
  const handoffs = await db.q<Handoff>("select * from growth.handoffs");
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0].contact_id, contact.id);
  assert.equal(handoffs[0].status, "open");
  const next = await tick({ now: tuesday("08:06"), client: nobody().client, inbox: mailbox(mail) });
  assert.equal(next.steps.leftovers?.result?.repliesHandedOver, 0, "handed over once");
});

test("nothing is run once the day's budget is used up", async () => {
  const { tick, runs } = await load();
  await only(["chief"], { dailyBudgetUsd: 5 });
  const { id } = await runs.createRun({
    agent: "scout",
    kind: "prospect",
    trigger: "test",
    model: "m",
    title: "t",
  });
  const spent = {
    turns: 1,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
  };
  await runs.saveRunProgress(id, { ...spent, costUsd: 5 });
  await runs.finishRun(id, { status: "ok" });

  const report = await tick({ now: tuesday("08:01"), client: nobody().client });
  assert.deepEqual(report.jobs, []);
  assert.match(report.held!, /daily budget of \$5/);
  const [job] = await jobs();
  assert.deepEqual([job.status, job.attempts], ["queued", 0], "the job waits and loses no try");
});

test("no run is started with too little time for it", async () => {
  const { tick, runs, reports } = await load();
  await only(["chief", "marketing"]);
  await runs.enqueueJob({ agent: "marketing", kind: "blog", priority: 9 });
  const ask = await reports.addReport({
    kind: "ask",
    title: "t",
    question: "How many replies?",
    body_md: "",
  });
  await runs.enqueueJob({ agent: "chief", kind: "ask", payload: { report_id: ask.id } });

  const short = await tick({ now: QUIET, budgetMs: 89_000, client: nobody().client });
  assert.deepEqual(short.jobs, []);
  assert.match(short.held!, /too little time/i);

  // Two minutes are enough for a question, not for an article, although the article comes first in the queue.
  const answer = { title: "None yet", markdown: "No reply has come in." };
  const model = scripted([reply([call("submit_answer", answer)]), reply("Done.")]);
  const longer = await tick({ now: QUIET, budgetMs: 120_000, client: model.client });
  assert.deepEqual(
    longer.jobs.map((j) => [j.kind, j.result]),
    [["ask", "done"]],
  );
  assert.match(longer.held!, /more time/);
  assert.equal((await reports.getReport(ask.id))?.title, "None yet");
});

test("two runs at most are under way over overlapping ticks", async () => {
  const { tick, runs, reports } = await load();
  await only(["chief"]);
  for (let i = 0; i < 3; i++) {
    const r = await reports.addReport({
      kind: "ask",
      title: "t",
      question: "How many?",
      body_md: "",
    });
    await runs.enqueueJob({ agent: "chief", kind: "ask", payload: { report_id: r.id } });
  }
  let inFlight = 0;
  let most = 0;
  let open = () => {};
  const gate = new Promise<void>((done) => (open = done));
  const client: ModelClient = {
    async send(req) {
      most = Math.max(most, ++inFlight);
      await gate;
      inFlight -= 1;
      if (req.messages.length > 1) return reply("Done.");
      return reply([call("submit_answer", { title: "Three", markdown: "Three of them." })]);
    },
  };

  const first = [tick({ now: QUIET, client }), tick({ now: QUIET, client })];
  while (inFlight < 2) await new Promise((r) => setTimeout(r, 10));
  const third = await tick({ now: QUIET, client });
  assert.deepEqual(third.jobs, []);
  assert.match(third.held!, /2 runs are under way/);

  open();
  const done = (await Promise.all(first)).flatMap((r) => r.jobs);
  assert.equal(done.length, 3, "the ticks that hold the places work off the rest");
  assert.equal(most, 2);
});

test("only one run of an agent at a time, except for replies and questions", async () => {
  const { runs } = await load();
  const { PARALLEL_KINDS } = await import("@/lib/server/growth/agents/registry");
  const claim = () => runs.claimRunnable({ maxRunning: 10, parallel: PARALLEL_KINDS });
  const add = (agent: AgentId, kind: string) => runs.enqueueJob({ agent, kind });
  await add("marketing", "plan");
  await add("marketing", "blog");
  await add("chief", "daily");
  await add("chief", "ask");
  await add("inbox", "triage");
  await add("inbox", "triage");
  const taken = (await Promise.all(Array.from({ length: 6 }, claim))).flatMap((j) =>
    j ? [j.kind] : [],
  );
  assert.deepEqual(taken.sort(), ["ask", "daily", "plan", "triage", "triage"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Failures

test("a failing run is tried again later, and failed when its tries are used up", async () => {
  const { tick, runs, db } = await load();
  await only(["outreach"]);
  await prospect();
  await runs.enqueueJob({ agent: "outreach", kind: "draft" });
  const broken: ModelClient = {
    send: async () => {
      throw new Error("Synthetic failure");
    },
  };

  const first = await tick({ now: QUIET, client: broken });
  assert.deepEqual(
    first.jobs.map((j) => [j.result, j.runStatus]),
    [["retry", "error"]],
  );
  let [job] = await jobs();
  assert.deepEqual([job.status, job.attempts], ["queued", 1]);
  assert.match(job.last_error!, /Synthetic failure/);
  const wait = new Date(job.run_after).getTime() - Date.now();
  assert.ok(wait > 4 * 60_000 && wait <= 5 * 60_000, `it waits five minutes, not ${wait} ms`);
  assert.deepEqual(
    (await tick({ now: QUIET, client: broken })).jobs,
    [],
    "and is not taken before",
  );

  await db.q("update growth.jobs set run_after = now()");
  const second = await tick({ now: QUIET, client: broken });
  assert.equal(second.jobs[0].result, "failed");
  [job] = await jobs();
  assert.deepEqual([job.status, job.attempts], ["failed", 2]);
  const events = await runs.listEvents({ types: ["job.failed"] });
  assert.equal(events.length, 1);
  assert.match(events[0].summary, /Synthetic failure/);
});

test("a job nobody knows fails without stopping the queue", async () => {
  const { tick, runs } = await load();
  await only(["scout", "outreach"]);
  await runs.enqueueJob({ agent: "scout", kind: "no-such-kind", priority: 5, maxAttempts: 1 });
  await runs.enqueueJob({ agent: "outreach", kind: "draft" });
  const report = await tick({ now: QUIET, client: nobody().client });
  assert.deepEqual(
    report.jobs.map((j) => [j.kind, j.result]),
    [
      ["no-such-kind", "failed"],
      ["draft", "skipped"],
    ],
  );
  const [, skipped] = await jobs();
  assert.equal(skipped.status, "done");
  assert.match(skipped.last_error!, /Nobody is due/);
});

test("a run stopped by its time limit counts as done", async () => {
  const { runJob, runs } = await load();
  await only(["outreach"]);
  await prospect();
  await runs.enqueueJob({ agent: "outreach", kind: "draft" });
  const job = await runs.claimRunnable({ maxRunning: 2, parallel: [] });
  const outcome = await runJob(job!, { deadline: Date.now() + 5_000, client: nobody().client });
  assert.deepEqual([outcome.result, outcome.runStatus], ["done", "stopped"]);
  assert.match(outcome.note!, /out of time/);
  assert.equal((await jobs())[0].status, "done");
});

test("a step that fails is reported and the rest of the tick goes on", async () => {
  const { tick } = await load();
  await only(["chief"]);
  const model = scripted([
    reply([call("submit_report", { title: "A day", markdown: "## Yesterday\n\nNothing." })]),
    reply("Submitted."),
  ]);
  const inbox = {
    get mailboxes(): Mailbox[] {
      throw new Error("Synthetic mailbox fault");
    },
  };
  const report = await tick({ now: tuesday("08:01"), client: model.client, inbox });
  assert.match(report.steps.inbox!.error!, /Synthetic mailbox fault/);
  assert.ok(report.steps.send?.result);
  assert.equal(report.jobs[0].result, "done");
});

test("work that was cut off is taken up again, and a scheduled backlog is dropped", async () => {
  const { tick, runs, db } = await load();
  await only(["outreach"]);
  await runs.enqueueJob({ agent: "outreach", kind: "draft", trigger: "manual" });
  await runs.claimRunnable({ maxRunning: 2, parallel: [] });
  await db.q("update growth.jobs set locked_at = now() - interval '30 minutes'");
  await runs.enqueueJob({ agent: "outreach", kind: "draft", dedupeKey: "old" });
  await db.q(
    "update growth.jobs set run_after = now() - interval '9 hours' where dedupe_key = 'old'",
  );
  await runs.enqueueJob({ agent: "outreach", kind: "draft", trigger: "manual" });
  await db.q("update growth.jobs set run_after = now() - interval '9 hours' where id = 3");

  const report = await tick({ now: QUIET, client: nobody().client });
  assert.deepEqual(report.steps.recover?.result, { cutOffJobs: 1, droppedJobs: 1 });
  assert.deepEqual(
    (await jobs()).map((j) => j.status),
    ["done", "cancelled", "done"],
    "what a person asked for is not dropped",
  );
});

test("a run of 15 minutes is left alone, and one of 25 is taken for dead", async () => {
  const { runs, db } = await load();
  const start = async (minutes: number, maxAttempts: number) => {
    const job = (await runs.enqueueJob({ agent: "outreach", kind: "draft", maxAttempts }))!;
    await db.q(
      `update growth.jobs set status = 'running', attempts = 1, locked_at = now() - make_interval(mins => $2)
       where id = $1`,
      [job.id, minutes],
    );
    const run = await runs.createRun({
      jobId: job.id,
      agent: "outreach",
      kind: "draft",
      trigger: "test",
      model: "m",
      title: "t",
    });
    await db.q(
      "update growth.runs set started_at = now() - make_interval(mins => $2) where id = $1",
      [run.id, minutes],
    );
    return run.id;
  };
  const alive = await start(15, 2);
  const dead = await start(25, 2);
  await start(25, 1);
  assert.equal(await runs.recoverStuck(), 2);
  assert.deepEqual(
    (await jobs()).map((j) => j.status),
    ["running", "queued", "failed"],
  );
  assert.equal((await runs.getRun(alive))?.status, "running");
  assert.equal((await runs.getRun(dead))?.status, "error");
  // Only the job that is given up is an event; the other is tried again.
  const events = await runs.listEvents({ types: ["job.failed"] });
  assert.deepEqual(
    events.map((e) => [e.agent, e.ref_id, e.summary]),
    [["outreach", 3, 'Outreach: "draft" failed once. The function ended before the job finished']],
  );
});

test("a lease is given back only by its holder", async () => {
  const { runs, db } = await load();
  const first = await runs.acquireLease("work", 60);
  assert.ok(first);
  assert.equal(await runs.acquireLease("work", 60), null);
  // The first holder took longer than its lease, and another took over.
  await db.q(
    `update growth.kv set value = value || jsonb_build_object('until', now() - interval '1 second') where key = 'lease:work'`,
  );
  const second = await runs.acquireLease("work", 60);
  assert.ok(second && second !== first);
  await runs.releaseLease("work", first);
  assert.equal(await runs.acquireLease("work", 60), null, "the late one frees nothing");
  await runs.releaseLease("work", second);
  assert.ok(await runs.acquireLease("work", 60));
  await runs.releaseLease("work");
  assert.ok(await runs.acquireLease("work", 60), "without a token it is freed whoever holds it");
});

test("a question whose job is gone is closed with an answer that says so", async () => {
  const { tick, api, db, reports } = await load();
  await only(["chief"]);
  process.env.ANTHROPIC_API_KEY = "synthetic";
  const { reportId } = await api.askChief("How many replies came in?");
  delete process.env.ANTHROPIC_API_KEY;
  await db.q("update growth.jobs set status = 'cancelled'");
  await db.q("update growth.reports set created_at = now() - interval '10 minutes'");
  const report = await tick({ now: QUIET, client: nobody().client });
  assert.equal(report.steps.leftovers?.result?.questionsClosed, 1);
  assert.match((await reports.getReport(reportId))!.body_md, /could not be answered/);
});

// ---------------------------------------------------------------------------------------------------------------------
// The panel's functions, the health check and the route

test("a person's request is queued ahead, once, and runs on demand", async () => {
  const { api } = await load();
  await only(["scout", "outreach"]);
  await assert.rejects(api.requestRun("outreach", "draft"), /ANTHROPIC_API_KEY is not set/);
  // Only its presence is looked at here; every run below is given the scripted model.
  process.env.ANTHROPIC_API_KEY = "synthetic";
  await assert.rejects(api.requestRun("marketing", "plan"), api.NotNow);

  const { contact } = await prospect();
  const job = await api.requestRun("outreach", "draft");
  assert.deepEqual([job.trigger, job.status, job.priority], ["manual", "queued", 9]);
  assert.equal(
    (await api.requestRun("outreach", "draft")).id,
    job.id,
    "a second click adds nothing",
  );

  const model = scripted([draft(contact.id), reply("One draft is waiting.")]);
  assert.equal(
    await api.runQueuedJob(job.id, 60_000, { client: model.client }),
    null,
    "too short a time",
  );
  const outcome = await api.runQueuedJob(job.id, 600_000, { client: model.client });
  assert.equal(outcome?.result, "done");
  assert.equal(
    await api.runQueuedJob(job.id, 600_000, { client: model.client }),
    null,
    "it ran already",
  );

  const scout = await api.requestRun("scout", "prospect");
  assert.deepEqual(scout.payload, { segment: "scaleup-hiring" });
  assert.equal((await api.requestRun("scout", "prospect")).id, scout.id);
  const { finishJob } = await import("@/lib/server/growth/store/runs");
  await finishJob(scout.id, "done");
  assert.deepEqual((await api.requestRun("scout", "prospect")).payload, {
    segment: "agency-overflow",
  });
});

test("a question to the chief gets its answer in the report", async () => {
  const { api, reports } = await load();
  await only(["chief"]);
  process.env.ANTHROPIC_API_KEY = "synthetic";
  await assert.rejects(api.askChief("  "), api.NotNow);
  const { reportId, jobId } = await api.askChief("How many replies\ncame in?");
  assert.equal((await reports.getReport(reportId))?.body_md, "");
  const model = scripted([
    reply([call("submit_answer", { title: "No replies yet", markdown: "None came in." })]),
    reply("Done."),
  ]);
  const outcome = await api.runQueuedJob(jobId, 120_000, { client: model.client });
  assert.equal(outcome?.result, "done");
  assert.match(taskOf(model.requests[0]), /How many replies/);
  const answered = await reports.getReport(reportId);
  assert.deepEqual([answered?.title, answered?.body_md], ["No replies yet", "None came in."]);

  await only([]);
  await assert.rejects(api.askChief("Anyone there?"), /switched off/);
  assert.equal((await reports.listReports()).length, 1, "a refused question leaves nothing behind");
});

test("the health check names what is missing and gives no secret away", async () => {
  const { settings } = await load();
  const { health } = await import("@/lib/server/growth/orchestrator/health");
  const ok = async () =>
    Object.fromEntries((await health()).checks.map((c) => [c.part, c.ok])) as Record<
      string,
      boolean
    >;

  assert.deepEqual(await ok(), {
    database: true,
    model: false,
    schedule: false,
    unsubscribe: false,
    mailboxes: false,
    sender: false,
    linkedin: false,
    team_email: false,
    email_finder: false,
  });

  const secret = (i: number) => `zq${i}-synthetic-secret-value-${i}`;
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: secret(1),
    CRON_SECRET: secret(2),
    GROWTH_SECRET: secret(3),
    RESEND_API_KEY: secret(4),
    LINKEDIN_ACCESS_TOKEN: secret(5),
    LINKEDIN_AUTHOR_URN: "urn:li:organization:12345",
    HUNTER_API_KEY: secret(6),
    OUTREACH_MAILBOXES: JSON.stringify([
      { ...BOX, pass: secret(7) },
      { ...BOX, address: "second@outreach.example", pass: secret(8), imap: undefined },
    ]),
  });
  await settings.saveSettings({
    sender: { name: "Test Sender", title: "Director", postalAddress: "1 Test Street, Testville" },
  } as Partial<Settings>);
  const h = await health();
  assert.deepEqual(h.mailboxes, { sending: 2, reading: 1 });
  assert.deepEqual(
    h.checks.filter((c) => !c.ok).map((c) => [c.part, c.problems]),
    [["mailboxes", ["Replies cannot be read in 1 of 2: imap is missing"]]],
  );
  assert.equal(h.ok, false);
  const shown = JSON.stringify(h);
  assert.ok(!shown.includes("zq") && !shown.includes("synthetic-secret"), "no part of a value");

  process.env.OUTREACH_MAILBOXES = `[{"address":"x@outreach.example","pass":"${secret(9)}"}]`;
  const broken = (await health()).checks.find((c) => c.part === "mailboxes")!;
  assert.match(broken.problems[0], /smtp/);
  assert.ok(!JSON.stringify(broken).includes("zq"));
});

test("a guessable CRON_SECRET counts as none, and the email finder says what it hands on", async () => {
  const { api } = await load();
  const { health } = await import("@/lib/server/growth/orchestrator/health");
  const part = async (name: string) => (await health()).checks.find((c) => c.part === name)!;
  assert.equal(api.hasCronSecret(), false);
  process.env.CRON_SECRET = "fifteen-letters";
  assert.equal(api.hasCronSecret(), false);
  assert.equal((await part("schedule")).ok, false);
  assert.deepEqual((await part("schedule")).problems, ["CRON_SECRET is too short"]);
  process.env.CRON_SECRET = "sixteen-letters!";
  assert.equal(api.hasCronSecret(), true);
  assert.equal((await part("schedule")).ok, true);
  assert.match((await part("schedule")).setup, /growth-tick/);

  assert.deepEqual((await part("email_finder")).problems, []);
  process.env.HUNTER_API_KEY = "synthetic-hunter-key";
  assert.match((await part("email_finder")).problems[0], /Hunter.*privacy notice/);
});

test("the route works only for the holder of CRON_SECRET", async () => {
  const { settings, api } = await load();
  const { GET, maxDuration } = await import("@/app/api/growth/tick/route");
  // With the switch on, a tick that is let through ends at once.
  await settings.saveSettings({ killSwitch: true });
  const get = (authorization?: string) =>
    GET(
      new Request("https://linwerk.example/api/growth/tick", {
        headers: authorization ? { authorization } : {},
      }),
    );
  // One answer to every refused call, that of /api/cron: a stranger must not learn how good the secret is.
  const refused = async (authorization?: string) => {
    const res = await get(authorization);
    assert.deepEqual([res.status, await res.text()], [404, "Not found"], String(authorization));
  };

  await refused();
  await refused("Bearer undefined");
  await refused("Bearer ");
  process.env.CRON_SECRET = "short";
  await refused();
  await refused("Bearer short");

  process.env.CRON_SECRET = "synthetic-cron-secret";
  for (const wrong of [
    undefined,
    "Bearer ",
    "Bearer wrong",
    "synthetic-cron-secret",
    "Bearer synthetic-cron-secret2",
  ])
    await refused(wrong);
  assert.equal(await api.lastTick(), null, "none of these started a tick");

  const res = await get("Bearer synthetic-cron-secret");
  assert.equal(res.status, 200);
  assert.match((await res.json()).stopped, /kill switch/);
  assert.ok(await api.lastTick());
  assert.ok(maxDuration < 20 * 60, "a tick ends before its runs are taken for dead");
});

test("vercel.json calls the route with GET", () => {
  const { schedules } = JSON.parse(readFileSync("vercel.json", "utf8"));
  const { path, requestMethod, schedule } = schedules["growth-tick"];
  assert.ok(existsSync(`src/app${path}/route.ts`), path);
  assert.equal(requestMethod, "GET");
  assert.equal(schedule, "*/5 * * * *");
});

// ---------------------------------------------------------------------------------------------------------------------
// What a person asked for never ends in silence

/** Queues a request for a message to one person, as the button does. */
async function ask(contactId: number, maxAttempts = 2) {
  const { runs } = await load();
  return (await runs.enqueueJob({
    agent: "outreach",
    kind: "draft",
    trigger: "manual",
    payload: { contactId },
    maxAttempts,
  }))!;
}
const handoffs = async () =>
  (await load()).db.q<Handoff>("select * from growth.handoffs order by id");

/** Two quiet ticks: whatever was handed back is there after the first, and the second adds nothing. */
async function oneTodo(why: RegExp) {
  const { tick } = await load();
  for (let i = 0; i < 2; i++) await tick({ now: QUIET, client: nobody().client });
  const all = await handoffs();
  assert.equal(all.length, 1, all.map((h) => h.brief).join(" | "));
  assert.equal(all[0].kind, "review");
  assert.match(all[0].brief, why);
  return all[0];
}

test("a request that leads to a draft leaves no to-do", async () => {
  const { tick, db } = await load();
  await only(["outreach"]);
  const { contact } = await prospect();
  await ask(contact.id);
  const model = scripted([draft(contact.id), reply("Done.")]);
  const report = await tick({ now: QUIET, client: model.client });
  assert.equal(report.jobs[0].result, "done", report.jobs[0].note);
  assert.equal((await db.q("select 1 from growth.emails")).length, 1);
  await tick({ now: QUIET, client: nobody().client });
  assert.deepEqual(await handoffs(), []);
});

test("a request the model skips or declines, or a rule no longer allows, leaves exactly one to-do", async () => {
  const { tick, crm, db } = await load();
  await only(["outreach"]);
  const skipped = await prospect();
  await ask(skipped.contact.id);
  const skip = call("skip", { contact_id: skipped.contact.id, reason: "No news at all" });
  await tick({ now: QUIET, client: scripted([reply([skip]), reply("Skipped.")]).client });
  const todo = await oneTodo(/No news at all/);
  assert.equal(todo.contact_id, skipped.contact.id);

  await db.q("delete from growth.handoffs");
  const refused = await prospect();
  await ask(refused.contact.id);
  await tick({ now: QUIET, client: scripted([reply("", { stop: "refusal" })]).client });
  await oneTodo(/declined/);

  await db.q("delete from growth.handoffs");
  const stopped = await prospect();
  await ask(stopped.contact.id);
  await crm.stopCompanyOutreach(stopped.company.id, "asked");
  const report = await tick({ now: QUIET, client: nobody().client });
  assert.equal(report.jobs[0].result, "skipped", "the model is not called");
  await oneTodo(/has been stopped/);
});

test("a request of an agent that is off, or that was cut off for good, leaves exactly one to-do", async () => {
  const { runs, db } = await load();
  await only([]);
  const off = await prospect();
  await ask(off.contact.id);
  await oneTodo(/switched off/);

  await db.q("delete from growth.handoffs");
  await only(["outreach"]);
  const cut = await prospect();
  await ask(cut.contact.id, 1);
  await runs.claimRunnable({ maxRunning: 2, parallel: [] });
  await db.q(
    "update growth.jobs set locked_at = now() - interval '30 minutes' where status = 'running'",
  );
  await oneTodo(/The work was cut off before it was finished\./);
});

test("a to-do about a request that could not be stored is stored by the next tick", async (t) => {
  t.mock.method(console, "error", () => {});
  const { tick, db } = await load();
  await only([]);
  const { contact } = await prospect();
  await ask(contact.id);
  await db.q(`create function growth.no_handoffs() returns trigger language plpgsql as
    $$ begin raise exception 'no to-dos now'; end $$`);
  await db.q(
    `create trigger no_handoffs before insert on growth.handoffs execute function growth.no_handoffs()`,
  );
  try {
    // The first tick ends the request of an agent that is off, and cannot hand it back.
    for (let i = 0; i < 2; i++) await tick({ now: QUIET, client: nobody().client });
    assert.deepEqual(await handoffs(), []);
    const [job] = await jobs();
    assert.deepEqual([job.status === "queued", job.settled_at], [false, null]);
  } finally {
    await db.q("drop function growth.no_handoffs() cascade");
  }
  await oneTodo(/switched off/);
});

test("the to-do about a request that was skipped gives back what the person wanted to say", async () => {
  const { api, runs } = await load();
  await only(["outreach"]);
  const { contact } = await prospect();
  await storeEmail({
    contact_id: contact.id,
    company_id: contact.company_id,
    step: 0,
    subject: "Hello",
    body_text: "Hello",
    to_addr: contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
  });
  const job = (await runs.enqueueJob({
    agent: "outreach",
    kind: "draft",
    payload: { contactId: contact.id, note: "Offer the audit" },
    trigger: "manual",
  }))!;
  const outcome = await api.runQueuedJob(job.id, 700_000, { client: nobody().client });
  assert.equal(outcome!.result, "skipped");
  const h = await oneTodo(
    /is waiting under Outreach already\.\n\nWhat you wanted to say: Offer the audit$/,
  );
  assert.ok(h);
});

test("a request whose run fails is tried again in silence, and leaves one to-do once it is given up", async () => {
  const { tick, db } = await load();
  await only(["outreach"]);
  const { contact } = await prospect();
  await ask(contact.id);
  const broken: ModelClient = {
    send: async () => {
      throw new Error("Synthetic failure");
    },
  };
  assert.equal((await tick({ now: QUIET, client: broken })).jobs[0].result, "retry");
  await tick({ now: QUIET, client: nobody().client });
  assert.deepEqual(await handoffs(), [], "it will be tried again");
  await db.q("update growth.jobs set run_after = now()");
  assert.equal((await tick({ now: QUIET, client: broken })).jobs[0].result, "failed");
  // The error itself stays with the job and its run: nobody wrote it for the owner.
  const todo = await oneTodo(/Something went wrong inside the system\. Ask for the message again/);
  assert.doesNotMatch(todo.brief, /Synthetic failure/);
  assert.match((await jobs())[0].last_error!, /Synthetic failure/);
});

test("research somebody asked for is saved, or a to-do says why it is not", async () => {
  const { tick, runs, db } = await load();
  const { company } = await prospect();
  const research = () =>
    runs.enqueueJob({
      agent: "outreach",
      kind: "brief",
      trigger: "manual",
      payload: { companyId: company.id },
      maxAttempts: 1,
    });
  await only(["outreach"]);
  await research();
  const model = scripted([
    reply([...page(NEWS.url, NEWS.text), call("save_brief", briefInput())]),
    reply("Done."),
  ]);
  const report = await tick({ now: QUIET, client: model.client });
  assert.equal(report.jobs[0].result, "done", report.jobs[0].note);
  assert.equal((await db.q("select 1 from growth.research_briefs")).length, 1);
  assert.deepEqual(await handoffs(), []);

  await research();
  await tick({ now: QUIET, client: scripted([reply("Nothing to say.")]).client });
  const todo = await oneTodo(/The run ended without a result/);
  assert.equal(todo.title, `The research on ${company.name} did not finish`);
});
