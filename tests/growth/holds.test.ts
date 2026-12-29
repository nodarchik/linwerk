import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { STOPPED } from "@/lib/growth/compliance";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { getPool } from "@/lib/server/db";
import { outreachRun } from "@/lib/server/growth/agents/outreach";
import {
  approveDraft,
  approveEdited,
  describeDrafts,
  mustBe,
  reopenFailed,
  textKey,
} from "@/lib/server/growth/admin/emails";
import { endHold, holdAhead, holdKey } from "@/lib/server/growth/admin/holds";
import { messageTargets } from "@/lib/server/growth/admin/pipeline";
import { q } from "@/lib/server/growth/db";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { ingest } from "@/lib/server/growth/mail/inbound";
import { nextSendTime, sendDue, type SendOptions } from "@/lib/server/growth/mail/sender";
import { dayIn, slotsOn } from "@/lib/server/growth/orchestrator/planner";
import { erasePerson, purgeContacts } from "@/lib/server/growth/retention";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { getSettings, saveSettings, type SettingsPatch } from "@/lib/server/growth/store/settings";
import {
  A,
  backdate,
  clearMailTables,
  contactOf,
  DAY,
  draft,
  email,
  endMailTests,
  fake,
  incoming,
  mailboxRead,
  person,
  report,
  settings,
  startMailTests,
} from "./mail-fixtures";
import { storeEmail } from "./stored-email";

/**
 * A hold on a person (they are away, or a server sent the last email back) is obeyed at the moment of sending, whatever
 * date the follow-up itself carries, and it goes when nobody needs it any more.
 */

before(startMailTests);
beforeEach(async () => {
  await clearMailTables();
  // The panel reads the stored settings, the sender the ones it is given.
  const { sender, outreach, sending } = settings();
  await saveSettings({ sender, outreach: { ...outreach, llmReview: false }, sending });
});
after(endMailTests);

type Person = { company: Company; contact: Contact };

const FOLLOW_UP =
  "Hi Test, one more thought on the support team. A short trial on last month's questions would show how many of them need nobody at all. Would that be useful to see?";
const inDays = (days: number) => new Date(Date.now() + days * DAY);
const near = (at: Date | null | undefined, days: number, what = "") =>
  assert.ok(
    at && Math.abs(at.getTime() - inDays(days).getTime()) < 60_000,
    `${what} ${String(at)} is not in ${days} days`,
  );

/** A person whose first email left ten days ago, so that the follow-up is due. */
async function started(): Promise<Person> {
  const p = await person();
  await draft(p);
  await tick();
  await q("update growth.contacts set next_step_at = now() where id = $1", [p.contact.id]);
  await q("update growth.emails set sent_at = sent_at - interval '10 days' where contact_id = $1", [
    p.contact.id,
  ]);
  return p;
}

const followUp = (p: Person, over: Parameters<typeof draft>[1] = {}) =>
  draft(p, { step: 1, body_text: FOLLOW_UP, ...over });

/** Their server says that they are away for so many days. */
const away = (p: Person, days: number) =>
  ingest(
    incoming(p.contact.email!, {
      subject: "Out of office",
      text: `I am on leave until ${inDays(days).toISOString().slice(0, 10)}.`,
    }),
    report(),
  );

/** One turn of the sender. Returns the addresses that were written to. */
async function tick(o: SendOptions = {}): Promise<string[]> {
  const { calls, transport } = fake();
  await sendDue(settings(), { transport, mailboxes: [A], ...o });
  return calls.map((c) => c.mail.to);
}

const card = async (e: Email) =>
  (await describeDrafts([await mustBe(e.id, ["pending_approval"])], await getSettings()))[0];

