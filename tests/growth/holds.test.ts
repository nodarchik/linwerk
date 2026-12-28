import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { getPool } from "@/lib/server/db";
import {
  approveDraft,
  approveEdited,
  describeDrafts,
  mustBe,
  reopenFailed,
  textKey,
} from "@/lib/server/growth/admin/emails";
import { endHold, holdAhead } from "@/lib/server/growth/admin/holds";
import { messageTargets } from "@/lib/server/growth/admin/pipeline";
import { q } from "@/lib/server/growth/db";
import { ingest } from "@/lib/server/growth/mail/inbound";
import { nextSendTime, sendDue, type SendOptions } from "@/lib/server/growth/mail/sender";
import { erasePerson, purgeContacts } from "@/lib/server/growth/retention";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { getSettings, saveSettings } from "@/lib/server/growth/store/settings";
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
  person,
  report,
  settings,
  startMailTests,
} from "./mail-fixtures";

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

/** The button as the page shows it now. */
const theyAreBack = async (p: Person) => {
  const { hold_until } = await contactOf(p);
  return endHold(p.contact.id, hold_until!.toISOString());
};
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
    "The wait for Test Person is over. The follow-up you approved may go out now.",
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
    /^The wait for Test Person is over\. The follow-up you approved goes out from \d+ \w+ \d{4}, \d\d:\d\d\. /,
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
  const seen = (await contactOf(p)).hold_until!.toISOString();
  await away(p, 50);
  const { hold_until } = await contactOf(p);
  const { send_after } = await email(e);
  await assert.rejects(
    endHold(p.contact.id, seen),
    /The date until which they are held back has changed since this page was loaded\. Look again\./,
  );
  assert.deepEqual((await contactOf(p)).hold_until, hold_until);
  assert.deepEqual((await email(e)).send_after, send_after);
  await theyAreBack(p);
  const over = /Follow-ups to them are not held back any more\. Look again\./;
  await assert.rejects(endHold(p.contact.id, hold_until!.toISOString()), over);

  const past = inDays(-1);
  await q("update growth.contacts set hold_until = $2 where id = $1", [p.contact.id, past]);
  await assert.rejects(endHold(p.contact.id, past.toISOString()), over);
  assert.equal((await eventsOf(p)).length, 1, "a refusal leaves no event");
  await assert.rejects(endHold(999_999, seen), /This person is not on record any more\./);
  await erasePerson(p.contact.id, { suppress: false });
  await assert.rejects(endHold(p.contact.id, seen), /This person is not on record any more\./);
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
  assert.deepEqual(holdAhead({ ...k, status: "replied" }), k.hold_until);
  for (const status of ["unsubscribed", "do_not_contact", "not_interested", "bounced", "finished"])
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
