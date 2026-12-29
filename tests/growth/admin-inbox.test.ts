import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { parseView, type SearchParams } from "@/lib/admin/view";
import type { CompanyStage, ContactStatus, Handoff, ReplyClass } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

// The inbox of the admin panel: what closing a to-do does, the corrections of a wrongly read reply, and the people to
// come back to.

before(resetDatabase);

beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.events,
    growth.suppressions, growth.settings, growth.kv restart identity cascade`);
});

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const inbox = () => import("@/lib/server/growth/admin/inbox");
const db = () => import("@/lib/server/growth/db");

/** LinkedIn notes are written only while named people may be contacted, which is off by default. */
async function allowNamed(on = true) {
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  await saveSettings({ outreach: { namedContacts: on } });
}

const DAY = 86_400_000;
let n = 0;

/** A company with one person who was written to and has replied. */
async function lead(
  o: {
    stage?: CompanyStage;
    status?: ContactStatus;
    classification?: ReplyClass | null;
    text?: string;
    email?: string | null;
    linkedin?: string | null;
    comeBack?: Date;
  } = {},
) {
  const { upsertCompany, upsertContact, setCompanyStage } =
    await import("@/lib/server/growth/store/crm");
  const { saveInbound } = await import("@/lib/server/growth/store/emails");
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
  const sent = await storeEmail({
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
    body_text: o.text ?? "Not this quarter.\nTry again in the spring.",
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
  o: { title?: string; draft?: string; research?: boolean } = {},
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
    // A LinkedIn note is written with research, unless it dates from before there was any.
    research_brief_id:
      kind === "linkedin_touch" && o.research !== false
        ? (await briefFor({ contact_id: of.contact.id, company_id: of.company.id })).id
        : null,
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
/** Marks a note as sent from a page that shows it as it is stored now. */
const markSent = async (h: Pick<Handoff, "id">, o?: { alreadySent: boolean }) => {
  const { markNoteSent, noteKey } = await inbox();
  return markNoteSent(h.id, noteKey(await handoffOf(h.id)), o);
};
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
    const stage = {
      meeting: "meeting",
      not_a_fit: "disqualified",
      answered: "engaged",
      other: "engaged",
    };
    assert.equal(await stageOf(m.company), stage[m.outcome]);
  }
});

test("closing a to-do counts as reading the message, so that answers do not wait for ever", async () => {
  const { finishHandoff, dismissHandoff } = await inbox();
  const readAs = (id: number) =>
    get<{ classification: string }>("select classification from growth.emails where id = $1", id);
  const close = [(id: number) => finishHandoff(id, "answered"), dismissHandoff];
  for (const [i, by] of close.entries()) {
    const unread = await lead({ classification: null });
    await by((await todo(unread)).id);
    assert.equal((await readAs(unread.reply!.id)).classification, "other", String(i));
    const no = await lead({ classification: "not_now" });
    await by((await todo(no)).id);
    assert.equal((await readAs(no.reply!.id)).classification, "not_now", "a reading is kept");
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

test("closing as not a fit ends the outreach to the company, and is no opt-out", async () => {
  const { finishHandoff } = await inbox();
  const { upsertContact, isSuppressed, setContactStatus } =
    await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const who = await lead({ status: "interested" });
  const { contact: colleague } = await upsertContact({
    company_id: who.company.id,
    email: `info@${who.company.domain}`,
  });
  await setContactStatus(colleague.id, "in_sequence");
  const { contact: later } = await upsertContact({
    company_id: who.company.id,
    email: `sales@${who.company.domain}`,
  });
  await q(
    `update growth.contacts set status = 'replied', next_step_at = now() + interval '9 days' where id = $1`,
    [later.id],
  );
  const next = await storeEmail({
    contact_id: colleague.id,
    company_id: who.company.id,
    step: 1,
    subject: "Again",
    body_text: "Follow-up",
    to_addr: colleague.email!,
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [] },
  });

  const said = await finishHandoff((await todo(who)).id, "not_a_fit");
  assert.match(
    said,
    /set aside and the follow-ups to everyone there are ended\. 1 unsent email cancelled\. 1 date to/,
  );
  assert.equal((await contactOf(later.id)).next_step_at, null, "nobody comes back to them");
  assert.equal(await stageOf(who.company.id), "disqualified");
  assert.equal((await contactOf(who.contact.id)).status, "finished");
  assert.equal((await contactOf(colleague.id)).status, "finished");
  const mail = await get<{ status: string }>(
    "select status from growth.emails where id = $1",
    next.id,
  );
  assert.equal(mail.status, "cancelled");
  assert.equal(await isSuppressed(who.contact.email!), null);
  const [event] = await q<{ data: Record<string, unknown> }>(
    `select data from growth.events where type = 'company.disqualified'`,
  );
  assert.equal(event.data.from, "engaged", "so that it can be put back where it was");

  const won = await lead({ stage: "won", status: "interested" });
  assert.match(await finishHandoff((await todo(won)).id, "not_a_fit"), /stays at Won/);
  assert.equal(await stageOf(won.company.id), "won");
  assert.equal((await contactOf(won.contact.id)).status, "interested");
});

test("a to-do closed by mistake is opened again, but not one that no longer applies", async () => {
  const { finishHandoff, dismissHandoff, reopenHandoff, listDone } = await inbox();
  const { q } = await db();
  const { suppress } = await import("@/lib/server/growth/store/crm");
  const done = () => listDone(view({}, { view: null, kind: null }));
  const who = await lead();
  const h = await todo(who);
  await finishHandoff(h.id, "answered", "Rang them");
  assert.equal((await done()).rows[0].reopenable, true);
  assert.match(await reopenHandoff(h.id), /Back in To do/);
  assert.deepEqual(
    (await openHandoffs()).map((o) => [o.id, o.closed_at]),
    [[h.id, null]],
  );
  await assert.rejects(reopenHandoff(h.id), /in To do already/);
  await assert.rejects(reopenHandoff(999), /no longer exists/);

  // Closed by the system after that: the person's earlier decision does not count any more.
  await q(`update growth.handoffs set status = 'dismissed', closed_at = now() where id = $1`, [
    h.id,
  ]);
  assert.equal((await done()).rows[0].reopenable, false);
  await assert.rejects(reopenHandoff(h.id), /The system closed this/);

  const objector = await lead();
  const theirs = await todo(objector);
  await dismissHandoff(theirs.id);
  await suppress("email", objector.contact.email!, "unsubscribed", "link");
  await assert.rejects(reopenHandoff(theirs.id), /not to be contacted/);

  await allowNamed();
  const note = await todo(await lead({ email: null, status: "new" }), "linkedin_touch");
  await dismissHandoff(note.id);
  await allowNamed(false);
  await assert.rejects(reopenHandoff(note.id), /switched off in Settings/);
  await allowNamed();
  await reopenHandoff(note.id);
  assert.equal((await handoffOf(note.id)).status, "open");
});

test("a note is not opened again while another to the same person waits, or was sent", async () => {
  const { dismissHandoff, reopenHandoff } = await inbox();
  await allowNamed();
  const who = await lead(profile);
  const first = await todo(who, "linkedin_touch", { draft: NOTE });
  await dismissHandoff(first.id);
  const second = await todo(who, "linkedin_touch", { draft: NOTE });
  await assert.rejects(reopenHandoff(first.id), /Another LinkedIn note to them is waiting already/);
  assert.equal((await handoffOf(first.id)).status, "dismissed");
  assert.equal(await markSent(second), "Marked as sent");
  await assert.rejects(reopenHandoff(first.id), /was sent to them already/);
  // The one that was sent can itself be opened again.
  assert.match(await reopenHandoff(second.id), /Back in To do/);

  // Both at the same moment, and one beside a new note.
  const other = await lead(profile);
  const notes = [];
  for (let i = 0; i < 2; i++) {
    const note = await todo(other, "linkedin_touch", { draft: NOTE });
    await dismissHandoff(note.id);
    notes.push(note);
  }
  const ends = await Promise.allSettled([
    ...notes.map((note) => reopenHandoff(note.id)),
    todo(other, "linkedin_touch", { draft: NOTE }),
  ]);
  assert.equal(ends.filter((e) => e.status === "fulfilled").length, 1);
  assert.equal((await openHandoffs()).filter((h) => h.contact_id === other.contact.id).length, 1);
});

test("a dismissed note is not opened again when others have taken its place at the company", async () => {
  const { dismissHandoff, reopenHandoff } = await inbox();
  const crm = await import("@/lib/server/growth/store/crm");
  await allowNamed();
  const first = await lead(profile);
  const colleague = async (n: number) => {
    const { contact } = await crm.upsertContact({
      company_id: first.company.id,
      full_name: `Sample Colleague${n}`,
      linkedin_url: `https://www.linkedin.com/in/sample-colleague-${n}`,
    });
    return { ...first, contact };
  };
  const note = await todo(first, "linkedin_touch", { draft: NOTE });
  await dismissHandoff(note.id);
  await todo(await colleague(1), "linkedin_touch", { draft: NOTE });
  assert.match(await reopenHandoff(note.id), /Back in To do/, "one other is below the limit of 2");
  await dismissHandoff(note.id);
  await todo(await colleague(2), "linkedin_touch", { draft: NOTE });
  await assert.rejects(reopenHandoff(note.id), /stays closed: 2 other people at this company/);
  assert.equal((await handoffOf(note.id)).status, "dismissed");
});