/** Waits until a statement is held up by a lock. */
async function waiting(n = 1) {
  for (let i = 0; i < 300; i++) {
    const [row] = await q<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
       where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (row.n >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("nobody waits for the row");
}

// ---------------------------------------------------------------------------------------------------------------------
// At the moment of sending

test("a follow-up that failed before an absence note waits for the hold after Try again", async () => {
  const p = await started();
  const e = await followUp(p);
  await emails.markFailed(e.id, "refused by the mail server");
  await away(p, 20);
  const { hold_until } = await contactOf(p);
  assert.ok(hold_until! > inDays(19));

  const said = await reopenFailed(e.id);
  assert.match(
    said,
    /^It waits under Needs approval again\. Once you approve it there, it goes out from \d+ \w+ \d{4}, \d\d:\d\d\.$/,
  );
  assert.deepEqual((await email(e)).send_after, hold_until, "it comes back with the date");
  const shown = await card(e);
  assert.deepEqual([shown.stops, shown.notBefore], [[], hold_until]);
  assert.match(await approveDraft(e.id, shown.key), /^Approved\. It goes out from \d/);
  assert.ok((await email(e)).send_after! >= hold_until!);
  assert.deepEqual(await tick(), []);
  assert.equal((await email(e)).status, "approved");
});

test("a failed email of somebody who is not held comes back as before", async () => {
  const p = await started();
  const e = await followUp(p);
  await emails.markFailed(e.id, "refused by the mail server");
  assert.equal(
    await reopenFailed(e.id),
    "It waits under Needs approval again. It is sent once you approve it there.",
  );
  const shown = await card(e);
  assert.equal(shown.notBefore, null);
  assert.equal(await approveDraft(e.id, shown.key), "Approved. It goes out within minutes.");
  assert.deepEqual(await tick(), [p.contact.email]);
});

test("a waiting follow-up without a date shows the hold on the person and keeps it", async () => {
  for (const edited of [false, true]) {
    const p = await started();
    const e = await followUp(p, { status: "pending_approval" });
    assert.equal(e.send_after, null);
    // As migration 5 leaves it: the date is on the person only.
    const until = inDays(20);
    await q("update growth.contacts set hold_until = $2 where id = $1", [p.contact.id, until]);
    const shown = await card(e);
    assert.deepEqual([shown.stops, shown.notBefore], [[], until]);
    const said = edited
      ? await approveEdited(e.id, shown.key, {
          subject: e.subject,
          body: FOLLOW_UP.replace("useful", "helpful"),
        })
      : await approveDraft(e.id, shown.key);
    assert.match(said, /^Approved\. It goes out from \d/);
    assert.ok((await email(e)).send_after! >= until);
    assert.deepEqual(await tick(), []);
    // The hold is over, and nothing else is in the way.
    await q("update growth.contacts set hold_until = now() where id = $1", [p.contact.id]);
    await q("update growth.emails set send_after = now() where id = $1", [e.id]);
    assert.deepEqual(await tick(), [p.contact.email]);
  }
});

test("after a hold a follow-up waits for the working hours there", async () => {
  await saveSettings({ sending: { windowStartHour: 8, windowEndHour: 16, weekdaysOnly: true } });
  const p = await started();
  const e = await followUp(p, { status: "pending_approval" });
  // In America it is the middle of the night then.
  const until = new Date(inDays(20).setUTCHours(6, 0, 0, 0));
  await q("update growth.contacts set hold_until = $2 where id = $1", [p.contact.id, until]);
  await approveDraft(e.id, textKey(e));
  const { send_after } = await email(e);
  assert.ok(send_after! > until);
  assert.deepEqual(send_after, nextSendTime(await getSettings(), "US", until));
});

test("an approved follow-up whose own date misses the hold is neither due nor claimed", async () => {
  const p = await started();
  const e = await followUp(p);
  await q("update growth.contacts set hold_until = $2 where id = $1", [p.contact.id, inDays(20)]);
  assert.deepEqual(await emails.dueToSend(10), []);
  assert.equal(await emails.claimForSending(e.id), false);
  await q("update growth.contacts set hold_until = now() - interval '1 minute'");
  assert.equal((await emails.dueToSend(10)).length, 1, "a hold that is over holds nothing");
  assert.equal(await emails.claimForSending(e.id), true);
});

test("a hold is for follow-ups: a first email and an answer carry no date and leave", async () => {
  const p = await started();
  const fresh = await person();
  await q("update growth.contacts set hold_until = $1", [inDays(20)]);
  const answer = await draft(p, { kind: "reply", step: null, status: "pending_approval" });
  const first = await draft(fresh, { status: "pending_approval" });
  assert.deepEqual([answer.send_after, first.send_after], [null, null]);
  for (const e of [answer, first]) {
    const shown = await card(e);
    assert.equal(shown.notBefore, null);
    assert.equal(await approveDraft(e.id, shown.key), "Approved. It goes out within minutes.");
  }
  assert.deepEqual(await tick(), [p.contact.email, fresh.contact.email]);
});

test("a note filed while a tick sends to somebody else still holds the follow-up", async () => {
  const people = [await started(), await started()];
  const written = [await followUp(people[0]), await followUp(people[1])];
  const sent: string[] = [];
  let held = -1;
  await tick({
    transport: async (_box, mail) => {
      sent.push(mail.to);
      if (sent.length === 1) {
        held = people.findIndex((p) => p.contact.email !== mail.to);
        await away(people[held], 20);
      }
      return { messageId: `<c${sent.length}@outreach.example>`, response: "250 ok" };
    },
  });
  assert.equal(sent.length, 1);
  const e = await email(written[held]);
  assert.equal(e.status, "approved");
  assert.ok(e.send_after! > inDays(19), "its date is the one of the note");
});

test("a note filed between the read and the update of an approval keeps its date", async () => {
  for (const edited of [false, true]) {
    const p = await started();
    const e = await followUp(p, { status: "pending_approval" });
    const until = inDays(20);
    const db = await getPool().connect();
    let approval: Promise<string>;
    try {
      await db.query("begin");
      await db.query("update growth.contacts set hold_until = $2 where id = $1", [
        p.contact.id,
        until,
      ]);
      await db.query("update growth.emails set send_after = $2 where id = $1", [e.id, until]);
      approval = edited
        ? approveEdited(e.id, textKey(e), {
            subject: e.subject,
            body: FOLLOW_UP.replace("useful", "helpful"),
          })
        : approveDraft(e.id, textKey(e));
      await waiting();
      await db.query("commit");
    } finally {
      db.release();
    }
    assert.match(await approval, /^Approved\. It goes out from \d/, "it says the date in force");
    const now = await email(e);
    assert.deepEqual([now.status, now.send_after], ["approved", until]);
    assert.deepEqual(await tick(), []);
  }
});

test("a note that arrives while the email is being sent holds it when the send comes to nothing", async () => {
  const p = await started();
  const e = await followUp(p);
  await tick({
    transport: async () => {
      assert.equal((await email(e)).status, "sending");
      await away(p, 20);
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNECTION" });
    },
  });
  const back = await email(e);
  assert.equal(back.status, "approved");
  assert.deepEqual(back.send_after, (await contactOf(p)).hold_until);
  await q("delete from growth.kv where key like '%:trouble'"); // the mailbox works again
  assert.deepEqual(await tick({ now: inDays(1) }), []);
});

test("a note that arrives right after the claim stops the send", async () => {
  const p = await started();
  const e = await followUp(p);
  let noted = false;
  const sent = await tick({
    // Asked for the last time when the email is claimed already.
    current: async () => {
      if (!noted && (await email(e)).status === "sending") {
        noted = true;
        await away(p, 20);
      }
      return settings();
    },
  });
  assert.equal(noted, true);
  assert.deepEqual(sent, []);
  const back = await email(e);
  assert.deepEqual([back.status, back.attempts], ["approved", 0]);
  assert.deepEqual(back.send_after, (await contactOf(p)).hold_until);
});

test("an email that misses its turn does not lose a later date", async () => {
  const p = await started();
  const e = await followUp(p);
  await away(p, 20);
  const { send_after } = await email(e);
  await emails.postponeSend(e.id, inDays(1));
  assert.deepEqual((await email(e)).send_after, send_after);
  await emails.postponeSend(e.id, inDays(40));
  near((await email(e)).send_after, 40);
  // A note moves a first email that waits too, although no hold stands behind that date.
  const fresh = await person();
  const first = await draft(fresh);
  await emails.postponeUnsent(fresh.contact.id, inDays(10));
  await emails.postponeSend(first.id, inDays(1));
  near((await email(first)).send_after, 10);
});

test("what is forecast leaves out the follow-ups that are held", async () => {
  const [held, free, last] = [await started(), await started(), await person()];
  const first = await followUp(held);
  const second = await followUp(free);
  const third = await draft(last);
  const due = async (days: number) =>
    (await emails.waitingBy(inDays(days), 10)).map((i) => i.email.id);
  assert.deepEqual(await due(1), [first.id, second.id, third.id]);
  assert.equal(await emails.approvedAhead(third.id), 2);
  await q("update growth.contacts set hold_until = $2 where id = $1", [held.contact.id, inDays(5)]);
  assert.deepEqual(await due(1), [second.id, third.id]);
  assert.equal(await emails.approvedAhead(third.id), 1);
  // By then the hold is over, so it takes its turn before the others again.
  assert.deepEqual(await due(6), [first.id, second.id, third.id]);
  await q("update growth.emails set send_after = $2 where id = $1", [third.id, inDays(6)]);
  assert.equal(await emails.approvedAhead(third.id), 2);
});

// ---------------------------------------------------------------------------------------------------------------------
// How long somebody is held

test("a second note with an earlier date does not shorten the hold", async () => {
  const p = await started();
  await away(p, 30);
  const { hold_until } = await contactOf(p);
  await away(p, 3);
  assert.deepEqual((await contactOf(p)).hold_until, hold_until);
  // Nor does a note that the agent read as an answer first.
  await q("update growth.contacts set status = 'replied' where id = $1", [p.contact.id]);
  await crm.resumeSequence(p.contact.id, 2);
  const resumed = await contactOf(p);
  assert.deepEqual([resumed.status, resumed.hold_until], ["in_sequence", hold_until]);
  await q("update growth.contacts set status = 'replied' where id = $1", [p.contact.id]);
  await crm.resumeSequence(p.contact.id, 60);
  near((await contactOf(p)).hold_until, 60);
});

test("a follow-up written early is held for the days since the last email that may have arrived", async () => {
  const p = await started();
  const earliest = () => emails.earliestFollowUp(p.contact.id, 1, [0, 4, 10]);
  await q("update growth.contacts set next_step_at = $1", [inDays(40)]);
  assert.equal(await earliest(), null, "ten days are more than the four between two emails");
  await backdate(-9);
  for (const status of ["sent", "bounced", "failed"]) {
    await q("update growth.emails set status = $1", [status]);
    near(await earliest(), 3, status);
  }
  await q("update growth.contacts set next_step_at = $1", [inDays(2)]);
  near(await earliest(), 2, "planned earlier than that");
  for (const status of ["cancelled", "rejected"]) {
    await q("update growth.emails set status = $1", [status]);
    assert.equal(await earliest(), null, status);
  }
  await q("update growth.emails set status = 'sent', kind = 'reply'");
  assert.equal(await earliest(), null, "an answer is no email of the sequence");
});

test("a later date that the caller asks for is kept", async () => {
  const p = await started();
  await q("update growth.contacts set hold_until = $1", [inDays(5)]);
  const store = async (send_after: Date) => {
    const e = await followUp(p, { status: "pending_approval", send_after });
    await emails.rejectEmail(e.id, "");
    return e.send_after;
  };
  near(await store(inDays(9)), 9);
  near(await store(inDays(2)), 5);
});

// ---------------------------------------------------------------------------------------------------------------------
// When the date goes

test("an erasure empties the date, and a note filed meanwhile does not bring it back", async () => {
  const p = await started();
  await away(p, 20);
  assert.ok((await contactOf(p)).hold_until);
  // Both wait for the person's row, the erasure first.
  const db = await getPool().connect();
  let both: Promise<unknown[]>;
  try {
    await db.query("begin");
    await db.query("select 1 from growth.contacts where id = $1 for update", [p.contact.id]);
    const erased = erasePerson(p.contact.id, { suppress: false });
    await waiting();
    const noted = emails.postponeUnsent(p.contact.id, inDays(9));
    await waiting(2);
    both = Promise.all([erased, noted]);
    await db.query("commit");
  } finally {
    db.release();
  }
  assert.deepEqual((await both)[0], { erased: true });
  const gone = await contactOf(p);
  assert.ok(gone.purged_at);
  assert.equal(gone.hold_until, null);
  await emails.postponeUnsent(p.contact.id, inDays(9));
  assert.equal((await contactOf(p)).hold_until, null);
});

test("the daily clean-up empties a hold that is over or that nobody needs", async () => {
  const held = async (set: string, days = 20) => {
    const p = await person();
    await q(`update growth.contacts set hold_until = $2, ${set} where id = $1`, [
      p.contact.id,
      inDays(days),
    ]);
    return p;
  };
  const kept = [
    await held("status = 'in_sequence'"),
    // The note may turn out to be an absence, and their follow-ups go on.
    await held("status = 'replied'"),
  ];
  const emptied = [
    await held("status = 'in_sequence'", -1),
    await held("purged_at = now()"),
    ...(await Promise.all(
      ["unsubscribed", "do_not_contact", "not_interested", "bounced", "finished"].map((status) =>
        held(`status = '${status}'`),
      ),
    )),
  ];
  await purgeContacts(await getSettings());
  for (const p of kept) near((await contactOf(p)).hold_until, 20);
  for (const p of emptied) {
    const { status, hold_until } = await contactOf(p);
    assert.equal(hold_until, null, status);
  }
  await purgeContacts(await getSettings(), inDays(21));
  for (const p of kept) assert.equal((await contactOf(p)).hold_until, null);
});

test("the clean-up keeps the hold of somebody who is finished only by a rehearsal", async () => {
  const p = await started();
  const dry = settings({ mode: "dry_run" });
  for (let step = 1; step < dry.outreach.sequenceDays.length; step++) {
    await followUp(p, { step });
    assert.equal((await sendDue(dry, { mailboxes: [A] })).sent, 1);
    await backdate(2);
  }
  assert.equal((await contactOf(p)).status, "finished");
  await away(p, 60);
  const { hold_until } = await contactOf(p);
  assert.ok(hold_until! > inDays(59));
  await purgeContacts(await getSettings());
  assert.deepEqual((await contactOf(p)).hold_until, hold_until);

  // Live again: the rehearsal is undone, and the next follow-up is due at once.
  await tick();
  const k = await contactOf(p);
  assert.deepEqual([k.status, k.sequence_step, k.hold_until], ["in_sequence", 1, hold_until]);
  // As createOutbound stores it, with no date set by the test.
  const e = await storeEmail({
    contact_id: p.contact.id,
    company_id: p.company.id,
    step: 1,
    subject: "Your open roles",
    body_text: FOLLOW_UP,
    to_addr: p.contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  assert.deepEqual(e.send_after, hold_until);
  const shown = await card(e);
  assert.deepEqual(shown.notBefore, hold_until);
  assert.match(await approveDraft(e.id, shown.key), /^Approved\. It goes out from \d/);
  assert.deepEqual(await tick(), []);
  // Once nothing can be undone, the date of somebody who is finished goes.
  await q("update growth.contacts set status = 'finished'");
  await purgeContacts(await getSettings());
  assert.equal((await contactOf(p)).hold_until, null);
});

test("the clean-up does not wipe the hold of a note that is filed at the same moment", async () => {
  const p = await started();
  await q("update growth.contacts set hold_until = now() - interval '1 hour'");
  const until = inDays(30);
  const db = await getPool().connect();
  let work: Promise<unknown>;
  try {
    await db.query("begin");
    // What a note does first (postponeUnsent), while the old hold is over and not cleaned up yet.
    await db.query(
      "update growth.contacts set hold_until = greatest(hold_until, $2), updated_at = now() where id = $1",
      [p.contact.id, until],
    );
    work = purgeContacts(await getSettings());
    await waiting();
    await db.query("commit");
  } finally {
    db.release();
  }
  await work;
  assert.deepEqual((await contactOf(p)).hold_until, until);
  const e = await followUp(p, { status: "pending_approval" });
  assert.match(await approveDraft(e.id, (await card(e)).key), /^Approved\. It goes out from \d/);
  assert.deepEqual(await tick(), []);
});

test("somebody who opts out while they are away is not kept with the date", async () => {
  const p = await started();
  await away(p, 100);
  await ingest(incoming(p.contact.email!, { text: "Please remove me." }), report());
  assert.equal((await contactOf(p)).status, "unsubscribed");
  await purgeContacts(await getSettings());
  assert.equal((await contactOf(p)).hold_until, null);
});

// ---------------------------------------------------------------------------------------------------------------------
// They are back

const CHANGED =
  /^Error: Something about this person has changed since this page was loaded, so the wait was not ended\. Look again\.$/;

/** The button as the page shows it now. */
const theyAreBack = async (p: Person) => endHold(p.contact.id, holdKey(await contactOf(p)));
const eventsOf = (p: Person) =>
  q<{ agent: string | null; summary: string; data: object }>(
    "select agent, summary, data from growth.events where type = 'contact.back' and ref_type = 'contact' and ref_id = $1",
    [p.contact.id],
  );

test("They are back ends the wait, and the approved follow-up leaves", async () => {
  const p = await started();
  const e = await followUp(p);
  await away(p, 100);
  assert.deepEqual(await tick(), []);
  assert.equal(
    await theyAreBack(p),
    "The wait for Test Person is over. The follow-up you approved is no longer held back for them. It may go out now.",
  );
  assert.equal((await contactOf(p)).hold_until, null);
  near((await email(e)).send_after, 0);
  assert.deepEqual(await eventsOf(p), [
    {
      agent: null,
      summary: `Follow-ups to ***@${p.company.domain} are no longer held back: a person in the panel said that they are back`,
      data: { moved: 1 },
    },
  ]);
  assert.deepEqual(await tick(), [p.contact.email]);
});

test("They are back keeps the days between two emails", async () => {
  const p = await started();
  // Two days since the last email, and the settings ask for more.
  await backdate(-8);
  const [first, second] = (await getSettings()).outreach.sequenceDays;
  const left = second - first - 2;
  assert.ok(left > 0);
  const approved = await followUp(p);
  const last = await draft(p, { step: 2, body_text: FOLLOW_UP, status: "pending_approval" });
  const blocked = await draft(p, { step: 3, body_text: FOLLOW_UP, status: "blocked" });
  await away(p, 100);
  assert.match(
    await theyAreBack(p),
    /^The wait for Test Person is over\. The follow-up you approved is no longer held back for them\. It goes out from \d+ \w+ \d{4}, \d\d:\d\d\. /,
  );
  near((await email(approved)).send_after, left, "approved");
  const due = await emails.earliestFollowUp(
    p.contact.id,
    2,
    (await getSettings()).outreach.sequenceDays,
  );
  assert.deepEqual((await email(last)).send_after, due, "waiting");
  assert.ok(!(await email(blocked)).send_after || (await email(blocked)).send_after! < inDays(99));
  assert.deepEqual(await tick(), []);
});

test("They are back says when a follow-up still needs a decision, or is not written yet", async () => {
  const p = await started();
  const e = await followUp(p, { status: "pending_approval" });
  await away(p, 100);
  assert.equal(
    await theyAreBack(p),
    "The wait for Test Person is over. A follow-up to them waits for your decision.",
  );
  assert.equal((await email(e)).send_after, null);
  assert.equal((await card(e)).notBefore, null);

  const early = await started();
  await q("update growth.emails set sent_at = now() - interval '1 day' where contact_id = $1", [
    early.contact.id,
  ]);
  await followUp(early, { status: "pending_approval" });
  await away(early, 100);
  assert.match(
    await theyAreBack(early),
    /A follow-up to them waits for your decision and is not sent before \d+ \w+ \d{4}, \d\d:\d\d\.$/,
  );

  const unwritten = await started();
  await away(unwritten, 100);
  const { next_step_at } = await contactOf(unwritten);
  assert.match(
    await theyAreBack(unwritten),
    /^The wait for Test Person is over\. The next follow-up is planned for \d+ \w+ \d{4}, \d\d:\d\d\. To write sooner, use Prepare a message\.$/,
  );
  assert.deepEqual((await contactOf(unwritten)).next_step_at, next_step_at);
  const [target] = await messageTargets(unwritten.company.id);
  assert.deepEqual([target.step, target.notBefore], [1, null], "one that is asked for may leave");
});

test("They are back moves no other email, and none that was decided", async () => {
  const p = await started();
  const answer = await draft(p, { kind: "reply", step: null, status: "pending_approval" });
  const rejected = await followUp(p, { status: "pending_approval" });
  await emails.rejectEmail(rejected.id, "Too long");
  const e = await followUp(p);
  const until = inDays(30);
  await away(p, 20);
  await q("update growth.emails set send_after = $2 where id = any($1)", [
    [answer.id, rejected.id],
    until,
  ]);
  const other = await started();
  const theirs = await followUp(other);
  await away(other, 20);
  await theyAreBack(p);
  assert.deepEqual((await email(answer)).send_after, until);
  assert.deepEqual((await email(rejected)).send_after, until);
  near((await email(e)).send_after, 0);
  assert.ok((await email(theirs)).send_after! > inDays(18));
  assert.ok((await contactOf(other)).hold_until);
});

test("They are back is refused for a wait that has changed or is over", async () => {
  const p = await started();
  const e = await followUp(p);
  await away(p, 20);
  const seen = holdKey(await contactOf(p));
  await away(p, 50);
  const { hold_until } = await contactOf(p);
  const { send_after } = await email(e);
  await assert.rejects(endHold(p.contact.id, seen), CHANGED);
  assert.deepEqual((await contactOf(p)).hold_until, hold_until);
  assert.deepEqual((await email(e)).send_after, send_after);
  const last = holdKey(await contactOf(p));
  await theyAreBack(p);
  const over = /^Error: No follow-up to them is held back now\. Look again\.$/;
  await assert.rejects(endHold(p.contact.id, last), over);

  const past = inDays(-1);
  await q("update growth.contacts set hold_until = $2 where id = $1", [p.contact.id, past]);
  await assert.rejects(theyAreBack(p), over);
  assert.equal((await eventsOf(p)).length, 1, "a refusal leaves no event");
  await assert.rejects(endHold(999_999, seen), /This person is not on record any more\./);
  await erasePerson(p.contact.id, { suppress: false });
  await assert.rejects(endHold(p.contact.id, seen), /This person is not on record any more\./);
});

test("They are back is refused after a second note with an earlier date", async () => {
  const p = await started();
  const e = await followUp(p);
  await away(p, 40);
  const seen = holdKey(await contactOf(p));
  const { hold_until } = await contactOf(p);
  await away(p, 25);
  assert.deepEqual((await contactOf(p)).hold_until, hold_until, "the date shows nothing of it");
  await assert.rejects(endHold(p.contact.id, seen), CHANGED);
  assert.deepEqual((await contactOf(p)).hold_until, hold_until);
  assert.deepEqual(await tick(), []);
  assert.equal((await email(e)).status, "approved");
  assert.deepEqual(await eventsOf(p), []);
  // Whoever has read the page again may still end it.
  assert.match(await theyAreBack(p), /^The wait for Test Person is over\./);
});

test("a note and They are back at the same moment lose no hold", async () => {
  for (const days of [50, 10])
    for (const noteFirst of [true, false])
      for (let round = 0; round < 3; round++) {
        const p = await started();
        const e = await followUp(p);
        await away(p, 20);
        const seen = holdKey(await contactOf(p));
        const click = () => endHold(p.contact.id, seen);
        const note = () => emails.postponeUnsent(p.contact.id, inDays(days));
        const db = await getPool().connect();
        let both: Promise<PromiseSettledResult<unknown>[]>;
        try {
          await db.query("begin");
          await db.query("select 1 from growth.contacts where id = $1 for update", [p.contact.id]);
          // Both wait for the person's row, in the order in which they came.
          const first = (noteFirst ? note : click)();
          first.catch(() => {});
          await waiting();
          both = Promise.allSettled([first, (noteFirst ? click : note)()]);
          await waiting(2);
          await db.query("commit");
        } finally {
          db.release();
        }
        const results = await both;
        const what = `${days} days, ${noteFirst ? "the note" : "the click"} first`;
        const clicked = results[noteFirst ? 1 : 0];
        assert.equal(clicked.status, noteFirst ? "rejected" : "fulfilled", what);
        // A shorter note leaves the longer hold that the click did not end.
        const held = noteFirst ? Math.max(days, 19) : days;
        const { hold_until } = await contactOf(p);
        assert.ok(hold_until && hold_until > inDays(held - 0.01), what);
        assert.ok((await email(e)).send_after! > inDays(held - 0.01), what);
        assert.deepEqual(await tick(), [], what);
      }
});

test("They are back is refused for somebody who has answered, and the date stays stored", async () => {
  const p = await started();
  await away(p, 60);
  const { hold_until } = await contactOf(p);
  const seen = holdKey(await contactOf(p));
  await ingest(incoming(p.contact.email!, { text: "I am back already. Tell me more." }), report());
  for (const status of ["replied", "interested"] as const) {
    if (status === "interested") await crm.setContactStatus(p.contact.id, status);
    const k = await contactOf(p);
    assert.deepEqual([k.status, k.hold_until, holdAhead(k)], [status, hold_until, null]);
    for (const key of [seen, holdKey(k)])
      await assert.rejects(
        endHold(p.contact.id, key),
        /^Error: No follow-up to them is held back now\. Look again\.$/,
      );
  }
  // The answer turns out to be an absence note after all.
  await q("update growth.contacts set status = 'replied' where id = $1", [p.contact.id]);
  await crm.resumeSequence(p.contact.id, 2);
  assert.deepEqual(holdAhead(await contactOf(p)), hold_until);
});

// ---------------------------------------------------------------------------------------------------------------------
// What the message after They are back says

const OVER = "The wait for Test Person is over.";
const OFF = "The region US is switched off in settings";
/** The rule of a country closed to email, whose note is a sentence of its own: the message ends with one full stop. */
const GERMANY = "DE: no unsolicited email [^]+ the same way\\.";
/** With a second reason after it. */
const GERMANY_AND_NAMED =
  'DE: no unsolicited email [^]+ the same way; Not a general mailbox [^.;]+"Contacting named people" is switched off[^]+[^.]\\.';
const toGermany = (p: Person) =>
  q("update growth.companies set country = 'DE' where id = $1", [p.company.id]);
const segmentOff: SettingsPatch = {
  segments: DEFAULT_SETTINGS.segments.map((x, i) => (i ? x : { ...x, enabled: false })),
};
const inFirstSegment = (p: Person) =>
  q("update growth.companies set segment = $2 where id = $1", [
    p.company.id,
    DEFAULT_SETTINGS.segments[0].key,
  ]);

test("for an approved follow-up the message gives the one reason that still holds it", async () => {
  const mailboxes = JSON.stringify([A]);
  const cases: {
    what: string;
    set?: SettingsPatch;
    then?: (p: Person) => Promise<unknown>;
    says: string | RegExp;
  }[] = [
    { what: "nothing", says: "It may go out now." },
    { what: "region off", set: { regions: { US: false } }, says: `It will not be sent: ${OFF}.` },
    {
      what: "a country closed to email",
      set: { regions: { EU: true } },
      then: toGermany,
      says: new RegExp(`^It will not be sent: ${GERMANY}$`),
    },
    {
      what: "a country closed to email, and named people are not contacted",
      set: { regions: { EU: true }, outreach: { namedContacts: false } },
      then: toGermany,
      says: new RegExp(`^It will not be sent: ${GERMANY_AND_NAMED}$`),
    },
    // The first reason in the order counts, whatever else holds it.
    {
      what: "region off and the kill switch",
      set: { regions: { US: false }, killSwitch: true },
      says: `It will not be sent: ${OFF}.`,
    },
    {
      what: "a text that the rules refuse now",
      then: (p) =>
        q(
          "update growth.emails set body_text = body_text || $2, approved_body = body_text || $2 where contact_id = $1 and step = 1",
          [p.contact.id, " We guarantee a 90% saving."],
        ),
      says: /^It will not be sent: \S.+\.$/,
    },
    {
      what: "kill switch",
      set: { killSwitch: true },
      says: "The kill switch is on, so it waits until that is off.",
    },
    {
      what: "off",
      set: { sending: { mode: "off" } },
      says: "Sending is off, so it waits until you turn it on.",
    },
    {
      what: "dry run",
      set: { sending: { mode: "dry_run" } },
      says: "Sending is a dry run: it is marked as sent and nothing leaves.",
    },
    {
      what: "segment off",
      set: segmentOff,
      then: inFirstSegment,
      says: `The segment "${DEFAULT_SETTINGS.segments[0].name}" is switched off, so it waits until that is changed.`,
    },
    {
      what: "unread mail",
      then: () => {
        process.env.OUTREACH_MAILBOXES = mailboxes;
        return mailboxRead([A.address], null);
      },
      says: "Mail to us lies unread, so it waits until every mailbox has been read. The top of the Outreach page says more.",
    },
    {
      what: "the days between two emails",
      then: () =>
        q("update growth.emails set sent_at = now() - interval '1 day' where sent_at is not null"),
      says: /^It goes out from \d+ \w+ \d{4}, \d\d:\d\d\.$/,
    },
    {
      // The sender lets a follow-up leave whatever the score is by now.
      what: "a low fit score",
      then: (p) => q("update growth.companies set fit_score = 1 where id = $1", [p.company.id]),
      says: "It may go out now.",
    },
  ];
  const start = await getSettings();
  try {
    for (const { what, set, then, says } of cases) {
      delete process.env.OUTREACH_MAILBOXES;
      await mailboxRead();
      await saveSettings(() => start);
      const p = await started();
      await followUp(p);
      await away(p, 20);
      await then?.(p);
      if (set) await saveSettings(set);
      const said = await theyAreBack(p);
      const always = `${OVER} The follow-up you approved is no longer held back for them. `;
      assert.ok(said.startsWith(always), `${what}: ${said}`);
      const rest = said.slice(always.length);
      if (typeof says === "string") assert.equal(rest, says, what);
      else assert.match(rest, says, what);
    }
  } finally {
    delete process.env.OUTREACH_MAILBOXES;
  }
});

test("a region that is switched off withdraws the follow-up, as the message says", async () => {
  const p = await started();
  const e = await followUp(p);
  await away(p, 20);
  await saveSettings({ regions: { US: false } });
  assert.match(
    await theyAreBack(p),
    /It will not be sent: The region US is switched off in settings\.$/,
  );
  await sendDue(await getSettings(), { transport: fake().transport, mailboxes: [A] });
  assert.equal((await email(e)).status, "cancelled");
});

test("without a follow-up the message says what comes next, or what stands against it", async () => {
  const PLANNED = "The next follow-up is planned for \\d+ \\w+ \\d{4}, \\d\\d:\\d\\d";
  const ASKED = "No follow-up is written to them unless you ask for it: ";
  const LOW = `${ASKED}The fit score 10 is below the bar of \\d+\\.`;
  const ZERO = '"Messages prepared a day" is 0 in Settings\\.';
  const NONE_A_DAY = `${ASKED}${ZERO}`;
  const PREPARING = "A message to them is being prepared already\\.";
  const noneADay: SettingsPatch = { outreach: { preparedPerDay: 0 } };
  const isDue = () => q("update growth.contacts set next_step_at = now() - interval '1 minute'");
  const onItsWay = (p: Person) =>
    q(
      "insert into growth.jobs (agent, kind, payload, trigger) values ('outreach', 'draft', $1, 'manual')",
      [{ contactId: p.contact.id }],
    );
  const outreach = DEFAULT_SETTINGS.agents.outreach;
  const lowScore = (chosen: boolean) => (p: Person) =>
    q(
      `update growth.companies set fit_score = 10, chosen_at = ${chosen ? "now()" : "null"} where id = $1`,
      [p.company.id],
    );
  const cases: {
    what: string;
    set?: SettingsPatch;
    then?: (p: Person) => Promise<unknown>;
    says: string;
  }[] = [
    { what: "nothing", says: `${PLANNED}\\. To write sooner, use Prepare a message\\.` },
    {
      what: "region off",
      set: { regions: { US: false }, killSwitch: true },
      says: `No follow-up is written to them: ${OFF}\\.`,
    },
    {
      what: "a country closed to email",
      set: { regions: { EU: true } },
      then: toGermany,
      says: `No follow-up is written to them: ${GERMANY}`,
    },
    {
      what: "a country closed to email, and named people are not contacted",
      set: { regions: { EU: true }, outreach: { namedContacts: false } },
      then: toGermany,
      says: `No follow-up is written to them: ${GERMANY_AND_NAMED}`,
    },
    // The timetable looks at the score of a company nobody chose. Prepare a message does not.
    {
      what: "a low fit score",
      then: lowScore(false),
      says: `${LOW} To have one written, use Prepare a message\\.`,
    },
    {
      what: "a low fit score and the kill switch",
      set: { killSwitch: true },
      then: lowScore(false),
      says: `${LOW} Nothing is written now: The kill switch is on\\.`,
    },
    {
      what: "a low fit score, while one is being prepared",
      then: async (p) => {
        await lowScore(false)(p);
        await onItsWay(p);
      },
      says: PREPARING,
    },
    // With none a day the timetable writes nobody anything. Prepare a message still works.
    {
      what: "no messages a day",
      set: noneADay,
      says: `${NONE_A_DAY} To have one written, use Prepare a message\\.`,
    },
    {
      what: "no messages a day, and it is due",
      set: noneADay,
      then: isDue,
      says: `${NONE_A_DAY} To have one written, use Prepare a message\\.`,
    },
    {
      what: "no messages a day and the kill switch",
      set: { ...noneADay, killSwitch: true },
      says: `${NONE_A_DAY} Nothing is written now: The kill switch is on\\.`,
    },
    {
      what: "no messages a day and the agent off",
      set: { ...noneADay, agents: { outreach: { ...outreach, enabled: false } } },
      says: `${NONE_A_DAY} Nothing is written now: .+ is switched off\\.`,
    },
    {
      what: "no messages a day and a low fit score",
      set: noneADay,
      then: lowScore(false),
      says: `${ASKED}The fit score 10 is below the bar of \\d+; ${ZERO} To have one written, use Prepare a message\\.`,
    },
    {
      what: "no messages a day, while one is being prepared",
      set: noneADay,
      then: onItsWay,
      says: PREPARING,
    },
    {
      what: "a low fit score of a company a person chose",
      then: lowScore(true),
      says: `${PLANNED}\\. To write sooner, use Prepare a message\\.`,
    },
    {
      what: "do-not-contact list",
      then: (p) => crm.suppress("email", p.contact.email!, "manual"),
      says: "No follow-up is written to them: On the suppression list \\(manual\\)\\.",
    },
    {
      what: "segment off",
      set: segmentOff,
      then: inFirstSegment,
      says: `No follow-up is written to them: The segment "[^"]+" is switched off\\.`,
    },
    {
      what: "kill switch",
      set: { killSwitch: true },
      says: `${PLANNED}, but nothing is written now: The kill switch is on\\.`,
    },
    {
      what: "agent off",
      set: { agents: { outreach: { ...outreach, enabled: false } } },
      says: `${PLANNED}, but nothing is written now: .+ is switched off\\.`,
    },
    {
      what: "budget",
      set: { dailyBudgetUsd: 1 },
      then: () =>
        q(
          `insert into growth.runs (agent, kind, trigger, model, title, cost_usd) values ('scout', 'prospect', 'schedule', 'test', 'Test', 5)`,
        ),
      says: `${PLANNED}, but nothing is written now: Today's model budget is used up\\.`,
    },
    {
      what: "a message on its way",
      then: onItsWay,
      says: PREPARING,
    },
    {
      what: "due",
      then: isDue,
      says: "The next follow-up is due\\.",
    },
  ];
  const start = await getSettings();
  for (const { what, set, then, says } of cases) {
    await saveSettings(() => start);
    const p = await started();
    await away(p, 20);
    await then?.(p);
    if (set) await saveSettings(set);
    try {
      assert.match(
        await theyAreBack(p),
        new RegExp(`^The wait for Test Person is over\\. ${says}$`),
        what,
      );
    } finally {
      await q("delete from growth.runs where title = 'Test'");
    }
  }
});

test("the timetable writes nobody a follow-up whose message says that it needs asking for", async () => {
  const p = await started();
  await away(p, 20);
  await q("update growth.companies set fit_score = 10, chosen_at = null");
  assert.match(await theyAreBack(p), /unless you ask for it: The fit score 10 /);
  await q("update growth.contacts set next_step_at = now() - interval '1 minute'");
  assert.equal(await outreachRun(await getSettings()), null);
  await q("update growth.companies set chosen_at = now()");
  assert.ok(await outreachRun(await getSettings()), "with the company chosen it is their turn");

  // Whose turn it is does not matter when the timetable has no time for a message.
  const times = async () => {
    const s = await getSettings();
    const week = Array.from({ length: 7 }, (_, i) => slotsOn(dayIn(s.timezone, inDays(i)), s));
    return week.flat().filter((slot) => slot.agent === "outreach").length;
  };
  assert.ok(await times());
  await saveSettings({ outreach: { preparedPerDay: 0 } });
  assert.equal(await times(), 0);
  await q("update growth.contacts set hold_until = now() + interval '20 days'");
  assert.match(await theyAreBack(p), /unless you ask for it: "Messages prepared a day" is 0 /);
});

test("the message says when the agent has left somebody out until the record changes", async () => {
  const p = await started();
  const due = () => q("update growth.contacts set next_step_at = now() - interval '1 minute'");
  for (let i = 0; i < 3; i++) {
    await due();
    const plan = await outreachRun(await getSettings());
    assert.ok(plan && "tools" in plan, "it is their turn");
    const skip = plan.tools.find((t) => "run" in t && t.name === "skip");
    assert.ok(skip && "run" in skip);
    const ctx = { runId: null, bump: () => {} } as unknown as RunCtx;
    await skip.run({ contact_id: p.contact.id, reason: "Nothing new to say" }, ctx);
  }
  const LEFT = "The outreach agent has found nothing to write to them three times.";
  const ONLY = "but it is written only if what is on record about the company has changed since.";
  const says = async (rest: RegExp, set: SettingsPatch = {}) => {
    await saveSettings({ killSwitch: false, ...set });
    await q("update growth.contacts set hold_until = now() + interval '20 days'");
    const said = await theyAreBack(p);
    assert.ok(said.startsWith(`${OVER} ${LEFT} The next follow-up is `), said);
    assert.match(said, rest);
  };
  const ASK = "To have one written, use Prepare a message\\.$";
  await says(new RegExp(`planned for \\d+ \\w+ \\d{4}, \\d\\d:\\d\\d, ${ONLY} ${ASK}`));
  await due();
  await says(new RegExp(`is due, ${ONLY} ${ASK}`));
  await says(new RegExp(`${ONLY} Nothing is written now: The kill switch is on\\.$`), {
    killSwitch: true,
  });
  await saveSettings({ killSwitch: false });
  // As the message says: nobody's turn on this record, and theirs again on a changed one.
  assert.equal(await outreachRun(await getSettings()), null);
  await q("update growth.companies set summary = 'Something new is on record.'");
  assert.ok(await outreachRun(await getSettings()));
});

test("a follow-up that leaves while the message is worked out is not said to stay", async () => {
  const pool = getPool();
  const query = pool.query;
  // Before the read of the person, and before that of the email.
  for (const table of ["contacts", "emails"]) {
    const p = await started();
    const e = await followUp(p);
    await away(p, 20);
    const key = holdKey(await contactOf(p));
    let sent: string[] | null = null;
    pool.query = async function (this: typeof pool, ...args: unknown[]) {
      const text = (args[0] as { text?: string }).text ?? "";
      if (!sent && new RegExp(`from growth\\.${table} where id = \\$1`).test(text)) {
        sent = [];
        sent = await tick();
      }
      return Reflect.apply(query, pool, args);
    } as typeof pool.query;
    try {
      assert.equal(
        await endHold(p.contact.id, key),
        `${OVER} The follow-up you approved is no longer held back for them. Outreach says what became of it.`,
        table,
      );
    } finally {
      pool.query = query;
    }
    assert.deepEqual(sent, [p.contact.email]);
    assert.equal((await email(e)).status, "sent");
  }
});

test("a follow-up that failed or is being sent is not called a planned one", async () => {
  const p = await started();
  const e = await followUp(p);
  await emails.markFailed(e.id, "refused by the mail server");
  await away(p, 20);
  const [target] = await messageTargets(p.company.id);
  assert.match(target.inTheWay!.text, /^An email to them failed and never left\. Choose Try again/);
  assert.equal(await theyAreBack(p), `${OVER} ${target.inTheWay!.text}`);

  const other = await started();
  const theirs = await followUp(other);
  let said = "";
  await tick({
    transport: async () => {
      assert.equal((await email(theirs)).status, "sending");
      await away(other, 20);
      said = await theyAreBack(other);
      return { messageId: "<late@outreach.example>", response: "250 ok" };
    },
  });
  assert.equal(said, `${OVER} Their follow-up is being sent at this moment.`);
});

test("two presses at once end the wait once", async () => {
  const p = await started();
  await away(p, 20);
  const results = await Promise.allSettled([theyAreBack(p), theyAreBack(p)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((await eventsOf(p)).length, 1);
});

test("the page shows a wait only while it is ahead and follow-ups may go to them", async () => {
  const p = await started();
  await away(p, 20);
  const k = await contactOf(p);
  assert.deepEqual(holdAhead(k), k.hold_until);
  assert.equal(holdAhead({ ...k, hold_until: null }), null);
  assert.equal(holdAhead({ ...k, hold_until: inDays(-1) }), null);
  // Put back to the start by a rehearsal that was undone: their later follow-ups are held.
  assert.deepEqual(holdAhead({ ...k, status: "new" }), k.hold_until);
  for (const status of Object.keys(STOPPED))
    assert.equal(holdAhead({ ...k, status: status as Contact["status"] }), null, status);
});

test("only a follow-up is offered with a date, not a first email", async () => {
  const [p, fresh] = [await started(), await person()];
  const until = inDays(20);
  await q("update growth.contacts set hold_until = $1", [until]);
  const [again] = await messageTargets(p.company.id);
  const [first] = await messageTargets(fresh.company.id);
  assert.deepEqual([again.step, again.notBefore], [1, until]);
  assert.deepEqual([first.step, first.notBefore], [0, null]);
});
