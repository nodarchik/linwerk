import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { plainReason } from "@/lib/admin/failure";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email, Handoff } from "@/lib/growth/types";
import type { ModelClient, ModelMessage } from "@/lib/server/growth/llm/model";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

// What the panel says about answers and about what a person has asked for: the research beside an answer, a request
// that comes to nothing, and one that has not started. The model is a script; no service is ever called.

const load = async () => ({
  api: await import("@/lib/server/growth/orchestrator/api"),
  crm: await import("@/lib/server/growth/store/crm"),
  db: await import("@/lib/server/growth/db"),
  emails: await import("@/lib/server/growth/store/emails"),
  inbox: await import("@/lib/server/growth/admin/inbox"),
  panel: await import("@/lib/server/growth/admin/emails"),
  pipeline: await import("@/lib/server/growth/admin/pipeline"),
  prepare: await import("@/lib/server/growth/admin/prepare"),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
  tick: await import("@/lib/server/growth/orchestrator/tick"),
});
let m: Awaited<ReturnType<typeof load>>;

const key = process.env.ANTHROPIC_API_KEY;

before(async () => {
  await resetDatabase();
  // Without a key no run is queued. Every run here has a scripted model, so nothing is ever called with it.
  process.env.ANTHROPIC_API_KEY = "test-key";
  m = await load();
});

after(async () => {
  if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = key;
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

beforeEach(async () => {
  await m.db
    .q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.events, growth.settings, growth.jobs, growth.runs, growth.kv restart identity cascade`);
});

let n = 0;
interface Target {
  company: Company;
  contact: Contact;
}
/** A made-up company with its general mailbox. */
async function target(): Promise<Target> {
  const domain = `sample${++n}.example`;
  const { company } = await m.crm.upsertCompany({
    name: `Sample ${n}`,
    domain,
    country: "US",
    fit_score: 90,
    qualify: true,
  });
  const { contact } = await m.crm.upsertContact({
    company_id: company.id,
    email: `info@${domain}`,
    email_kind: "role",
  });
  return { company, contact };
}

const ANSWER = "Hello,\n\nWe are in Tbilisi, Georgia, at UTC+4.";

/** Somebody who has asked us something, with the answer that waits and, unless `task` is false, the to-do about it. */
async function asked(o: { task?: false; brief?: string; research?: number } = {}) {
  const t = await target();
  await m.db.q(`update growth.contacts set status = 'replied' where id = $1`, [t.contact.id]);
  const about = { contact_id: t.contact.id, company_id: t.company.id };
  const theirs = (await m.emails.saveInbound({
    ...about,
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "Where are you based?",
    from_addr: t.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${n}@${t.company.domain}>`,
    in_reply_to: null,
    classification: "question",
    received_at: new Date(),
  }))!;
  const answer = await storeEmail({
    ...about,
    kind: "reply",
    step: null,
    subject: "Re: Open roles",
    body_text: ANSWER,
    to_addr: t.contact.email!,
    in_reply_to: theirs.message_id,
    guard: { ok: true, blocks: [], warnings: [] },
  });
  if (o.task !== false)
    await m.emails.createHandoff({
      ...about,
      kind: "reply_needed",
      email_id: theirs.id,
      title: "Answer them",
      brief: o.brief ?? "They ask where we are.",
      draft: ANSWER,
    });
  return { ...t, theirs, answer };
}

const again = (e: Email, wish = "") =>
  m.prepare.askAgain({
    kind: "email",
    id: e.id,
    seen: m.panel.textKey(e),
    again: "research",
    wish,
  });
const todos = async () => {
  const view = parseView({}, { filters: { view: null, kind: null } });
  return (await m.inbox.listTodos(view)).items;
};
/** The only open to-do. */
async function todo() {
  const [one, ...more] = await todos();
  assert.ok(one, "a to-do is open");
  assert.equal(more.length, 0, "there is one to-do");
  return one;
}
const handoffs = () => m.db.q<Handoff>(`select * from growth.handoffs order by id`);
const card = async (e: Email) =>
  (
    await m.panel.describeDrafts(
      [await m.panel.mustBe(e.id, ["pending_approval"])],
      await m.settings.getSettings(),
    )
  )[0];

/** Runs the job of a request with a scripted model, as the action does after its answer. */
const play = (jobId: number, ...turns: ModelMessage[]) =>
  m.api.runQueuedJob(jobId, 700_000, { client: scripted(turns).client });
