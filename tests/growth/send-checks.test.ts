import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mergeSettings, type Settings } from "@/lib/growth/settings";
import type { Email, GuardVerdict } from "@/lib/growth/types";
import { neverLeft } from "@/lib/server/growth/admin/emails";
import { kvGet, kvSet, q } from "@/lib/server/growth/db";
import {
  addedBySystem,
  composeBody,
  disclosure,
  footer,
  withoutFooter,
} from "@/lib/server/growth/mail/compose";
import { heldByPlan } from "@/lib/server/growth/mail/holds";
import { ingest } from "@/lib/server/growth/mail/inbound";
import {
  bouncePause,
  dailyCap,
  mailboxStart,
  mailboxTrouble,
  sendDue,
  type SendOptions,
  type Transport,
} from "@/lib/server/growth/mail/sender";
import { readToken } from "@/lib/server/growth/mail/unsubscribe";
import { startTick } from "@/lib/server/growth/orchestrator/tick";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { acquireLease, listEvents, releaseLease } from "@/lib/server/growth/store/runs";
import { getSettings, saveSettings } from "@/lib/server/growth/store/settings";
import {
  A,
  B,
  backdate,
  BODY,
  clearMailTables,
  contactOf,
  DAY,
  draft,
  email,
  endMailTests,
  fake,
  incoming,
  inSequence,
  mailboxRead,
  person,
  report,
  settings,
  startMailTests,
} from "./mail-fixtures";

/** What is looked at in the moment before an email leaves, and what follows when a mailbox or the store fails. */

before(startMailTests);
beforeEach(clearMailTables);
after(endMailTests);

const MINUTE = 60_000;
const events = (type: string) => listEvents({ types: [type] });
const send = (t: ReturnType<typeof fake>, s: Settings = settings(), o: SendOptions = {}) =>
  sendDue(s, { transport: t.transport, mailboxes: [A], ...o });
const dueNow = (e: Email) => q(`update growth.emails set send_after = now() where id = $1`, [e.id]);

type Someone = Awaited<ReturnType<typeof person>>;

/** Words that greet nobody by name, for whoever is not known by the name on record. */
const NAMELESS = BODY.replace("Hi Test, a", "Hello, this is a");

/** A message from a person and the approved answer to it. `from` is the address they wrote from. */
async function answerTo(
  p: Someone,
  from = p.contact.email!,
  over: Partial<emails.DraftInput> = {},
) {
  const question = incoming(p.contact.email!, { subject: "Question" });
  await ingest(question, report());
  await q(
    `update growth.emails set from_addr = $2, classification = 'question' where message_id = $1`,
    [question.messageId, from],
  );
  return draft(p, {
    kind: "reply",
    step: null,
    subject: "Re: Question",
    in_reply_to: question.messageId,
    to_addr: from,
    body_text: NAMELESS,
    ...over,
  });
}

const failing = (code: number, command: string, response: string, more: object = {}) =>
  fake(() =>
    Object.assign(new Error(response), { responseCode: code, command, response, ...more }),
  );

// ---------------------------------------------------------------------------------------------------------------------
// Mail that has not been read

test("no first email or follow-up leaves while any mailbox is unread, but answers do", async () => {
  const cold = await draft(await person());
  const old = new Date(Date.now() - 16 * MINUTE);
  for (const [what, boxes, reads] of [
    ["the mailbox was read too long ago", [A], () => mailboxRead([A.address], old)],
    ["it was never read", [A], () => mailboxRead([A.address], null)],
    ["another mailbox was not read", [A, B], () => mailboxRead([B.address], old)],
    ["another mailbox cannot be read at all", [A, { ...B, imap: null }], async () => {}],
  ] as const) {
    await mailboxRead();
    await reads();
    const warm = await answerTo(await person());
    const t = fake();
    const r = await send(t, settings(), { mailboxes: [...boxes] });
    assert.equal(r.sent, 1, what);
    assert.match(r.skipped!, /an opt-out may be lying unread: [ab]@outreach\.example/, what);
    assert.equal((await email(warm)).status, "sent", what);
    const held = await email(cold);
    assert.deepEqual([held.status, held.attempts], ["approved", 0], what);
  }

  await mailboxRead([A.address, B.address], new Date(Date.now() - 14 * MINUTE));
  const r = await send(fake(), settings(), { mailboxes: [A, B] });
  assert.deepEqual([r.sent, r.skipped], [1, undefined]);
});