test("a to-do is closed once, and a LinkedIn note only as sent or dismissed", async () => {
  const { finishHandoff, dismissHandoff } = await inbox();
  const who = await lead();
  const h = await todo(who);
  await dismissHandoff(h.id);
  assert.equal((await handoffOf(h.id)).status, "dismissed");
  await assert.rejects(finishHandoff(h.id, "meeting"), /dismissed already/);
  await assert.rejects(dismissHandoff(h.id), /dismissed already/);
  assert.equal(await stageOf(who.company.id), "engaged", "a refused close changes nothing");
  await assert.rejects(finishHandoff(999, "other"), /no longer exists/);
  await assert.rejects(markSent(h), /not a LinkedIn note/);

  const note = await todo(await lead({ email: null, status: "new" }), "linkedin_touch");
  await assert.rejects(finishHandoff(note.id, "answered"), /Mark as sent/);
  assert.equal((await handoffOf(note.id)).status, "open");
});

test("mark as sent closes the LinkedIn to-do and records the touch", async () => {
  const { listDone } = await inbox();
  const { contactedAtCompany } = await import("@/lib/server/growth/store/crm");
  await allowNamed();
  const who = await lead({
    email: null,
    status: "new",
    stage: "qualified",
    linkedin: "https://www.linkedin.com/in/dana",
  });
  const h = await todo(who, "linkedin_touch", { draft: "Hi Dana" });

  assert.equal(await markSent(h), "Marked as sent");
  assert.equal((await handoffOf(h.id)).status, "done");
  assert.equal(await contactedAtCompany(who.company.id, undefined, { notes: true }), 1);
  assert.ok((await contactOf(who.contact.id)).last_contacted_at);
  assert.equal(await stageOf(who.company.id), "contacted");
  await assert.rejects(markSent(h), /marked done already/);
  const done = await listDone(view({}, { view: null, kind: null }));
  assert.equal(done.rows[0].outcome, "Note sent");
});

test("a note must not be sent, and the to-do says why, once named people are off or the company is stopped", async () => {
  const { listTodos } = await inbox();
  const { stopCompanyOutreach, clearCompanyStop } = await import("@/lib/server/growth/store/crm");
  await allowNamed();
  const who = await lead({ email: null, status: "new" });
  const h = await todo(who, "linkedin_touch", { draft: "Hi Dana" });
  const problem = async () =>
    (await listTodos(view({}, { view: null, kind: null }))).items[0].noteProblem;
  assert.equal(await problem(), null);

  await stopCompanyOutreach(who.company.id, "They are merging");
  assert.match((await problem())!, /outreach to Firm \d+ is stopped/);
  await assert.rejects(markSent(h), /must not be sent: outreach to Firm/);
  await clearCompanyStop(who.company.id);
  await allowNamed(false);
  assert.match((await problem())!, /switched off in Settings/);
  await assert.rejects(markSent(h), /switched off in Settings/);
  assert.equal((await handoffOf(h.id)).status, "open");
  assert.equal((await contactOf(who.contact.id)).last_contacted_at, null);
});

