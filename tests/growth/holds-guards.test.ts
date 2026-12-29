import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { getPool } from "@/lib/server/db";
import { describeDrafts, mustBe, reopenFailed } from "@/lib/server/growth/admin/emails";
import { endHold, holdKey } from "@/lib/server/growth/admin/holds";
import { dismissHandoff, reopenHandoff } from "@/lib/server/growth/admin/inbox";
import { q } from "@/lib/server/growth/db";
import { nextSendTime, sendDue } from "@/lib/server/growth/mail/sender";
import { purgeContacts } from "@/lib/server/growth/retention";
import { MIGRATIONS } from "@/lib/server/growth/schema";
import { postponeNewContact, upsertContact } from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { getSettings, saveSettings } from "@/lib/server/growth/store/settings";
import {
  A,
  clearMailTables,
  contactOf,
  DAY,
  draft,
  email,
  endMailTests,
  fake,
  mailboxRead,
  person,
  settings,
  startMailTests,
} from "./mail-fixtures";
import { briefFor } from "./stored-email";

/** Guards of the hold on a person that no other test notices. */

before(startMailTests);
beforeEach(async () => {
  await clearMailTables();
  // The panel reads the stored settings, the sender the ones it is given.
  const { sender, outreach, sending } = settings();
  await saveSettings({ sender, outreach: { ...outreach, llmReview: false }, sending });
});
after(endMailTests);

type Person = Awaited<ReturnType<typeof person>>;

const FOLLOW_UP =
  "Hi Test, one more thought on the support team. A short trial on last month's questions would show how many of them need nobody at all. Would that be useful to see?";
const inDays = (days: number) => new Date(Date.now() + days * DAY);
const OVER = "The wait for Test Person is over.";

/** Somebody whose first email left ten days ago. */
async function started(p?: Person): Promise<Person> {
  p ??= await person();
  await draft(p);
  await sendDue(settings(), { transport: fake().transport, mailboxes: [A] });
  await q("update growth.emails set sent_at = sent_at - interval '10 days' where contact_id = $1", [
    p.contact.id,
  ]);
  return p;
}

const followUp = (p: Person, over: Parameters<typeof draft>[1] = {}) =>
  draft(p, { step: 1, body_text: FOLLOW_UP, ...over });

/** The hold alone, on the person: the first thing a note stores, before it moves any email. */
const hold = (p: Person, until: Date) =>
  q("update growth.contacts set hold_until = $2, updated_at = now() where id = $1", [
    p.contact.id,
    until,
  ]);

const theyAreBack = async (p: Person) => endHold(p.contact.id, holdKey(await contactOf(p)));