test("a rehearsal does not wait for the mail to be read", async () => {
  await mailboxRead([A.address], null);
  await draft(await person());
  assert.equal((await send(fake(), settings({ mode: "dry_run" }))).sent, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// Mailboxes in trouble

test("a mailbox that cannot sign in rests, keeps its emails unharmed and is named once", async () => {
  const p = await inSequence(); // from A
  await backdate(5);
  await dueNow(p.next);
  const other = await draft(await person(), { send_after: new Date() }); // after that one
  const down: Transport = async (box, mail) => {
    if (box.address === A.address)
      throw Object.assign(new Error("Invalid login: 535 5.7.8 Bad credentials"), {
        code: "EAUTH",
        command: "AUTH PLAIN",
        responseCode: 535,
      });
    return good.transport(box, mail);
  };
  const good = fake();
  const start = new Date();
  const run = (minutes: number, transport: Transport = down) =>
    sendDue(settings(), {
      transport,
      mailboxes: [A, B],
      now: new Date(start.getTime() + minutes * MINUTE),
    });

  assert.equal((await run(0)).failed, 1);
  assert.equal((await email(other)).from_addr, B.address, "the other mailbox goes on");
  const [trouble, ...more] = await mailboxTrouble();
  assert.equal(more.length, 0);
  assert.equal(trouble.address, A.address);
  assert.equal(trouble.since.getTime(), start.getTime());
  assert.equal(trouble.nextTry!.getTime(), start.getTime() + 15 * MINUTE);
  assert.match(trouble.reason, /Invalid login/);

  // Far more tries than an email has: the fault is the mailbox's. Each waits longer, up to four hours.
  let at = 0;
  const waits: number[] = [];
  for (let i = 0; i < 9; i += 1) {
    const next = (await mailboxTrouble())[0].nextTry!.getTime() - start.getTime();
    waits.push(next / MINUTE - at);
    at = next / MINUTE;
    await dueNow(p.next);
    await run(at);
  }
  assert.deepEqual(waits, [15, 15, 30, 60, 120, 240, 240, 240, 240]);
  const waiting = await email(p.next);
  assert.deepEqual([waiting.status, waiting.attempts], ["approved", 0]);
  assert.equal(good.calls.length, 1, "a follow-up does not move to another mailbox");
  assert.equal((await events("mailbox.error")).length, 1);
  assert.equal((await events("email.failed")).length, 0);

  await dueNow(p.next);
  const back = fake();
  assert.equal((await run(at + 241, back.transport)).sent, 1);
  assert.equal(back.calls[0].box, A.address);
  assert.deepEqual(await mailboxTrouble(), []);
  const [event, ...again] = await events("mailbox.recovered");
  assert.equal(again.length, 0);
  assert.equal(event.agent, "system");
});

test("the activity feed says in words that no mail server answered, and keeps a server's own words", async () => {
  const said = async (failure: ReturnType<typeof failing>) => {
    await clearMailTables();
    await draft(await person());
    await send(failure);
    return (await events("mailbox.error")).map((e) => e.summary);
  };
  const refused = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:587"), {
    code: "ESOCKET",
    command: "CONN",
  });
  const waits = `Could not send from ${A.address}. Its emails wait until it works again: `;
  assert.deepEqual(await said(fake(() => refused)), [
    `${waits}The mail server refused the connection (127.0.0.1:587)`,
  ]);
  // A host with several addresses, none of which answered: that error has no words of its own.
  const none = Object.assign(new AggregateError([refused, refused]), {
    code: "ECONNREFUSED",
    command: "CONN",
  });
  assert.deepEqual(await said(fake(() => none)), [
    `${waits}The mail server refused the connection (127.0.0.1:587)`,
  ]);
  const [own] = await said(failing(535, "AUTH PLAIN", "535 Login closed", { code: "EAUTH" }));
  assert.match(own, /works again: .*535 Login closed/);
});

test("credentials in a server's words reach neither the store nor the activity feed", async () => {
  await draft(await person());
  const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
  await send(failing(535, "AUTH PLAIN", `535 rejected ${key}`, { code: "EAUTH" }));
  assert.doesNotMatch((await mailboxTrouble())[0].reason, /abcdefghij/);
  assert.doesNotMatch(JSON.stringify(await events("mailbox.error")), /abcdefghij/);
});

const reasonOf = async (e: Email, t: ReturnType<typeof fake>) =>
  `${(await email(e)).error ?? (await mailboxTrouble())[0]?.reason ?? "no reason"} (${t.calls.length})`;

test("whose fault a refusal is decides who pays for it", async () => {
  for (const [t, attempts, resting] of [
    [failing(421, "RCPT TO", "421 4.7.0 Too many connections"), 0, 1],
    [failing(550, "RCPT TO", "550 5.4.5 Daily sending limit exceeded"), 0, 1],
    [failing(451, "DATA", "451 4.3.0 Try again later"), 0, 1],
    [failing(550, "MAIL FROM", "550 5.7.1 Sender rejected"), 0, 1],
    [failing(550, "RCPT TO", "550 5.1.8 Access denied, bad outbound sender"), 0, 1],
    [failing(550, "DATA", "550 5.1.8 Access denied, bad outbound sender"), 0, 1],
    [failing(450, "RCPT TO", "450 4.7.1 Rate limit exceeded, too much mail from a@x"), 0, 1],
    [failing(554, "RCPT TO", "554 5.7.1 Relay access denied"), 0, 1],
    [failing(550, "RCPT TO", "550 x.example has exceeded the max emails per hour (30/30)"), 0, 1],
    [failing(550, "RCPT TO", "550 Please turn on SMTP Authentication in your client"), 0, 1],
    [failing(550, "DATA", "550 5.1.90 You've reached your daily limit for recipients"), 0, 1],
    [failing(550, "DATA", "550 5.7.501 Access denied, spam abuse detected"), 0, 1],
    [failing(554, "DATA", "554 5.7.1 Outgoing mail from this account is suspended"), 0, 1],
    [failing(550, "DATA", "550 5.4.6 Unusual sending activity detected"), 0, 1],
    [failing(451, "RCPT TO", "451 4.7.1 Greylisted"), 1, 0],
    [failing(552, "RCPT TO", "552 5.2.2 Mailbox full, try later"), 1, 0],
    [failing(554, "RCPT TO", "554 5.7.1 Rejected by policy"), 1, 0],
    [failing(550, "RCPT TO", "550 Refused"), 1, 0],
    [failing(550, "RCPT TO", "550 mailbox unavailable\n550 Sender address is not allowed."), 0, 1],
    [failing(550, "RCPT TO", "550 5.1.0 Sending address not accepted due to spam filter"), 0, 1],
    // Whose address is unknown here nobody can say, but it is ours that is named.
    [failing(550, "RCPT TO", `550 User unknown: ${A.address}`), 1, 0],
  ] as const) {
    const p = await person();
    const e = await draft(p);
    await send(t);
    const what = `${t.calls.length}: ${await reasonOf(e, t)}`;
    assert.equal(await crm.isSuppressed(p.contact.email!), null, what);
    const { status, attempts: counted, message_id } = await email(e);
    assert.deepEqual([status, counted, message_id], ["approved", attempts, null], what);
    assert.equal((await mailboxTrouble()).length, resting, what);
    await clearMailTables();
  }
  for (const words of ["550 5.1.1 Not here", "550 No such user", "553 5.1.3 Bad address"]) {
    const p = await person();
    await draft(p);
    await send(failing(Number(words.slice(0, 3)), "RCPT TO", words));
    assert.equal(await crm.isSuppressed(p.contact.email!), "bounced", words);
    assert.deepEqual(await mailboxTrouble(), [], words);
  }
});

test("trouble with reading does not stop sending, and neither side hides or ends the other's", async () => {
  const known = {
    since: new Date().toISOString(),
    reason: "Mail cannot be read",
    nextTry: new Date(Date.now() + DAY).toISOString(),
    side: "read",
  };
  const sides = async () => (await mailboxTrouble()).map((b) => [b.address, b.side, b.reason]);
  const unread = [A.address, "read", "Mail cannot be read"];
  // As it is stored now, and as it was before the two sides had a key each.
  for (const key of [`mailbox:${A.address}:trouble:read`, `mailbox:${A.address}:trouble`]) {
    await clearMailTables();
    await kvSet(key, known);
    await draft(await person());
    assert.equal((await send(fake())).sent, 1);
    assert.deepEqual(await kvGet(key), known);
    assert.deepEqual(await sides(), [unread]);
  }

  await clearMailTables();
  await kvSet(`mailbox:${A.address}:trouble:read`, known);
  await draft(await person());
  await send(failing(535, "AUTH PLAIN", "535 Bad credentials", { code: "EAUTH" }));
  assert.deepEqual(await sides(), [[A.address, "send", "535 Bad credentials"], unread]);
  await q(`update growth.emails set send_after = now()`);
  await send(fake(), settings(), { now: new Date(Date.now() + 16 * MINUTE) });
  assert.deepEqual(await sides(), [unread]);
});

// ---------------------------------------------------------------------------------------------------------------------
// To whom an answer goes

test("an answer goes to the address the person wrote from, and its link stops both", async () => {
  const p = await person({ country: "DE" });
  await answerTo(p, "Alias@elsewhere.example");
  const t = fake();
  assert.equal((await send(t)).sent, 1);
  const { mail } = t.calls[0];
  assert.equal(mail.to, "alias@elsewhere.example");
  // The source on record is that of the other address.
  assert.match(mail.text, /\nYou wrote to us from this address\. How we handle data: /);
  assert.doesNotMatch(mail.text, /I found this address/);
  const owner = readToken(new URL(mail.unsubscribeUrl!).searchParams.get("t")!);
  assert.deepEqual(owner, {
    contactId: p.contact.id,
    email: p.contact.email,
    other: "alias@elsewhere.example",
  });
});

test("an objection from either address stops the answer", async () => {
  for (const which of ["own", "other"] as const) {
    const p = await person();
    const e = await answerTo(p, `${which}@elsewhere.example`);
    await crm.suppress(
      "email",
      which === "own" ? p.contact.email! : `${which}@elsewhere.example`,
      "unsubscribed",
    );
    const t = fake();
    assert.equal((await send(t)).cancelled, 1, which);
    assert.equal(t.calls.length, 0);
    assert.equal((await email(e)).status, "cancelled");
  }
});

test("an answer to an address nobody wrote from is blocked, and one that bounces spares the contact", async () => {
  const p = await person();
  const e = await answerTo(p);
  await q(`update growth.emails set to_addr = 'someone@else.example' where id = $1`, [e.id]);
  const t = fake();
  await send(t);
  assert.equal(t.calls.length, 0);
  const blocked = await email(e);
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.guard!.blocks[0], /neither the one on record/);
  const [stopped] = await events("email.stopped");
  assert.match(stopped.summary, /neither the one on record/);
  assert.doesNotMatch(JSON.stringify(stopped), /someone@/, "the feed names no address");

  const two = await person();
  const answer = await answerTo(two, "gone@elsewhere.example");
  await send(failing(550, "RCPT TO", "550 5.1.1 No such user"));
  assert.equal((await email(answer)).status, "bounced");
  assert.equal(await crm.isSuppressed("gone@elsewhere.example"), "bounced");
  assert.equal(await crm.isSuppressed(two.contact.email!), null);
  assert.notEqual((await contactOf(two)).status, "bounced");
});