test("a note must not be sent while another record of the same company is stopped", async () => {
  const { listTodos } = await inbox();
  const { stopCompanyOutreach, clearCompanyStop, upsertCompany } =
    await import("@/lib/server/growth/store/crm");
  await allowNamed();
  const who = await lead({ email: null, status: "new" });
  const h = await todo(who, "linkedin_touch", { draft: "Hi Dana" });
  const record = async (domain: string) => (await upsertCompany({ name: domain, domain })).company;
  const alike = await record(`not${who.company.domain}`);
  const eu = await record(`eu.${who.company.domain}`);
  const problem = async () =>
    (await listTodos(view({}, { view: null, kind: null }))).items[0].noteProblem;
  await stopCompanyOutreach(alike.id, "They asked");
  assert.equal(await problem(), null, "a domain that ends in the same letters is another company");
  await stopCompanyOutreach(eu.id, "They asked");
  assert.match((await problem())!, /outreach to eu\.firm\d+\.example is stopped/);
  await assert.rejects(markSent(h), /must not be sent: outreach to eu/);
  await clearCompanyStop(eu.id);
  await markSent(h);
  assert.equal((await handoffOf(h.id)).status, "done");
});

const profile = { email: null, status: "new", linkedin: "https://www.linkedin.com/in/x" } as const;
const NOTE =
  "Hi Dana, I read about the open roles in your support team and would be glad to connect.";
const todosNow = async () =>
  (await (await inbox()).listTodos(view({}, { view: null, kind: null }))).items;

test("a note without research is neither sent nor edited, but one that had gone out is recorded", async () => {
  const { editNote, noteKey, dismissHandoff, listDone } = await inbox();
  const { contactedAtCompany } = await import("@/lib/server/growth/store/crm");
  await allowNamed();
  const who = await lead({ ...profile, stage: "qualified" });
  const old = await todo(who, "linkedin_touch", { draft: NOTE, research: false });
  assert.equal((await todosNow())[0].brief, null);
  // Asking again is not offered for everybody, so the sentence does not promise it.
  const says =
    /^No research was done for this note, so dismiss it, or ask again where that is offered\.$/;
  const told = (err: Error) => says.test(err.message) || assert.fail(err.message);
  await assert.rejects(markSent(old), told);
  await assert.rejects(editNote(old.id, noteKey(old), NOTE), told);
  assert.equal((await handoffOf(old.id)).status, "open");

  // It says what has happened, so it counts although no note may be sent any more.
  await allowNamed(false);
  assert.equal(await markSent(old, { alreadySent: true }), "Recorded as sent");
  assert.equal((await handoffOf(old.id)).status, "done");
  assert.ok((await contactOf(who.contact.id)).last_contacted_at);
  assert.equal(await contactedAtCompany(who.company.id, undefined, { notes: true }), 1);
  assert.equal(await stageOf(who.company.id), "contacted");
  const done = await listDone(view({}, { view: null, kind: null }));
  assert.equal(done.rows[0].outcome, "Note sent");
  await assert.rejects(markSent(old, { alreadySent: true }), /marked done already/);

  await allowNamed();
  const researched = await todo(await lead(profile), "linkedin_touch", { draft: NOTE });
  await assert.rejects(markSent(researched, { alreadySent: true }), /Use Mark as sent/);
  assert.equal((await handoffOf(researched.id)).status, "open");
  const third = await todo(await lead(profile), "linkedin_touch", { research: false });
  assert.equal(await dismissHandoff(third.id), "Dismissed");
});

test("a note that was edited after the page was loaded is not recorded with words nobody sent", async () => {
  const { editNote, markNoteSent, noteKey } = await inbox();
  await allowNamed();
  const h = await todo(await lead(profile), "linkedin_touch", { draft: NOTE });
  const seen = noteKey(h);
  const now = NOTE.replace("would be glad", "would like");
  await editNote(h.id, seen, now);
  await assert.rejects(markNoteSent(h.id, seen), (err: Error) => {
    assert.match(err.message, /^Not marked as sent: the note has changed/);
    assert.ok(err.message.includes(now), "it shows what is stored");
    return true;
  });
  assert.equal((await handoffOf(h.id)).status, "open");
  // The old text had gone out: it is put back, and then the record is true.
  await editNote(h.id, noteKey(await handoffOf(h.id)), NOTE);
  assert.equal(await markNoteSent(h.id, seen), "Marked as sent");
  assert.equal((await handoffOf(h.id)).draft, NOTE);
});

test("a waiting note is held to the rules in force now", async () => {
  const { editNote, noteKey, dismissHandoff, reopenHandoff } = await inbox();
  const { getSettings, saveSettings } = await import("@/lib/server/growth/store/settings");
  const { q } = await db();
  await allowNamed();
  const who = await lead(profile);
  const h = await todo(who, "linkedin_touch", { draft: NOTE });
  await q("update growth.contacts set country = 'US' where id = $1", [who.contact.id]);
  await q("update growth.companies set country = 'US' where id = $1", [who.company.id]);
  const shown = async () => {
    const [{ noteProblem, noteFixes }] = await todosNow();
    return [noteProblem, noteFixes];
  };
  assert.deepEqual(await shown(), [null, []]);

  // Nothing in the note could change this, so it is only to be dismissed, and stays so.
  const { regions } = await getSettings();
  await saveSettings({ regions: { ...regions, US: false } });
  assert.match(String((await shown())[0]), /^the region .+ is switched off in settings$/);
  await assert.rejects(markSent(h), /must not be sent: the region/);
  await dismissHandoff(h.id);
  await assert.rejects(reopenHandoff(h.id), /stays closed: the region/);
  await saveSettings({ regions });
  await reopenHandoff(h.id);
  await q("update growth.companies set stage = 'lost' where id = $1", [who.company.id]);
  assert.deepEqual(await shown(), ['the company is marked "lost"', []]);
  await assert.rejects(markSent(h), /marked "lost"/);
  await q("update growth.companies set stage = 'qualified' where id = $1", [who.company.id]);

  // A word can be corrected, so the note stays open for that.
  const { facts } = await getSettings();
  const forbiddenTerms = [...facts.forbiddenTerms, "glad to connect"];
  await saveSettings({ facts: { ...facts, forbiddenTerms } });
  const word = '"glad to connect" is on the list of words not to use';
  assert.deepEqual(await shown(), [null, [word]]);
  await assert.rejects(markSent(h), /Change this first: "glad to connect"/);
  assert.equal((await handoffOf(h.id)).status, "open");
  await editNote(
    h.id,
    noteKey(h),
    NOTE.replace("would be glad to connect", "would like to connect"),
  );
  assert.deepEqual(await shown(), [null, []]);
  assert.equal(await markSent(h), "Marked as sent");
  await saveSettings({ facts });
});

