import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { TELL } from "@/lib/admin/failure";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email, Job, ReplyClass } from "@/lib/growth/types";
import type { ModelClient, ModelMessage } from "@/lib/server/growth/llm/model";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

// Asking for something once more: when another answer can be asked for, what two requests at once come to, what is
// said when nothing came of one, and the message after a click. The model is a script; no service is ever called.

const load = async () => ({
  api: await import("@/lib/server/growth/orchestrator/api"),
  crm: await import("@/lib/server/growth/store/crm"),
  db: await import("@/lib/server/growth/db"),
  emails: await import("@/lib/server/growth/store/emails"),
  inbox: await import("@/lib/server/growth/admin/inbox"),
  panel: await import("@/lib/server/growth/admin/emails"),
  perform: await import("@/lib/server/growth/admin/perform"),
  pool: (await import("@/lib/server/db")).getPool(),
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
  await m.pool.end();
});

const clean = () =>
  m.db
    .q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.events, growth.settings, growth.jobs, growth.runs, growth.kv restart identity cascade`);
beforeEach(clean);

let n = 0;
interface Scene {
  company: Company;
  contact: Contact;
  /** What they wrote. */
  theirs: Email;
  /** The answer to it that waits for approval. */
  answer: Email;
}

/** Something they wrote, read as `classification` or by nobody yet. */
async function wrote(
  { contact, company }: Pick<Scene, "contact" | "company">,
  classification: ReplyClass | null,
): Promise<Email> {
  return (await m.emails.saveInbound({
    contact_id: contact.id,
    company_id: company.id,
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: `Where are you based? (${++n})`,
    from_addr: contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${n}@${company.domain}>`,
    in_reply_to: null,
    classification,
    received_at: new Date(),
  }))!;
}

