import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { parseView, type SearchParams } from "@/lib/admin/view";
import type { CompanyStage, ContactStatus, Handoff, ReplyClass } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

// The inbox of the admin panel: what closing a to-do does, the corrections of a wrongly read reply, and the people to
// come back to.

before(resetDatabase);

beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.events,
    growth.suppressions, growth.kv restart identity cascade`);
});

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const inbox = () => import("@/lib/server/growth/admin/inbox");
const db = () => import("@/lib/server/growth/db");

const DAY = 86_400_000;
let n = 0;

/** A company with one person who was written to and has replied. */
async function lead(
  o: {
    stage?: CompanyStage;
    status?: ContactStatus;
    classification?: ReplyClass | null;
    email?: string | null;
    linkedin?: string | null;
    comeBack?: Date;
  } = {},
) {
  const { upsertCompany, upsertContact, setCompanyStage } =
    await import("@/lib/server/growth/store/crm");
  const { createOutbound, saveInbound } = await import("@/lib/server/growth/store/emails");
  const { q } = await db();
  n += 1;
  const domain = `firm${n}.example`;
  const { company } = await upsertCompany({ name: `Firm ${n}`, domain, country: "US" });
  await setCompanyStage(company.id, o.stage ?? "engaged");
  const email = o.email === undefined ? `dana@${domain}` : o.email;
  const { contact } = await upsertContact({
    company_id: company.id,
    full_name: `Dana ${n}`,
    email,
    linkedin_url: o.linkedin,
  });
  await q(`update growth.contacts set status = $2, next_step_at = $3 where id = $1`, [
    contact.id,
    o.status ?? "replied",
    o.comeBack ?? null,
  ]);
  if (!email) return { company, contact, reply: null };
  const sent = await createOutbound({
    contact_id: contact.id,
    company_id: company.id,
    step: 0,
    subject: "Hello",
    body_text: 'First email\n\nNot relevant? Reply "unsubscribe" and I will not write again.',
    to_addr: email,
    status: "sent",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await q(`update growth.emails set sent_at = now() - interval '2 days' where id = $1`, [sent.id]);
  const reply = await saveInbound({
    contact_id: contact.id,
    company_id: company.id,
    kind: "inbound",
    subject: "Re: Hello",
    body_text: "Not this quarter.\nTry again in the spring.",
    from_addr: email,
    to_addr: "team@linwerk.example",
    message_id: `<reply-${n}@${domain}>`,
    in_reply_to: null,
    classification: o.classification === undefined ? "interested" : o.classification,
    received_at: new Date(Date.now() - DAY),
  });
  return { company, contact, reply: reply! };
}

async function todo(
  of: Awaited<ReturnType<typeof lead>>,
  kind: Handoff["kind"] = "reply_needed",
  o: { title?: string; draft?: string } = {},
) {
  const { createHandoff } = await import("@/lib/server/growth/store/emails");
  return createHandoff({
    kind,
    contact_id: of.contact.id,
    company_id: of.company.id,
    email_id: of.reply?.id,
    title: o.title ?? `${of.contact.full_name} is interested`,
    brief: "What they want.",
    draft: o.draft,
  });
}

async function get<T>(sql: string, id: number): Promise<T> {
  const { one } = await db();
  return (await one(sql, [id])) as T;
}
const stageOf = async (id: number) =>
  (await get<{ stage: string }>("select stage from growth.companies where id = $1", id)).stage;
const contactOf = (id: number) =>
  get<{ status: string; next_step_at: Date | null; last_contacted_at: Date | null }>(
    "select * from growth.contacts where id = $1",
    id,
  );
const handoffOf = (id: number) => get<Handoff>("select * from growth.handoffs where id = $1", id);
const openHandoffs = async () => {
  const { q } = await db();
  return q<Handoff>("select * from growth.handoffs where status = 'open' order by id");
};
const view = <F extends string>(params: SearchParams, filters: Record<F, null>) =>
  parseView(params, { filters, sorts: ["from", "received", "closed"] });

// ---------------------------------------------------------------------------------------------------------------------

test("each outcome closes a to-do, and Done shows how it ended with the note", async () => {
  const { finishHandoff, listDone, OUTCOME_KEYS, OUTCOMES } = await inbox();
  const made = [];
  for (const outcome of OUTCOME_KEYS) {
    const who = await lead();
    const h = await todo(who);
    await finishHandoff(h.id, outcome, outcome === "other" ? "Call in May" : "");
    const closed = await handoffOf(h.id);
    assert.equal(closed.status, "done", outcome);
    assert.ok(closed.closed_at);
    made.push({ id: h.id, outcome, company: who.company.id });
  }
  const done = await listDone(view({}, { view: null, kind: null }));
  assert.equal(done.total, 4);
  for (const m of made) {
    const row = done.rows.find((r) => r.id === m.id)!;
    assert.equal(row.outcome, OUTCOMES[m.outcome]);
    assert.equal(row.note, m.outcome === "other" ? "Call in May" : null);
    assert.equal(await stageOf(m.company), m.outcome === "meeting" ? "meeting" : "engaged");
  }
});

test("a booked meeting moves the company to Meeting and is counted; a won company stays won", async () => {
  const { finishHandoff } = await inbox();
  const { totals } = await import("@/lib/server/growth/store/metrics");

  const warm = await lead({ stage: "contacted", status: "replied" });
  const h = await todo(warm, "meeting");
  assert.match(await finishHandoff(h.id, "meeting"), /now at Meeting/);
  assert.equal(await stageOf(warm.company.id), "meeting");
  assert.equal((await contactOf(warm.contact.id)).status, "interested");

  const back = await lead({ stage: "lost" });
  await finishHandoff((await todo(back)).id, "meeting");
  assert.equal(await stageOf(back.company.id), "meeting", "a meeting puts a lost company back");

  const won = await lead({ stage: "won" });
  assert.match(await finishHandoff((await todo(won)).id, "meeting"), /stays at Won/);
  assert.equal(await stageOf(won.company.id), "won");

  const t = await totals(new Date(Date.now() - DAY), new Date(Date.now() + DAY));
  assert.equal(t.meetings, 2);
});

test("a to-do is closed once, and a LinkedIn note only as sent or dismissed", async () => {
  const { finishHandoff, dismissHandoff, markNoteSent } = await inbox();
  const who = await lead();
  const h = await todo(who);
  await dismissHandoff(h.id);
  assert.equal((await handoffOf(h.id)).status, "dismissed");
  await assert.rejects(finishHandoff(h.id, "meeting"), /dismissed already/);
  await assert.rejects(dismissHandoff(h.id), /dismissed already/);
  assert.equal(await stageOf(who.company.id), "engaged", "a refused close changes nothing");
  await assert.rejects(finishHandoff(999, "other"), /no longer exists/);
  await assert.rejects(markNoteSent(h.id), /not a LinkedIn note/);

  const note = await todo(await lead({ email: null, status: "new" }), "linkedin_touch");
  await assert.rejects(finishHandoff(note.id, "answered"), /Mark as sent/);
  assert.equal((await handoffOf(note.id)).status, "open");
});

test("mark as sent closes the LinkedIn to-do and records the touch", async () => {
  const { markNoteSent, listDone } = await inbox();
  const { linkedinTouchesAtCompany } = await import("@/lib/server/growth/store/emails");
  const who = await lead({
    email: null,
    status: "new",
    stage: "qualified",
    linkedin: "https://www.linkedin.com/in/dana",
  });
  const h = await todo(who, "linkedin_touch", { draft: "Hi Dana" });

  assert.equal(await markNoteSent(h.id), "Marked as sent");
  assert.equal((await handoffOf(h.id)).status, "done");
  assert.equal(await linkedinTouchesAtCompany(who.company.id), 1);
  assert.ok((await contactOf(who.contact.id)).last_contacted_at);
  assert.equal(await stageOf(who.company.id), "contacted");
  await assert.rejects(markNoteSent(h.id), /marked done already/);
  const done = await listDone(view({}, { view: null, kind: null }));
  assert.equal(done.rows[0].outcome, "Note sent");
});

test("a note is not recorded as sent to someone who asked not to be contacted", async () => {
  const { markNoteSent, listTodos } = await inbox();
  const { suppress } = await import("@/lib/server/growth/store/crm");
  const who = await lead({ email: null, status: "new" });
  const h = await todo(who, "linkedin_touch");
  await suppress("domain", `firm${n}.example`, "manual");
  await assert.rejects(markNoteSent(h.id), /must not be sent/);
  assert.equal((await handoffOf(h.id)).status, "open");
  const { items } = await listTodos(view({}, { view: null, kind: null }));
  assert.equal(items[0].stopped, true);
});

test("to-dos: replies before LinkedIn notes, the longest waiting first, with the reply and its answer", async () => {
  const { listTodos, inboxCounts } = await inbox();
  const { createOutbound } = await import("@/lib/server/growth/store/emails");
  const { q } = await db();
  const note = await todo(await lead({ email: null, status: "new" }), "linkedin_touch");
  const newer = await todo(await lead(), "meeting");
  const who = await lead();
  const older = await todo(who);
  await q(`update growth.handoffs set created_at = now() - interval '3 days' where id = $1`, [
    older.id,
  ]);
  await createOutbound({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: "reply",
    step: null,
    subject: "Re: Hello",
    body_text: "Spring it is.",
    to_addr: who.contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
    in_reply_to: who.reply!.message_id,
  });

  const { items, total } = await listTodos(view({}, { view: null, kind: null }));
  assert.equal(total, 3);
  assert.deepEqual(
    items.map((t) => t.handoff.id),
    [older.id, newer.id, note.id],
  );
  assert.equal(items[0].reply?.id, who.reply!.id);
  assert.equal(items[0].answer?.status, "pending_approval");
  assert.equal(items[0].thread.length, 3);
  assert.equal(items[0].thread[0].text, "First email", "without the footer");
  assert.equal(items[1].answer, null);

  const found = await listTodos(view({ q: who.company.name }, { view: null, kind: null }));
  assert.deepEqual(
    found.items.map((t) => t.handoff.id),
    [older.id],
  );
  const kind = await listTodos(view({ kind: "linkedin_touch" }, { view: null, kind: null }));
  assert.equal(kind.total, 1);
  assert.deepEqual(await inboxCounts(), { open: 3, due: 0, unread: 0 });
});

test("replies are filtered by how they were read, unread ones included, with the agent's summary", async () => {
  const { listReplies, getReply, inboxCounts } = await inbox();
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  const read = await lead({ classification: "question" });
  const unread = await lead({ classification: null });
  await logEvent("reply.classified", `Dana at Firm: question. Asks about the warranty.`, {
    refType: "email",
    refId: read.reply!.id,
    data: { classification: "question" },
  });
  const filters = { view: null, class: null };

  const all = await listReplies(view({}, filters));
  assert.equal(all.total, 2, "only received messages");
  assert.equal(all.rows.find((r) => r.id === read.reply!.id)!.summary, "Asks about the warranty.");
  assert.equal(
    all.rows.find((r) => r.id === unread.reply!.id)!.summary,
    "Not this quarter. Try again in the spring.",
  );
  for (const [chosen, id] of [
    ["question", read.reply!.id],
    ["unread", unread.reply!.id],
  ] as const) {
    const some = await listReplies(view({ class: chosen }, filters));
    assert.deepEqual(
      some.rows.map((r) => r.id),
      [id],
    );
  }
  assert.equal((await listReplies(view({ q: "100%" }, filters))).total, 0);
  assert.equal((await inboxCounts()).unread, 1);
  const { dismissHandoff } = await inbox();
  await dismissHandoff((await todo(unread, "review")).id);
  assert.equal((await inboxCounts()).unread, 0, "a person has seen it, read by the agent or not");

  const detail = await getReply(read.reply!.id);
  assert.equal(detail!.summary, "Asks about the warranty.");
  assert.equal(detail!.thread.length, 2);
  assert.equal(await getReply(detail!.thread[0].id), null, "an email we sent is not a reply");
});

test("correction: not interested withdraws what is waiting and keeps what needs checking", async () => {
  const { markNotInterested } = await inbox();
  const { createOutbound } = await import("@/lib/server/growth/store/emails");
  const who = await lead({ status: "interested" });
  await todo(who, "meeting");
  const check = await todo(who, "review", { title: "They ask what data we hold" });
  const draft = await createOutbound({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: "reply",
    step: null,
    subject: "Re",
    body_text: "Shall we talk?",
    to_addr: who.contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });

  assert.match(await markNotInterested(who.reply!.id), /1 to-do was dismissed/);
  assert.equal((await contactOf(who.contact.id)).status, "not_interested");
  const email = (id: number) =>
    get<{ status: string; classification: string }>(
      "select status, classification from growth.emails where id = $1",
      id,
    );
  assert.equal((await email(draft.id)).status, "cancelled");
  assert.equal((await email(who.reply!.id)).classification, "not_interested");
  assert.deepEqual(
    (await openHandoffs()).map((h) => h.id),
    [check.id],
  );
  await assert.rejects(markNotInterested(who.reply!.id), /already/);
});

test("correction: come back in a number of days, also after a wrong reading", async () => {
  const { comeBackIn } = await inbox();
  for (const status of ["replied", "interested", "not_interested", "in_sequence"] as const) {
    const who = await lead({ status });
    const from = Date.now();
    assert.match(await comeBackIn(who.reply!.id, 30), /come back on/i);
    const contact = await contactOf(who.contact.id);
    assert.equal(contact.status, "replied", status);
    assert.ok(Math.abs(contact.next_step_at!.getTime() - from - 30 * DAY) < 60_000, status);
    const row = await get<{ classification: string }>(
      "select classification from growth.emails where id = $1",
      who.reply!.id,
    );
    assert.equal(row.classification, "not_now");
  }
  const stopped = await lead({ status: "unsubscribed" });
  await assert.rejects(comeBackIn(stopped.reply!.id, 30), /asked not to be contacted/);
  assert.equal((await contactOf(stopped.contact.id)).next_step_at, null);
});

test("correction: stop contacting puts them on the list for good", async () => {
  const { stopWriting, comeBackIn, markNotInterested } = await inbox();
  const { isSuppressed } = await import("@/lib/server/growth/store/crm");
  const who = await lead();
  await todo(who);
  assert.match(await stopWriting(who.reply!.id), /Nothing more will be sent/);
  assert.equal((await contactOf(who.contact.id)).status, "do_not_contact");
  assert.equal(await isSuppressed(who.contact.email!), "manual");
  assert.equal((await openHandoffs()).length, 0);
  await assert.rejects(stopWriting(who.reply!.id), /already/);
  await assert.rejects(comeBackIn(who.reply!.id, 5), /asked not to be contacted/);
  await assert.rejects(markNotInterested(who.reply!.id), /do-not-contact/);
  await assert.rejects(stopWriting(12345), /no longer exists/);
});

test("come back later lists those whose date has arrived first", async () => {
  const { listComeBacks, inboxCounts } = await inbox();
  const later = await lead({ comeBack: new Date(Date.now() + 20 * DAY) });
  const due = await lead({ comeBack: new Date(Date.now() - 2 * DAY) });
  await lead(); // replied, no date
  await lead({ status: "not_interested", comeBack: new Date(Date.now() - DAY) });

  const { rows, total } = await listComeBacks(view({}, { view: null }));
  assert.equal(total, 2);
  assert.deepEqual(
    rows.map((r) => [r.contactId, r.due]),
    [
      [due.contact.id, true],
      [later.contact.id, false],
    ],
  );
  assert.equal(rows[0].emailId, due.reply!.id);
  assert.equal(rows[0].said, "Not this quarter. Try again in the spring.");
  assert.equal((await inboxCounts()).due, 1);
  const { suppress } = await import("@/lib/server/growth/store/crm");
  await suppress("domain", due.company.domain, "manual");
  assert.equal((await inboxCounts()).due, 0, "nobody to write to: their company is on the list");
  const { raiseComeBack } = await inbox();
  await assert.rejects(() => raiseComeBack(due.contact.id), /do-not-contact/);
});

test("adding a due person to To do happens once, however often it is asked", async () => {
  const { raiseComeBack, listComeBacks } = await inbox();
  const { raiseComeBacks } = await import("@/lib/server/growth/retention");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const who = await lead({ comeBack: new Date(Date.now() - DAY) });

  const both = await Promise.allSettled([
    raiseComeBack(who.contact.id),
    raiseComeBack(who.contact.id),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  await assert.rejects(raiseComeBack(who.contact.id), /not on this list/);
  assert.equal((await raiseComeBacks(await getSettings())).handoffs, 0, "nor does the daily job");

  const open = await openHandoffs();
  assert.equal(open.length, 1);
  assert.equal(open[0].kind, "reply_needed");
  assert.equal(open[0].email_id, who.reply!.id);
  assert.match(open[0].brief, /Not this quarter/);
  assert.equal((await listComeBacks(view({}, { view: null }))).total, 0);
});

test("a person is not added to To do early, over an open to-do, or after asking to be left alone", async () => {
  const { raiseComeBack } = await inbox();
  const { suppress } = await import("@/lib/server/growth/store/crm");
  const early = await lead({ comeBack: new Date(Date.now() + DAY) });
  await assert.rejects(raiseComeBack(early.contact.id), /not arrived/);

  const busy = await lead({ comeBack: new Date(Date.now() - DAY) });
  await todo(busy);
  await assert.rejects(raiseComeBack(busy.contact.id), /open to-do/);
  assert.ok((await contactOf(busy.contact.id)).next_step_at, "the date is kept for later");

  const gone = await lead({ comeBack: new Date(Date.now() - DAY) });
  await suppress("email", gone.contact.email!, "unsubscribed");
  await assert.rejects(raiseComeBack(gone.contact.id), /do-not-contact/);
  assert.equal((await openHandoffs()).length, 1);
});