const writes = (body: string, left: string | null = null) => [
  reply([call("draft_reply", { subject: "Re: Open roles", body, left_for_person: left })]),
  reply("Done."),
];
/** Ends the open jobs as the system would, with what it stores for them. */
const end = (status: "failed" | "done" | "cancelled", error: string | null) =>
  m.db.q(
    `update growth.jobs set status = $1, last_error = $2, finished_at = now(), attempts = 2
     where status in ('queued', 'running')`,
    [status, error],
  );
/** A tick at a time without a slot, whose model must not be asked. */
const quietTick = () =>
  m.tick.tick({ now: new Date("2026-12-22T01:00:00+04:00"), client: scripted([]).client });

const UNREACHABLE = "The model API answered an error: Connection to 127.0.0.1:9 failed: Error.";

// ---------------------------------------------------------------------------------------------------------------------
// The research beside an answer

test("an answer shows newer research as the latest, and keeps its own for the approval", async () => {
  const a = await asked();
  const about = { company_id: a.company.id, contact_id: a.contact.id };
  assert.equal((await card(a.answer)).brief, null);
  assert.equal((await card(a.answer)).newerBrief, null);

  const own = await briefFor(about, { what_they_do: "Older research" });
  await m.db.q(`update growth.emails set research_brief_id = $2 where id = $1`, [
    a.answer.id,
    own.id,
  ]);
  const before = await card(a.answer);
  assert.deepEqual([before.brief?.id, before.newerBrief], [own.id, null]);

  const newer = await briefFor(
    { company_id: a.company.id },
    { what_they_do: "Newer research", person: [] },
  );
  const now = await card(a.answer);
  assert.deepEqual([now.brief?.id, now.newerBrief?.id], [own.id, newer.id]);
  assert.equal(now.newerBrief?.id, (await todo()).brief?.id, "the Inbox shows the same one");
  assert.equal(now.key, before.key, "a decision names the research the answer was written with");
});

test("newer research about somebody else leaves out what it says about them", async () => {
  const a = await asked();
  const own = await briefFor({ company_id: a.company.id, contact_id: a.contact.id });
  await m.db.q(`update growth.emails set research_brief_id = $2 where id = $1`, [
    a.answer.id,
    own.id,
  ]);
  const { contact: colleague } = await m.crm.upsertContact({
    company_id: a.company.id,
    email: `sam@${a.company.domain}`,
    email_kind: "named",
    full_name: "Sam Sample",
  });
  const fact = { fact: "Sam spoke", date: null, quote: "Sam spoke", url: "https://a.example/" };
  await briefFor(
    { company_id: a.company.id, contact_id: colleague.id },
    { person: [{ ...fact, checked: true }] },
  );
  const { newerBrief } = await card(a.answer);
  assert.ok(newerBrief);
  assert.equal(newerBrief.person, null);
});

