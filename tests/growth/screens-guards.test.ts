import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, beforeEach, test } from "node:test";
import { plainReason } from "@/lib/admin/failure";
import { exactTime } from "@/lib/admin/format";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import { KILL_SWITCH_STOP, type Company, type Contact, type Email } from "@/lib/growth/types";
import type { ModelClient, ModelMessage } from "@/lib/server/growth/llm/model";
import { scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail, type ToStore } from "./stored-email";

// Conditions on the screens and behind their buttons that nothing else would miss. Where two things happen at the same
// moment, the test holds the moment itself with a transaction of its own. The model is a script; no service is called.

const load = async () => ({
  api: await import("@/lib/server/growth/orchestrator/api"),
  crm: await import("@/lib/server/growth/store/crm"),
  db: await import("@/lib/server/growth/db"),
  emails: await import("@/lib/server/growth/store/emails"),
  inbox: await import("@/lib/server/growth/admin/inbox"),
  learning: await import("@/lib/server/growth/store/learning"),
  noAnswer: await import("@/lib/server/growth/agents/no-answer"),
  panel: await import("@/lib/server/growth/admin/emails"),
  perform: await import("@/lib/server/growth/admin/perform"),
  pipeline: await import("@/lib/server/growth/admin/pipeline"),
  pool: (await import("@/lib/server/db")).getPool(),
  prepare: await import("@/lib/server/growth/admin/prepare"),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
  targets: await import("@/lib/server/growth/targets"),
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
  await m.pool.end();
});

const clean = () =>
  m.db
    .q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.events, growth.settings, growth.jobs, growth.runs, growth.playbooks, growth.kv restart identity cascade`);
beforeEach(clean);

let n = 0;
interface Target {
  company: Company;
  contact: Contact;
}
/** A made-up company with its general mailbox. */
async function target(company: object = {}): Promise<Target> {
  const domain = `sample${++n}.example`;
  const made = await m.crm.upsertCompany({
    name: `Sample ${n}`,
    domain,
    country: "US",
    fit_score: 90,
    qualify: true,
    ...company,
  });
  const { contact } = await m.crm.upsertContact({
    company_id: made.company.id,
    email: `info@${domain}`,
    email_kind: "role",
  });
  return { company: made.company, contact };
}

const about = (t: Target) => ({ contact_id: t.contact.id, company_id: t.company.id });

const draft = (t: Target, over: Partial<ToStore> = {}) =>
  storeEmail({
    ...about(t),
    step: 0,
    subject: "Open roles",
    body_text:
      "Hello,\n\nYour careers page lists open roles in the support team. Could you pass this to the person who owns them?",
    to_addr: t.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });

interface Scene extends Target {
  /** What they wrote. */
  theirs: Email;
  /** The answer to it that waits for approval. */
  answer: Email;
}

/** A made-up company that has asked us something: the answer waits, and the to-do about it is open. */
async function asked(company: object = {}): Promise<Scene> {
  const t = await target(company);
  await m.db.q(`update growth.contacts set status = 'replied' where id = $1`, [t.contact.id]);
  const theirs = (await m.emails.saveInbound({
    ...about(t),
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "Where are you based?",
    from_addr: t.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${++n}@${t.company.domain}>`,
    in_reply_to: null,
    classification: "question",
    received_at: new Date(),
  }))!;
  await m.emails.createHandoff({
    ...about(t),
    kind: "reply_needed",
    email_id: theirs.id,
    title: "Answer them",
    brief: "They ask where we are.",
  });
  const answer = await draft(t, {
    kind: "reply",
    step: null,
    subject: "Re: Open roles",
    body_text: "Hello,\n\nWe are in Tbilisi, Georgia, at UTC+4.",
    in_reply_to: theirs.message_id,
  });
  return { ...t, theirs, answer };
}

const card = async (e: Email) =>
  (
    await m.panel.describeDrafts(
      [await m.panel.mustBe(e.id, ["pending_approval", "blocked"])],
      await m.settings.getSettings(),
    )
  )[0];
const todos = async () =>
  (await m.inbox.listTodos(parseView({}, { filters: { view: null, kind: null } }))).items;