// ---------------------------------------------------------------------------------------------------------------------
// The words and the recipient, once more

test("words that break a rule by now block an approved email, with the reason kept", async () => {
  const e = await draft(await person());
  const s = mergeSettings(settings(), {
    facts: { forbiddenTerms: ["routine questions"] },
  });
  const t = fake();
  const r = await send(t, s);
  assert.equal(r.cancelled, 1);
  assert.equal(t.calls.length, 0);
  const blocked = await email(e);
  assert.deepEqual([blocked.status, blocked.approved_by, blocked.attempts], ["blocked", null, 0]);
  assert.equal(blocked.guard!.ok, false);
  assert.match(blocked.guard!.blocks.join(), /routine questions/i);
  assert.equal((await events("email.stopped"))[0].agent, "system");
});

test("a company that was stopped or whose domain is listed gets no more, wherever the address is", async () => {
  const stopped = await person();
  const listed = await person();
  await q(`update growth.contacts set email = 'test@parent.example' where id = $1`, [
    listed.contact.id,
  ]);
  const list = [await draft(stopped), await draft(listed)];
  await crm.stopCompanyOutreach(stopped.company.id, "Asked on the phone");
  await crm.suppress("domain", listed.company.domain, "manual");
  const t = fake();
  assert.equal((await send(t)).cancelled, 2);
  assert.equal(t.calls.length, 0);
  for (const e of list) assert.equal((await email(e)).status, "cancelled");
});