test("a message has no newer research beside its own", async () => {
  const t = await target();
  const e = await storeEmail({
    contact_id: t.contact.id,
    company_id: t.company.id,
    step: 0,
    subject: "Open roles",
    body_text: "Hello",
    to_addr: t.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await briefFor({ company_id: t.company.id });
  assert.equal((await card(e)).newerBrief, null);
});

// ---------------------------------------------------------------------------------------------------------------------
// Another answer

test("the to-do says that another answer is to come, and how far it is", async () => {
  const a = await asked();
  assert.deepEqual([(await todo()).nextAnswer, (await todo()).mayAskAnother], [null, false]);
  const { jobId } = await again(a.answer);
  const state = async () => {
    const t = await todo();
    return [t.answer?.status, t.nextAnswer, t.mayAskAnother];
  };
  assert.deepEqual(await state(), ["rejected", { running: false }, false]);
  await m.db.q(`update growth.jobs set status = 'running', attempts = 1 where id = $1`, [jobId]);
  assert.deepEqual(await state(), ["rejected", { running: true }, false]);
  await m.db.q(`update growth.jobs set status = 'queued' where id = $1`, [jobId]);
  assert.deepEqual(await state(), ["rejected", { running: false, tried: true }, false]);
  await m.db.q(`update growth.jobs set status = 'done' where id = $1`, [jobId]);
  assert.deepEqual(await state(), ["rejected", null, true]);
});

test("when a request for another answer fails, the open to-do says why and offers it again", async () => {
  const a = await asked();
  await again(a.answer);
  await end("failed", UNREACHABLE);
  await quietTick();
  await quietTick();
  const failed = await todo();
  assert.equal(failed.handoff.title, "Answer them");
  assert.equal(
    failed.handoff.brief,
    "They ask where we are.\n\nYou asked for another answer. None was written. The model service could not be reached. This usually passes. Wait a while, then use Ask again in this to-do. If it happens again, tell whoever looks after the system. The error itself is kept in the system's records.",
  );
  assert.equal(failed.mayAskAnother, true);

  // Asked for from the to-do: the old reason goes, and a second failure leaves only its own.
  const { jobId, message } = await m.prepare.askForAnother(a.theirs.id, " Shorter ");
  assert.equal(message, "Another answer was asked for. It appears here when it is ready.");
  const [job] = await m.db.q<{ id: number; payload: unknown; trigger: string }>(
    `select id, payload, trigger from growth.jobs where status = 'queued'`,
  );
  assert.deepEqual(job, {
    id: jobId,
    payload: { email_id: a.theirs.id, note: "Shorter" },
    trigger: "manual",
  });
  const waiting = await todo();
  assert.equal(waiting.handoff.brief, "They ask where we are.");
  assert.deepEqual([waiting.nextAnswer, waiting.mayAskAnother], [{ running: false }, false]);
  await end("cancelled", "Inbox is switched off");
  await quietTick();
  assert.equal(
    (await todo()).handoff.brief,
    "They ask where we are.\n\nYou asked for another answer. None was written. Inbox is switched off. Switch it on in Settings, under Agents, then use Ask again in this to-do.",
  );

  // Once an answer is there, nothing of it is left.
  const next = await m.prepare.askForAnother(a.theirs.id);
  assert.equal((await play(next.jobId, ...writes("Hello,\n\nWe are in Tbilisi.")))?.result, "done");
  await quietTick();
  const done = await todo();
  assert.equal(done.handoff.brief, "They ask where we are.");
  assert.deepEqual([done.answer?.status, done.mayAskAnother], ["pending_approval", false]);
});

test("a run that ends without an answer tells the open to-do once, in its own words", async () => {
  const a = await asked();
  const { jobId } = await again(a.answer);
  await play(jobId, reply("There is nothing true to say."));
  const brief =
    "They ask where we are.\n\nYou asked for another answer. None was written. The inbox agent wrote: There is nothing true to say.";
  assert.equal((await todo()).handoff.brief, brief);
  await quietTick();
  assert.equal((await todo()).handoff.brief, brief, "the tick has nothing to add");
});

test("a job that is tried again after it told its end is heard once more", async () => {
  const a = await asked();
  const { jobId } = await again(a.answer);
  await play(jobId, reply("Nothing to say."));
  // The function was cut off after the to-do had been written, so the queue takes the job for unfinished.
  await m.db.q(`update growth.jobs set status = 'queued', finished_at = null where id = $1`, [
    jobId,
  ]);
  await m.runs.claimRunnable({ id: jobId, maxRunning: 2, parallel: [] });
  await end("failed", "The function ended before the job finished");
  await quietTick();
  assert.match((await todo()).handoff.brief, /None was written\. The work was cut off before/);
});

test("without an open to-do there is a new one, which becomes the one about their message", async () => {
  const a = await asked({ task: false });
  await again(a.answer);
  await end("failed", UNREACHABLE);
  await quietTick();
  const made = await todo();
  assert.equal(made.handoff.kind, "review");
  assert.equal(
    made.handoff.title,
    `No new answer was written to the general mailbox at ${a.company.name}`,
  );
  assert.match(made.handoff.brief, /^You asked for another answer\. None was written\. The model/);
  assert.equal(made.mayAskAnother, true);

  const { jobId } = await m.prepare.askForAnother(a.theirs.id);
  const waiting = (await todo()).handoff;
  assert.deepEqual(
    [waiting.id, waiting.kind, waiting.title, waiting.brief],
    [
      made.handoff.id,
      "reply_needed",
      `The general mailbox at ${a.company.name} waits for an answer`,
      "",
    ],
  );
  await play(jobId, ...writes("Hello,\n\nWe are in Tbilisi.", "What it costs."));
  const written = (await todo()).handoff;
  assert.equal(written.brief, "Still to be answered by a person: What it costs.");
  assert.equal(written.draft, "Hello,\n\nWe are in Tbilisi.");

  // The point the turned down answer had left open goes with it.
  const second = (await m.db.q<Email>(`select * from growth.emails order by id desc limit 1`))[0];
  const third = await again(second);
  await play(third.jobId, ...writes(ANSWER));
  assert.equal((await todo()).handoff.brief, "");
  assert.equal((await handoffs()).length, 1);
});

test("what a person noted when they closed the to-do stays when the reason goes", async () => {
  const a = await asked();
  await again(a.answer);
  await end("failed", UNREACHABLE);
  await quietTick();
  const { id } = (await todo()).handoff;
  await m.inbox.finishHandoff(id, "other", "Call them on Monday");
  await m.inbox.reopenHandoff(id);
  await m.prepare.askForAnother(a.theirs.id);
  assert.equal(
    (await todo()).handoff.brief,
    "They ask where we are.\n\nClosing note: Call them on Monday",
  );
});

test("a request that ends without an answer says nothing when an answer is there or still to come", async () => {
  const a = await asked();
  await again(a.answer);
  await end("done", "This reply no longer needs an answer");
  const other = await m.runs.enqueueJob({
    agent: "inbox",
    kind: "answer",
    payload: { email_id: a.theirs.id },
    runAfter: new Date(Date.now() + 3_600_000),
  });
  await quietTick();
  assert.equal((await todo()).handoff.brief, "They ask where we are.", "one is still to come");

  await m.db.q(`update growth.jobs set settled_at = null where id <> $1`, [other!.id]);
  await m.db.q(`delete from growth.jobs where id = $1`, [other!.id]);
  await m.db.q(`update growth.emails set status = 'pending_approval' where id = $1`, [a.answer.id]);
  await quietTick();
  assert.equal((await todo()).handoff.brief, "They ask where we are.", "one is there");
});

test("another answer is asked for from the to-do only when one can be written", async () => {
  const a = await asked();
  const ask = () => m.prepare.askForAnother(a.theirs.id);
  await assert.rejects(ask(), /There is an answer to this message already/);
  await again(a.answer);
  await assert.rejects(ask(), /on its way already/);
  await end("failed", UNREACHABLE);

  const both = await Promise.allSettled([ask(), ask()]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  await m.db.q(`delete from growth.jobs`);

  await m.settings.saveSettings({
    agents: { inbox: { ...DEFAULT_SETTINGS.agents.inbox, enabled: false } },
  });
  await assert.rejects(ask(), /is switched off/);
  await m.settings.saveSettings({
    agents: { inbox: { ...DEFAULT_SETTINGS.agents.inbox, enabled: true } },
  });
  await assert.rejects(m.prepare.askForAnother(a.answer.id), /not on record/);
  await m.crm.suppress("email", a.contact.email!, "unsubscribed");
  await assert.rejects(ask(), /^Error: No other answer can be written: /);
  assert.equal((await m.db.q(`select 1 from growth.jobs`)).length, 0);

  const none = await asked();
  await m.db.q(`delete from growth.emails where id = $1`, [none.answer.id]);
  await assert.rejects(m.prepare.askForAnother(none.theirs.id), /No answer .* was turned down/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Messages that were asked for

test("the company's page knows whom a run by the timetable is writing to", async () => {
  const [t, other] = [await target(), await target()];
  const job = (await m.runs.enqueueJob({ agent: "outreach", kind: "draft" }))!;
  await m.db.q(`update growth.jobs set status = 'running' where id = $1`, [job.id]);
  await m.runs.createRun({
    jobId: job.id,
    agent: "outreach",
    kind: "draft",
    trigger: "schedule",
    model: "test",
    title: "Test",
    input: { contacts: [t.contact.id] },
  });
  assert.deepEqual((await m.pipeline.requestState(t.company.id)).messages, [
    { jobId: job.id, contactId: t.contact.id, name: "General mailbox", running: true },
  ]);
  await assert.rejects(
    m.prepare.prepareMessage(t.company.id, t.contact.id),
    /is being prepared already/,
  );
  assert.deepEqual((await m.pipeline.requestState(other.company.id)).messages, []);
});

test("a request that waits for another try is told apart from one that has not started", async () => {
  const t = await target();
  await m.prepare.prepareMessage(t.company.id, t.contact.id);
  await m.prepare.researchCompany(t.company.id);
  const state = async () => {
    const { messages, research } = await m.pipeline.requestState(t.company.id);
    return [messages[0].running, messages[0].tried, research?.running, research?.tried];
  };
  assert.deepEqual(await state(), [false, undefined, false, undefined]);
  await m.db.q(`update growth.jobs set attempts = 1`);
  assert.deepEqual(await state(), [false, true, false, true]);
});

test("the message after Ask again says why the new one has to wait", async () => {
  const draft = async () => {
    const t = await target();
    return storeEmail({
      contact_id: t.contact.id,
      company_id: t.company.id,
      step: 0,
      subject: "Open roles",
      body_text: "Hello",
      to_addr: t.contact.email!,
      guard: { ok: true, blocks: [], warnings: [] },
    });
  };
  await m.runs.enqueueJob({ agent: "outreach", kind: "brief", payload: {} });
  await m.db.q(`update growth.jobs set status = 'running'`);
  assert.equal(
    (await again(await draft())).message,
    "Rejected. A new one was asked for. The outreach agent is at work on an earlier task and starts on this after it. The new one appears under Outreach when it is ready.",
  );
  await m.db.q(
    `insert into growth.runs (agent, kind, trigger, model, title, cost_usd)
     values ('scout', 'prospect', 'schedule', 'test', 'Test', 5)`,
  );
  await m.settings.saveSettings({ dailyBudgetUsd: 1 });
  assert.equal(
    (await again(await draft())).message,
    "Rejected. A new one was asked for. Today's model budget is used up, so it starts after 00:00 UTC. The new one appears under Outreach when it is ready.",
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// Why a request came to nothing

test("the to-do about a failed request says why in plain words and what to do, without the error", async () => {
  const t = await target();
  await m.prepare.prepareMessage(t.company.id, t.contact.id, "Offer the audit");
  await m.prepare.researchCompany(t.company.id);
  await end("failed", UNREACHABLE);
  await quietTick();
  const all = await handoffs();
  assert.deepEqual(all.map((h) => h.title).sort(), [
    `No message was prepared for ${t.company.name}`,
    `The research on ${t.company.name} did not finish`,
  ]);
  for (const h of all) {
    assert.doesNotMatch(h.brief, /127\.0\.0\.1|model API/);
    assert.match(h.brief, /The model service could not be reached\. This usually passes\./);
    assert.match(h.brief, /then ask for the (?:message|research) again on the company's page\./);
  }
  assert.match(all.map((h) => h.brief).join(), /What you wanted to say: Offer the audit/);
  const kept = await m.db.q(`select 1 from growth.jobs where last_error = $1`, [UNREACHABLE]);
  assert.equal(kept.length, 2, "the error stays where a developer finds it");
});

test("a run that is stopped by a limit says so in plain words", async () => {
  const t = await target();
  const { jobId } = await m.prepare.prepareMessage(t.company.id, t.contact.id);
  const refusing: ModelClient = scripted([reply("", { stop: "refusal" })]).client;
  await m.api.runQueuedJob(jobId, 700_000, { client: refusing });
  assert.match((await todo()).handoff.brief, /The model declined this request\. The same request/);
});

test("each kind of failure that is handled differently is told differently", () => {
  const say = (stored: string, failed = true) => plainReason(stored, "ask again", failed);
  const kinds = {
    key: say("The model API answered 401: invalid x-api-key"),
    credit: say("The model API answered 400: Your credit balance is too low to access the API"),
    busy: say("The model API answered 529: Overloaded"),
    request: say("The model API answered 400: messages: unexpected field"),
    unreachable: say(UNREACHABLE),
    budget: say("The daily budget of $12.5 is used up", false),
    killed: say("Stopped by the kill switch", false),
    off: say("Outreach is switched off", false),
    declined: say("The model declined this request"),
    time: say("Ran out of time; the work done so far is saved", false),
    turns: say("Reached the limit of 10 turns", false),
    cut: say("The function ended before the job finished"),
    unknown: say('relation "growth.secret" does not exist'),
  };
  assert.equal(new Set(Object.values(kinds)).size, Object.keys(kinds).length);
  assert.match(kinds.key, /did not accept the API key\. A valid key has to be put/);
  assert.match(kinds.credit, /no credit left.*Add credit or raise the limit/);
  assert.match(kinds.budget, /starts afresh at 00:00 UTC.*raised it in Settings, ask again\.$/);
  assert.match(kinds.off, /Switch it on in Settings/);
  for (const text of Object.values(kinds)) {
    assert.match(text, /^[A-Z].*\.$/);
    assert.doesNotMatch(text, /relation|x-api-key|messages:|127\.0|function|turns/);
  }
  // A rule of the panel and the agent's own words are sentences already.
  const rule = "Outreach to Sample has been stopped";
  assert.equal(say(rule, false), `${rule}.`);
});
