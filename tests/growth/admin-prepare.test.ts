import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, ContactStatus, Email, Job } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

// What a person asks the outreach agent for. These look at the job that is queued and at what is refused before; no
// run is started here, so no model is ever called.

type Prepare = typeof import("@/lib/server/growth/admin/prepare");
let prepare: Prepare;
let panel: typeof import("@/lib/server/growth/admin/emails");
let inbox: typeof import("@/lib/server/growth/admin/inbox");
let crm: typeof import("@/lib/server/growth/store/crm");
let emails: typeof import("@/lib/server/growth/store/emails");
let db: typeof import("@/lib/server/growth/db");
let saveSettings: typeof import("@/lib/server/growth/store/settings").saveSettings;

const key = process.env.ANTHROPIC_API_KEY;

before(async () => {
  await resetDatabase();
  // Without a key no run is queued. Nothing here starts one, so nothing is ever called with it.
  process.env.ANTHROPIC_API_KEY = "test-key";
  prepare = await import("@/lib/server/growth/admin/prepare");
  panel = await import("@/lib/server/growth/admin/emails");
  inbox = await import("@/lib/server/growth/admin/inbox");
  crm = await import("@/lib/server/growth/store/crm");
  emails = await import("@/lib/server/growth/store/emails");
  db = await import("@/lib/server/growth/db");
  ({ saveSettings } = await import("@/lib/server/growth/store/settings"));
});