test("an edited note passes the checks of the agent's, and only as it was on the screen", async () => {
  const { editNote, noteKey } = await inbox();
  await allowNamed();
  const h = await todo(await lead(profile), "linkedin_touch", { draft: NOTE });
  const [shown] = await todosNow();
  assert.equal(shown.noteKey, noteKey(h));
  assert.equal(shown.brief?.id, h.research_brief_id);

  const refused: [string, RegExp][] = [
    [`${NOTE} See https://linwerk.example`, /connection request carries none/],
    [`${NOTE} Do you have time for a quick call?`, /as a pitch/],
    [`${NOTE} Our 150 engineers are certified.`, /150/],
    [`${NOTE} ${"x".repeat(300)}`, /LinkedIn cuts a note/],
  ];
  for (const [text, why] of refused) await assert.rejects(editNote(h.id, noteKey(h), text), why);
  assert.equal((await handoffOf(h.id)).draft, NOTE);

  const better = NOTE.replace("would be glad", "would like");
  assert.equal(await editNote(h.id, noteKey(h), ` ${better}\n`), "Note saved");
  assert.equal((await handoffOf(h.id)).draft, better);
  assert.equal((await handoffOf(h.id)).status, "open");
  await assert.rejects(editNote(h.id, noteKey(h), NOTE), /has changed since the page/);
  const other = await todo(await lead());
  await assert.rejects(editNote(other.id, noteKey(other), NOTE), /not a LinkedIn note/);
});

test("an edited note may keep a sum that its research found", async () => {
  const { editNote, noteKey } = await inbox();
  const { q } = await db();
  await allowNamed();
  const who = await lead(profile);
  const h = await todo(who, "linkedin_touch", { draft: NOTE });
  const text = NOTE.replace("the open roles in your support team", "your $20M round");
  await assert.rejects(editNote(h.id, noteKey(h), text), /"\$20m" is a price or an amount/i);

  const quote = "The company closed a $20M round in November.";
  const brief = await briefFor(
    { contact_id: who.contact.id, company_id: who.company.id },
    {
      findings: [
        {
          fact: "Closed a $20M round in November",
          date: null,
          quote,
          url: "https://news.example/round",
          checked: true,
        },
      ],
    },
  );
  await q("update growth.handoffs set research_brief_id = $2 where id = $1", [h.id, brief.id]);
  assert.equal(await editNote(h.id, noteKey(await handoffOf(h.id)), text), "Note saved");
  assert.equal((await handoffOf(h.id)).draft, text);
});

test("a rejected note keeps its reason and stays closed", async () => {
  const { rejectNote, noteKey, reopenHandoff } = await inbox();
  const { contactedAtCompany } = await import("@/lib/server/growth/store/crm");
  await allowNamed();
  const who = await lead(profile);
  const h = await todo(who, "linkedin_touch", { draft: NOTE });
  await assert.rejects(rejectNote(h.id, "000000000000", "Too vague"), /has changed since/);
  assert.equal((await handoffOf(h.id)).status, "open");
  assert.equal(await rejectNote(h.id, noteKey(h), "Too vague"), "Note rejected");
  const row = await handoffOf(h.id);
  assert.deepEqual([row.status, row.reject_reason], ["dismissed", "Too vague"]);
  assert.equal(await contactedAtCompany(who.company.id, undefined, { notes: true }), 0);
  await assert.rejects(rejectNote(h.id, noteKey(h), "Again"), /dismissed already/);
  await assert.rejects(reopenHandoff(h.id), /was rejected, so it stays closed/);
});

test("a reply to pick up comes with the newest research, without what it says about a colleague", async () => {
  const { addBrief } = await import("@/lib/server/growth/store/briefs");
  const { upsertContact } = await import("@/lib/server/growth/store/crm");
  const who = await lead();
  await todo(who);
  const { contact } = await upsertContact({ company_id: who.company.id, full_name: "Lee Sample" });
  const about = {
    fact: "Lee spoke",
    date: null,
    quote: "Lee spoke",
    url: "https://a.example",
    checked: true,
  };
  const brief = await addBrief({
    company_id: who.company.id,
    contact_id: contact.id,
    what_they_do: "Sells software",
    person: [about],
  });
  const [shown] = await todosNow();
  assert.deepEqual([shown.brief?.id, shown.brief?.person, shown.noteKey], [brief.id, null, null]);
});

test("a to-do about someone's data offers to erase it, as long as there is something to erase", async () => {
  const { listTodos } = await inbox();
  const who = await lead();
  const request = await todo(who, "review", {
    title: "Dana at Firm: request about their data or a complaint, answer by 3 May",
  });
  await todo(await lead(), "review", { title: "Reply from Dana needs a look" });
  const erasable = async () =>
    (await listTodos(view({}, { view: null, kind: null }))).items
      .filter((t) => t.erasable)
      .map((t) => t.handoff.id);
  assert.deepEqual(await erasable(), [request.id]);
  const deletion = await todo(await lead(), "other", { title: "Data deletion request" });
  const deleted = await todo(await lead(), "review", { title: "Dana wants everything deleted" });
  assert.deepEqual(await erasable(), [request.id, deletion.id, deleted.id]);
  const { q } = await db();
  await q(`delete from growth.handoffs where id = any($1)`, [[deletion.id, deleted.id]]);
  await q(`update growth.contacts set purged_at = now() where id = $1`, [who.contact.id]);
  assert.deepEqual(await erasable(), []);
});

test("a note is not recorded as sent to someone who asked not to be contacted", async () => {
  const { listTodos } = await inbox();
  const { suppress } = await import("@/lib/server/growth/store/crm");
  const who = await lead({ email: null, status: "new" });
  const h = await todo(who, "linkedin_touch");
  await suppress("domain", `firm${n}.example`, "manual");
  await assert.rejects(markSent(h), /must not be sent/);
  assert.equal((await handoffOf(h.id)).status, "open");
  const { items } = await listTodos(view({}, { view: null, kind: null }));
  assert.equal(items[0].stopped, true);
});

