import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { getPool } from "@/lib/server/db";
import { kvSet, q } from "@/lib/server/growth/db";
import type { Mailbox } from "@/lib/server/growth/mail/mailboxes";
import {
  divideLimit,
  mailboxTrouble,
  nextSendTime,
  sendDue,
  type SendOptions,
  type Transport,
} from "@/lib/server/growth/mail/sender";
import { sendSmtp } from "@/lib/server/growth/mail/smtp";
import { erasePerson } from "@/lib/server/growth/retention";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { listEvents } from "@/lib/server/growth/store/runs";
import type { Email } from "@/lib/growth/types";
import {
  A,
  B,
  BODY,
  box,
  clearMailTables,
  contactOf,
  DAY,
  draft,
  email,
  endMailTests,
  fake,
  person,
  settings,
  smtpServer,
  startMailTests,
} from "./mail-fixtures";

/** The queue as a whole: who goes first, what each region gets of the day, and what a refusal does to the others. */

before(startMailTests);
beforeEach(clearMailTables);
after(endMailTests);

const MINUTE = 60_000;
const events = (type: string) => listEvents({ types: [type] });
const allDue = () => q(`update growth.emails set send_after = now() where status = 'approved'`);
/** Time passes for the store as well: what is due by then is due now. */
const pass = (now: Date) =>
  q(`update growth.emails set send_after = now() where send_after <= $1`, [now]);