/** A made-up company whose general mailbox has asked us something: an answer waits, and the to-do is open. */
async function asked(): Promise<Scene> {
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
  await m.db.q(`update growth.contacts set status = 'replied' where id = $1`, [contact.id]);
  const about = { contact_id: contact.id, company_id: company.id };
  const theirs = await wrote({ contact, company }, "question");
  const answer = await storeEmail({
    ...about,
    kind: "reply",
    step: null,
    subject: "Re: Open roles",
    body_text: "Hello,\n\nWe are in Tbilisi, Georgia, at UTC+4.",
    to_addr: contact.email!,
    in_reply_to: theirs.message_id,
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await m.emails.createHandoff({
    ...about,
    kind: "reply_needed",
    email_id: theirs.id,
    title: "Answer them",
    brief: "They ask where we are.",
  });
  return { company, contact, theirs, answer };
}

const again = (e: Email, wish = "") =>
  m.prepare.askAgain({
    kind: "email",
    id: e.id,
    seen: m.panel.textKey(e),
    again: "research",
    wish,
  });
const todos = async () =>
  (await m.inbox.listTodos(parseView({}, { filters: { view: null, kind: null } }))).items;
const todoOn = async (e: Email) => (await todos()).find((t) => t.handoff.email_id === e.id)!;
const card = async (e: Email) =>
  (
    await m.panel.describeDrafts(
      [await m.panel.mustBe(e.id, ["pending_approval", "blocked"])],
      await m.settings.getSettings(),
    )
  )[0];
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
const openJobs = () =>
  m.db.q<Job>(`select * from growth.jobs where status in ('queued', 'running') order by id`);
const run = (jobId: number, client: ModelClient) => m.api.runQueuedJob(jobId, 700_000, { client });
const answers = (body = "Hello,\n\nWe are in Tbilisi.") =>
  reply([call("draft_reply", { subject: "Re: Open roles", body, left_for_person: null })]);
/** A tick at a time without a slot, whose model must not be asked. */
const quietTick = () =>
  m.tick.tick({ now: new Date("2026-12-22T01:00:00+04:00"), client: scripted([]).client });
const down = (): ModelClient => ({
  send: async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:9");
  },
});

const UNREAD =
  "They had written again by then, and nobody had read that message yet. Look at it in the Inbox first.";
const NO = "They have written again since and do not want to go on.";

// ---------------------------------------------------------------------------------------------------------------------
// A later message of theirs overtakes the request

for (const [name, classification, says] of [
  ["that nobody has read", null, UNREAD],
  ["that says no", "not_interested", NO],
] as const) {
  test(`a request that a later message ${name} overtakes before it runs says so`, async () => {
    const s = await asked();
    const { jobId } = await again(s.answer);
    assert.equal((await run(jobId, down()))?.result, "retry");
    await wrote(s, classification);
    const { client, requests } = scripted([]);
    const outcome = await run(jobId, client);
    assert.deepEqual([outcome?.result, outcome?.note], ["skipped", says]);
    assert.equal(requests.length, 0);
    await quietTick();
    assert.equal(
      (await todoOn(s.theirs)).handoff.brief,
      `They ask where we are.\n\nYou asked for another answer. None was written. ${says}`,
    );
  });

  test(`a request that a later message ${name} overtakes while it runs says the same`, async () => {
    const s = await asked();
    const { jobId } = await again(s.answer);
    const during = async () => {
      await wrote(s, classification);
      return reply("They wrote again.");
    };
    await run(jobId, scripted([during]).client);
    assert.equal(
      (await todoOn(s.theirs)).handoff.brief,
      `They ask where we are.\n\nYou asked for another answer. None was written. ${says}`,
    );
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Two requests at once

test("Ask again on the draft and in the to-do at the same moment are one answer, and one is told", async () => {
  const s = await asked();
  // The events are locked, so the first request stands still between turning the draft down and asking.
  const holder = await m.pool.connect();
  let first: Promise<string | null>;
  let second: string | null;
  try {
    await holder.query("begin");
    await holder.query("lock table growth.events in exclusive mode");
    first = refusal(again(s.answer, "Longer"));
    for (let i = 0; i < 250 && (await statusOf(s.answer)) !== "rejected"; i += 1)
      await new Promise((done) => setTimeout(done, 20));
    assert.equal(await statusOf(s.answer), "rejected");
    second = await refusal(m.prepare.askForAnother(s.theirs.id, "Shorter"));
  } finally {
    await holder.query("rollback");
    holder.release();
  }
  assert.equal(second, null);
  assert.equal(
    await first,
    "The draft was rejected, but no new one could be asked for: Another answer to this message is on its way already. Their message is in the Inbox.",
  );
  assert.deepEqual(
    (await openJobs()).map((j) => j.payload),
    [{ email_id: s.theirs.id, note: "Shorter" }],
  );
});

test("Ask again on a new answer counts while the run that wrote it is still ending", async () => {
  const s = await asked();
  const { jobId } = await again(s.answer);
  let next = 0;
  const ending = async (): Promise<ModelMessage> => {
    const [fresh] = await m.db.q<Email>(
      `select * from growth.emails where kind = 'reply' and status = 'pending_approval'`,
    );
    assert.equal((await card(fresh)).answerProblem, null);
    next = (await again(fresh, "Shorter")).jobId;
    return reply("Done.");
  };
  await run(jobId, scripted([answers(), ending]).client);
  const open = await openJobs();
  assert.deepEqual(
    open.map((j) => [j.id, j.payload]),
    [[next, { email_id: s.theirs.id, note: "Shorter" }]],
  );
  assert.equal((await run(next, scripted([answers(), reply("Done.")]).client))?.result, "done");
  await quietTick();
  assert.equal((await todoOn(s.theirs)).answer?.status, "pending_approval");
});

test("a request whose answer was stored before its run failed brings no second one", async () => {
  const s = await asked();
  const { jobId } = await again(s.answer);
  const fails = async (): Promise<ModelMessage> => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:9");
  };
  assert.equal((await run(jobId, scripted([answers(), fails]).client))?.result, "retry");
  const [fresh] = await m.db.q<Email>(
    `select * from growth.emails where kind = 'reply' and status = 'pending_approval'`,
  );
  assert.equal((await card(fresh)).answerProblem, null);
  const next = await again(fresh, "Shorter");
  // The old job has its second try, without the wish. It leaves the answer to the new request.
  const { client, requests } = scripted([]);
  assert.equal((await run(jobId, client))?.result, "skipped");
  assert.equal(requests.length, 0);
  assert.equal(
    (await run(next.jobId, scripted([answers(), reply("Done.")]).client))?.result,
    "done",
  );
});

test("a run that has written nothing yet is still to bring its answer", async () => {
  const s = await asked();
  const { jobId } = await again(s.answer);
  let said: string | null = "";
  const during = async () => {
    said = await refusal(m.prepare.askForAnother(s.theirs.id));
    return answers();
  };
  await run(jobId, scripted([during, reply("Done.")]).client);
  assert.equal(said, "Another answer to this message is on its way already.");
});

// ---------------------------------------------------------------------------------------------------------------------
// Why another answer cannot be asked for

test("where no other answer can be asked for, the card, the to-do and both actions say the same", async () => {
  const agents = (enabled: boolean) => ({
    agents: { inbox: { ...DEFAULT_SETTINGS.agents.inbox, enabled } },
  });
  const cases: [string, (s: Scene) => Promise<unknown>, string | null][] = [
    ["free", async () => {}, null],
    [
      "demo data",
      (s) => m.db.q(`update growth.companies set is_demo = true where id = $1`, [s.company.id]),
      "No other answer can be written: Demo data is loaded; the agents work again once it is removed.",
    ],
    [
      "opted out",
      (s) =>
        m.db.q(`update growth.contacts set status = 'unsubscribed' where id = $1`, [s.contact.id]),
      "No other answer can be written: They asked not to be contacted.",
    ],
    [
      "a later no",
      (s) => wrote(s, "not_interested"),
      "No other answer can be written: They have said no since they wrote the message this answers.",
    ],
    [
      "a later message nobody has read",
      (s) => wrote(s, null),
      "No other answer can be written: They have written again since the message this answers, and nobody has read that yet. Read it in the Inbox first.",
    ],
    ["a later message that was read", (s) => wrote(s, "question"), null],
    [
      "on its way",
      (s) => m.api.requestAnswer({ email_id: s.theirs.id }),
      "Another answer to this message is on its way already.",
    ],
    [
      "a class without an answer",
      (s) =>
        m.db.q(`update growth.emails set classification = 'other' where id = $1`, [s.theirs.id]),
      "No answer is written to a message that was read like this one.",
    ],
    [
      "agent off",
      () => m.settings.saveSettings(agents(false)),
      "No other answer can be written: The inbox agent is switched off in Settings.",
    ],
    [
      "kill switch",
      () => m.settings.saveSettings({ killSwitch: true }),
      "No other answer can be written: The kill switch is on.",
    ],
    [
      "no model",
      async () => {
        delete process.env.ANTHROPIC_API_KEY;
      },
      "No other answer can be written: ANTHROPIC_API_KEY is not set.",
    ],
  ];
  for (const [name, happens, says] of cases) {
    await clean();
    process.env.ANTHROPIC_API_KEY = "test-key";
    // While the answer waits: its card, its to-do and Ask again on it.
    const s = await asked();
    await happens(s);
    const before = (await openJobs()).length;
    const shown = await card(s.answer);
    assert.equal(shown.answerProblem, says, `${name}: the card`);
    assert.equal(shown.againProblem, null);
    // Where the checks on the card say it, the card is told so.
    assert.equal(shown.againSaid, shown.stops.length > 0, `${name}: said`);
    const waiting = await todoOn(s.theirs);
    assert.notEqual(waiting.answerKey, null);
    assert.equal(waiting.answerProblem, says, `${name}: the to-do`);
    if (says !== null) {
      assert.equal(await refusal(again(s.answer)), says, `${name}: Ask again`);
      assert.equal(await statusOf(s.answer), "pending_approval", name);
    }
    // Once it is turned down: its to-do and Ask again there.
    await m.emails.rejectEmail(s.answer.id, "Too long", ["pending_approval"]);
    assert.equal((await todoOn(s.theirs)).answerProblem, says, `${name}: turned down`);
    assert.equal(await refusal(m.prepare.askForAnother(s.theirs.id)), says, `${name}: another`);
    assert.equal((await openJobs()).length, before + (says === null ? 1 : 0), name);
  }
  process.env.ANTHROPIC_API_KEY = "test-key";
});

test("another answer that is there already keeps a second one from being asked for", async () => {
  const s = await asked();
  const same = s.answer;
  const other = await storeEmail({
    contact_id: same.contact_id!,
    company_id: same.company_id!,
    kind: "reply",
    step: null,
    subject: same.subject,
    body_text: "Hello,\n\nWe are in Tbilisi.",
    to_addr: same.to_addr!,
    in_reply_to: same.in_reply_to,
    guard: same.guard!,
  });
  const says = "There is another answer to this message already. It is under Outreach.";
  assert.equal((await card(s.answer)).answerProblem, says);
  assert.equal(await refusal(again(s.answer)), says);
  await m.emails.rejectEmail(other.id, "One is enough", ["pending_approval"]);
  assert.equal(await refusal(again(s.answer)), null);
});

test("an answer to a message that is not on record is not asked for again", async () => {
  const s = await asked();
  await m.db.q(`update growth.emails set in_reply_to = '<gone@sample.example>' where id = $1`, [
    s.answer.id,
  ]);
  const says = "The message this answers is not on record, so no other answer is written.";
  assert.equal((await card(s.answer)).answerProblem, says);
  assert.equal(await refusal(again((await m.emails.getEmail(s.answer.id))!)), says);
});

// ---------------------------------------------------------------------------------------------------------------------
// The message after a request

test("the message after a request says that it was asked for and where the result appears", async () => {
  const s = await asked();
  // Every place for a run is taken, so the job waits for the next tick and nobody is at work on it.
  for (let i = 0; i < 4; i += 1)
    await m.runs.enqueueJob({ agent: "inbox", kind: "triage", payload: { email_id: 9000 + i } });
  await m.db.q(`update growth.jobs set status = 'running', locked_at = now()`);

  const first = await again(s.answer);
  assert.equal(
    first.message,
    "Rejected. A new one was asked for. The new one appears under Outreach when it is ready.",
  );
  assert.equal(await run(first.jobId, scripted([]).client), null, "no place is free");
  assert.deepEqual((await todoOn(s.theirs)).nextAnswer, { running: false });
  await m.db.q(`delete from growth.jobs where kind = 'answer'`);
  assert.equal(
    (await m.prepare.askForAnother(s.theirs.id)).message,
    "Another answer was asked for. It appears here when it is ready.",
  );
  assert.equal(
    (await m.prepare.researchCompany(s.company.id)).message,
    `Research on ${s.company.name} was asked for. What the agent finds appears here when it is ready.`,
  );
});

test("a LinkedIn note asked for again appears in the Inbox, and the message says so", async () => {
  await m.settings.saveSettings({
    outreach: { ...DEFAULT_SETTINGS.outreach, namedContacts: true },
  });
  const { company } = await asked();
  const { contact } = await m.crm.upsertContact({
    company_id: company.id,
    full_name: "Ana Example",
    linkedin_url: "https://www.linkedin.com/in/example-ana",
  });
  const about = { contact_id: contact.id, company_id: company.id };
  const note = await m.emails.createHandoff({
    ...about,
    kind: "linkedin_touch",
    title: "Connect",
    brief: "x",
    draft: "Hi Ana, I would be glad to connect.",
    research_brief_id: (await briefFor(about)).id,
  });
  const { message } = await m.prepare.askAgain({
    kind: "note",
    id: note.id,
    seen: m.inbox.noteKey(note),
    again: "research",
  });
  assert.equal(
    message,
    "Rejected. A new one was asked for. The new one appears in the Inbox when it is ready.",
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// To-dos about what did not work

test("a reply that could not be read is told in plain words, with what follows", async () => {
  const s = await asked();
  const unread = await wrote(s, null);
  const job = (await m.runs.enqueueJob({
    agent: "inbox",
    kind: "triage",
    payload: { email_id: unread.id },
  }))!;
  const raw = "The model API answered an error: Connection to 127.0.0.1:9 failed.";
  const broken: ModelClient = {
    send: async () => {
      throw new Error(raw);
    },
  };
  const brief = async () => (await todoOn(unread)).handoff.brief;
  assert.equal((await run(job.id, broken))?.result, "retry");
  const start =
    "The inbox agent did not finish reading this reply. The model service could not be reached. ";
  const end = " Their follow-ups are stopped; nothing has been sent.";
  assert.equal(
    await brief(),
    `${start}The agent may try once more by itself, and this to-do goes away if that works. While it is here, read the reply yourself and decide what follows.${end}`,
  );
  assert.equal((await run(job.id, broken))?.result, "failed");
  assert.equal(
    await brief(),
    `${start}The agent does not try again by itself, so read the reply yourself and decide what follows. If this happens with other replies too, ${TELL}${end}`,
  );
  const kept = await m.db.q<{ error: string }>(`select error from growth.runs`);
  assert.ok(
    kept.length === 2 && kept.every((r) => r.error.includes("127.0.0.1")),
    "the error stays with the runs",
  );
});

test("a reply that the model would not read, or did not decide on, is not said to be tried again", async () => {
  for (const [ends, why] of [
    [reply("", { stop: "refusal" }), "The model declined this request."],
    [reply("Hm."), "The inbox agent ended without a decision."],
  ] as const) {
    const s = await asked();
    const unread = await wrote(s, null);
    const job = (await m.runs.enqueueJob({
      agent: "inbox",
      kind: "triage",
      payload: { email_id: unread.id },
    }))!;
    await run(job.id, scripted([ends]).client);
    assert.equal(
      (await todoOn(unread)).handoff.brief,
      `The inbox agent did not finish reading this reply. ${why} The agent does not try again by itself, so read the reply yourself and decide what follows. Their follow-ups are stopped; nothing has been sent.`,
    );
  }
});

test("a to-do names the address of the mailbox where the company has more than one", async () => {
  const s = await asked();
  const second = await m.crm.upsertContact({
    company_id: s.company.id,
    email: `sales@${s.company.domain}`,
    email_kind: "role",
  });
  await m.db.q(`update growth.handoffs set status = 'done'`);
  const { jobId } = await again(s.answer);
  await run(jobId, scripted([reply("Nothing to say.")]).client);
  const who = `general mailbox (info@${s.company.domain}) at ${s.company.name}`;
  assert.equal((await todoOn(s.theirs)).handoff.title, `No new answer was written to the ${who}`);
  await m.prepare.askForAnother(s.theirs.id);
  assert.equal((await todoOn(s.theirs)).handoff.title, `The ${who} waits for an answer`);

  // With one mailbox left there is nothing to tell apart.
  await m.db.q(`update growth.contacts set purged_at = now() where id = $1`, [second.contact.id]);
  await m.db.q(`delete from growth.jobs`);
  await m.db.q(`update growth.handoffs set status = 'done'`);
  const other = await m.prepare.askForAnother(s.theirs.id);
  await run(other.jobId, scripted([reply("Nothing to say.")]).client);
  assert.equal(
    (await todoOn(s.theirs)).handoff.title,
    `No new answer was written to the general mailbox at ${s.company.name}`,
  );
});