test("to-dos: replies before LinkedIn notes, the longest waiting first, with the reply and its answer", async () => {
  const { listTodos, inboxCounts } = await inbox();
  const { q } = await db();
  const note = await todo(await lead({ email: null, status: "new" }), "linkedin_touch");
  const newer = await todo(await lead(), "meeting");
  const who = await lead();
  const older = await todo(who);
  await q(`update growth.handoffs set created_at = now() - interval '3 days' where id = $1`, [
    older.id,
  ]);
  const answer = await storeEmail({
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
  const { textKey } = await import("@/lib/server/growth/admin/emails");
  assert.deepEqual(
    items.map((t) => t.answerKey),
    [textKey(answer), null, null],
  );
  await q(`update growth.emails set status = 'approved', approved_by = 'person' where id = $1`, [
    answer.id,
  ]);
  const [approved] = (await listTodos(view({}, { view: null, kind: null }))).items;
  assert.deepEqual([approved.answer?.id, approved.answerKey], [answer.id, null]);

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
  const who = await lead({ status: "interested" });
  await todo(who, "meeting");
  const check = await todo(who, "review", { title: "They ask what data we hold" });
  const draft = await storeEmail({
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
    // The database counts calendar days, and one of them may have 23 or 25 hours.
    const off = Math.abs(contact.next_step_at!.getTime() - from - 30 * DAY);
    assert.ok(off < 2 * 3_600_000, status);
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
  const { isSuppressed, getCompany } = await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const ours = await lead();
  await stopWriting(ours.reply!.id, "ours");
  assert.equal((await contactOf(ours.contact.id)).status, "do_not_contact");
  assert.equal(await isSuppressed(ours.contact.email!), "manual");
  assert.equal((await getCompany(ours.company.id))!.outreach_stopped_at, null);
  await assert.rejects(stopWriting(ours.reply!.id, "ours"), /already/);
  // They ask for it themselves afterwards: the reply page offers that, and our own decision gives way to it.
  await stopWriting(ours.reply!.id, "asked");
  assert.equal((await contactOf(ours.contact.id)).status, "unsubscribed");
  assert.equal(await isSuppressed(ours.contact.email!), "unsubscribed");
  assert.ok((await getCompany(ours.company.id))!.outreach_stopped_at);

  const who = await lead();
  await todo(who);
  await q(`update growth.emails set from_addr = 'dana@private.example' where id = $1`, [
    who.reply!.id,
  ]);
  assert.match(await stopWriting(who.reply!.id, "asked"), /Nothing more will be sent/);
  assert.equal((await contactOf(who.contact.id)).status, "unsubscribed");
  assert.equal(await isSuppressed(who.contact.email!), "unsubscribed");
  assert.equal(await isSuppressed("dana@private.example"), "unsubscribed", "both addresses");
  assert.ok((await getCompany(who.company.id))!.outreach_stopped_at, "it speaks for the company");
  assert.equal((await openHandoffs()).length, 0);
  await assert.rejects(stopWriting(who.reply!.id, "asked"), /already/);
  await assert.rejects(comeBackIn(who.reply!.id, 5), /asked not to be contacted/);
  await assert.rejects(markNotInterested(who.reply!.id), /do-not-contact/);
  await assert.rejects(stopWriting(12345, "ours"), /no longer exists/);
});

test("whoever opted out and writes from a new address can have that one listed as well", async () => {
  const { getReply } = await inbox();
  const { addSuppression } = await import("@/lib/server/growth/admin/pipeline");
  const { isSuppressed } = await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const who = await lead({ status: "unsubscribed" });
  const offered = async () => (await getReply(who.reply!.id))!.newAddress;
  assert.equal(await offered(), null, "the address on record is stopped with the person");
  await q(`update growth.emails set from_addr = 'Dana@Private.example' where id = $1`, [
    who.reply!.id,
  ]);
  assert.equal(await offered(), "dana@private.example");
  await addSuppression((await offered())!, "", "asked");
  assert.equal(await isSuppressed("dana@private.example"), "unsubscribed");
  assert.equal(await offered(), null);
  // Not for somebody who may be written to: there the ordinary way to stop them covers both addresses.
  await q(`update growth.contacts set status = 'replied' where id = $1`, [who.contact.id]);
  await q(`delete from growth.suppressions`);
  assert.equal(await offered(), null);
});

/** Whatever would leave by itself: an email that is approved or on its way. */
const leaving = async () => {
  const { q } = await db();
  return (
    await q(
      `select id from growth.emails where direction = 'out' and status in ('approved', 'sending')`,
    )
  ).length;
};

test("correction: a misread no becomes interest, for a person to answer, and nothing is sent", async () => {
  const { markInterested } = await inbox();
  const { q } = await db();
  const who = await lead({
    stage: "contacted",
    status: "not_interested",
    classification: "not_interested",
  });
  await storeEmail({
    contact_id: who.contact.id,
    company_id: who.company.id,
    step: 1,
    subject: "Again",
    body_text: "Follow-up",
    to_addr: who.contact.email!,
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  const before = (await q(`select id from growth.emails`)).length;

  assert.match(await markInterested(who.reply!.id), /nothing was sent/);
  const contact = await contactOf(who.contact.id);
  assert.deepEqual([contact.status, contact.next_step_at], ["interested", null]);
  assert.equal(await stageOf(who.company.id), "engaged");
  const [open, ...more] = await openHandoffs();
  assert.deepEqual([open.kind, open.email_id, more.length], ["reply_needed", who.reply!.id, 0]);
  assert.equal(await leaving(), 0);
  assert.equal((await q(`select id from growth.emails`)).length, before, "nothing was written");
  const [event] = await q<{ data: unknown }>(
    `select data from growth.events where type = 'reply.corrected'`,
  );
  assert.deepEqual(event.data, { classification: "interested", was: "not_interested" });
  await assert.rejects(markInterested(who.reply!.id), /already/);

  // A company closed over the wrong reading is open again; one that is further on keeps its stage.
  for (const [stage, then] of [
    ["lost", "engaged"],
    ["disqualified", "engaged"],
    ["meeting", "meeting"],
  ] as const) {
    const closed = await lead({
      stage,
      status: "not_interested",
      classification: "not_interested",
    });
    await q(
      `insert into growth.events (type, summary, ref_type, ref_id, data)
       values ('company.stage', 'Moved', 'company', $1, jsonb_build_object('stage', $2::text))`,
      [closed.company.id, stage],
    );
    await markInterested(closed.reply!.id);
    assert.equal(await stageOf(closed.company.id), then, stage);
  }

  const counted = await q<{ stage: string }>(
    `select data->>'stage' as stage from growth.events where type = 'company.stage'`,
  );
  assert.ok(!counted.some((e) => e.stage === "lost"), "the loss leaves the figures");

  // With a to-do about the message open, there is no second one.
  const asked = await lead({ classification: "question" });
  await todo(asked);
  const openBefore = (await openHandoffs()).length;
  await markInterested(asked.reply!.id);
  assert.equal((await openHandoffs()).length, openBefore);
});

test("correction: an opt-out is never lifted by the button for interest", async () => {
  const { markInterested } = await inbox();
  for (const status of ["unsubscribed", "do_not_contact"] as const) {
    const who = await lead({ status, classification: "unsubscribe" });
    await assert.rejects(markInterested(who.reply!.id), /asked not to be contacted/);
    assert.equal((await contactOf(who.contact.id)).status, status);
  }
  assert.equal((await openHandoffs()).length, 0);
});

/** Someone whose message the inbox agent read as an opt-out, with all that follows from it. */
async function readAsOptOut(
  text = "Our company does not stop hiring. Tell me more.",
  o: {
    /** They wrote from this address and not from the one on record. */
    from?: string;
    /** What was on record before the message came. */
    before?: (who: Awaited<ReturnType<typeof lead>>) => Promise<unknown>;
  } = {},
) {
  const { companyOptOut, stopAddress } = await import("@/lib/server/growth/mail/unsubscribe");
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  const { getContact } = await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const who = await lead({ classification: "unsubscribe", text });
  await o.before?.(who);
  // It came after all of that.
  await q(
    `update growth.emails set created_at = clock_timestamp(), from_addr = coalesce($2, from_addr) where id = $1`,
    [who.reply!.id, o.from ?? null],
  );
  if (o.from) await stopAddress(o.from, "reply");
  await companyOptOut((await getContact(who.contact.id))!, "reply");
  await logEvent("reply.classified", "Dana at Firm: unsubscribe. Wants no more email.", {
    agent: "inbox",
    refType: "email",
    refId: who.reply!.id,
    data: { classification: "unsubscribe" },
  });
  return who;
}

test("correction: a message misread as an opt-out is put right, and nothing is sent", async () => {
  const { correctOptOut, getReply } = await inbox();
  const { getCompany, isSuppressed } = await import("@/lib/server/growth/store/crm");
  const who = await readAsOptOut();
  assert.deepEqual((await getReply(who.reply!.id))!.optOut, { problem: null });
  assert.match(await correctOptOut(who.reply!.id), /nothing was sent\.$/);
  assert.equal((await contactOf(who.contact.id)).status, "interested");
  assert.equal(await isSuppressed(who.contact.email!), null);
  assert.equal((await getCompany(who.company.id))!.outreach_stopped_at, null);
  assert.equal((await openHandoffs()).length, 1);
  assert.equal(await leaving(), 0);
  await assert.rejects(correctOptOut(who.reply!.id), /they have not opted out/);

  // Written from another address, which nobody had stopped before: both come off the list.
  const alias = await readAsOptOut(undefined, { from: "dana@alias.example" });
  await correctOptOut(alias.reply!.id);
  assert.equal(await isSuppressed("dana@alias.example"), null);
  assert.equal(await isSuppressed(alias.contact.email!), null);

  // Somebody there whom nobody on record matches had asked before: that no still holds for the company.
  const { stopCompany } = await import("@/lib/server/growth/mail/unsubscribe");
  const objected = await readAsOptOut(undefined, {
    before: (w) => stopCompany(w.company.id, null, "reply"),
  });
  assert.match(await correctOptOut(objected.reply!.id), /stays stopped/);
  assert.ok((await getCompany(objected.company.id))!.outreach_stopped_at);
});

/** The same for a message that the rule for opt-outs filed, which acts first and stores the message last. */
async function filedAsOptOut(
  text: string,
  o: Parameters<typeof readAsOptOut>[1] & { subject?: string } = {},
) {
  const { companyOptOut, stopAddress } = await import("@/lib/server/growth/mail/unsubscribe");
  const { getContact } = await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const who = await lead({ classification: "unsubscribe", text });
  await o.before?.(who);
  if (o.from) await stopAddress(o.from, "reply");
  await companyOptOut((await getContact(who.contact.id))!, "reply");
  await q(
    `update growth.emails set created_at = clock_timestamp(), from_addr = coalesce($2, from_addr),
       subject = coalesce($3, subject) where id = $1`,
    [who.reply!.id, o.from ?? null, o.subject ?? null],
  );
  return who;
}

test("correction: an opt-out by somebody who only named the person can always be put right", async () => {
  const { correctOptOut, getReply } = await inbox();
  const { getCompany } = await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const who = await filedAsOptOut("Please unsubscribe", { from: "rick@leadgen.example" });
  const says = (text: string) =>
    q(`update growth.emails set body_text = $2, in_reply_to = null where id = $1`, [
      who.reply!.id,
      text,
    ]);
  const problem = async () => (await getReply(who.reply!.id))!.optOut!.problem;
  await says("Please unsubscribe");
  assert.match((await problem())!, /own words/, "nothing says that it is about somebody else");
  await says(`Please unsubscribe ${who.contact.email}`);
  assert.equal(await problem(), null);
  await correctOptOut(who.reply!.id);
  assert.equal((await getCompany(who.company.id))!.outreach_stopped_at, null);
});

test("correction: an opt-out that a rule read wrongly is put right", async () => {
  const { correctOptOut, getReply } = await inbox();
  const { getCompany, isSuppressed } = await import("@/lib/server/growth/store/crm");
  for (const [text, from] of [
    ["Don't send me a deck yet, call me on Tuesday instead.", undefined],
    ["Please delete my last email, the right number is +49 30 1234. Thursday works.", undefined],
    ["Please don't send me emails about this, call me on Tuesday instead.", "dana@rule.example"],
  ] as const) {
    const who = await filedAsOptOut(text, { from });
    assert.deepEqual((await getReply(who.reply!.id))!.optOut, { problem: null }, text);
    assert.match(await correctOptOut(who.reply!.id), /nothing was sent\.$/);
    assert.equal((await contactOf(who.contact.id)).status, "interested");
    for (const address of [who.contact.email!, from ?? who.contact.email!])
      assert.equal(await isSuppressed(address), null, address);
    assert.equal((await getCompany(who.company.id))!.outreach_stopped_at, null);
  }
  assert.equal((await openHandoffs()).length, 3);
  assert.equal(await leaving(), 0);
});

test("correction: what the rule files from a mailbox is put right, with the to-do it made", async () => {
  const { correctOptOut, getReply } = await inbox();
  const { ingest } = await import("@/lib/server/growth/mail/inbound");
  const { getCompany, isSuppressed } = await import("@/lib/server/growth/store/crm");
  const { q } = await db();
  const arrives = async (text: string, from?: string) => {
    const who = await lead({ stage: "contacted", status: "in_sequence" });
    const first = `<first-${who.contact.id}@outreach.example>`;
    await q(
      `update growth.emails set message_id = $2 where contact_id = $1 and direction = 'out'`,
      [who.contact.id, first],
    );
    await ingest(
      {
        messageId: `<rule-${who.contact.id}@rule.example>`,
        inReplyTo: null,
        references: [first],
        from: from ?? who.contact.email!,
        fromName: "Dana",
        to: "nika@outreach.example",
        subject: "Re: your open roles",
        text,
        headers: {},
        date: new Date(),
      },
      {
        read: 0,
        replies: 0,
        bounces: 0,
        autoReplies: 0,
        unsubscribes: 0,
        unmatched: 0,
        errors: [],
      },
    );
    assert.equal((await contactOf(who.contact.id)).status, "unsubscribed", text);
    const reply = await get<{ id: number }>(
      `select id from growth.emails where contact_id = $1 and direction = 'in' order by id desc limit 1`,
      who.contact.id,
    );
    return { who, id: reply.id };
  };

  const alias = "dana@private-rule.example";
  const yes = await arrives(
    "Please don't send me emails about this, call me on Tuesday instead. We need four engineers by spring.",
    alias,
  );
  const open = async () => (await openHandoffs()).map((h) => h.kind);
  assert.deepEqual(await open(), ["review"]);
  assert.deepEqual((await getReply(yes.id))!.optOut, { problem: null });
  await correctOptOut(yes.id);
  assert.deepEqual(
    await open(),
    ["reply_needed"],
    "the question whether they opted out is settled",
  );
  assert.equal((await contactOf(yes.who.contact.id)).status, "interested");
  assert.equal(await isSuppressed(yes.who.contact.email!), null);
  assert.equal(await isSuppressed(alias), null);
  assert.equal((await getCompany(yes.who.company.id))!.outreach_stopped_at, null);

  await q(`delete from growth.handoffs`);
  const no = await arrives("Please unsubscribe me.\n\nThanks\nDana");
  await assert.rejects(correctOptOut(no.id), /own words/);
  assert.ok(await isSuppressed(no.who.contact.email!));
});

test("correction: an opt-out filed by rule stands when it says only that, or when more is on record", async () => {
  const { correctOptOut } = await inbox();
  const { stopContact } = await import("@/lib/server/growth/mail/unsubscribe");
  const { suppress, isSuppressed } = await import("@/lib/server/growth/store/crm");
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  const { q } = await db();
  const unclear = "Don't send me a deck yet, call me on Tuesday instead.";
  const old = "old@rule.example";
  const cases: [string, RegExp, () => ReturnType<typeof filedAsOptOut>][] = [
    ["a bare opt-out", /own words/, () => filedAsOptOut("Please unsubscribe me.\n\nThanks\nDana")],
    [
      "a bare opt-out in the subject",
      /own words/,
      () => filedAsOptOut("", { subject: "Unsubscribe" }),
    ],
    [
      "a click on the link before it",
      /more on record/,
      () =>
        filedAsOptOut(unclear, {
          before: (w) => stopContact(w.contact.id, w.contact.email, "unsubscribed", "link"),
        }),
    ],
    [
      "an entry by a person",
      /more on record/,
      async () => {
        const who = await filedAsOptOut(unclear);
        await suppress("domain", who.company.domain, "unsubscribed", "told");
        return who;
      },
    ],
    [
      "an old opt-out from the address they wrote from",
      /more on record/,
      () =>
        filedAsOptOut(unclear, {
          from: old,
          before: async () => {
            await suppress("email", old, "unsubscribed", "reply");
            await q(`update growth.suppressions set created_at = now() - interval '1 hour'`);
          },
        }),
    ],
    [
      "one from that address only moments before, by somebody nobody could place",
      /more on record/,
      () =>
        filedAsOptOut(unclear, {
          from: old,
          before: async () => {
            await suppress("email", old, "unsubscribed", "reply");
            await logEvent("address.unsubscribed", "***@rule.example asked", {
              agent: "system",
              data: { domain: "rule.example" },
            });
          },
        }),
    ],
  ];
  for (const [name, why, make] of cases) {
    const who = await make();
    await assert.rejects(correctOptOut(who.reply!.id), why, name);
    assert.equal((await contactOf(who.contact.id)).status, "unsubscribed", name);
    assert.ok(await isSuppressed(who.contact.email!), name);
    await q(`delete from growth.suppressions`);
  }
});

test("correction: the no of somebody at the company who is not on record keeps it stopped", async () => {
  const { correctOptOut } = await inbox();
  const { stopAddress, stopCompany } = await import("@/lib/server/growth/mail/unsubscribe");
  const { getCompany, isSuppressed } = await import("@/lib/server/growth/store/crm");
  const unclear = "Don't send me a deck yet, call me on Tuesday instead.";
  type Lead = Awaited<ReturnType<typeof lead>>;
  // Both messages are read in the same tick, moments apart.
  const strangerAsks = async (w: Lead, address = `bob@${w.company.domain}`) => {
    await stopAddress(address, "reply");
    await stopCompany(w.company.id, null, "reply");
  };
  const first = await filedAsOptOut(unclear, { before: (w) => strangerAsks(w) });
  const elsewhere = await filedAsOptOut(unclear, {
    before: (w) => strangerAsks(w, "bob@parent.example"),
  });
  const second = await filedAsOptOut(unclear);
  await strangerAsks(second);
  for (const who of [first, elsewhere, second]) {
    assert.match(await correctOptOut(who.reply!.id), /stays stopped/);
    assert.equal((await contactOf(who.contact.id)).status, "interested");
    assert.equal(await isSuppressed(who.contact.email!), null);
    assert.ok((await getCompany(who.company.id))!.outreach_stopped_at);
  }
});

test("correction: an opt-out that may be real stands", async () => {
  const { correctOptOut, stopWriting } = await inbox();
  const { stopContact } = await import("@/lib/server/growth/mail/unsubscribe");
  const { suppress, isSuppressed } = await import("@/lib/server/growth/store/crm");
  const cases: [string, RegExp, () => ReturnType<typeof readAsOptOut>][] = [
    ["their own words", /own words ask for it/, () => readAsOptOut("Unsubscribe")],
    [
      "a request about their data",
      /about their data/,
      () => readAsOptOut("Interesting. What data do you have on me?"),
    ],
    [
      "a click on the link as well",
      /more on record/,
      async () => {
        const who = await readAsOptOut();
        await stopContact(who.contact.id, who.contact.email, "unsubscribed", "link");
        return who;
      },
    ],
    [
      "the company's domain on the list",
      /more on record/,
      async () => {
        const who = await readAsOptOut();
        await suppress("domain", who.company.domain, "unsubscribed", "told");
        return who;
      },
    ],
    [
      "an earlier opt-out from the address they wrote from",
      /more on record/,
      () =>
        readAsOptOut(undefined, {
          from: "old@alias.example",
          before: () => suppress("email", "old@alias.example", "unsubscribed", "reply"),
        }),
    ],
    [
      "a colleague's address, whose own opt-out must not go with it",
      /somebody else on record/,
      async () => {
        const colleague = await lead();
        return readAsOptOut(undefined, { from: colleague.contact.email! });
      },
    ],
    [
      "our own decision before that",
      /more on record/,
      () =>
        readAsOptOut(undefined, {
          before: (w) => stopContact(w.contact.id, w.contact.email, "manual", "by a person"),
        }),
    ],
    [
      "a person who was told",
      /not this message/,
      async () => {
        const who = await lead();
        await stopWriting(who.reply!.id, "asked");
        return who;
      },
    ],
  ];
  for (const [name, why, make] of cases) {
    const who = await make();
    await assert.rejects(correctOptOut(who.reply!.id), why, name);
    assert.equal((await contactOf(who.contact.id)).status, "unsubscribed", name);
    assert.ok(await isSuppressed(who.contact.email!), name);
  }
  assert.equal((await openHandoffs()).length, 0);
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

test("whoever said not now at a company that is stopped since is nobody to come back to", async () => {
  const { raiseComeBack, listComeBacks, inboxCounts, listTodos } = await inbox();
  const { stopCompanyOutreach, clearCompanyStop } = await import("@/lib/server/growth/store/crm");
  const who = await lead({ comeBack: new Date(Date.now() - DAY) });
  const listed = async () => (await listComeBacks(view({}, { view: null }))).total;
  assert.deepEqual([(await inboxCounts()).due, await listed()], [1, 1]);

  await stopCompanyOutreach(who.company.id, "Someone there asked not to be contacted (reply)");
  assert.deepEqual([(await inboxCounts()).due, await listed()], [0, 0]);
  await assert.rejects(raiseComeBack(who.contact.id), /Outreach to Firm \d+ is stopped/);
  assert.ok((await contactOf(who.contact.id)).next_step_at, "the date is kept");

  // A to-do that was there before shows the stop, whatever it is about.
  await todo(who);
  await todo(who, "review");
  await todo(await lead());
  const { items } = await listTodos(view({}, { view: null, kind: null }));
  assert.deepEqual(
    items.map((t) => [t.handoff.kind, t.companyStop?.reason ?? null]),
    [
      ["reply_needed", "Someone there asked not to be contacted (reply)"],
      ["reply_needed", null],
      ["review", "Someone there asked not to be contacted (reply)"],
    ],
  );
  await clearCompanyStop(who.company.id);
  assert.equal(await listed(), 1);
});

test("another address they asked for answers at is shown with the reply and its to-do", async () => {
  const { getReply, listTodos } = await inbox();
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  const [who, plain] = [await lead(), await lead()];
  await todo(who);
  await todo(plain);
  await logEvent("email.reply", "A reply came in", {
    refType: "email",
    refId: who.reply!.id,
    data: { reply_to: "office@elsewhere.example" },
  });
  await logEvent("email.reply", "A reply came in", { refType: "email", refId: plain.reply!.id });
  assert.equal((await getReply(who.reply!.id))!.replyTo, "office@elsewhere.example");
  assert.equal((await getReply(plain.reply!.id))!.replyTo, null);
  const { items } = await listTodos(view({}, { view: null, kind: null }));
  assert.deepEqual(
    items.map((t) => t.replyTo),
    ["office@elsewhere.example", null],
  );
});

test("the Inbox names a mailbox that cannot be read, and not one that only cannot send", async () => {
  const { unreadableMailboxes } = await inbox();
  const { kvSet } = await import("@/lib/server/growth/db");
  assert.deepEqual(await unreadableMailboxes(), []);
  const trouble = { since: new Date().toISOString(), nextTry: null };
  await kvSet("mailbox:one@box.example:trouble", {
    ...trouble,
    reason: "Sending was refused",
    side: "send",
  });
  assert.deepEqual(await unreadableMailboxes(), []);
  await kvSet("mailbox:two@box.example:trouble:read", {
    ...trouble,
    reason: "The sign-in was refused",
    side: "read",
  });
  assert.deepEqual(
    (await unreadableMailboxes()).map((m) => [m.address, m.reason]),
    [["two@box.example", "The sign-in was refused"]],
  );
});