test("an approved email leaves whatever the fit score is by now, also when there is none", async () => {
  for (const score of [1, null]) {
    const p = await person();
    const e = await draft(p);
    await q("update growth.companies set fit_score = $2, chosen_at = null where id = $1", [
      p.company.id,
      score,
    ]);
    assert.equal((await send(fake())).sent, 1, `${score}`);
    assert.equal((await email(e)).status, "sent", `${score}`);
  }
});

test("the stop of a company holds for its other records too, but not for an answer", async () => {
  const stopped = await person({ domain: "eu.acme.example" });
  await crm.stopCompanyOutreach(stopped.company.id, "Asked us to");
  const parent = await person({ domain: "acme.example" });
  // On the stopped company's own domain, and filed under another record.
  await q(`update growth.contacts set email = 'sales@eu.acme.example' where id = $1`, [
    parent.contact.id,
  ]);
  const cold = await draft(parent);
  const warm = await answerTo(await person({ domain: "shop.eu.acme.example" }));
  const free = await draft(await person({ domain: "notacme.example" }));
  const t = fake();
  const r = await send(t);
  assert.deepEqual([r.sent, r.cancelled], [2, 1]);
  assert.equal((await email(cold)).status, "cancelled");
  assert.match((await email(cold)).reject_reason!, new RegExp(stopped.company.name));
  for (const e of [warm, free]) assert.equal((await email(e)).status, "sent");
});

test("an objection or a stop in the very moment of sending still counts", async () => {
  // The settings are read three times before the first email leaves its place: the last read is after the claim.
  const claimed = async () =>
    (await q(`select 1 from growth.emails where status = 'sending'`)).length > 0;
  const p = await person();
  const e = await draft(p);
  const t = fake();
  await send(t, settings(), {
    current: async () => {
      if (await claimed()) await crm.suppress("email", p.contact.email!, "unsubscribed");
      return settings();
    },
  });
  assert.equal((await email(e)).status, "cancelled");

  const other = await draft(await person());
  await send(t, settings(), {
    current: async () => ({ ...settings(), killSwitch: await claimed() }),
  });
  const back = await email(other);
  assert.deepEqual([back.status, back.attempts, back.message_id], ["approved", 0, null]);
  assert.equal(t.calls.length, 0);

  // Its research goes at that moment, so nothing says any more what it rests on.
  await clearMailTables();
  const bare = await draft(await person());
  await send(t, settings(), {
    current: async () => {
      if (await claimed()) await q(`delete from growth.research_briefs`);
      return settings();
    },
  });
  assert.equal(t.calls.length, 0);
  const back2 = await email(bare);
  assert.deepEqual(
    [back2.status, back2.approved_by, back2.approved_body, back2.attempts],
    ["pending_approval", null, null, 0],
  );
});
// ---------------------------------------------------------------------------------------------------------------------
// A newer message

test("an answer waits for a newer message to be read, and is withdrawn when that is a no", async () => {
  for (const [classification, status] of [
    [null, "approved"],
    ["unsubscribe", "cancelled"],
    ["not_interested", "cancelled"],
    ["question", "sent"],
  ] as const) {
    const p = await person();
    const first = await answerTo(p);
    assert.equal(await emails.newerRefusal(await email(first)), false);
    const later = incoming(p.contact.email!, { text: "One more thing." });
    await ingest(later, report());
    // Reading it withdrew that answer. One an agent was writing at that moment is stored only now.
    assert.equal((await email(first)).status, "cancelled");
    const e = await draft(p, {
      kind: "reply",
      step: null,
      in_reply_to: first.in_reply_to,
      body_text: NAMELESS,
    });
    await q(`update growth.emails set classification = $2 where message_id = $1`, [
      later.messageId,
      classification,
    ]);
    assert.equal(
      await emails.newerRefusal(await email(e)),
      status !== "sent",
      String(classification),
    );
    await send(fake());
    const after = await email(e);
    assert.equal(after.status, status, String(classification));
    if (status === "approved") {
      assert.ok(after.send_after!.getTime() > Date.now() + 5 * MINUTE);
      assert.equal(after.attempts, 0);
      await q(`delete from growth.emails where id = $1`, [e.id]);
    }
  }
});