after(async () => {
  if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = key;
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

beforeEach(async () => {
  await db.q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.events, growth.settings, growth.jobs, growth.runs, growth.kv restart identity cascade`);
});

const enabled = (agent: "outreach" | "inbox", on: boolean) => ({
  [agent]: { ...DEFAULT_SETTINGS.agents[agent], enabled: on },
});

let n = 0;
interface Target {
  company: Company;
  contact: Contact;
}
/** A made-up company with a general mailbox, or with `over` for the person. */
async function target(
  o: { country?: string; fit?: number | null; contact?: Record<string, unknown> } = {},
): Promise<Target> {
  n += 1;
  const domain = `sample${n}.example`;
  const { company } = await crm.upsertCompany({
    name: `Sample ${n}`,
    domain,
    country: o.country ?? "US",
    fit_score: o.fit === undefined ? 90 : o.fit,
    qualify: true,
  });
  return { company, contact: await colleague(company, o.contact) };
}
async function colleague(company: Company, over: Record<string, unknown> = {}): Promise<Contact> {
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: `info@${company.domain}`,
    email_kind: "role",
    ...over,
  });
  return contact;
}

const BODY =
  "Hello,\n\nYour careers page lists open roles in the support team. Could you pass this to the person who owns them?";
const draft = (t: Target, over: Partial<Parameters<typeof storeEmail>[0]> = {}) =>
  storeEmail({
    contact_id: t.contact.id,
    company_id: t.company.id,
    step: 0,
    subject: "Open roles",
    body_text: BODY,
    to_addr: t.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });

const jobs = () =>
  db.q<Job>(`select * from growth.jobs where status in ('queued', 'running') order by id`);
const queued = async () =>
  (await jobs()).map((j) => ({ [`${j.agent}/${j.kind}`]: j.payload as unknown }));
const ask = (t: Target, note?: string) => prepare.prepareMessage(t.company.id, t.contact.id, note);
const again = (e: Email, o: Partial<Parameters<Prepare["askAgain"]>[0]> = {}) =>
  prepare.askAgain({ kind: "email", id: e.id, seen: panel.textKey(e), again: "research", ...o });
const statusOf = async (e: Email) => (await emails.getEmail(e.id))!.status;
const chosenAt = async (t: Target) => (await crm.getCompany(t.company.id))!.chosen_at;

// ---------------------------------------------------------------------------------------------------------------------
// Prepare a message

test("asking for a message marks the company as chosen and queues one job with the note", async () => {
  const t = await target({ fit: 10 });
  const { jobId, message } = await ask(t, "  Mention the audit \n");
  assert.equal(
    message,
    `A message to ${t.company.name} was asked for. The message appears under Outreach when it is ready.`,
  );
  const [job] = await jobs();
  assert.deepEqual([job.id, job.trigger], [jobId, "manual"]);
  assert.deepEqual(await queued(), [
    { "outreach/draft": { contactId: t.contact.id, note: "Mention the audit" } },
  ]);
  assert.ok(await chosenAt(t));
  const events = await db.q<{ ref_id: number }>(
    `select ref_id from growth.events where type = 'company.chosen' and ref_type = 'company'`,
  );
  assert.deepEqual(events, [{ ref_id: t.company.id }]);

  await assert.rejects(ask(t, "Mention the audit"), /is being prepared already/);
  await db.q(`update growth.jobs set status = 'running'`);
  await assert.rejects(ask(t), /is being prepared already/);
  assert.equal((await jobs()).length, 1, "the same request twice is one job");
});

test("the answer says when the work starts", async () => {
  const first = await target();
  await ask(first);
  assert.deepEqual(await queued(), [{ "outreach/draft": { contactId: first.contact.id } }]);
  await db.q(`update growth.jobs set status = 'running'`);
  assert.match(
    (await ask(await target())).message,
    / was asked for\. The outreach agent is at work on/,
  );
  await saveSettings({ dailyBudgetUsd: 1 });
  await db.q(
    `insert into growth.runs (agent, kind, trigger, model, title, cost_usd) values ('scout', 'prospect', 'schedule', 'test', 'Test', 5)`,
  );
  assert.match(
    (await ask(await target())).message,
    / was asked for\. Today's model budget is used up, so it starts after 00:00 UTC\. The message appears under/,
  );
});

test("a request made when the day's budget is used up waits in the queue", async () => {
  const { runNow } = await import("@/lib/server/growth/admin/agents");
  await db.q(
    `insert into growth.runs (agent, kind, trigger, model, title, cost_usd) values ('scout', 'prospect', 'schedule', 'test', 'Test', 5)`,
  );
  await saveSettings({ dailyBudgetUsd: 1 });
  const e = await draft(await target());
  const requests = [
    await again(e),
    await ask(await target()),
    await prepare.researchCompany((await target()).company.id),
  ];
  for (const { jobId, message } of requests) {
    assert.match(message, /budget is used up, so it starts after 00:00 UTC\. /);
    // What the action does once its answer has gone out.
    await runNow(jobId);
  }
  assert.deepEqual(
    (await jobs()).map((j) => [j.id, j.status, j.attempts]),
    requests.map((r) => [r.jobId, "queued", 0]),
  );
});

test("while the timetable is at work on a person, no message to them is asked for", async () => {
  const { createRun, enqueueJob, finishRun } = await import("@/lib/server/growth/store/runs");
  const [t, other] = [await target(), await target()];
  // The job of the timetable does not say whom it is for. Its run does.
  const job = (await enqueueJob({ agent: "outreach", kind: "draft" }))!;
  await db.q(`update growth.jobs set status = 'running' where id = $1`, [job.id]);
  const about = (contact: Contact) =>
    createRun({
      jobId: job.id,
      agent: "outreach",
      kind: "draft",
      trigger: "schedule",
      model: "test",
      title: "Test",
      input: { contacts: [contact.id] },
    });
  const failed = await about(other.contact);
  await finishRun(failed.id, { status: "error" });
  await about(t.contact);
  await assert.rejects(ask(t, "Offer the audit"), /is being prepared already/);
  assert.equal(await chosenAt(t), null);
  assert.equal((await jobs()).length, 1);
  await ask(other);
  assert.equal((await jobs()).length, 2, "somebody an earlier try was about is free");
});

test("the same request many times at once is one job", async () => {
  for (let i = 0; i < 10; i++) {
    const t = await target();
    const got = await Promise.allSettled([1, 2, 3, 4].map((k) => ask(t, i % 2 ? "Hi" : `Hi ${k}`)));
    assert.equal(got.filter((g) => g.status === "fulfilled").length, 1);
    for (const g of got)
      if (g.status === "rejected") assert.match(String(g.reason), /is being prepared already/);
    assert.equal((await jobs()).length, i + 1);
  }
  const events = await db.q(`select 1 from growth.events where type = 'company.chosen'`);
  assert.equal(events.length, 10, "and it is noted once");
});

test("a message nobody could prepare is refused, and nothing is queued or noted", async () => {
  const t = await target();
  const other = await target();
  const refused = async (why: RegExp, contactId = t.contact.id) => {
    await assert.rejects(prepare.prepareMessage(t.company.id, contactId), why);
    assert.deepEqual(await jobs(), []);
    assert.equal(await chosenAt(t), null);
  };
  await refused(/not on record at Sample/, other.contact.id);
  await assert.rejects(prepare.prepareMessage(9999, t.contact.id), /company is not on record/);

  await saveSettings({ killSwitch: true });
  await refused(/kill switch/i);
  await saveSettings({ killSwitch: false, agents: enabled("outreach", false) });
  await refused(/is switched off/);
  await saveSettings({ agents: enabled("outreach", true) });

  await crm.suppress("domain", t.company.domain, "manual");
  await refused(/^Error: Nobody at Sample \d+ can be written to: .*suppression list/);
  await db.q(`delete from growth.suppressions`);
  await db.q(`update growth.companies set stage = 'lost' where id = $1`, [t.company.id]);
  await refused(/can be written to: /);
  await db.q(`update growth.companies set stage = 'qualified' where id = $1`, [t.company.id]);
  await colleague(t.company, { email: null, email_kind: null, full_name: "Ana Example" });
  const ana = (await prepare.messageTargets(t.company.id)).find((x) => x.name === "Ana Example")!;
  await refused(
    /Ana Example at Sample \d+ cannot be written to: .*no email address/,
    ana.contactId,
  );

  await db.q(`update growth.contacts set purged_at = now() where id = $1`, [t.contact.id]);
  await refused(/not on record at Sample/);
});

test("a message that exists already is named, and no second one is asked for", async () => {
  const cases: [Email["status"], RegExp][] = [
    ["pending_approval", /is waiting under Outreach already/],
    ["blocked", /was blocked by a rule/],
    ["failed", /failed and never left/],
  ];
  for (const [status, why] of cases) {
    const t = await target();
    const e = await draft(t, { status });
    await assert.rejects(ask(t), why, status);
    const [way] = await prepare.messageTargets(t.company.id);
    assert.equal(way.inTheWay?.id, e.id, "the page can link to it");
    assert.equal(await chosenAt(t), null);
  }
  assert.deepEqual(await jobs(), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Research alone

test("research on a company is queued once, and refused where it leads nowhere", async () => {
  const t = await target();
  const { jobId, message } = await prepare.researchCompany(t.company.id);
  assert.match(
    message,
    /^Research on Sample \d+ was asked for\. What the agent finds appears here when it is ready\.$/,
  );
  assert.equal((await prepare.researchCompany(t.company.id)).jobId, jobId);
  assert.deepEqual(await queued(), [{ "outreach/brief": { companyId: t.company.id } }]);
  await db.q(`update growth.jobs set status = 'running'`);
  await assert.rejects(prepare.researchCompany(t.company.id), /being researched already/);
  await db.q(`delete from growth.jobs`);

  const closed = await target({ country: "DE" });
  await assert.rejects(prepare.researchCompany(closed.company.id), /Germany is closed/);
  await crm.stopCompanyOutreach(t.company.id, "Pause");
  await assert.rejects(prepare.researchCompany(t.company.id), /outreach to it is stopped/);
  await saveSettings({ agents: enabled("outreach", false) });
  await assert.rejects(prepare.researchCompany((await target()).company.id), /is switched off/);
  assert.deepEqual(await jobs(), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Ask again

test("asking again rejects the draft with the wish and does not trip over that draft", async () => {
  const t = await target();
  const e = await draft(t);
  const { message } = await again(e, { wish: " Shorter " });
  assert.equal(
    message,
    "Rejected. A new one was asked for. The new one appears under Outreach when it is ready.",
  );
  const row = (await emails.getEmail(e.id))!;
  assert.deepEqual([row.status, row.reject_reason], ["rejected", "Asked for again: Shorter"]);
  assert.deepEqual(await queued(), [
    { "outreach/draft": { contactId: t.contact.id, note: "Shorter", again: "research" } },
  ]);
  await assert.rejects(again(e), /rejected already/);
  assert.equal((await jobs()).length, 1);
});

test("the research can be kept, and a draft without any gets new research", async () => {
  const kept = await draft(await target(), { status: "blocked" });
  await again(kept, { again: "draft" });
  const old = await draft(await target(), { research_brief_id: null });
  await again(old, { again: "draft" });
  assert.deepEqual(await queued(), [
    {
      "outreach/draft": {
        contactId: kept.contact_id,
        again: "draft",
        briefId: kept.research_brief_id,
      },
    },
    { "outreach/draft": { contactId: old.contact_id, again: "research" } },
  ]);
});

test("asking again chooses the company, so a fit score that fell since holds nothing up", async () => {
  const t = await target();
  const e = await draft(t);
  await db.q(`update growth.companies set fit_score = 10 where id = $1`, [t.company.id]);
  await again(e);
  assert.equal(await statusOf(e), "rejected");
  assert.ok(await chosenAt(t), "or the approval of the new one would be refused");
  assert.equal((await jobs()).length, 1);
});

test("a refused request leaves the draft as it was", async () => {
  const t = await target();
  const e = await draft(t);
  const refused = async (why: RegExp, o: Parameters<typeof again>[1] = {}) => {
    await assert.rejects(again(e, o), why);
    assert.equal(await statusOf(e), "pending_approval");
    assert.deepEqual(await jobs(), []);
  };
  await refused(/has changed since this page/, { seen: "000000000000" });
  const { id } = await briefFor({ contact_id: t.contact.id, company_id: t.company.id });
  await db.q(`update growth.emails set research_brief_id = $2 where id = $1`, [e.id, id]);
  await refused(/has changed since this page/);
  await db.q(`update growth.emails set research_brief_id = $2 where id = $1`, [
    e.id,
    e.research_brief_id,
  ]);
  await saveSettings({ agents: enabled("outreach", false) });
  await refused(/is switched off/);
  await saveSettings({ agents: enabled("outreach", true), killSwitch: true });
  await refused(/kill switch/i);
  await saveSettings({ killSwitch: false });
  await crm.suppress("email", t.contact.email!, "unsubscribed");
  await refused(/^Error: No new message can be written: /);
  assert.equal(await chosenAt(t), null);
});

test("a draft is not asked for again while another message to them is being prepared", async () => {
  const { enqueueJob } = await import("@/lib/server/growth/store/runs");
  const t = await target();
  const e = await draft(t);
  for (const status of ["queued", "running"]) {
    await db.q(`delete from growth.jobs`);
    const payload = { contactId: t.contact.id };
    const job = (await enqueueJob({ agent: "outreach", kind: "draft", payload }))!;
    await db.q(`update growth.jobs set status = $2 where id = $1`, [job.id, status]);
    await assert.rejects(again(e), /^Error: A message to them is being prepared already\.$/);
    assert.equal(await statusOf(e), "pending_approval", "the draft is kept");
    assert.deepEqual(
      (await jobs()).map((j) => j.id),
      [job.id],
    );
  }
});

test("when nothing can be queued after the rejection, the message says so and what to do", async (t) => {
  t.mock.method(console, "error", () => {});
  await db.q(`create function growth.no_jobs() returns trigger language plpgsql as
    $$ begin raise exception 'no jobs today'; end $$`);
  await db.q(
    `create trigger no_jobs before insert on growth.jobs execute function growth.no_jobs()`,
  );
  try {
    const e = await draft(await target());
    await assert.rejects(
      again(e),
      /^Error: The draft was rejected, but no new one could be asked for: .*\. Use Prepare a message on the company's page\.$/,
    );
    assert.equal(await statusOf(e), "rejected");
  } finally {
    await db.q(`drop function growth.no_jobs() cascade`);
  }
});

/** Somebody who has written to us, and the answer that waits. */
async function answered(status: ContactStatus) {
  const t = await target();
  await db.q(`update growth.contacts set status = $2 where id = $1`, [t.contact.id, status]);
  const theirs = await wrote(t, "interested");
  const answer = await draft(t, { kind: "reply", step: null, in_reply_to: theirs.message_id });
  return { t, theirs, answer };
}
async function wrote(t: Target, classification: Email["classification"]): Promise<Email> {
  n += 1;
  return (await emails.saveInbound({
    contact_id: t.contact.id,
    company_id: t.company.id,
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "Tell me more.",
    from_addr: t.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${n}@${t.company.domain}>`,
    in_reply_to: null,
    classification,
    received_at: new Date(),
  }))!;
}

