import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mergeSettings, type Settings } from "@/lib/growth/settings";
import type { Company, Contact, GrowthEvent } from "@/lib/growth/types";
import { q } from "@/lib/server/growth/db";
import { disclosure, withoutDisclosure } from "@/lib/server/growth/mail/compose";
import type { fetchNew } from "@/lib/server/growth/mail/imap";
import { ingest, pollInboxes } from "@/lib/server/growth/mail/inbound";
import { sendDue } from "@/lib/server/growth/mail/sender";
import { sendSmtp } from "@/lib/server/growth/mail/smtp";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { listEvents, logEvent } from "@/lib/server/growth/store/runs";
import {
  A,
  B,
  backdate,
  BODY,
  box,
  clearMailTables,
  contactOf,
  DAY,
  draft,
  email,
  endMailTests,
  fake,
  inbound,
  incoming,
  inSequence,
  person,
  report,
  settings,
  smtpServer,
  startMailTests,
} from "./mail-fixtures";

/** What happens around a send: who approved it, answers and limits, failures, colleagues and rehearsals. */

before(startMailTests);
beforeEach(clearMailTables);
after(endMailTests);

type Person = { company: Company; contact: Contact };

const events = (type: string): Promise<GrowthEvent[]> => listEvents({ types: [type] });
const send = (t: ReturnType<typeof fake>, s: Settings = settings(), mailboxes = [A]) =>
  sendDue(s, { transport: t.transport, mailboxes });

/** A message from someone in the pipeline to one mailbox, and the approved answer to it. */
async function answerTo(p: Person, mailbox = A.address) {
  const question = incoming(p.contact.email!, { to: mailbox, subject: "Question" });
  await ingest(question, report());
  return draft(p, {
    kind: "reply",
    step: null,
    subject: "Re: Question",
    in_reply_to: question.messageId,
  });
}

/** Makes an email look as if its function had been killed while sending it, some minutes ago. */
const interrupt = (id: number, minutes: number) =>
  q(
    `update growth.emails set status = 'sending', attempts = 1, transport = 'smtp', from_addr = $3,
       updated_at = now() - make_interval(mins => $2) where id = $1`,
    [id, minutes, A.address],
  );

// ---------------------------------------------------------------------------------------------------------------------
// Who approved, and the line about the AI assistant

test("only a person approves: no email is stored as approved, and the approval names a person", async () => {
  const p = await person();
  await assert.rejects(
    emails.createOutbound({
      contact_id: p.contact.id,
      company_id: p.company.id,
      step: 0,
      subject: "Your open roles",
      body_text: BODY,
      to_addr: p.contact.email!,
      // As code that the types do not reach might ask for it.
      status: "approved" as "blocked",
      research_brief_id: null,
      guard: { ok: true, blocks: [], warnings: [] },
    }),
    /cannot be stored as "approved": a person approves it/,
  );
  assert.equal((await q("select 1 from growth.emails")).length, 0);
  const waiting = await draft(p, { status: "pending_approval" });
  assert.equal(waiting.approved_by, null);
  assert.equal(await emails.approveEmail(waiting.id, waiting, null), true);
  assert.equal((await email(waiting)).approved_by, "person");
});

test("the AI line opens the emails the setting asks for, and only the text that is sent", async () => {
  const LINE =
    /^This email was written by an AI assistant working for Linwerk\. A person is responsible for what it sends\.\n\nHi Test, a short note\. .+\?\n\nTest Sender\n/;
  const PLAIN = /^Hi Test, a short note\. .+\?\n\nTest Sender\n/;
  // Emails sent before a person approved each one may carry "auto" or "bulk"; the line they had is worked out as then.
  for (const [aiDisclosure, unread, byPerson] of [
    ["auto_only", true, PLAIN],
    ["always", true, LINE],
    ["never", false, PLAIN],
  ] as const) {
    const read = await person();
    const approved = await draft(read);
    assert.equal((await email(approved)).body_text, BODY);

    const t = fake();
    const s = mergeSettings(settings(), { sender: { aiDisclosure } });
    assert.equal((await send(t, s)).sent, 1);
    const [{ mail }] = t.calls;
    assert.match(mail.text, byPerson, `${aiDisclosure}, approved by a person`);
    assert.match(withoutDisclosure(mail.text), PLAIN);
    for (const by of ["auto", "bulk"] as const) assert.equal(disclosure(s, by) !== null, unread);
  }
  assert.equal(settings().sender.aiDisclosure, "auto_only", "the default");
});