test("the answer to the no itself is not caught", async () => {
  const e = await answerTo(await person());
  await q(`update growth.emails set classification = 'not_interested' where direction = 'in'`);
  assert.equal(await emails.newerRefusal(await email(e)), false);
  assert.equal((await send(fake())).sent, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// Sent and moved on, or neither

test("when the step after the send fails, nothing is half recorded and nothing goes out twice", async () => {
  const p = await person();
  const e = await draft(p);
  const t = fake();
  await q(`create function growth.refuse() returns trigger language plpgsql as
    $$ begin raise exception 'the database went away'; end $$`);
  await q(`create trigger refuse before update of sequence_step on growth.contacts
    for each row execute function growth.refuse()`);
  try {
    await assert.rejects(send(t), /went away/);
  } finally {
    await q(`drop trigger refuse on growth.contacts`);
    await q(`drop function growth.refuse()`);
  }
  assert.equal((await email(e)).status, "sending");
  assert.equal((await contactOf(p)).sequence_step, 0);
  await send(t);
  assert.equal(t.calls.length, 1);

  // Settled later as one that may have left, and the person goes on.
  await q(`update growth.emails set updated_at = now() - interval '25 minutes' where id = $1`, [
    e.id,
  ]);
  await send(t);
  assert.equal(t.calls.length, 1);
  assert.equal(neverLeft(await email(e)), false);
  assert.equal((await contactOf(p)).sequence_step, 1);
});

test("a person has one email per step, also when two runs write at once", async () => {
  const p = await person();
  const both = await Promise.allSettled([draft(p), draft(p)]);
  assert.deepEqual(both.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  await assert.rejects(draft(p, { status: "blocked" }), emails.DuplicateEmail);
  await q(`update growth.emails set status = 'cancelled'`);
  await draft(p);
  await draft(p, { step: 1 });
  const reply = { kind: "reply", step: null } as const;
  await draft(p, reply);
  await draft(p, reply); // answers are no steps
});

// ---------------------------------------------------------------------------------------------------------------------
// Emails nobody read

/** Settings that ask for what no setting can give. */
const auto = () =>
  mergeSettings(settings(), {
    agents: { outreach: { autonomy: "auto" }, inbox: { autonomy: "auto" } },
  });

test("an email approved by an agent, in bulk or by nobody named is handed back, whatever the settings", async () => {
  // The database refuses such a row. Without its rule the code has to hold on its own.
  await q(`alter table growth.emails drop constraint emails_person_approval`);
  try {
    const read = [await draft(await person()), await answerTo(await person())];
    const unread = [];
    for (const by of ["auto", "bulk", null]) {
      for (const e of [
        await draft(await person()),
        await draft(await person({ country: "FR" })),
        await answerTo(await person()),
      ]) {
        await q(`update growth.emails set approved_by = $2 where id = $1`, [e.id, by]);
        assert.equal(await emails.claimForSending(e.id), false, "nor can it be claimed");
        unread.push(e);
      }
    }
    const t = fake();
    const r = await send(t, auto());
    assert.deepEqual([r.sent, r.cancelled, t.calls.length], [2, 9, 2]);
    for (const e of read) assert.equal((await email(e)).status, "sent");
    for (const e of unread) {
      const back = await email(e);
      assert.deepEqual(
        [back.status, back.approved_by, back.approved_body],
        ["pending_approval", null, null],
      );
      assert.match(back.guard!.warnings[0], /^Nobody has read and approved this email/);
    }
    assert.equal((await events("email.returned")).length, 9);
  } finally {
    await clearMailTables();
    await q(`alter table growth.emails add constraint emails_person_approval
      check (status <> 'approved' or coalesce(approved_by, '') = 'person')`);
  }
});

test("a first email or a follow-up without research is handed back, and an answer without any leaves", async () => {
  const bare = await draft(await person(), { research_brief_id: null });
  assert.equal((await email(bare)).approved_by, "person");
  assert.equal(await emails.claimForSending(bare.id), false, "the claim refuses it by itself");

  const p = await inSequence();
  await q(`update growth.emails set research_brief_id = null, send_after = now() where id = $1`, [
    p.next.id,
  ]);
  await q(`update growth.contacts set next_step_at = now() where id = $1`, [p.contact.id]);
  await q(`update growth.emails set sent_at = now() - interval '5 days' where id = $1`, [
    p.first.id,
  ]);
  const answer = await answerTo(await person());
  assert.equal(answer.research_brief_id, null);

  const t = fake();
  await send(t, auto());
  assert.equal(t.calls.length, 1);
  assert.equal((await email(answer)).status, "sent");
  for (const e of [bare, p.next]) {
    const back = await email(e);
    assert.deepEqual([back.status, back.approved_by], ["pending_approval", null]);
    assert.match(back.guard!.warnings[0], /^No research was done for this message/);
  }
});

test("an approved text cannot be replaced in the store, and what was approved is what leaves", async () => {
  const e = await draft(await person());
  const next = {
    subject: "Other subject",
    body: BODY.replace("a short note", "a text nobody approved"),
    guard: { ok: true, blocks: [], warnings: [] },
    sendAfter: null,
  };
  assert.equal(await emails.approveWithText(e.id, e, next), false);
  assert.deepEqual(await email(e), e);
  const t = fake();
  assert.equal((await send(t)).sent, 1);
  assert.equal(t.calls[0].mail.subject, e.subject);
  assert.ok(t.calls[0].mail.text.startsWith(BODY));
});

test("an email whose text differs from the approved one is handed back, whatever changed it", async () => {
  const changed = [await draft(await person()), await answerTo(await person())];
  for (const e of changed) {
    await q(`update growth.emails set body_text = body_text || ' One more line.' where id = $1`, [
      e.id,
    ]);
    assert.equal(await emails.claimForSending(e.id), false, "the claim refuses it by itself");
  }
  // Approved before the approved text was kept.
  const old = await answerTo(await person());
  await q(`update growth.emails set approved_body = null where id = $1`, [old.id]);

  const t = fake();
  assert.equal((await send(t)).sent, 1);
  assert.equal((await email(old)).status, "sent");
  for (const e of changed) {
    const back = await email(e);
    assert.deepEqual(
      [back.status, back.approved_by, back.approved_body],
      ["pending_approval", null, null],
    );
    assert.match(back.guard!.warnings[0], /^Its text was changed after it was approved/);
  }

  const undone = await draft(await person());
  await q(`update growth.emails set status = 'sending', body_text = 'Other' where id = $1`, [
    undone.id,
  ]);
  await emails.unclaim(undone.id, new Date());
  const back = await email(undone);
  assert.deepEqual([back.status, back.approved_by], ["pending_approval", null]);
});

test("a send that is undone returns an email to a person unless it may leave", async () => {
  const until = new Date();
  const undo = async (e: Email) => {
    await q(`update growth.emails set status = 'sending' where id = $1`, [e.id]);
    await emails.unclaim(e.id, until);
    const { status, approved_by, approved_body } = await email(e);
    return [status, approved_by, approved_body];
  };
  const waits = ["pending_approval", null, null];
  assert.deepEqual(await undo(await draft(await person())), ["approved", "person", BODY]);
  assert.deepEqual(await undo(await draft(await person(), { research_brief_id: null })), waits);
  const answer = await answerTo(await person());
  assert.deepEqual((await undo(answer)).slice(0, 2), ["approved", "person"]);
  await q(`update growth.emails set status = 'sending', approved_by = 'auto' where id = $1`, [
    answer.id,
  ]);
  assert.deepEqual(await undo(await email(answer)), waits);
});

test("a text a person has read leaves, although only the recipient's record speaks for its claim", async () => {
  const p = await person();
  await q(`update growth.companies set summary = 'SOC 2 certified since May.' where id = $1`, [
    p.company.id,
  ]);
  const e = await draft(p, { body_text: `${BODY} You are SOC 2 certified; so is the bench.` });
  await send(fake());
  assert.equal((await email(e)).status, "sent");
});

// ---------------------------------------------------------------------------------------------------------------------
// Settings that change during a tick

test("switching to a rehearsal or off stops the emails that have not left yet", async () => {
  for (const mode of ["dry_run", "off"] as const) {
    await draft(await person());
    const second = await draft(await person());
    const t = fake();
    const r = await send(t, settings(), {
      current: async () => settings(t.calls.length ? { mode } : {}),
    });
    assert.equal(r.sent, 1);
    assert.match(r.skipped!, /switched off or changed/);
    const left = await email(second);
    assert.deepEqual([left.status, left.transport], ["approved", null]);
    await clearMailTables();
  }
});

test("a tick asks for the settings anew, so what a person saves meanwhile holds at once", async () => {
  await saveSettings(settings());
  await draft(await person());
  const second = await draft(await person());
  const t = fake();
  const transport: Transport = async (from, mail) => {
    await saveSettings({ sending: { mode: "off" } as Settings["sending"] });
    return t.transport(from, mail);
  };
  // Only the short part of a tick, which runs no agent.
  const { report: tick } = await startTick({
    send: { transport, mailboxes: [A] },
    inbox: { mailboxes: [] },
    sendTeam: async () => {},
  });
  assert.equal(tick.steps.send?.result?.sent, 1, tick.steps.send?.error);
  assert.equal(t.calls.length, 1);
  assert.equal((await email(second)).status, "approved");
});

test("a tick that sent for longer than its lease does not end the lease of the next one", async () => {
  await draft(await person());
  const t = fake();
  const transport: Transport = async (from, mail) => {
    await releaseLease("send"); // it ran out, and another tick took over
    assert.ok(await acquireLease("send", 60));
    return t.transport(from, mail);
  };
  assert.equal((await sendDue(settings(), { transport, mailboxes: [A] })).sent, 1);
  assert.equal(await acquireLease("send", 60), null, "the other tick is still sending");
});

// ---------------------------------------------------------------------------------------------------------------------
// Paused work

test("an email of a paused campaign or segment waits and goes out when the work goes on", async () => {
  const p = await person();
  const segment = settings().segments[0];
  await q(`update growth.companies set segment = $1 where id = $2`, [segment.key, p.company.id]);
  const campaign = await crm.ensureCampaign(segment.key, segment.offer, segment.name);
  const e = await draft(p, { campaign_id: campaign.id });
  const answer = await answerTo(await person());
  const target = async () => ({
    email: await email(e),
    company: (await crm.getCompany(p.company.id))!,
  });
  const off = {
    ...settings(),
    segments: settings().segments.map((s) => ({ ...s, enabled: s.key !== segment.key })),
  };

  await q(`update growth.campaigns set status = 'paused' where id = $1`, [campaign.id]);
  assert.equal(
    await heldByPlan(await target(), settings()),
    "Messages for this segment are paused",
  );
  const held = await email(e);
  assert.equal((await send(fake())).sent, 1, "the answer");
  assert.equal((await email(answer)).status, "sent");
  assert.deepEqual(await email(e), held, "nothing about it changes");

  await q(`update growth.campaigns set status = 'active' where id = $1`, [campaign.id]);
  assert.match((await heldByPlan(await target(), off))!, /^The segment ".+" is switched off$/);
  assert.equal((await send(fake(), off)).sent, 0);
  assert.equal(await heldByPlan(await target(), settings()), null);
  assert.equal((await send(fake())).sent, 1);
});

test("held emails do not hide the ones behind them", async () => {
  const campaign = await crm.ensureCampaign(
    "some-segment",
    settings().segments[0].offer,
    "Some campaign",
  );
  for (let i = 0; i < 5; i += 1) await draft(await person(), { campaign_id: campaign.id });
  await q(`update growth.campaigns set status = 'paused'`);
  const free = await draft(await person());
  assert.equal((await send(fake(), settings(), { limit: 2 })).sent, 1);
  assert.equal((await email(free)).status, "sent");
});

// ---------------------------------------------------------------------------------------------------------------------
// The warm-up of each mailbox

test("each mailbox warms up from its own first real email", async () => {
  const s = settings({ warmupStartCap: 5, warmupWeeklyStep: 5, dailyCapPerMailbox: 30 });
  const now = new Date("2026-12-23T12:00:00Z");
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  assert.equal(dailyCap(s, now, null), 5);
  assert.equal(dailyCap(s, now, ago(15)), 15);
  const reset = mergeSettings(s, { sending: { warmupStartedAt: ago(8).toISOString() } });
  assert.equal(dailyCap(reset, now, ago(15)), 10, "the later date counts");
  assert.equal(dailyCap(reset, now, ago(2)), 5);
  assert.equal(dailyCap(reset, now, null), 5, "a new mailbox is new, however old the date");

  for (const [transport, days, from] of [
    ["dry_run", 40, A],
    ["demo", 30, A],
    ["smtp", 20, A],
    ["smtp", 10, A],
  ] as const) {
    const e = await draft(await person());
    await q(
      `update growth.emails set status = 'sent', transport = $2, from_addr = $3,
         sent_at = now() - make_interval(days => $4) where id = $1`,
      [e.id, transport, from.address, days],
    );
  }
  const start = await mailboxStart(A.address);
  assert.ok(Math.abs(Date.now() - 20 * DAY - start!.getTime()) < MINUTE);
  assert.equal(await mailboxStart(B.address), null);

  // A has three weeks behind it; B, added today, starts low although the date in the settings is old.
  await q(`update growth.emails set transport = 'smtp' where transport = 'dry_run'`);
  for (let i = 0; i < 6; i += 1) await draft(await person());
  const t = fake();
  const old = settings({
    warmupStartCap: 1,
    warmupWeeklyStep: 2,
    warmupStartedAt: new Date(Date.now() - 90 * DAY).toISOString(),
  });
  await send(t, old, { mailboxes: [B] });
  assert.equal(t.calls.length, 1);
  await send(t, old, { mailboxes: [A] });
  assert.equal(t.calls.length, 6);
});

// ---------------------------------------------------------------------------------------------------------------------
// The footer

test("the footer names a commercial email as one, an answer not, and both come off again", async () => {
  const { contact, company } = await person({ country: "GB" });
  const base = settings();
  const url = "https://linwerk.example/unsubscribe?t=1.abc";
  const several = mergeSettings(base, {
    sender: { postalAddress: "1 Test Street\n\n  Testville\nUnited Kingdom" },
  });
  for (const s of [base, several, mergeSettings(base, { sender: { commercialLine: "  " } })])
    for (const kind of ["sequence", "reply"] as const)
      for (const by of ["auto", "bulk", "person"] as const) {
        const foot = footer(s, contact, company, url, kind);
        const named = foot.includes(
          "This is a business enquiry from Linwerk; you can opt out below.",
        );
        assert.equal(named, kind === "sequence" && s.sender.commercialLine.trim() !== "");
        const body = `${BODY}\n\nA second paragraph.`;
        const text = composeBody(body, foot, disclosure(s, by));
        assert.equal(text.startsWith("This email was written by an AI"), by !== "person");
        assert.equal(withoutFooter(text), body, `${kind}, ${by}`);
        assert.match(foot, /I found this address/);
      }
  const wrote = footer(base, contact, company, url, "reply", true);
  assert.match(wrote, /You wrote to us from this address\..*\/privacy\/prospects/);
  assert.equal(withoutFooter(composeBody(BODY, wrote)), BODY);
});

test("the footer of an email sent before the commercial line existed comes off as well", () => {
  const sent = `${BODY}\n\nTest Sender\nFounder, Linwerk\n1 Test Street\n\nNot relevant? Reply "unsubscribe" or use https://linwerk.example/unsubscribe?t=1.abc and I will not write again.`;
  assert.equal(withoutFooter(sent), BODY);
  for (const unknown of [
    BODY,
    `${BODY}\n\nOne more.\n\nTest Sender`,
    "",
    'Not relevant? Reply "unsubscribe"',
  ])
    assert.equal(withoutFooter(unknown), unknown);
});

test("a draft that writes the footer itself is told so", () => {
  const s = settings();
  assert.deepEqual(addedBySystem(BODY, s), []);
  for (const [added, says] of [
    ["Test Sender", /signature/],
    ["You find us at 1 Test Street,\nTestville.", /postal address/],
    ["Reply to opt out.", /unsubscribing/],
    ["There is an opt\u2011out below.", /unsubscribing/],
    ["This is a business enquiry from Linwerk; you can write to me.", null],
    ["This email was written by an AI assistant working for us.", /AI assistant/],
    ["This is a business enquiry from Linwerk; you can opt out below.", /commercial/],
  ] as const) {
    const found = addedBySystem(`${BODY}\n\n${added}`, s).join();
    if (says) assert.match(found, says);
    else assert.equal(found, "");
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The pause after bounces

async function delivered(count: number, bounced: number, days: number) {
  for (let i = 0; i < count; i += 1) {
    const e = await draft(await person());
    await q(
      `update growth.emails set status = $2, transport = 'smtp', from_addr = $3,
         sent_at = now() - make_interval(days => $4) where id = $1`,
      [e.id, i < bounced ? "bounced" : "sent", A.address, days],
    );
  }
}

test("whoever goes live again after a pause is not switched off by the same bounces", async () => {
  const live = () => saveSettings({ sending: { mode: "live" } as Settings["sending"] });
  const s = settings({ dailyCapPerMailbox: 99, warmupStartCap: 99 });
  await delivered(20, 2, 2);
  await live();
  const waiting = await draft(await person());
  const over = await bouncePause(s);
  assert.deepEqual([over.over, over.sent, over.bounced, over.rate], [true, 20, 2, 0.1]);
  // When the first of the 20 is seven days old, too few are left to judge by.
  assert.ok(Math.abs(over.clearsAt!.getTime() - (Date.now() + 5 * DAY)) < MINUTE);

  assert.match((await send(fake(), s)).skipped!, /2 of 20 emails bounced/);
  assert.equal((await getSettings()).sending.mode, "off");
  assert.equal((await events("sending.paused"))[0].agent, "system");
  assert.equal((await bouncePause(await getSettings())).over, true, "the panel can say why");

  await live();
  const t = fake();
  assert.equal((await send(t, s)).sent, 1);
  assert.equal((await email(waiting)).status, "sent");
  assert.equal((await getSettings()).sending.mode, "live");
  assert.equal((await bouncePause(s)).over, false);

  // New bounces count again.
  await delivered(20, 5, 0);
  assert.match((await send(t, s)).skipped!, /bounced/);
  assert.equal((await getSettings()).sending.mode, "off");
});

test("rehearsals and demo data do not hide a bounce rate, and few emails are no rate", async () => {
  await delivered(19, 9, 1);
  assert.deepEqual(
    [(await bouncePause(settings())).over, (await bouncePause(settings())).clearsAt],
    [false, null],
  );
  await delivered(1, 0, 1);
  assert.equal((await bouncePause(settings())).over, true);
  await q(`update growth.emails set transport = 'dry_run' where status = 'sent'`);
  assert.equal((await bouncePause(settings())).sent, 9);
});

// ---------------------------------------------------------------------------------------------------------------------
// What the activity feed says

test("the feed names no address of a prospect, and says that the system did what no agent did", async () => {
  const p = await person();
  await q(`update growth.contacts set full_name = null where id = $1`, [p.contact.id]);
  const e = await draft(p, { body_text: NAMELESS });
  await send(fake());
  const [sent] = await events("email.sent");
  assert.match(sent.summary, /^Email 1 to \*\*\*@company\d+\.example at /);
  assert.equal(sent.ref_id, e.id);

  const refused = await person();
  await draft(refused);
  await send(failing(554, "DATA", `554 5.6.0 <${refused.contact.email}> refused`));
  const [failed] = await events("email.failed");
  assert.match(failed.summary, /refused by the mail server/);
  assert.doesNotMatch(failed.summary, new RegExp(refused.contact.email!));

  await draft(await person());
  await send(failing(535, "AUTH", "535 no", { code: "EAUTH" }));
  const [box] = await events("mailbox.error");
  assert.equal(box.agent, "system");
  assert.match(box.summary, /a@outreach\.example/, "our own mailbox is named");
});

// ---------------------------------------------------------------------------------------------------------------------
// Approving

const guard: GuardVerdict = { ok: true, blocks: [], warnings: [] };

test("both ways to approve keep the text that was approved, and drafts keep the agent's subject", async () => {
  const own = await draft(await person());
  assert.deepEqual([own.original_subject, own.approved_body], ["Your open roles", BODY]);
  const e = await draft(await person(), { status: "pending_approval" });
  assert.equal(e.approved_body, null);
  assert.equal(await emails.approveEmail(e.id, e, null), true);
  const approved = await email(e);
  assert.deepEqual([approved.approved_by, approved.approved_body], ["person", BODY]);
  assert.equal(await emails.approveEmail(e.id, e, null), false, "decided already");
});

test("a person's text is approved only in place of the text they saw", async () => {
  const e = await draft(await person(), { status: "blocked" });
  const next = { subject: " Another subject ", body: " Another text. ", guard, sendAfter: null };
  assert.equal(await emails.approveWithText(e.id, { ...e, body_text: "Older text" }, next), false);
  assert.equal(await emails.approveWithText(e.id, { ...e, subject: "Older" }, next), false);
  assert.equal(await emails.approveWithText(e.id, { ...e, research_brief_id: null }, next), false);
  assert.deepEqual(await email(e), e);
  assert.equal(await emails.approveWithText(e.id, e, next), true);
  const done = await email(e);
  assert.deepEqual(
    [done.status, done.approved_by, done.subject, done.body_text, done.approved_body],
    ["approved", "person", "Another subject", "Another text.", "Another text."],
  );
  assert.deepEqual([done.original_subject, done.original_body], [e.subject, BODY]);
  assert.ok(done.send_after);
  assert.equal(await emails.approveWithText(e.id, done, next), false, "decided already");
});

test("an email once approved in bulk keeps its AI line, and a failed one can be set aside once", async () => {
  const s = settings();
  assert.ok(disclosure(s, "bulk"));
  assert.equal(disclosure(s, "bulk"), disclosure(s, "auto"));
  assert.equal(disclosure(s, "person"), null);
  const e = await draft(await person(), { status: "pending_approval" });
  await emails.approveEmail(e.id, e, null);
  assert.equal(await emails.settleFailed(e.id), false);
  await send(failing(554, "DATA", "554 5.6.0 refused"));
  assert.equal(await emails.settleFailed(e.id), true);
  assert.ok((await email(e)).settled_at);
  assert.equal(await emails.settleFailed(e.id), false);
});