test("another answer can be asked for from somebody who replied or is interested", async () => {
  for (const status of ["replied", "interested"] as const) {
    await db.q(`delete from growth.jobs`);
    const { answer, theirs } = await answered(status);
    await again(answer, { wish: "Name a day" });
    assert.equal(await statusOf(answer), "rejected");
    assert.deepEqual(await queued(), [
      { "inbox/answer": { email_id: theirs.id, note: "Name a day" } },
    ]);
  }
});

test("no other answer is asked for after an opt-out, a newer message, or while the agent is off", async () => {
  const refused = async (answer: Email, why: RegExp) => {
    await assert.rejects(again(answer), why);
    assert.equal(await statusOf(answer), "pending_approval");
    assert.deepEqual(await jobs(), []);
  };
  const gone = await answered("replied");
  await crm.suppress("email", gone.t.contact.email!, "unsubscribed");
  await refused(gone.answer, /No other answer can be written: /);
  const no = await answered("replied");
  await wrote(no.t, "not_interested");
  await refused(no.answer, /have said no/);
  const newer = await answered("interested");
  await wrote(newer.t, null);
  await refused(newer.answer, /have written again/);
  const off = await answered("interested");
  await saveSettings({ agents: enabled("inbox", false) });
  await refused(off.answer, /is switched off/);
});