/** Waits until a statement is held up by a lock. */
async function lockedOut() {
  for (let i = 0; i < 300; i++) {
    const [row] = await q<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
       where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (row.n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("nobody waits for the row");
}

test("migration 5 holds only somebody who still gets follow-ups, and only until a day ahead", async () => {
  const ahead = new Date(Date.now() + 9 * DAY);
  const over = new Date(Date.now() - DAY);
  /** Somebody written to five days ago who has said since that they are away. */
  const away = async (status: string, next: Date) => {
    const p = await person();
    await q(
      `update growth.contacts set status = $2, next_step_at = $3, last_contacted_at = now() - interval '5 days'
       where id = $1`,
      [p.contact.id, status, next],
    );
    await q(
      `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, classification, received_at)
       values ($1, $2, 'in', 'auto', 'Away', 'Away', 'received', 'out_of_office', now() - interval '1 day')`,
      [p.contact.id, p.company.id],
    );
    return p;
  };
  const waiting = await away("in_sequence", ahead);
  const answered = await away("replied", ahead);
  const missed = await away("in_sequence", over);

  // The schema is at its newest here, so only the part of the migration that fills the column is run again.
  const { sql } = MIGRATIONS.find((m) => m.id === 5)!;
  await q(sql.slice(sql.indexOf("update growth.contacts")));

  assert.deepEqual((await contactOf(waiting)).hold_until, ahead);
  assert.equal((await contactOf(answered)).hold_until, null, "they have answered since");
  assert.equal((await contactOf(missed)).hold_until, null, "a day that is over is not kept");
});

// ---------------------------------------------------------------------------------------------------------------------
// They are back

test("an approval that comes in while the wait is ended keeps a time to leave", async () => {
  const p = await started();
  const e = await followUp(p, { status: "pending_approval" });
  await hold(p, inDays(20));
  const key = holdKey(await contactOf(p));
  const db = await getPool().connect();
  let click: Promise<string>;
  try {
    await db.query("begin");
    await db.query(
      `update growth.emails set status = 'approved', approved_by = 'person', approved_body = body_text,
         send_after = $2 where id = $1`,
      [e.id, inDays(20)],
    );
    click = endHold(p.contact.id, key);
    await lockedOut();
    await db.query("commit");
  } finally {
    db.release();
  }
  const said = await click;
  assert.ok(said.startsWith(`${OVER} The follow-up you approved is no longer held back`), said);
  const { send_after } = await email(e);
  // The working hours here are all day, so that is now.
  assert.deepEqual(nextSendTime(await getSettings(), "US", send_after!), send_after);
  assert.ok(Math.abs(send_after!.getTime() - Date.now()) < 60_000, String(send_after));
});

test("They are back leaves a first email and its date alone", async () => {
  const p = await person();
  const first = await draft(p);
  // Its turn is in three days, and a note of two days comes in.
  await emails.postponeSend(first.id, inDays(3));
  await emails.postponeUnsent(p.contact.id, inDays(2));
  const { send_after } = await email(first);
  assert.equal(await theyAreBack(p), OVER);
  assert.deepEqual((await email(first)).send_after, send_after);
  const [event] = await q<{ data: object }>(
    "select data from growth.events where type = 'contact.back'",
  );
  assert.deepEqual(event.data, { moved: 0 });
});

test("somebody never written to is told of no next follow-up", async () => {
  const p = await person();
  // Offered to the agent again in a week, and away for longer.
  await postponeNewContact(p.contact.id, 7);
  await hold(p, inDays(20));
  assert.ok((await contactOf(p)).next_step_at);
  assert.equal(await theyAreBack(p), OVER);
});

test("an approved follow-up of the demo data is said to be never sent", async () => {
  const p = await started();
  await followUp(p);
  await q("update growth.companies set is_demo = true where id = $1", [p.company.id]);
  await hold(p, inDays(20));
  assert.equal(
    await theyAreBack(p),
    `${OVER} The follow-up you approved is no longer held back for them. It belongs to the demo data, so it is never sent.`,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// The hold where an email is stored, shown and counted

test("an approval keeps a hold that was stored after its send time was worked out", async () => {
  for (const edited of [false, true]) {
    const p = await started();
    const e = await followUp(p, { status: "pending_approval" });
    const workedOut = new Date();
    const until = inDays(20);
    await hold(p, until);
    const done = edited
      ? await emails.approveWithText(e.id, e, {
          subject: e.subject,
          body: e.body_text,
          guard: { ok: true, blocks: [], warnings: [] },
          sendAfter: workedOut,
        })
      : await emails.approveEmail(e.id, e, workedOut);
    assert.equal(done, true);
    assert.deepEqual((await email(e)).send_after, until, edited ? "edit and approve" : "approve");
  }
});

test("an email that misses its turn gets no date before the hold on the person", async () => {
  const p = await started();
  const e = await followUp(p);
  const until = inDays(20);
  await hold(p, until);
  await emails.postponeSend(e.id, inDays(1));
  assert.deepEqual((await email(e)).send_after, until);
});

test("the card names the email's own date when that is later than the hold", async () => {
  const p = await started();
  const e = await followUp(p, { status: "pending_approval", send_after: inDays(40) });
  await hold(p, inDays(20));
  const [card] = await describeDrafts(
    [await mustBe(e.id, ["pending_approval"])],
    await getSettings(),
  );
  assert.deepEqual(card.notBefore, e.send_after);
  assert.ok(card.notBefore! > inDays(39));
});

test("after Try again no date is named for a wait that is over", async () => {
  const p = await started();
  const e = await followUp(p);
  await emails.markFailed(e.id, "refused by the mail server");
  await hold(p, inDays(-1));
  assert.equal(
    await reopenFailed(e.id),
    "It waits under Needs approval again. It is sent once you approve it there.",
  );
});

test("a held follow-up that cannot go today takes no share of the mailbox limit", async () => {
  // A day ahead, at 01:00 in Britain and 20:00 the evening before in the United States. Mail leaves from 0 to 12 o'clock.
  const now = new Date(inDays(2).setUTCHours(1, 0, 0, 0));
  const hours = { windowStartHour: 0, windowEndHour: 12 };
  // Two emails a day, however long the mailbox has been writing.
  const s = settings({ ...hours, warmupStartCap: 2, warmupWeeklyStep: 0 });
  const away = await started();
  const held = await followUp(away);
  // Over in 23 hours, when the working day there has ended, so it goes the day after.
  await hold(away, new Date(now.getTime() + 23 * 3_600_000));
  const british = [await person({ country: "GB" }), await person({ country: "GB" })];
  for (const p of british) await draft(p);
  await mailboxRead([A.address], now);
  const { calls, transport } = fake();
  await sendDue(s, { transport, mailboxes: [A], now });
  assert.deepEqual(
    calls.map((c) => c.mail.to),
    british.map((p) => p.contact.email),
  );
  assert.equal((await email(held)).status, "approved");
});

test("a caller that names no states cannot reject an approved email", async () => {
  const p = await person();
  const e = await draft(p);
  assert.equal(await emails.rejectEmail(e.id, "Too long"), false);
  assert.equal((await email(e)).status, "approved");
});

test("an answer without research of its own is shown no newer research", async () => {
  const p = await started();
  const answer = await draft(p, { kind: "reply", step: null, status: "pending_approval" });
  assert.equal(answer.research_brief_id, null);
  await briefFor({ contact_id: p.contact.id, company_id: p.company.id });
  const [card] = await describeDrafts(
    [await mustBe(answer.id, ["pending_approval"])],
    await getSettings(),
  );
  assert.equal(card.newerBrief, null);
});

// ---------------------------------------------------------------------------------------------------------------------
// The daily clean-up

test("the clean-up keeps the date of a finished person only for a rehearsal that can still be undone", async () => {
  /** Somebody with the hold of a note, and one email of ours in a given state. */
  const held = async (
    status: string,
    mail: { status: string; transport: string; kind?: "reply" },
  ) => {
    const p = await person();
    const e = await draft(p, mail.kind ? { kind: "reply", step: null } : {});
    await q("update growth.emails set status = $2, transport = $3, sent_at = now() where id = $1", [
      e.id,
      mail.status,
      mail.transport,
    ]);
    await q("update growth.contacts set status = $2, hold_until = $3 where id = $1", [
      p.contact.id,
      status,
      inDays(20),
    ]);
    return p;
  };
  const rehearsed = await held("finished", { status: "sent", transport: "dry_run" });
  // Beside somebody with a rehearsal: it says nothing about anybody else.
  const emptied = {
    "finished by a real email": await held("finished", { status: "sent", transport: "smtp" }),
    "finished, only an answer rehearsed": await held("finished", {
      status: "sent",
      transport: "dry_run",
      kind: "reply",
    }),
    "finished, the rehearsal undone": await held("finished", {
      status: "cancelled",
      transport: "dry_run",
    }),
    "unsubscribed after a rehearsal": await held("unsubscribed", {
      status: "sent",
      transport: "dry_run",
    }),
  };
  await purgeContacts(await getSettings());
  assert.ok((await contactOf(rehearsed)).hold_until);
  for (const [what, p] of Object.entries(emptied))
    assert.equal((await contactOf(p)).hold_until, null, what);
});

// ---------------------------------------------------------------------------------------------------------------------
// A dismissed note that is opened again

test("a note is counted on the connection that holds the lock, so a busy pool does not stop it", async () => {
  await saveSettings({ outreach: { namedContacts: true, maxContactsPerCompany: 2 } });
  const { company } = await person();
  const { contact } = await upsertContact({
    company_id: company.id,
    full_name: "Sample Person",
    linkedin_url: "https://www.linkedin.com/in/sample-person",
  });
  const about = { contact_id: contact.id, company_id: company.id };
  const note = await emails.createHandoff({
    ...about,
    kind: "linkedin_touch",
    title: "About Sample Person",
    brief: "Why now",
    draft: "Hi, I read about the open roles in your support team and would be glad to connect.",
    research_brief_id: (await briefFor(about)).id,
  });
  await dismissHandoff(note.id);
  // All connections of the pool but one are in use.
  const pool = getPool();
  const others = await Promise.all(
    Array.from({ length: pool.options.max - 1 }, () => pool.connect()),
  );
  try {
    assert.match(await reopenHandoff(note.id), /^Back in To do/);
  } finally {
    for (const client of others) client.release();
  }
});