const statuses = async () => {
  const rows = await q<{ status: string; n: number }>(
    `select status, count(*)::int as n from growth.emails group by status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
};
const refusal = (response: string, command = "DATA") =>
  Object.assign(new Error(response), {
    responseCode: Number(response.slice(0, 3)),
    command,
    response,
  });

// ---------------------------------------------------------------------------------------------------------------------
// Whose fault

test("a refusal of our own account, in words known or not, never uses up the approved queue", async () => {
  for (const [answers, failed] of [
    [{ end: "550 5.1.90 You've reached your daily limit for message recipients" }, 0],
    [{ end: "550 5.7.501 Access denied, spam abuse detected" }, 0],
    [{ end: "554 5.7.1 Outgoing mail from this account is suspended" }, 0],
    [{ end: "550 5.4.6 Unusual sending activity detected" }, 0],
    [{ rcpt: "450 4.7.1 Rate limit exceeded" }, 0],
    [{ rcpt: "554 5.7.1 Relay access denied" }, 0],
    [{ rcpt: "550 x.example has exceeded the max emails per hour (30/30) allowed" }, 0],
    // Words nobody has written down: the first email pays for them, and no other.
    [{ end: "554 5.7.1 Computer says no" }, 1],
    [{ rcpt: "550 5.7.1 Computer says no" }, 0],
  ] as const) {
    await clearMailTables();
    const server = await smtpServer(answers);
    const what = JSON.stringify(answers);
    try {
      for (let i = 0; i < 6; i += 1) await draft(await person());
      const start = Date.now();
      for (let i = 0; i < 24; i += 1) {
        const now = new Date(start + i * 5 * MINUTE);
        await pass(now);
        await sendDue(settings({ minGapSeconds: 240 }), {
          transport: sendSmtp,
          mailboxes: [box("a", server.port)],
          now,
        });
      }
      const left = await statuses();
      assert.deepEqual([left.failed ?? 0, left.approved], [failed, 6 - failed], what);
      assert.equal((await mailboxTrouble()).length, 1, what);
      assert.equal((await crm.listSuppressions()).length, 0, what);
    } finally {
      await server.close();
    }
  }
});

test("a provider that lets a few out a day, in words nobody knows, does not use up what has waited once", async () => {
  const words = "554 5.7.0 Kontingent fuer heute erschoepft";
  for (let i = 0; i < 24; i += 1) await draft(await person());
  let left = 0;
  const t = fake(() => (left > 0 ? ((left -= 1), null) : refusal(words)));
  const start = Date.now();
  for (let day = 0; day < 4; day += 1) {
    left = 3;
    for (let minutes = 0; minutes < 8 * 60; minutes += 5) {
      const now = new Date(start + day * DAY + minutes * MINUTE);
      await pass(now);
      await sendDue(settings({ warmupStartCap: 50, minGapSeconds: 240 }), {
        transport: t.transport,
        mailboxes: [A],
        now,
      });
    }
  }
  // At most the first of each day pays for the words, as long as there is none to compare it with.
  const { sent, failed = 0, approved } = await statuses();
  assert.equal(sent, 12);
  assert.ok(failed <= 4, `${failed} given up`);
  assert.equal(approved, 12 - failed);
});

test("an email that failed once for a reason of its own does not pay for a suspended mailbox", async () => {
  for (const [words, command, last] of [
    ["554 5.7.1 Outgoing mail from this account is suspended", "DATA", 72],
    ["550 5.4.5 Daily sending limit exceeded", "RCPT TO", 72],
    // Words that say nothing: the only one that is refused is given up after a day, but the mailbox rests first.
    ["421 4.3.2 Service not available", "RCPT TO", 20],
  ] as const) {
    await clearMailTables();
    const e = await draft(await person());
    const start = Date.now();
    const run = async (hours: number, transport: Transport) => {
      await allDue();
      await sendDue(settings(), {
        transport,
        mailboxes: [A],
        now: new Date(start + hours * 60 * MINUTE),
      });
    };
    await run(0, fake(() => refusal("450 4.7.1 Greylisted, try later", "RCPT TO")).transport);
    assert.deepEqual(await mailboxTrouble(), [], "greylisting is about this email");
    for (let hours = 1; hours <= last; hours += 3)
      await run(hours, fake(() => refusal(words, command)).transport);
    assert.equal((await email(e)).status, "approved", words);
    assert.equal((await mailboxTrouble()).length, 1, "the owners hear of it");
    await run(80, fake().transport);
    assert.equal((await email(e)).status, "sent", words);
  }
});

test("emails that are refused every time are given up in the end, one a day", async () => {
  const start = Date.now();
  const tries = async (from: number, to: number) => {
    const t = fake(() => refusal("451 4.3.0 Temporary lookup failure"));
    for (let hours = from; hours < to; hours += 2) {
      await allDue();
      await sendDue(settings(), {
        transport: t.transport,
        mailboxes: [A],
        now: new Date(start + hours * 60 * MINUTE),
      });
    }
  };
  // Two of them, and a person withdraws one: the other has nobody left to be compared with.
  const [first, second] = [await draft(await person()), await draft(await person())];
  await tries(0, 48);
  assert.deepEqual(await statuses(), { approved: 2 }, "it may be the mailbox");
  await emails.rejectEmail(first.id, "not this one", ["approved"]);
  await tries(48, 72);
  assert.equal((await email(second)).status, "failed");

  // Three that nobody touches: after a week one a day, because the mailbox has sent nothing.
  await clearMailTables();
  for (let i = 0; i < 3; i += 1) await draft(await person());
  await tries(0, 7 * 24);
  assert.deepEqual(await statuses(), { approved: 3 });
  await tries(7 * 24, 7 * 24 + 20);
  assert.deepEqual(await statuses(), { approved: 2, failed: 1 });
  await tries(7 * 24 + 20, 11 * 24);
  assert.deepEqual(await statuses(), { failed: 3 });
});

test("a mailbox whose emails are refused is not well because it knows an address that does not exist", async () => {
  await draft(await person());
  const start = Date.now();
  const run = async (hours: number, transport: Transport) => {
    await allDue();
    await sendDue(settings(), {
      transport,
      mailboxes: [A],
      now: new Date(start + hours * 60 * MINUTE),
    });
  };
  const nobody = fake(() => refusal("550 5.1.1 No such user", "RCPT TO")).transport;
  await run(0, fake(() => refusal("554 5.7.1 Your account is suspended")).transport);
  assert.equal((await mailboxTrouble())[0].kind, "sending");
  await run(1, nobody);
  assert.deepEqual(await statuses(), { bounced: 1 });
  assert.equal((await mailboxTrouble()).length, 1);
  // After a failed sign-in the same answer shows that it works again.
  await clearMailTables();
  await draft(await person());
  await run(0, async () => {
    throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ECONNECTION", command: "CONN" });
  });
  assert.equal((await mailboxTrouble())[0].kind, "sign-in");
  await run(1, nobody);
  assert.deepEqual(await mailboxTrouble(), []);
});

test("an email that is refused at two mailboxes in turn does not make both of them rest", async () => {
  const stuck = await draft(await person());
  const t = fake((mail) => (mail.to === stuck.to_addr ? refusal("451 4.3.0 try later") : null));
  const start = Date.now();
  const from: string[] = [];
  // Good ones keep leaving from both, and each try of the bad one is made at the other mailbox.
  for (let turn = 0; turn < 12; turn += 1) {
    if ((await email(stuck)).status === "failed") break;
    const box = turn % 2 ? B : A;
    await draft(await person());
    await allDue();
    for (const minutes of [0, 20, 40])
      await sendDue(settings({ warmupStartCap: 50 }), {
        transport: t.transport,
        mailboxes: [box],
        now: new Date(start + turn * 6 * 60 * MINUTE + minutes * MINUTE),
      });
    from.push(box.address);
  }
  assert.equal((await email(stuck)).status, "failed", from.join());
  assert.ok((await events("mailbox.error")).length <= 2);
  assert.deepEqual(await mailboxTrouble(), []);
});

test("two emails that are really bad do not hold up the ones behind them", async () => {
  const bad = [await draft(await person()), await draft(await person())];
  const good = [await draft(await person()), await draft(await person())];
  const to = new Set(bad.map((e) => e.to_addr));
  const t = fake((mail) => (to.has(mail.to) ? refusal("554 5.6.0 Message rejected") : null));
  const start = Date.now();
  for (let minutes = 0; minutes <= 60; minutes += 5) {
    const now = new Date(start + minutes * MINUTE);
    await pass(now);
    await sendDue(settings(), { transport: t.transport, mailboxes: [A], now });
  }
  for (const e of good) assert.equal((await email(e)).status, "sent");
  for (const e of bad) assert.equal((await email(e)).status, "failed");
  assert.deepEqual(await mailboxTrouble(), []);
});

test("emails that are refused every time do not take turns at the mailbox while good ones wait", async () => {
  for (const [n, words, command] of [
    [2, "552 5.2.2 Mailbox full", "RCPT TO"],
    [2, "451 4.3.0 Try again later", "DATA"],
    [3, "554 5.6.0 Message rejected", "DATA"],
    // Words about our account, which are not true as long as the others get through.
    [2, "554 5.7.1 Blocked, authentication required", "DATA"],
  ] as const) {
    await clearMailTables();
    const bad = new Set<string>();
    // The oldest in the queue, and one of them an answer, which would go before everything else.
    for (let i = 0; i < n; i += 1) {
      const e = await draft(await person(), i ? {} : { kind: "reply", step: null });
      bad.add(e.to_addr!);
    }
    const good = [await draft(await person()), await draft(await person())];
    const t = fake((mail) => (bad.has(mail.to) ? refusal(words, command) : null));
    const start = Date.now();
    for (let minutes = 0; minutes <= 240; minutes += 5) {
      const now = new Date(start + minutes * MINUTE);
      await pass(now);
      await sendDue(settings({ minGapSeconds: 240 }), {
        transport: t.transport,
        mailboxes: [A],
        now,
      });
    }
    for (const e of good) assert.equal((await email(e)).status, "sent", words);
  }
});

test("a backlog of follow-ups for a mailbox that rests does not hide the emails of the others", async () => {
  const start = Date.now();
  for (let i = 0; i < 4; i += 1) {
    const p = await person();
    const first = await draft(p);
    await q(
      `update growth.emails set status = 'sent', sent_at = now() - interval '5 days', from_addr = $2, transport = 'smtp',
         message_id = $3 where id = $1`,
      [first.id, A.address, `<first-${first.id}@outreach.example>`],
    );
    await q(`update growth.contacts set sequence_step = 1, status = 'in_sequence' where id = $1`, [
      p.contact.id,
    ]);
    await draft(p, { step: 1 });
  }
  const fresh = await draft(await person());
  await kvSet(`mailbox:${A.address}:trouble`, {
    since: new Date(start - DAY).toISOString(),
    reason: "Suspended",
    nextTry: new Date(start + DAY).toISOString(),
    side: "send",
    kind: "sending",
  });
  const t = fake();
  for (let minutes = 0; minutes <= 15; minutes += 5) {
    const now = new Date(start + minutes * MINUTE);
    await pass(now);
    // Two at a time stand for the forty of a real tick.
    await sendDue(settings({ minGapSeconds: 240 }), {
      transport: t.transport,
      mailboxes: [A, B],
      limit: 2,
      now,
    });
  }
  assert.deepEqual(
    t.calls.map((c) => [c.box, c.mail.to]),
    [[B.address, fresh.to_addr]],
  );
});

test("a try that was refused starts the gap to the next one, and uses up no place of the day", async () => {
  await draft(await person());
  await draft(await person());
  const t = fake(() => refusal("550 5.7.1 Rejected by policy", "RCPT TO"));
  const s = settings({ minGapSeconds: 240, warmupStartCap: 1 });
  await sendDue(s, { transport: t.transport, mailboxes: [A] });
  assert.equal(t.calls.length, 1);
  assert.equal((await sendDue(s, { transport: fake().transport, mailboxes: [A] })).sent, 1);
});

test("a failure that follows one email while the mailbox sends others stops resting the mailbox", async () => {
  for (const error of [
    () => refusal("451 4.3.0 Try again later"),
    // Its server looks the recipient up for so long that the client gives up.
    () =>
      Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", command: "CONN", signedIn: true }),
  ]) {
    await clearMailTables();
    const stuck = await draft(await person());
    const t = fake((mail) => (mail.to === stuck.to_addr ? error() : null));
    let at = Date.now();
    const turn = async () => {
      await allDue();
      await sendDue(settings(), { transport: t.transport, mailboxes: [A], now: new Date(at) });
    };
    await turn();
    assert.equal((await mailboxTrouble()).length, 1, "at first it may be the mailbox");
    assert.equal((await email(stuck)).attempts, 0);
    at += 16 * MINUTE;
    await turn();
    assert.equal((await email(stuck)).attempts, 0, "nothing else has been sent yet");

    at += 16 * MINUTE;
    const other = await draft(await person());
    await q(`update growth.emails set status = 'draft' where id = $1`, [stuck.id]);
    await turn();
    assert.equal((await email(other)).status, "sent");
    await q(`update growth.emails set status = 'approved' where id = $1`, [stuck.id]);

    for (let i = 1; i <= 8; i += 1) {
      await turn();
      const { status, attempts, send_after } = await email(stuck);
      assert.deepEqual([status, attempts], [i < 8 ? "approved" : "failed", i]);
      assert.deepEqual(await mailboxTrouble(), []);
      at = Math.max(at, send_after!.getTime());
    }
    assert.match((await events("email.failed"))[0].summary, /given up after 8 attempts/);
  }
});

test("an email that is the only one, and refused for more than a day, is given up; our own limit is not its end", async () => {
  for (const [answer, end] of [
    ["451 4.3.0 Try again later", "failed"],
    ["550 5.4.5 Daily sending limit exceeded", "approved"],
  ] as const) {
    await clearMailTables();
    const e = await draft(await person());
    const t = fake(() => refusal(answer));
    const start = Date.now();
    for (let hours = 0; hours <= 48; hours += 1) {
      if ((await email(e)).status === "failed") {
        assert.ok(hours > 24);
        break;
      }
      await allDue();
      await sendDue(settings(), {
        transport: t.transport,
        mailboxes: [A],
        now: new Date(start + hours * 60 * MINUTE),
      });
    }
    assert.equal((await email(e)).status, end, answer);
    assert.equal((await mailboxTrouble()).length, 1);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Whether a mailbox works again

test("a mailbox whose sign-in failed is tried without an email, and is well again when that works", async () => {
  const e = await draft(await person());
  const start = Date.now();
  let works = false;
  const asked: string[] = [];
  const verify = async (from: Mailbox) => {
    asked.push(from.address);
    if (!works) throw new Error("Still no answer");
  };
  const down = (error: object): Transport =>
    fake(() => Object.assign(new Error("No connection"), error)).transport;
  const run = (minutes: number, o: SendOptions = {}) =>
    sendDue(settings(), {
      transport: fake().transport,
      mailboxes: [A],
      verify,
      now: new Date(start + minutes * MINUTE),
      ...o,
    });
  await run(0, { transport: down({ code: "ECONNECTION", command: "CONN" }) });
  await q(`update growth.emails set status = 'draft' where id = $1`, [e.id]); // nothing is due from here on
  await run(5);
  assert.equal(asked.length, 0, "not before it has rested");
  await run(15);
  assert.deepEqual(asked, [A.address]);
  const [still] = await mailboxTrouble();
  assert.deepEqual([still.reason, still.kind], ["Still no answer", "sign-in"]);
  assert.equal(still.nextTry!.getTime(), start + 30 * MINUTE);
  works = true;
  await run(31);
  assert.deepEqual(await mailboxTrouble(), []);
  assert.equal((await events("mailbox.recovered")).length, 1);

  // Emails were refused, then the line dropped at the next try: that is no other trouble, and a sign-in does not end it.
  await clearMailTables();
  await draft(await person());
  asked.length = 0;
  await run(0, { transport: down(refusal("554 5.7.1 Your account is suspended")) });
  await allDue();
  await run(16, { transport: down({ code: "ECONNECTION", command: "CONN" }) });
  assert.match((await mailboxTrouble())[0].reason, /No connection/, "it was tried again");
  await q(`update growth.emails set status = 'draft' where status = 'approved'`);
  await run(24 * 60);
  assert.equal(asked.length, 0);
  assert.equal((await mailboxTrouble())[0].kind, "sending");
  assert.equal((await events("mailbox.recovered")).length, 0);

  // A limit, a refused sender, or a connection lost after the sign-in: that a sign-in works says nothing about them.
  for (const error of [
    refusal("550 5.4.5 Daily sending limit exceeded"),
    refusal("550 5.7.1 Sender rejected", "MAIL FROM"),
    { code: "ETIMEDOUT", command: "CONN", signedIn: true },
    { code: "ETIMEDOUT", command: "CONN", mayHaveLeft: true },
  ]) {
    await clearMailTables();
    await draft(await person());
    asked.length = 0;
    await run(0, { transport: down(error) });
    await q(`update growth.emails set status = 'draft' where status = 'approved'`);
    await run(31);
    assert.equal(asked.length, 0);
    assert.equal((await mailboxTrouble())[0].kind, "sending");
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Who goes first

test("answers go first, then follow-ups, then first emails in the order they were written", async () => {
  const [one, two, three] = [await person(), await person(), await person()];
  const old = await draft(one, { send_after: new Date() });
  const newer = await draft(two); // due for longer, and written later
  const second = await draft(three, { step: 1 });
  const answer = await draft(three, { kind: "reply", step: null });
  const demo = await person();
  await draft(demo);
  await q(`update growth.companies set is_demo = true where id = $1`, [demo.company.id]);
  await draft(await person(), { status: "pending_approval" });
  await allDue();
  const later = await draft(await person(), { send_after: new Date(Date.now() + DAY) });
  assert.deepEqual(
    (await emails.dueToSend(10)).map((d) => d.email.id),
    [answer, second, old, newer].map((e) => e.id),
  );
  const ahead = (list: Email[]) => Promise.all(list.map((e) => emails.approvedAhead(e.id)));
  assert.deepEqual(await ahead([answer, second, old, newer, later]), [0, 0, 1, 2, 3]);
  assert.equal(await emails.approvedAhead(999_999), 0);
});

test("emails that wait for the same morning are due at the same minute, another one each day", () => {
  const s = settings({ windowStartHour: 8, windowEndHour: 16, weekdaysOnly: true });
  const minutes = new Set<number>();
  for (let day = 4; day < 9; day += 1) {
    const night = (hour: number) => nextSendTime(s, "DE", new Date(Date.UTC(2027, 0, day, hour)));
    assert.deepEqual(night(1), night(4));
    assert.ok(night(1).getUTCHours() === 7 && night(1).getUTCMinutes() < 40);
    minutes.add(night(1).getUTCMinutes());
  }
  assert.ok(minutes.size > 3);
});

test("the day's limit is divided by what waits, with a place for every window while there are enough", () => {
  const divide = (cap: number, waiting: [number, number][]) => [
    ...divideLimit(cap, new Map(waiting)).values(),
  ];
  assert.deepEqual(divide(5, [[-5, 24], [0, 24]]).sort(), [2, 3]); // prettier-ignore
  assert.deepEqual(divide(5, [[-5, 22], [0, 8], [1, 4], [3, 3], [4, 3]]), [1, 1, 1, 1, 1]); // prettier-ignore
  assert.deepEqual(divide(10, [[3, 1], [-5, 27]]), [1, 9]); // prettier-ignore
  assert.deepEqual(divide(1, [[4, 1], [0, 30], [-5, 9]]), [1, 0, 0]); // prettier-ignore
});

test("a region whose day starts late gets its part of the limit, every day", async () => {
  // In the past, so that for the store everything is due and only the sender's clock decides.
  const start = Date.parse("2026-01-05T06:00:00Z"); // a Monday
  const s = settings({
    windowStartHour: 8,
    windowEndHour: 16,
    weekdaysOnly: true,
    warmupStartCap: 5,
  });
  const country = new Map<string, string>();
  const add = async (cc: string) => {
    const p = await person({ country: cc });
    await draft(p);
    country.set(p.contact.email!, cc);
  };
  for (let i = 0; i < 12; i += 1) await add("US");
  for (let i = 0; i < 12; i += 1) await add("GB");
  const days: string[][] = [];
  const order: string[] = [];
  for (let day = 0; day < 3; day += 1) {
    const sent: string[] = [];
    for (let hour = 0; hour < 16; hour += 1) {
      const now = new Date(start + day * DAY + hour * 60 * MINUTE);
      const t = fake();
      await sendDue(s, { transport: t.transport, mailboxes: [A], now });
      await q(`update growth.emails set sent_at = $1 where sent_at > now() - interval '1 hour'`, [
        now,
      ]);
      sent.push(...t.calls.map((c) => country.get(c.mail.to)!));
      order.push(...t.calls.map((c) => c.mail.to));
    }
    days.push(sent.sort());
  }
  for (const sent of days) {
    assert.equal(sent.length, 5, "all of the limit is used");
    const us = sent.filter((cc) => cc === "US").length;
    assert.ok(us === 2 || us === 3, sent.join());
  }
  for (const cc of ["US", "GB"]) {
    const theirs = [...country.keys()].filter((a) => country.get(a) === cc);
    const sent = order.filter((a) => country.get(a) === cc);
    assert.deepEqual(sent, theirs.slice(0, sent.length), "the oldest first");
  }
});

test("one region alone, or one that cannot go today, leaves the whole limit to the other", async () => {
  const s = settings({ weekdaysOnly: true, warmupStartCap: 4 });
  for (let i = 0; i < 6; i += 1) await draft(await person({ country: "US" }));
  const sent = async (now: Date) =>
    (await sendDue(s, { transport: fake().transport, mailboxes: [A], now })).sent;
  assert.equal(await sent(new Date("2026-01-05T15:00:00Z")), 4);

  await clearMailTables();
  for (let i = 0; i < 6; i += 1) await draft(await person({ country: "US" }));
  for (let i = 0; i < 6; i += 1) {
    const e = await draft(await person({ country: "BH" }), {
      status: "pending_approval",
      body_text: BODY.replace("Hi Test, a", "Hello, this is a"),
    });
    await emails.approveEmail(e.id, e, null);
  }
  await q(`update growth.contacts k set email_kind = 'role', full_name = null, email = 'info@' || c.domain
    from growth.companies c where c.id = k.company_id and c.country = 'BH'`);
  // On a Sunday only Bahrain works, and by Monday the places are free again.
  assert.equal(await sent(new Date("2026-01-04T02:00:00Z")), 4);
});

test("follow-ups that only a suspended mailbox may send take no place at the others", async () => {
  // B's follow-ups go to America, whose day is not over before the next one in Britain begins.
  for (let i = 0; i < 6; i += 1) {
    const p = await person({ country: "US" });
    const first = await draft(p);
    await q(
      `update growth.emails set status = 'sent', from_addr = $2, transport = 'smtp',
         sent_at = now() - interval '5 days' where id = $1`,
      [first.id, B.address],
    );
    await draft(p, { step: 1 });
  }
  for (let i = 0; i < 8; i += 1) await draft(await person({ country: "GB" }));
  const down: Transport = async (from, mail) => {
    if (from.address === B.address) throw refusal("554 5.7.1 Your account is suspended");
    return t.transport(from, mail);
  };
  const t = fake();
  const s = settings({ windowStartHour: 8, windowEndHour: 16, warmupStartCap: 4 });
  await q(`update growth.emails set send_after = '2026-01-05T06:00:00Z' where status = 'approved'`);
  await sendDue(s, { transport: down, mailboxes: [A, B], now: new Date("2026-01-05T09:00:00Z") });
  assert.equal(t.calls.length, 4, "all of A's limit goes to the emails it may send");
});

// ---------------------------------------------------------------------------------------------------------------------
// A person who is erased at that moment

test("nothing is stored for a person whose details have been erased", async () => {
  const p = await person();
  await erasePerson(p.contact.id, { suppress: false });
  assert.ok((await contactOf(p)).purged_at);
  await assert.rejects(draft(p), emails.ErasedContact);
  await assert.rejects(draft(p, { kind: "reply", step: null }), emails.ErasedContact);
  await assert.rejects(draft(p, { contact_id: 999_999 }), emails.ErasedContact);
  assert.equal((await q(`select 1 from growth.emails`)).length, 0);

  const secret = "Test Person wrote from test@company.example";
  const task = {
    kind: "reply_needed" as const,
    company_id: p.company.id,
    title: secret,
    brief: secret,
    draft: secret,
  };
  const row = await emails.createHandoff({ ...task, contact_id: p.contact.id });
  assert.deepEqual([row.contact_id, row.draft, row.status], [null, null, "open"]);
  assert.doesNotMatch(JSON.stringify(row), /Test Person|test@/);

  const other = await person();
  const kept = await emails.createHandoff({ ...task, contact_id: other.contact.id });
  assert.deepEqual([kept.title, kept.draft, kept.contact_id], [secret, secret, other.contact.id]);
  assert.equal((await emails.createHandoff(task)).title, secret, "a task about nobody");
  // Nobody to look up: an email without a person is stored as before.
  assert.ok((await draft(other, { contact_id: null as never })).id);
});

test("recording a sent email and erasing its recipient wait for each other instead of blocking", async () => {
  const p = await person();
  const e = await draft(p);
  const t = fake();
  const db = await getPool().connect();
  let erased: Promise<unknown> = Promise.resolve();
  // An erasure takes the person first, then their emails. It has the person when the server confirms.
  const transport: Transport = async (from, mail) => {
    const sent = await t.transport(from, mail);
    await db.query("begin");
    await db.query(`select 1 from growth.contacts where id = $1 for update`, [p.contact.id]);
    erased = new Promise((done) => setTimeout(done, 200))
      .then(() =>
        db.query(`select 1 from growth.emails where contact_id = $1 for update`, [p.contact.id]),
      )
      .finally(() => db.query("commit"));
    return sent;
  };
  try {
    assert.equal((await sendDue(settings(), { transport, mailboxes: [A] })).sent, 1);
    await erased;
  } finally {
    db.release();
  }
  assert.equal((await email(e)).status, "sent");
  assert.equal((await contactOf(p)).sequence_step, 1);
});