test("a LinkedIn note is asked for again in the same way", async () => {
  await saveSettings({ outreach: { namedContacts: true } });
  const t = await target({
    contact: {
      email: null,
      email_kind: null,
      full_name: "Ana Example",
      linkedin_url: "https://www.linkedin.com/in/ana-example",
    },
  });
  const brief = await briefFor({ contact_id: t.contact.id, company_id: t.company.id });
  const note = await emails.createHandoff({
    kind: "linkedin_touch",
    contact_id: t.contact.id,
    company_id: t.company.id,
    title: "LinkedIn note to Ana Example",
    brief: "Why now",
    draft: "Hi Ana",
    research_brief_id: brief.id,
  });
  await assert.rejects(ask(t), /note to them is waiting in the Inbox already/);
  const other = await target({
    contact: {
      email: null,
      email_kind: null,
      full_name: "Ben Example",
      linkedin_url: "https://www.linkedin.com/in/ben-example",
    },
  });
  assert.match(
    (await ask(other)).message,
    / was asked for\. The message appears in the Inbox when it is ready\.$/,
  );
  await db.q(`delete from growth.jobs`);
  const request = { kind: "note", id: note.id, again: "draft", wish: "Warmer" } as const;
  await assert.rejects(prepare.askAgain({ ...request, seen: "000000000000" }), /has changed/);
  assert.deepEqual(await jobs(), []);
  await prepare.askAgain({ ...request, seen: inbox.noteKey(note) });
  const row = await db.one<{ status: string; reject_reason: string }>(
    `select status, reject_reason from growth.handoffs where id = $1`,
    [note.id],
  );
  assert.deepEqual(row, { status: "dismissed", reject_reason: "Asked for again: Warmer" });
  assert.deepEqual(await queued(), [
    {
      "outreach/draft": {
        contactId: t.contact.id,
        note: "Warmer",
        again: "draft",
        briefId: brief.id,
      },
    },
  ]);
});