test("an answer carries the AI line only when the settings ask for it on every email", async () => {
  await answerTo(await person());
  const t = fake();
  await send(t);
  await answerTo(await person());
  await send(t, mergeSettings(settings(), { sender: { aiDisclosure: "always" } }));
  assert.match(t.calls[0].mail.text, /^Hi Test/);
  assert.match(t.calls[1].mail.text, /^This email was written by an AI assistant/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Answers are not cold email

test("an answer goes out at night, past the cap and the gap, while cold emails wait", async () => {
  const t = fake();
  const s = settings({
    warmupStartCap: 1,
    minGapSeconds: 3600,
    windowStartHour: 8,
    windowEndHour: 16,
    weekdaysOnly: true,
  });
  const first = await person();
  await draft(first);
  await send(t); // uses up the one email of the day, and starts the gap
  const cold = await draft(await person());
  const warm = await answerTo(await person());
  const now = new Date("2030-01-05T23:00:00Z"); // a Saturday night
  await q(`update growth.emails set sent_at = $1 where sent_at is not null`, [now]);
  const r = await sendDue(s, { transport: t.transport, mailboxes: [A], now });
  assert.equal(r.sent, 1);
  assert.equal((await email(warm)).status, "sent");
  assert.equal((await email(cold)).status, "approved");
});

test("an answer is not hidden behind a long queue of cold emails, nor held by the domain limit", async () => {
  const t = fake();
  const known = await person();
  await draft(known); // written before the others, so it goes before them
  for (let i = 0; i < 6; i += 1) await draft(await person(), { send_after: new Date() });
  await sendDue(settings(), { transport: t.transport, mailboxes: [A], limit: 1 });
  assert.equal(t.calls[0].mail.to, known.contact.email, "their domain has had its email today");

  const warm = await answerTo(known);
  const capped = settings({ warmupStartCap: 1 });
  const r = await sendDue(capped, { transport: t.transport, mailboxes: [A], limit: 5 });
  assert.equal(r.sent, 1);
  assert.equal((await email(warm)).status, "sent");
});

test("an answer still obeys the switches, the suppression list and its own mailbox", async () => {
  const t = fake();
  const p = await person();
  const e = await answerTo(p, B.address);
  await send(t, { ...settings(), killSwitch: true }, [A, B]);
  await send(t, settings({ mode: "off" }), [A, B]);
  assert.equal(t.calls.length, 0);

  // Their mailbox is down: the answer waits for it and does not come from an address they never wrote to.
  const down = fake((mail) =>
    mail.to === p.contact.email ? Object.assign(new Error("down"), { command: "CONN" }) : null,
  );
  await send(down, settings(), [A, B]);
  assert.deepEqual(
    down.calls.map((c) => c.box),
    [B.address],
  );
  assert.equal((await email(e)).status, "approved");

  await q(`update growth.emails set send_after = now() where id = $1`, [e.id]);
  await crm.suppress("email", p.contact.email!, "manual");
  assert.equal((await send(t, settings(), [A, B])).cancelled, 1);
  assert.equal(t.calls.length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// One person answers for the company

test("when one person answers, their colleagues' sequences stop and the event says why", async () => {
  const domain = "shared.example";
  const writer = await person({ domain });
  const midway = await person({ domain });
  const fresh = await person({ domain });
  const elsewhere = await inSequence();
  await draft(writer);
  await draft(midway);
  const t = fake();
  await send(t, settings({ maxPerCompanyDomainPerDay: 5 }));
  assert.equal((await contactOf(midway)).status, "in_sequence");
  const next = await draft(midway, { step: 1, send_after: new Date(Date.now() + DAY) });
  const unread = await draft(fresh, { status: "pending_approval" });
  const sentBefore = t.calls.length;

  const m = incoming(writer.contact.email!);
  await ingest(m, report());
  await ingest(m, report());

  assert.equal((await contactOf(writer)).status, "replied");
  for (const p of [midway, fresh]) {
    const k = await contactOf(p);
    assert.deepEqual([k.status, k.next_step_at], ["finished", null]);
  }
  for (const e of [next, unread]) {
    const { status, reject_reason } = await email(e);
    assert.equal(status, "cancelled");
    assert.match(reject_reason!, /colleague/i);
  }
  const [event, ...more] = await events("company.sequences_stopped");
  assert.equal(more.length, 0);
  assert.equal(event.ref_id, writer.company.id);
  assert.match(
    event.summary,
    /^Somebody there answered.+ at Test Company \d+: follow-ups stopped for 2 people, 2 unsent emails/,
  );
  assert.deepEqual(event.data.stopped, [
    { id: midway.contact.id, was: "in_sequence" },
    { id: fresh.contact.id, was: "new" },
  ]);

  // A draft an agent was writing at that moment does not slip through either.
  const late = await draft(fresh);
  await send(t);
  assert.equal((await email(late)).status, "cancelled");
  assert.equal(t.calls.length, sentBefore);
  assert.deepEqual(await crm.contactsForFollowUp(10), []);
  assert.equal((await contactOf(elsewhere)).status, "in_sequence", "other companies go on");
  assert.equal((await email(elsewhere.next)).status, "approved");
});

test("an opt-out stops the colleagues too; an absence note and an answer to a colleague do not", async () => {
  const domain = "shared.example";
  const [writer, colleague, talking] = [
    await person({ domain }),
    await person({ domain }),
    await person({ domain }),
  ];
  await crm.setContactStatus(talking.contact.id, "replied");
  const answer = await draft(talking, { kind: "reply", step: null });
  await ingest(incoming(writer.contact.email!, { subject: "Automatic reply: away" }), report());
  assert.equal((await contactOf(colleague)).status, "new");
  await ingest(incoming(writer.contact.email!, { text: "unsubscribe" }), report());
  assert.equal((await contactOf(colleague)).status, "finished");
  assert.equal(await crm.isSuppressed(colleague.contact.email!), null);
  assert.equal((await contactOf(talking)).status, "replied");
  assert.equal((await email(answer)).status, "approved");
});

test("a further message does not erase that someone was interested or said no", async () => {
  for (const status of ["interested", "not_interested"] as const) {
    const p = await person();
    await crm.setContactStatus(p.contact.id, status);
    await ingest(incoming(p.contact.email!), report());
    assert.equal((await contactOf(p)).status, status);
    await crm.resumeSequence(p.contact.id, 3);
    assert.equal((await contactOf(p)).status, status, "and the sequence does not start again");
    const back = await crm.setComeBackDate(p.contact.id, 30);
    assert.equal(back === null, status === "not_interested", "no return to someone who said no");
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Counting

test("a bounce uses up its place in the day's cap and in the domain's limit", async () => {
  const domain = "shared.example";
  const gone = await person({ domain });
  await draft(gone);
  const waiting = await draft(await person({ domain }));
  await draft(await person());
  const refuse = fake((mail) =>
    mail.to === gone.contact.email
      ? Object.assign(new Error("No such user"), {
          command: "RCPT TO",
          responseCode: 550,
          response: "550 5.1.1 No such user",
        })
      : null,
  );
  const capped = settings({ warmupStartCap: 2 });
  const r = await send(refuse, capped);
  assert.deepEqual([r.failed, r.postponed, r.sent], [1, 1, 1]);
  assert.equal((await contactOf(gone)).status, "bounced");
  assert.equal((await email(waiting)).status, "approved", "the domain has had its email today");

  // The bounce and the one sent are the two of the day.
  await draft(await person());
  assert.equal((await send(refuse, capped)).sent, 0);
  const since = new Date(Date.now() - DAY);
  assert.equal((await emails.mailboxUsage(A.address, since)).sent, 2);
  assert.equal(await emails.sentToDomainSince(domain, since), 1);
  await backdate(2);
  assert.equal((await emails.mailboxUsage(A.address, since)).sent, 0);
  assert.equal(await emails.sentToDomainSince(domain, since), 0);
});

test("drafts waiting for approval do not cancel an approved first email", async () => {
  const domain = "shared.example";
  const chosen = await person({ domain });
  const e = await draft(chosen);
  for (let i = 0; i < 3; i += 1)
    await draft(await person({ domain }), { status: "pending_approval" });
  const { id } = chosen.company;
  assert.equal(await crm.contactedAtCompany(id, chosen.contact.id), 0);
  assert.equal(await crm.contactedAtCompany(id, chosen.contact.id, { drafts: true }), 3);
  assert.equal((await send(fake())).sent, 1);
  assert.equal((await email(e)).status, "sent");
  assert.equal(await crm.contactedAtCompany(id), 1);

  // Approved ones count, so a third person is not written to when the limit is two.
  const two = [await draft(await person({ domain })), await draft(await person({ domain }))];
  const r = await send(fake(), settings({ maxPerCompanyDomainPerDay: 9 }));
  assert.deepEqual([r.sent, r.cancelled], [1, 1]);
  assert.deepEqual((await Promise.all(two.map(email))).map((x) => x.status).sort(), [
    "cancelled",
    "sent",
  ]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Failures

test("a message the server refuses for good is failed at once, and the next one is not used up as well", async () => {
  const server = await smtpServer({ end: "554 5.6.0 Message rejected" });
  try {
    const p = await person();
    const [e, second] = [await draft(p), await draft(await person())];
    const r = await sendDue(settings(), {
      transport: sendSmtp,
      mailboxes: [box("a", server.port)],
    });
    assert.equal(r.failed, 2);
    const { status, error, attempts } = await email(e);
    assert.deepEqual([status, attempts], ["failed", 1]);
    assert.match(error!, /554 5\.6\.0 Message rejected/);
    // Two different emails in a row: it may as well be the mailbox, so that one waits unharmed.
    const waiting = await email(second);
    assert.deepEqual([waiting.status, waiting.attempts], ["approved", 0]);
    assert.equal(await crm.isSuppressed(p.contact.email!), null);
    assert.equal((await contactOf(p)).status, "new");
    const logged = await events("email.failed");
    assert.deepEqual(
      logged.map((x) => x.ref_id),
      [e.id],
    );
    assert.match(logged[0].summary, /refused by the mail server/);
  } finally {
    await server.close();
  }
});

test("an email that is put off every time is given up after a day of tries, not after an hour", async () => {
  const e = await draft(await person());
  const t = fake(() =>
    Object.assign(new Error("Greylisted, try again later"), {
      command: "RCPT TO",
      responseCode: 451,
      response: "451 4.7.1 Greylisted, try again later",
    }),
  );
  const start = Date.now();
  let at = start;
  const waits: number[] = [];
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    await sendDue(settings(), { transport: t.transport, mailboxes: [A], now: new Date(at) });
    const { status, attempts, send_after } = await email(e);
    assert.equal(status, attempt < 8 ? "approved" : "failed", `attempt ${attempt}`);
    assert.equal(attempts, attempt);
    assert.equal((await events("email.failed")).length, attempt < 8 ? 0 : 1);
    if (attempt === 8) break;
    waits.push((send_after!.getTime() - at) / 60_000);
    at = send_after!.getTime();
    await q(`update growth.emails set send_after = now() where id = $1`, [e.id]);
  }
  assert.deepEqual(waits, [15, 30, 60, 120, 240, 480, 720]);
  assert.ok(at - start >= DAY);
  assert.equal(t.calls.length, 8);
  assert.match((await email(e)).error!, /Greylisted/);
  assert.match((await events("email.failed"))[0].summary, /given up after 8 attempts/);
  assert.equal((await q(`select 1 from growth.kv where key like 'email:%'`)).length, 0);
});

test("an interrupted send is not sent again, and the sequence goes on", async () => {
  const p = await inSequence();
  const { next } = p;
  const t = fake();
  await interrupt(next.id, 5);
  await send(t);
  assert.equal((await email(next)).status, "sending", "it may still be under way");

  await interrupt(next.id, 25);
  // Settled even while sending is off, so that a stopped system does not hide it.
  await send(t, settings({ mode: "off" }));
  await send(t);
  assert.equal(t.calls.length, 0);
  const lost = await email(next);
  assert.equal(lost.status, "failed");
  assert.match(lost.error!, /interrupted; it is unknown whether the message left; not retried/);
  const contact = await contactOf(p);
  assert.deepEqual([contact.status, contact.sequence_step], ["in_sequence", 2]);
  const due = Date.now() - 25 * 60_000 + 6 * DAY; // the third touch comes six days after the second
  assert.ok(Math.abs(contact.next_step_at!.getTime() - due) < 60_000);
  const [event, ...more] = await events("email.failed");
  assert.equal(more.length, 0);
  assert.equal(event.ref_id, next.id);

  // It may have arrived, so it counts like one that did.
  const since = new Date(Date.now() - DAY);
  assert.equal((await emails.mailboxUsage(A.address, since)).sent, 2);
  assert.equal(await emails.sentToDomainSince(p.company.domain, since), 2);

  await draft(p, { step: 2, subject: "Last note" });
  await backdate(7);
  assert.equal((await send(t)).sent, 1);
  assert.equal((await contactOf(p)).status, "finished");
});

test("an interrupted answer does not move anyone along, and demo data is left as it is", async () => {
  const p = await person();
  const e = await answerTo(p);
  await interrupt(e.id, 25);
  const demo = await person();
  const shown = await draft(demo);
  await q(`update growth.companies set is_demo = true where id = $1`, [demo.company.id]);
  await interrupt(shown.id, 25);
  await send(fake());
  assert.equal((await email(e)).status, "failed");
  assert.deepEqual(
    [(await contactOf(p)).status, (await contactOf(p)).sequence_step],
    ["replied", 0],
  );
  assert.equal((await email(shown)).status, "sending");
});

test("an interrupted rehearsal is simply repeated", async () => {
  const p = await person();
  const e = await draft(p);
  await interrupt(e.id, 25);
  await q(`update growth.emails set transport = 'dry_run' where id = $1`, [e.id]);
  const r = await sendDue(settings({ mode: "dry_run" }), { mailboxes: [] });
  assert.equal(r.sent, 1);
  assert.equal((await contactOf(p)).sequence_step, 1);
  assert.equal((await events("email.failed")).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// A message that cannot be filed

test("a message that fails on two reads is skipped, by name, and the cursor moves on", async () => {
  const p = await inSequence();
  const broken = { ...incoming(p.contact.email!, { date: new Date("nonsense") }), uid: 41 };
  const later = { ...incoming(p.contact.email!, { date: new Date("nonsense") }), uid: 42 };
  const mails = [broken];
  const cursor = { uidValidity: "1", lastUid: 45 };
  const fetch: typeof fetchNew = async () => ({ mails, cursor });
  const read = () => pollInboxes({ mailboxes: [A], fetch });
  const held = async () =>
    (await q(`select 1 from growth.kv where key = 'imap:a@outreach.example'`)).length === 0;

  assert.equal((await read()).errors.length, 1);
  assert.equal(await held(), true);
  assert.equal((await events("mailbox.skipped")).length, 0);
  mails.push(later); // arrives in between and has its own two reads
  assert.equal((await read()).errors.length, 1);
  const skipped = await events("mailbox.skipped");
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].summary, /a@outreach\.example \(UID 41\)/);
  assert.deepEqual([skipped[0].data.mailbox, skipped[0].data.uid], [A.address, 41]);
  assert.equal(await held(), true, "the second one is still being tried");

  assert.deepEqual((await read()).errors, []);
  assert.deepEqual(
    (await events("mailbox.skipped")).map((e) => e.data.uid),
    [42, 41],
  );
  assert.equal(await held(), false);
  assert.equal((await inbound()).length, 0);
});

test("a message that is filed after a failure starts from zero, and so does a renumbered mailbox", async () => {
  const p = await inSequence();
  const bad = () => ({ ...incoming(p.contact.email!, { date: new Date("nonsense") }), uid: 7 });
  let mail = bad();
  let uidValidity = "1";
  const fetch: typeof fetchNew = async () => ({
    mails: [mail],
    cursor: { uidValidity, lastUid: 7 },
  });
  const read = async () => (await pollInboxes({ mailboxes: [A], fetch })).errors.length;
  assert.equal(await read(), 1);
  uidValidity = "2";
  assert.equal(await read(), 1, "UID 7 is another message now");
  mail = { ...bad(), date: new Date() };
  assert.equal(await read(), 0);
  mail = bad();
  assert.equal(await read(), 1);
  assert.equal((await events("mailbox.skipped")).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// Suppressed domains

test("a suppressed domain covers its subdomains, not its parent and not a look-alike", async () => {
  await crm.suppress("domain", "example.com", "manual");
  await crm.suppress("domain", "team.other.example", "manual");
  for (const [address, covered] of [
    ["a@example.com", true],
    ["a@mail.example.com", true],
    ["a@x.mail.example.com", true],
    ["a@notexample.com", false],
    ["a@example.com.other.example", false],
    ["a@example.co", false],
    ["a@other.example", false],
    ["a@team.other.example", true],
  ] as const) {
    assert.equal((await crm.isSuppressed(address)) !== null, covered, address);
    const domain = address.split("@")[1];
    assert.deepEqual((await crm.knownDomains([domain])).suppressed, covered ? [domain] : []);
  }

  const inside = await draft(await person({ domain: "mail.example.com" }));
  const outside = await draft(await person({ domain: "notexample.com" }));
  assert.equal(await emails.cancelUnsentForDomain("example.com", "The company asked"), 1);
  assert.equal((await email(inside)).status, "cancelled");
  assert.equal((await email(outside)).status, "approved");
});

// ---------------------------------------------------------------------------------------------------------------------
// From a rehearsal to the real thing

test("going live undoes a rehearsal, so nobody gets a follow-up to an email that never left", async () => {
  const rehearse = settings({ mode: "dry_run", maxPerCompanyDomainPerDay: 9 });
  const untouched = await inSequence(); // really written to, before any rehearsal

  // Someone whose first email was real and whose second is rehearsed goes back to the second, not to the start.
  const mixed = await inSequence();
  await q(`update growth.emails set send_after = now() where id = $1`, [mixed.next.id]);
  await sendDue(rehearse, { mailboxes: [] });
  assert.equal((await contactOf(mixed)).sequence_step, 2);

  const p = await person();
  const first = await draft(p);
  const done = await person();
  await draft(done);
  await sendDue(rehearse, { mailboxes: [] });
  for (const step of [1, 2]) {
    await draft(done, { step });
    await sendDue(rehearse, { mailboxes: [] });
  }
  assert.equal((await contactOf(done)).status, "finished");
  // A LinkedIn note that a person sent has reached somebody at the company, rehearsal or not.
  const noted = await person();
  await draft(noted);
  await sendDue(rehearse, { mailboxes: [] });
  const note = await emails.createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    contact_id: noted.contact.id,
    company_id: noted.company.id,
    title: "LinkedIn note",
    brief: "",
  });
  await emails.closeHandoff(note.id, "done");
  // Someone who opted out during the rehearsal stays out.
  const out = await person();
  await draft(out);
  await sendDue(rehearse, { mailboxes: [] });
  await crm.setContactStatus(out.contact.id, "unsubscribed");

  const followUp = await draft(p, { step: 1, subject: "Following up" });
  const unread = await draft(p, { step: 2, status: "pending_approval" });
  const t = fake();
  assert.equal((await send(t)).sent, 0);
  assert.equal(t.calls.length, 0);

  const cancelled = await email(first);
  assert.deepEqual([cancelled.status, cancelled.sent_at], ["cancelled", null]);
  assert.match(cancelled.reject_reason!, /never left/);
  for (const x of [p, done]) {
    const k = await contactOf(x);
    assert.deepEqual(
      [k.status, k.sequence_step, k.next_step_at, k.last_contacted_at],
      ["new", 0, null, null],
    );
  }
  for (const e of [followUp, unread]) assert.equal((await email(e)).status, "cancelled");
  const offered = (await crm.contactsForFirstTouch(0, 10)).map((x) => x.contact.id);
  assert.deepEqual(offered.sort(), [p.contact.id, done.contact.id, noted.contact.id].sort());

  const back = await contactOf(mixed);
  assert.deepEqual([back.status, back.sequence_step], ["in_sequence", 1]);
  assert.ok(Math.abs(back.next_step_at!.getTime() - (Date.now() + 4 * DAY)) < 60_000);
  assert.equal((await contactOf(untouched)).sequence_step, 1);
  assert.equal((await email(untouched.next)).status, "approved");
  assert.equal((await contactOf(out)).status, "unsubscribed");

  // A company is "contacted" once an email has really left.
  const stage = async (x: { company: { id: number } }) =>
    (await crm.getCompany(x.company.id))!.stage;
  assert.deepEqual(await Promise.all([p, done, mixed, noted].map(stage)), [
    "qualified",
    "qualified",
    "contacted",
    "contacted",
  ]);

  const [event, ...more] = await events("sending.rehearsal_reset");
  assert.equal(more.length, 0);
  assert.match(
    event.summary,
    /7 rehearsed emails no longer count as sent, and 4 contacts went back/,
  );
  assert.deepEqual(event.data, { emails: 7, answers: 0, contacts: 4, followUps: 2 });

  // The first real email is a first email, and the reset is not repeated.
  const real = await draft(p);
  assert.equal((await send(t)).sent, 1);
  assert.equal(t.calls[0].mail.inReplyTo, null);
  assert.equal((await email(real)).transport, "smtp");
  assert.equal((await events("sending.rehearsal_reset")).length, 1);
});

test("a follow-up to someone who was never written to is withdrawn", async () => {
  const e = await draft(await person(), { step: 1 });
  const t = fake();
  assert.equal((await send(t)).cancelled, 1);
  assert.equal(t.calls.length, 0);
  assert.match((await email(e)).reject_reason!, /email before this one has not been sent/);
});

/** An approved answer whose Inbox task was closed by approving it, as the panel does. Returns the task's state. */
async function closeTask(p: Person, answerId: number) {
  const task = await emails.createHandoff({
    kind: "reply_needed",
    contact_id: p.contact.id,
    company_id: p.company.id,
    title: "Answer them",
    brief: "",
  });
  await emails.closeHandoff(task.id, "done");
  await logEvent("handoff.closed", "Answered: Answer them", {
    refType: "handoff",
    refId: task.id,
    data: { outcome: "answered", answer_id: answerId },
  });
  return async () =>
    (await q<{ status: string }>(`select status from growth.handoffs where id = $1`, [task.id]))[0]
      .status;
}

test("a rehearsed answer opens its task again, unless its writer has said no since", async () => {
  const [waits, left] = [await person(), await person()];
  const open = await closeTask(waits, (await answerTo(waits)).id);
  const closed = await closeTask(left, (await answerTo(left)).id);
  await sendDue(settings({ mode: "dry_run" }), { mailboxes: [] });
  await crm.setContactStatus(left.contact.id, "unsubscribed");
  await send(fake());
  assert.deepEqual([await open(), await closed()], ["open", "done"]);
  const [event, ...more] = await events("handoff.reopened");
  assert.equal(more.length, 0);
  assert.match(event.summary, /did not reach them: Answer them/);
});

test("an answer that is withdrawn or bounces opens its task again; an objection does not", async () => {
  // Their address turned out to be dead before the answer left.
  const dead = await person();
  const withdrawn = await answerTo(dead);
  const first = await closeTask(dead, withdrawn.id);
  await crm.setEmailStatus(dead.contact.id, "bounced");
  // The answer itself is refused.
  const gone = await person();
  const refused = await answerTo(gone);
  const second = await closeTask(gone, refused.id);
  // They objected in the meantime, by address only or by status.
  const objected = [];
  for (const how of ["unsubscribed", "manual"]) {
    const p = await person();
    objected.push(await closeTask(p, (await answerTo(p)).id));
    await crm.suppress("email", p.contact.email!, how);
  }
  await send(
    fake(() =>
      Object.assign(new Error("No such user"), {
        command: "RCPT TO",
        responseCode: 550,
        response: "550 5.1.1 No such user",
      }),
    ),
  );
  assert.equal((await email(withdrawn)).status, "cancelled");
  assert.equal((await email(refused)).status, "bounced");
  assert.deepEqual([await first(), await second()], ["open", "open"]);
  for (const task of objected) assert.equal(await task(), "done");
  const told = await events("email.withdrawn");
  assert.equal(told.length, 3);
  assert.match(told[0].summary, /^Reply to Test Person at .+ is withdrawn: /);
});

test("withdrawing what is unsent opens the task of an answer only when it is asked to", async () => {
  const p = await person();
  const task = await closeTask(p, (await answerTo(p)).id);
  assert.equal(await emails.cancelUnsent(p.contact.id, "unsubscribed"), 1);
  assert.equal(await task(), "done");
  const other = await person();
  const theirs = await closeTask(other, (await answerTo(other)).id);
  await draft(other, { status: "pending_approval" });
  assert.equal(await emails.cancelUnsent(other.contact.id, "bounced", { reopen: true }), 2);
  assert.equal(await theirs(), "open");
  assert.equal(await emails.reopenAnswerTasks([]), 0);
});

test("an answer that was only rehearsed is named in the event, and its writer is not put back", async () => {
  const p = await person();
  await answerTo(p);
  await sendDue(settings({ mode: "dry_run" }), { mailboxes: [] });
  await send(fake());
  const [event] = await events("sending.rehearsal_reset");
  assert.deepEqual(event.data, { emails: 1, answers: 1, contacts: 0, followUps: 0 });
  assert.match(event.summary, /1 of the emails answered someone who wrote to us/);
  assert.equal((await contactOf(p)).status, "replied");
});