const todoOn = async (e: Email) => (await todos()).find((t) => t.handoff.email_id === e.id)!;
const askAgain = (e: Email) =>
  m.prepare.askAgain({ kind: "email", id: e.id, seen: m.panel.textKey(e), again: "research" });
/** What a refusal says, or null when the action went through. */
const refusal = async (work: Promise<unknown>): Promise<string | null> => {
  try {
    await work;
    return null;
  } catch (err) {
    assert.ok(err instanceof m.perform.Refusal, String(err));
    return err.message;
  }
};
const statusOf = async (e: Email) => (await m.emails.getEmail(e.id))!.status;
const jobs = () =>
  m.db.q<{ id: number; status: string }>(`select id, status from growth.jobs order by id`);

/**
 * Starts `work` while a transaction of our own has made a change and not yet committed it. So `work` reads what was
 * there before, and waits when it comes to change the same rows. Commits once it waits, or once it has ended.
 */
async function meanwhile<T>(
  change: (run: (sql: string, values?: unknown[]) => Promise<unknown>) => Promise<unknown>,
  work: () => Promise<T>,
): Promise<T> {
  const holder = await m.pool.connect();
  let ended = false;
  let running: Promise<T>;
  try {
    await holder.query("begin");
    await change((sql, values) => holder.query(sql, values));
    running = work();
    running.then(
      () => (ended = true),
      () => (ended = true),
    );
    for (let i = 0; i < 500 && !ended; i += 1) {
      const [{ waiting }] = await m.db.q<{ waiting: number }>(
        `select count(*)::int as waiting from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (waiting) break;
      await new Promise((done) => setTimeout(done, 20));
    }
    await holder.query("commit");
  } finally {
    // Nothing is left open when the above failed.
    await holder.query("rollback");
    holder.release();
  }
  return running;
}

// ---------------------------------------------------------------------------------------------------------------------
// A decision that was made in between stands

const approvedMeanwhile = (e: Email) => (run: (sql: string, v?: unknown[]) => Promise<unknown>) =>
  run(`update growth.emails set status = 'approved', approved_by = 'person' where id = $1`, [e.id]);

test("Ask again on an approved email says that it is decided, whatever else stands in the way", async () => {
  const email = await draft(await target(), { status: "approved" });
  await m.settings.saveSettings({ killSwitch: true });
  const decided = m.panel.decided(email).message;
  assert.equal(await refusal(askAgain(email)), decided);
  assert.equal(await statusOf(email), "approved");
});

test("an approval given while Ask again is on its way stands, for an email", async () => {
  const email = await draft(await target());
  const said = await meanwhile(approvedMeanwhile(email), () => refusal(askAgain(email)));
  assert.notEqual(said, null);
  assert.equal(await statusOf(email), "approved");
  assert.deepEqual(await jobs(), []);
});

test("an approval given while Ask again is on its way stands, for an answer", async () => {
  const s = await asked();
  const said = await meanwhile(approvedMeanwhile(s.answer), () => refusal(askAgain(s.answer)));
  assert.notEqual(said, null);
  assert.equal(await statusOf(s.answer), "approved");
  assert.deepEqual(await jobs(), []);
});

test("an approval given while Reject is on its way stands", async () => {
  const email = await draft(await target());
  const said = await meanwhile(approvedMeanwhile(email), () =>
    refusal(m.panel.rejectDraft(email.id, "Too long")),
  );
  assert.notEqual(said, null);
  assert.equal(await statusOf(email), "approved");
});

test("an approval given while several are rejected stands", async () => {
  const kept = await draft(await target());
  const other = await draft(await target());
  const said = await meanwhile(approvedMeanwhile(kept), () =>
    m.panel.rejectSelected([m.panel.refOf(kept), m.panel.refOf(other)], "Too long"),
  );
  assert.match(said, /^1 draft rejected\./);
  assert.equal(await statusOf(kept), "approved");
  assert.equal(await statusOf(other), "rejected");
});

test("Do not send does not reject an email that went back to a person meanwhile", async () => {
  const email = await draft(await target(), { status: "approved" });
  const said = await meanwhile(
    (run) => run(`update growth.emails set status = 'pending_approval' where id = $1`, [email.id]),
    () => refusal(m.panel.cancelScheduled(email.id, "")),
  );
  assert.notEqual(said, null);
  assert.equal(await statusOf(email), "pending_approval");
});

test("the message after an approval names the time that is stored, also when it was moved meanwhile", async () => {
  const s = await asked();
  await m.settings.saveSettings({ sending: { ...DEFAULT_SETTINGS.sending, mode: "live" } });
  const later = new Date("2027-03-02T06:30:00Z");
  const said = await meanwhile(
    (run) => run(`update growth.emails set send_after = $2 where id = $1`, [s.answer.id, later]),
    () => m.panel.approveDraft(s.answer.id, m.panel.textKey(s.answer)),
  );
  const { timezone } = await m.settings.getSettings();
  assert.ok(said.includes(`It goes out from ${exactTime(later, timezone)}.`), said);
});

// ---------------------------------------------------------------------------------------------------------------------
// What stands against another message

test("a note is not written again while an email to the same person already waits", async () => {
  await named();
  const t = await target();
  // The note was written while there was only a profile. An address was found since, and an email waits.
  const h = await note("Hi Ana, I would be glad to connect.", t);
  await m.db.q(`update growth.contacts set email = $2 where id = $1`, [
    h.contact_id,
    `ana@${t.company.domain}`,
  ]);
  const email = await draft(t, { contact_id: h.contact_id!, to_addr: `ana@${t.company.domain}` });
  const problem = (await noteTodo(h.id)).againProblem;
  assert.equal(problem, "A message to them is waiting under Outreach already.");
  assert.equal(
    await refusal(
      m.prepare.askAgain({ kind: "note", id: h.id, seen: m.inbox.noteKey(h), again: "research" }),
    ),
    problem,
  );
  assert.equal(await statusOf(email), "pending_approval");
  assert.equal((await noteTodo(h.id)).handoff.status, "open");
});

test("somebody whose details were erased is said to be off the record", async () => {
  const t = await target();
  await m.db.q(`update growth.contacts set purged_at = now() where id = $1`, [t.contact.id]);
  const contact = (await m.crm.getContact(t.contact.id))!;
  assert.equal(
    await m.targets.againProblem(
      { contact, company: t.company },
      await m.settings.getSettings(),
      {},
    ),
    "The person is no longer on record, so no new message is written.",
  );
});

test("a message that was prepared once does not count as being prepared for ever", async () => {
  const t = await target();
  const job = (await m.runs.enqueueMessage(t.contact.id, {
    agent: "outreach",
    kind: "draft",
    payload: { contactId: t.contact.id },
  }))!;
  assert.equal(await m.runs.isBeingPrepared(t.contact.id), true);
  for (const status of ["done", "failed", "cancelled"]) {
    await m.db.q(`update growth.jobs set status = $2 where id = $1`, [job.id, status]);
    assert.equal(await m.runs.isBeingPrepared(t.contact.id), false, status);
  }
});

test("the company's page does not show research on another company as under way", async () => {
  const [here, there] = [await target(), await target()];
  await m.runs.enqueueJob({
    agent: "outreach",
    kind: "brief",
    payload: { companyId: there.company.id },
  });
  assert.equal((await m.pipeline.requestState(here.company.id)).research, null);
  assert.notEqual((await m.pipeline.requestState(there.company.id)).research, null);
});

test("a card says why no other message can be written where its checks give only some other reason", async () => {
  const t = await target({ is_demo: true });
  // Without research it is stopped. The checks say that, and not that nothing is written to demo data.
  const shown = await card(await draft(t, { research_brief_id: null }));
  assert.notDeepEqual(shown.stops, []);
  assert.match(shown.againProblem ?? "", /demo data/);
  assert.ok(!shown.stops.some((stop) => /demo data/.test(stop)), shown.stops.join(" | "));
  assert.equal(shown.againSaid, false);
});

/** Long enough for a first email that a person saves. */
const LONGER =
  "Hello,\n\nYour careers page lists open roles in the support team. We build tools for teams that answer many questions a day. Could you pass this to the person who owns them?";

test("a remark that ends in a full stop is followed by one full stop after an approval", async () => {
  const email = await draft(await target(), {
    body_text: LONGER,
    guard: { ok: true, blocks: [], warnings: ["Sample remark of the second reading."] },
  });
  const said = await m.panel.approveEdited(email.id, m.panel.textKey(email), {
    subject: email.subject!,
    body: email.body_text.replace("Hello,", "Good morning,"),
  });
  const unchanged = await draft(await target(), {
    body_text: LONGER,
    guard: { ok: true, blocks: [], warnings: ["Sample remark of the second reading."] },
  });
  const same = await m.panel.approveEdited(unchanged.id, m.panel.textKey(unchanged), {
    subject: unchanged.subject!,
    body: unchanged.body_text,
  });
  assert.doesNotMatch(said, /\.\./);
  assert.match(same, /Check this: Sample remark of the second reading\. Until/);
});

test("what the checks find is stored with the approval of a draft that was stored without a verdict", async () => {
  const email = await draft(await target(), {
    body_text:
      "Hello,\n\nPlease see the attached note about the open roles in your support team. We build tools for teams that answer many questions a day. Could you pass this on?",
  });
  await m.db.q(`update growth.emails set guard = null where id = $1`, [email.id]);
  await m.panel.approveDraft(email.id, m.panel.textKey(email));
  const { guard } = (await m.emails.getEmail(email.id))!;
  assert.match(guard?.warnings.join() ?? "", /Mentions an attachment/);
});

test("a first email that the rules stopped is not treated as an answer in its to-do", async () => {
  const t = await target();
  await draft(t, { status: "blocked", guard: { ok: false, blocks: ["Sample"], warnings: [] } });
  await m.settings.saveSettings({ killSwitch: true });
  await m.emails.createHandoff({ ...about(t), kind: "review", title: "Look at this", brief: "x" });
  const [shown] = await todos();
  assert.equal(shown.answer?.status, "blocked");
  assert.deepEqual([shown.answerKey, shown.answerProblem], [null, null]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Why nothing was written, in an owner's words

test("a run stopped by the kill switch says where to switch it off", () => {
  assert.equal(
    plainReason(KILL_SWITCH_STOP, "ask again", true),
    "The kill switch was turned on while the agent was at work. Switch it off in Settings, then ask again.",
  );
});

test("a run that ran out of time is not called a fault of the system", () => {
  assert.equal(
    plainReason("Ran out of time after 700 seconds", "ask again", true),
    "The agent ran out of time before it had a result. Ask again.",
  );
});

test("a run that ended without a result says so and how to ask again", () => {
  assert.equal(
    plainReason("The outreach agent ended without a draft", "ask again", true),
    "The outreach agent ended without a draft. Ask again.",
  );
});

test("where nobody can ask again, a failure of the model service says only what follows", () => {
  assert.equal(
    plainReason("The model API answered an error: Connection failed.", {
      ending: "Read it yourself.",
    }),
    "The model service could not be reached. Read it yourself.",
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// LinkedIn notes

/** A note to a made-up person with a LinkedIn profile, with research unless `researched` is false. */
async function note(words: string, t?: Target) {
  t ??= await target();
  const { contact } = await m.crm.upsertContact({
    company_id: t.company.id,
    full_name: "Ana Example",
    linkedin_url: `https://www.linkedin.com/in/example-ana-${++n}`,
  });
  const ids = { contact_id: contact.id, company_id: t.company.id };
  return m.emails.createHandoff({
    ...ids,
    kind: "linkedin_touch",
    title: "Connect",
    brief: "x",
    draft: words,
    research_brief_id: (
      await briefFor(ids, {
        findings: [
          {
            fact: "A team of 40 engineers",
            date: null,
            quote: "our 40 engineers",
            url: "https://news.example/team",
            checked: true,
          },
        ],
        sources: [{ title: "Team", url: "https://news.example/team" }],
      })
    ).id,
  });
}
const noteTodo = async (id: number) => (await todos()).find((t) => t.handoff.id === id)!;
const named = () =>
  m.settings.saveSettings({
    outreach: { ...DEFAULT_SETTINGS.outreach, namedContacts: true },
  });

test("a note carries only the warnings about sentences to compare", async () => {
  await named();
  // Three questions are a remark about a message. Beside a note only sentences about them to compare are shown.
  const h = await note("Hi Ana, shall we talk? Would this week suit you? Or the next?");
  assert.deepEqual((await noteTodo(h.id)).noteWarnings, []);
});

test("a note that may not be sent carries no words to change and nothing to compare", async () => {
  await named();
  const t = await target();
  // A word to change, and a sentence about them to compare with the research.
  const h = await note(
    "Hi Ana, work for 40 engineers is much. We are SOC 2 certified. Glad to connect.",
    t,
  );
  const open = await noteTodo(h.id);
  assert.notDeepEqual(open.noteFixes, []);
  assert.notDeepEqual(open.noteWarnings, []);
  await m.db.q(`update growth.companies set outreach_stopped_at = now() where id = $1`, [
    t.company.id,
  ]);
  const stopped = await noteTodo(h.id);
  assert.notEqual(stopped.noteProblem, null);
  assert.deepEqual(stopped.noteFixes, []);
  assert.deepEqual(stopped.noteWarnings, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// The to-do about their message, once an answer was turned down

const turnDown = (e: Email) => m.emails.rejectEmail(e.id, "Too long", ["pending_approval"]);
const queued = (theirs: Email) =>
  m.runs.enqueueAnswer(theirs.id, {
    agent: "inbox",
    kind: "answer",
    payload: { email_id: theirs.id },
  });

test("another answer is in question only when the one that is there was turned down", async () => {
  const s = await asked();
  await m.db.q(
    `update growth.emails set status = 'approved', approved_by = 'person' where id = $1`,
    [s.answer.id],
  );
  const shown = await todoOn(s.theirs);
  assert.equal(shown.mayAskAnother, false);
  assert.equal(shown.answerProblem, null);
});

test("an answer that waits is not shown with another one to come", async () => {
  const s = await asked();
  await queued(s.theirs);
  assert.equal((await todoOn(s.theirs)).nextAnswer, null);
});

test("an answer that has been approved or has left has nothing said against another one", async () => {
  const s = await asked();
  // Something that would be said against another answer, if one could be asked for at all.
  await m.settings.saveSettings({ killSwitch: true });
  for (const status of ["approved", "sent"]) {
    await m.db.q(`update growth.emails set status = $2, approved_by = 'person' where id = $1`, [
      s.answer.id,
      status,
    ]);
    const shown = await todoOn(s.theirs);
    assert.deepEqual([shown.answerKey, shown.answerProblem], [null, null], status);
  }
});

test("a message read as one that gets no answer is not offered another one", async () => {
  const s = await asked();
  await turnDown(s.answer);
  assert.equal((await todoOn(s.theirs)).mayAskAnother, true);
  await m.db.q(`update growth.emails set classification = 'other' where id = $1`, [s.theirs.id]);
  assert.equal((await todoOn(s.theirs)).mayAskAnother, false);
});

test("a blocked answer has a key to ask again with", async () => {
  const s = await asked();
  await m.db.q(`update growth.emails set status = 'blocked' where id = $1`, [s.answer.id]);
  const shown = await todoOn(s.theirs);
  assert.equal(shown.answerKey, m.panel.textKey((await m.emails.getEmail(s.answer.id))!));
});

test("asking for another answer names the answer that is there, and not the one turned down before", async () => {
  const s = await asked();
  await turnDown(s.answer);
  await draft(s, { kind: "reply", step: null, in_reply_to: s.theirs.message_id });
  assert.equal(
    await refusal(m.prepare.askForAnother(s.theirs.id)),
    "There is another answer to this message already. It is under Outreach.",
  );
});

test("a kill switch turned on while an answer is turned down queues nothing", async () => {
  const s = await asked();
  // The events are locked, so the request stands still between turning the draft down and asking for the next one.
  const holder = await m.pool.connect();
  let asking: Promise<string | null>;
  try {
    await holder.query("begin");
    await holder.query("lock table growth.events in exclusive mode");
    asking = refusal(askAgain(s.answer));
    for (let i = 0; i < 250 && (await statusOf(s.answer)) !== "rejected"; i += 1)
      await new Promise((done) => setTimeout(done, 20));
    assert.equal(await statusOf(s.answer), "rejected");
    await m.settings.saveSettings({ killSwitch: true });
  } finally {
    await holder.query("rollback");
    holder.release();
  }
  assert.match((await asking) ?? "", /no new one could be asked for: The kill switch is on\./);
  assert.deepEqual(await jobs(), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// The to-do that says why no other answer was written

const WHY = "You asked for another answer. None was written. ";
const tell = (s: Scene) =>
  m.noAnswer.tellNoAnswer({
    email: s.theirs,
    contact: s.contact,
    company: s.company,
    reason: "Sample reason.",
  });
const briefs = () =>
  m.db.q<{ kind: string; title: string; brief: string; status: string }>(
    `select kind, title, brief, status from growth.handoffs order by id`,
  );

test("the reason goes into the to-do that shows the suggested answer, also when an older one is open", async () => {
  const s = await asked();
  await m.db.q(`update growth.handoffs set kind = 'review'`);
  await m.emails.createHandoff({
    ...about(s),
    kind: "meeting",
    email_id: s.theirs.id,
    title: "Arrange the call",
    brief: "They proposed Tuesday.",
  });
  await tell(s);
  assert.deepEqual(
    (await briefs()).map((h) => h.brief),
    ["They ask where we are.", `They proposed Tuesday.\n\n${WHY}Sample reason.`],
  );
});

test("what somebody writes into a to-do while the reason is added stays in it", async () => {
  const s = await asked();
  await meanwhile(
    (run) => run(`update growth.handoffs set brief = brief || ' And when.'`),
    () => tell(s),
  );
  assert.equal(
    (await briefs())[0].brief,
    `They ask where we are. And when.\n\n${WHY}Sample reason.`,
  );
});

test("a to-do that changed while the reason is taken out is not written back as it was", async () => {
  const s = await asked();
  await tell(s);
  // Such as an erasure, which leaves nothing of their details.
  await meanwhile(
    (run) => run(`update growth.handoffs set brief = 'Their details were erased.'`),
    () => m.noAnswer.clearNoAnswer(s.theirs.id),
  );
  assert.equal((await briefs())[0].brief, "Their details were erased.");
});

test("a to-do that is closed while the reason is taken out keeps it", async () => {
  const s = await asked();
  await tell(s);
  await meanwhile(
    (run) => run(`update growth.handoffs set status = 'dismissed'`),
    () => m.noAnswer.clearNoAnswer(s.theirs.id),
  );
  assert.match((await briefs())[0].brief, /None was written/);
});

test("a to-do with words of its own keeps its kind and title when the reason is taken out", async () => {
  const s = await asked();
  await m.db.q(`update growth.handoffs set kind = 'meeting', title = 'Arrange the call'`);
  await tell(s);
  await m.noAnswer.clearNoAnswer(s.theirs.id);
  assert.deepEqual(await briefs(), [
    { kind: "meeting", title: "Arrange the call", brief: "They ask where we are.", status: "open" },
  ]);
});

test("the title of a to-do about a long name stays within its length", async () => {
  const s = await asked({ name: `Sample ${"very ".repeat(45)}long company` });
  await m.db.q(`delete from growth.handoffs`);
  await tell(s);
  await m.noAnswer.clearNoAnswer(s.theirs.id);
  const [h] = await briefs();
  assert.equal(h.kind, "reply_needed");
  assert.equal(h.title.length, 200);
});

test("the address is named only for a company's own second mailbox without a name", async () => {
  // Another company's mailbox and a colleague with a name leave nothing to tell apart.
  await target();
  const s = await asked();
  await m.crm.upsertContact({
    company_id: s.company.id,
    full_name: "Ben Example",
    email: `ben@${s.company.domain}`,
  });
  await m.db.q(`delete from growth.handoffs`);
  await tell(s);
  assert.equal(
    (await briefs())[0].title,
    `No new answer was written to the general mailbox at ${s.company.name}`,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// A request that came to nothing, and somebody who has been erased

const quietTick = () =>
  m.tick.tick({ now: new Date("2026-12-22T01:00:00+04:00"), client: scripted([]).client });

test("nobody is told about a failed request for somebody whose details were erased", async () => {
  const [a, s] = [await target(), await asked()];
  await turnDown(s.answer);
  await m.db.q(`delete from growth.handoffs`);
  await m.runs.enqueueMessage(a.contact.id, {
    agent: "outreach",
    kind: "draft",
    payload: { contactId: a.contact.id },
    trigger: "manual",
  });
  await queued(s.theirs);
  await m.db.q(
    `update growth.jobs set status = 'failed', finished_at = now(), last_error = 'Ran out of time'`,
  );
  await m.db.q(`update growth.contacts set purged_at = now()`);
  await quietTick();
  assert.deepEqual(await briefs(), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// The inbox agent's runs

const run = (jobId: number, client: ModelClient) => m.api.runQueuedJob(jobId, 700_000, { client });

test("another answer that is there ends a request quietly, also after they have written again", async () => {
  const s = await asked();
  await turnDown(s.answer);
  const job = (await queued(s.theirs))!;
  await draft(s, { kind: "reply", step: null, in_reply_to: s.theirs.message_id });
  await m.emails.saveInbound({
    ...about(s),
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "And when?",
    from_addr: s.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${++n}@${s.company.domain}>`,
    in_reply_to: null,
    classification: null,
    received_at: new Date(),
  });
  const outcome = await run(job.id, scripted([]).client);
  assert.equal(outcome?.note, "This reply no longer needs an answer");
});

test("a reply that failed for good on its first and only try is not said to be tried again", async () => {
  const s = await asked();
  const unread = (await m.emails.saveInbound({
    ...about(s),
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "And when?",
    from_addr: s.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${++n}@${s.company.domain}>`,
    in_reply_to: null,
    classification: null,
    received_at: new Date(),
  }))!;
  const job = (await m.runs.enqueueJob({
    agent: "inbox",
    kind: "triage",
    payload: { email_id: unread.id },
  }))!;
  await m.db.q(`update growth.jobs set max_attempts = 1 where id = $1`, [job.id]);
  const broken: ModelClient = {
    send: async (): Promise<ModelMessage> => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:9");
    },
  };
  await run(job.id, broken);
  const { brief } = (await todoOn(unread)).handoff;
  // The error of the system stays in the records.
  assert.doesNotMatch(brief, /ECONNREFUSED|127\.0\.0\.1/);
  assert.doesNotMatch(brief, /may try once more/);
  assert.match(brief, /does not try again by itself/);
});

// ---------------------------------------------------------------------------------------------------------------------
// The first playbook

test("a playbook a person saves while the starting text is renewed stands", async () => {
  const old = "Sample starting text, old.";
  await m.learning.addFirstPlaybook("outreach", old);
  const renewed = await meanwhile(
    async (run) => {
      await run(`select pg_advisory_xact_lock(hashtext($1))`, ["linwerk.growth.playbook.outreach"]);
      await run(
        `update growth.playbooks set body = 'The text of a person.' where agent = 'outreach'`,
      );
    },
    () => m.learning.renewFirstPlaybook("outreach", "Sample starting text, new.", [old]),
  );
  assert.equal(renewed, null);
  assert.deepEqual(
    (await m.db.q<{ body: string }>(`select body from growth.playbooks`)).map((p) => p.body),
    ["The text of a person."],
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// The cards, the row and the company's page as a browser gets them. The props are what the server gives, with the one
// thing changed that the test is about.

/** The words of a part of the panel, without its elements. */
function words(part: "DraftCard" | "EmailRow" | "PreparePanel" | "TodoCard", props: object) {
  const drawn = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/growth/card-probe.tsx", part, JSON.stringify(props)],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" }, timeout: 60_000 },
  );
  assert.equal(drawn.status, 0, drawn.stderr);
  return drawn.stdout
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replace(/<\/(?:p|li|h\d|button|summary|div)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&");
}

const times = (text: string, part: string) => text.split(part).length - 1;
const LONG_AGO = new Date(Date.now() - 30 * 86_400_000);
const RENEW = "Have the company researched again if something may have changed.";

test("an answer that is decided offers no other one in its to-do", async () => {
  const s = await asked();
  await m.db.q(
    `update growth.emails set status = 'approved', approved_by = 'person' where id = $1`,
    [s.answer.id],
  );
  const text = words("TodoCard", { todo: await todoOn(s.theirs) });
  assert.ok(!text.includes("Ask for another answer?"), text);
});

test("old research in a to-do names no way to newer research where there is none", async () => {
  const s = await asked();
  await briefFor(about(s));
  const todo = await todoOn(s.theirs);
  const brief = { ...todo.brief!, created_at: LONG_AGO };
  const open = words("TodoCard", { todo: { ...todo, brief } });
  assert.ok(open.includes(`This research is 30 days old. ${RENEW}`), open);
  const closed = words("TodoCard", {
    todo: { ...todo, brief, researchProblem: "Sample reason against research." },
  });
  assert.ok(closed.includes("This research is 30 days old."), closed);
  assert.ok(!closed.includes(RENEW), closed);
});

test("old research under a note names Ask again only where the note can be asked for again", async () => {
  await named();
  const h = await note("Hi Ana, I would be glad to connect.");
  const todo = await noteTodo(h.id);
  const brief = { ...todo.brief!, created_at: LONG_AGO };
  const more = "This research is 30 days old. Ask again if something may have changed.";
  assert.ok(words("TodoCard", { todo: { ...todo, brief } }).includes(more));
  const text = words("TodoCard", {
    todo: { ...todo, brief, againProblem: "Sample reason against another note." },
  });
  assert.ok(text.includes("This research is 30 days old."), text);
  assert.ok(!text.includes(more), text);
});

/** What the card of a draft is given. */
async function cardProps(e: Email) {
  const settings = await m.settings.getSettings();
  return { draft: await card(e), settings };
}

test("old research beside an answer names no way to newer research where there is none", async () => {
  const s = await asked();
  await briefFor(about(s));
  const { draft: shown, settings } = await cardProps(s.answer);
  const brief = { ...shown.brief!, created_at: LONG_AGO };
  const said = (researchProblem: string | null) =>
    words("DraftCard", { draft: { ...shown, brief, researchProblem }, settings });
  assert.ok(said(null).includes(`This research is 30 days old. ${RENEW}`));
  const closed = said("Sample reason against research.");
  assert.ok(closed.includes("This research is 30 days old."), closed);
  assert.ok(!closed.includes(RENEW), closed);
});

test("a draft that nothing stops names no old reason and no facts to approve", async () => {
  const props = await cardProps(await draft(await target()));
  const text = words("DraftCard", props);
  assert.ok(!text.includes("What stopped it before"), text);
  assert.ok(!text.includes("If this is true of Linwerk"), text);
});

test("a remark that was stored twice stands on the card once", async () => {
  const stopped = "Reviewer: Sample point of the second reading";
  const remark = "Sample point to look at";
  const found = "Sample point found since";
  const { draft: shown, settings } = await cardProps(
    await draft(await target(), {
      status: "blocked",
      guard: { ok: false, blocks: [stopped, stopped], warnings: [remark, remark] },
    }),
  );
  const text = words("DraftCard", { draft: { ...shown, news: [found, found] }, settings });
  for (const once of [stopped, remark, found]) assert.equal(times(text, once), 1, text);
});

test("an email under Scheduled has a part to check only where there is something, and each once", async () => {
  const t = await target();
  const email = await draft(t, { status: "approved" });
  const settings = await m.settings.getSettings();
  const row = (warnings: string[]) =>
    words("EmailRow", {
      item: { ...t, email: { ...email, guard: { ok: true, blocks: [], warnings } } },
      settings,
      held: null,
    });
  const none = row([]);
  assert.ok(!none.includes("Check this") && !none.includes("Passed every check"), none);
  const twice = row(["Sample point to look at", "Sample point to look at"]);
  assert.equal(times(twice, "Sample point to look at"), 1, twice);
});

test("the company's page still opens when a message is asked for somebody it does not list", async () => {
  const t = await target();
  const text = words("PreparePanel", {
    company: t.company,
    contacts: [],
    targets: [],
    requests: {
      messages: [
        { jobId: 1, contactId: t.contact.id, name: "General mailbox", running: true, tried: false },
      ],
      research: null,
    },
    settings: DEFAULT_SETTINGS,
    open: true,
  });
  assert.ok(text.includes("A message to the general mailbox is being prepared."), text);
});
