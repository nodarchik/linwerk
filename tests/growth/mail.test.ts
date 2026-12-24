import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { ReactElement, ReactNode } from "react";
import { mergeSettings, type Settings } from "@/lib/growth/settings";
import type { RawMail } from "@/lib/growth/inbound";
import { kvSet, q } from "@/lib/server/growth/db";
import { sendTeamEmail } from "@/lib/server/mail";
import { fetchNew, toRawMail } from "@/lib/server/growth/mail/imap";
import { answerBy, ingest, mailboxReadAt, pollInboxes } from "@/lib/server/growth/mail/inbound";
import { readMailboxes } from "@/lib/server/growth/mail/mailboxes";
import { dailyCap, nextSendTime, sendDue, type Transport } from "@/lib/server/growth/mail/sender";
import { sendSmtp } from "@/lib/server/growth/mail/smtp";
import {
  findToken,
  hasSecret,
  readToken,
  unsubscribeByToken,
  unsubscribeToken,
  unsubscribeUrl,
} from "@/lib/server/growth/mail/unsubscribe";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { releaseLease } from "@/lib/server/growth/store/runs";
import { getSettings, saveSettings } from "@/lib/server/growth/store/settings";
import {
  A,
  B,
  backdate,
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
  mailboxRead,
  person,
  report,
  SECRET,
  settings,
  smtpServer,
  startMailTests,
} from "./mail-fixtures";

before(startMailTests);
beforeEach(clearMailTables);
after(endMailTests);

// ---------------------------------------------------------------------------------------------------------------------
// Unsubscribe links

test("an unsubscribe token is valid only as issued, for that contact, with the secret", async () => {
  const one = await person();
  const two = await person();
  const token = unsubscribeToken(one.contact.id, one.contact.email!);
  assert.deepEqual(readToken(token), { contactId: one.contact.id, email: one.contact.email });
  const [, addresses, mac] = token.split(".");
  const others = Buffer.from(two.contact.email!).toString("base64url");
  for (const bad of [
    `${two.contact.id}.${addresses}.${mac}`,
    `${one.contact.id}.${others}.${mac}`,
    `${two.contact.id}.${mac}`,
    `${token}${"x".repeat(100_000)}`,
    `${token}x`,
    `${token}.x`,
    token.slice(0, -1),
    `${one.contact.id}.`,
    `999999.${mac}`,
    `99999999999.${mac}`,
    `1e0.${mac}`,
    "",
    "junk",
  ]) {
    assert.equal(readToken(bad), null, bad);
    assert.equal(await unsubscribeByToken(bad, "test"), false, bad);
  }
  assert.equal(await crm.isSuppressed(one.contact.email!), null);
  assert.equal(
    unsubscribeUrl("https://linwerk.example/", one.contact.id, one.contact.email!),
    `https://linwerk.example/unsubscribe?t=${token}`,
  );

  assert.equal(
    unsubscribeUrl(one.contact.id, one.contact.email!),
    `https://linwerk.com/unsubscribe?t=${token}`,
  );

  process.env.GROWTH_SECRET = "another-secret-long-enough";
  assert.equal(readToken(token), null);
  process.env.GROWTH_SECRET = "short";
  assert.equal(hasSecret(), false);
  assert.equal(readToken(token), null);
  assert.throws(() => unsubscribeToken(1, "x@a.example"), /GROWTH_SECRET/);
});

test("unsubscribing suppresses, withdraws unsent mail and is safe to repeat", async () => {
  const p = await person();
  const waiting = await draft(p);
  const pending = await draft(p, { step: 1, status: "pending_approval" });
  const token = unsubscribeToken(p.contact.id, p.contact.email!);
  assert.equal(await unsubscribeByToken(token, "link"), true);
  assert.equal(await unsubscribeByToken(token, "link"), true);
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  assert.equal((await crm.listSuppressions()).length, 1);
  assert.equal((await email(waiting)).status, "cancelled");
  assert.equal((await email(pending)).status, "cancelled");
  assert.equal((await contactOf(p)).status, "unsubscribed");
});

/** The token as it was before it held the address. It is in every email sent until then. */
const oldToken = (id: number, address: string) =>
  `${id}.${createHmac("sha256", SECRET).update(`unsubscribe.${id}.${address}`).digest("base64url")}`;

test("a link from before the address was in it still works", async () => {
  const p = await person();
  const token = oldToken(p.contact.id, p.contact.email!);
  assert.equal(readToken(token), null);
  assert.deepEqual(await findToken(token), { contactId: p.contact.id, email: p.contact.email });
  assert.equal(await findToken(oldToken(p.contact.id, "other@company.example")), null);
  assert.equal(await unsubscribeByToken(token, "link"), true);
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
});

/** What /unsubscribe says for a token, read from the element tree. next/link only loads inside a Next server. */
async function pageText(token: string): Promise<string> {
  const id = require.resolve("next/link");
  const link = { id, filename: id, loaded: true, exports: { __esModule: true, default: "a" } };
  require.cache[id] = link as unknown as NodeJS.Module;
  const { default: UnsubscribePage } = await import("@/app/(site)/unsubscribe/page");
  const text = (node: ReactNode): string => {
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node !== "object" || node === null) return node === undefined ? "" : String(node);
    const el = node as ReactElement<{ children?: ReactNode; state?: unknown }>;
    return el.props.state && typeof el.type === "function"
      ? text((el.type as (props: unknown) => ReactNode)(el.props))
      : text(el.props.children);
  };
  const searchParams = Promise.resolve({ t: token });
  return text(await UnsubscribePage({ params: Promise.resolve({}), searchParams }));
}

test("a link works after the person's details were erased, for every address in it", async () => {
  const p = await person();
  const token = unsubscribeToken(p.contact.id, p.contact.email!, "Alias@elsewhere.example");
  const look = () => pageText(token);
  await q(`update growth.contacts set email = null, full_name = null, purged_at = now()`);
  const before = await look();
  assert.match(before, /t\*\*\*@company\d+\.example and a\*\*\*@elsewhere\.example\?/);
  assert.ok(!before.includes(p.contact.email!));
  assert.equal((await crm.listSuppressions()).length, 0, "opening the page changes nothing");

  assert.equal(await unsubscribeByToken(token, "link"), true);
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  assert.equal(await crm.isSuppressed("alias@elsewhere.example"), "unsubscribed");
  assert.match(await look(), /You are unsubscribed/);

  await q(`delete from growth.suppressions`);
  await q(`truncate growth.contacts cascade`);
  assert.equal(await unsubscribeByToken(token, "link"), true, "not even a row is needed");
  assert.equal((await crm.listSuppressions()).length, 2);
  assert.match(await look(), /You are unsubscribed/);
});

test("an opt-out stops the company, but not the answer a colleague waits for", async () => {
  const domain = "shared.example";
  const one = await person({ domain });
  const two = await person({ domain });
  const three = await person({ domain });
  const followUp = await draft(two);
  await crm.setContactStatus(three.contact.id, "replied");
  const answer = await draft(three, { kind: "reply", step: null });

  await unsubscribeByToken(unsubscribeToken(one.contact.id, one.contact.email!), "link");
  assert.equal((await contactOf(one)).status, "unsubscribed");
  assert.equal((await email(followUp)).status, "cancelled");
  assert.equal((await contactOf(two)).status, "finished");
  assert.equal(await crm.isSuppressed(two.contact.email!), null, "nobody else opted out");
  assert.deepEqual(
    [(await email(answer)).status, (await contactOf(three)).status],
    ["approved", "replied"],
  );
  const company = (await crm.getCompany(one.company.id))!;
  assert.ok(company.outreach_stopped_at);
  assert.match(company.outreach_stopped_reason!, /asked not to be contacted/);
  // Someone found later at the same company is not written to either.
  const later = await person({ domain });
  const offered = (await crm.contactsForFirstTouch(0, 10)).map((x) => x.contact.id);
  assert.ok(!offered.includes(later.contact.id));
});

// ---------------------------------------------------------------------------------------------------------------------
// The send queue

test("nothing is sent when sending is off, stopped or not set up", async () => {
  const e = await draft(await person());
  const t = fake();
  const run = (s: Settings) => sendDue(s, { transport: t.transport, mailboxes: [A] });
  assert.match((await run(settings({ mode: "off" }))).skipped!, /switched off/);
  assert.match((await run({ ...settings(), killSwitch: true })).skipped!, /kill switch/);
  assert.match(
    (await run(mergeSettings(settings(), { sender: { postalAddress: "" } }))).skipped!,
    /postal/,
  );
  process.env.GROWTH_SECRET = "";
  assert.match((await run(settings())).skipped!, /GROWTH_SECRET/);
  process.env.GROWTH_SECRET = SECRET;
  assert.match(
    (await sendDue(settings(), { transport: t.transport, mailboxes: [] })).skipped!,
    /mailbox/,
  );
  assert.equal(t.calls.length, 0);
  assert.equal((await email(e)).status, "approved");
});

test("the kill switch saved during a tick stops the rest of it", async () => {
  await draft(await person());
  const second = await draft(await person());
  const t = fake();
  const transport: Transport = async (from, mail) => {
    await saveSettings({ killSwitch: true });
    return t.transport(from, mail);
  };
  const report = await sendDue(settings(), { transport, mailboxes: [A] });
  assert.equal(report.sent, 1);
  assert.equal((await email(second)).status, "approved");
});

test("a rehearsal marks mail sent without calling the transport", async () => {
  const p = await person();
  const e = await draft(p);
  const t = fake();
  const report = await sendDue(settings({ mode: "dry_run" }), {
    transport: t.transport,
    mailboxes: [],
  });
  assert.equal(report.sent, 1);
  assert.equal(t.calls.length, 0);
  const sent = await email(e);
  assert.equal(sent.status, "sent");
  assert.equal(sent.transport, "dry_run");
  assert.equal((await contactOf(p)).status, "in_sequence");
  assert.equal(
    (await getSettings()).sending.warmupStartedAt,
    null,
    "a rehearsal starts no warm-up",
  );
});

test("a live send calls the transport once and records what left", async () => {
  const p = await person({ country: "GB", email_source: "https://www.directory.example/x" });
  const e = await draft(p);
  const t = fake();
  const options = { transport: t.transport, mailboxes: [A] };
  // A Wednesday noon is inside any window; the settings passed in stay in force after the warm-up date is saved.
  assert.equal((await sendDue(settings(), options)).sent, 1);
  assert.equal((await sendDue(settings(), options)).sent, 0);
  assert.equal(t.calls.length, 1);
  const { mail } = t.calls[0];
  assert.equal(mail.to, p.contact.email);
  assert.equal(mail.inReplyTo, null);
  assert.equal(mail.subject, "Your open roles");
  assert.equal(
    mail.unsubscribeUrl,
    unsubscribeUrl("https://linwerk.example", p.contact.id, p.contact.email!),
  );
  assert.match(
    mail.text,
    /\n\nHi Test, a short note\. .+\?\n\nTest Sender\nFounder, Linwerk\n1 Test Street/,
  );
  assert.ok(mail.text.includes(mail.unsubscribeUrl!));
  assert.match(
    mail.text,
    /I found this address on directory\.example\. How we handle data: https:\/\/linwerk\.com\/privacy\/prospects$/,
  );
  const sent = await email(e);
  assert.equal(sent.status, "sent");
  assert.equal(sent.transport, "smtp");
  assert.equal(sent.from_addr, A.address);
  assert.equal(sent.body_text, mail.text);
  assert.equal((await crm.getCompany(p.company.id))!.stage, "contacted");
  assert.ok((await getSettings()).sending.warmupStartedAt);
});

test("the source line is for EU and UK recipients, and a broken source link does not stop the queue", async () => {
  const us = await person();
  const odd = await person({ country: "FR", email_source: "http://" });
  await draft(us);
  const e = await draft(odd, { status: "pending_approval" });
  await emails.approveEmail(e.id, null); // the rule for France asks for a person
  const t = fake();
  assert.equal((await sendDue(settings(), { transport: t.transport, mailboxes: [A] })).sent, 2);
  assert.doesNotMatch(t.calls[0].mail.text, /I found this address/);
  assert.match(t.calls[1].mail.text, /in public business sources/);
  assert.equal((await email(e)).status, "sent");
});

test("working hours: the next send time follows the recipient's clock and week", () => {
  const s = settings({ windowStartHour: 8, windowEndHour: 16, weekdaysOnly: true });
  const at = (country: string | null, iso: string) => nextSendTime(s, country, new Date(iso));
  const within = (got: Date, iso: string) => {
    const diff = got.getTime() - new Date(iso).getTime();
    assert.ok(diff >= 0 && diff < 40 * 60_000, `${got.toISOString()} is not shortly after ${iso}`);
  };
  // Wednesday 23 December 2026.
  within(at("US", "2026-12-23T12:00:00Z"), "2026-12-23T13:00:00Z");
  assert.equal(at("US", "2026-12-23T14:00:00Z").toISOString(), "2026-12-23T14:00:00.000Z");
  within(at("AE", "2026-12-23T13:00:00Z"), "2026-12-24T04:00:00Z");
  within(at(null, "2026-12-23T17:00:00Z"), "2026-12-24T08:00:00Z");
  // Friday evening in London and Paris waits for Monday.
  within(at("GB", "2026-12-25T17:00:00Z"), "2026-12-28T08:00:00Z");
  within(at("FR", "2026-12-26T09:00:00Z"), "2026-12-28T07:00:00Z");
  within(at("AE", "2026-12-25T13:00:00Z"), "2026-12-28T04:00:00Z");
  // Saudi Arabia rests on Friday and Saturday, and works on Sunday.
  within(at("SA", "2026-12-24T14:00:00Z"), "2026-12-27T05:00:00Z");
  assert.equal(at("SA", "2026-12-27T07:00:00Z").toISOString(), "2026-12-27T07:00:00.000Z");
});

test("outside the window an email is postponed, not dropped, but a reply goes at once", async () => {
  const s = settings({ windowStartHour: 8, windowEndHour: 16, weekdaysOnly: true });
  const e = await draft(await person());
  const reply = await draft(await person(), { kind: "reply", step: null, subject: "Re: hello" });
  const t = fake();
  const now = new Date("2030-01-05T12:00:00Z"); // a Saturday
  const report = await sendDue(s, { transport: t.transport, mailboxes: [A], now });
  assert.deepEqual([report.postponed, report.sent, report.cancelled], [1, 1, 0]);
  assert.equal(t.calls[0].mail.subject, "Re: hello");
  const later = await email(e);
  assert.equal(later.status, "approved");
  assert.equal(later.send_after!.toISOString().slice(0, 13), "2030-01-07T13");
  assert.equal((await email(reply)).status, "sent");
});

test("the daily cap grows by the week", () => {
  const s = settings({ warmupStartCap: 5, warmupWeeklyStep: 5, dailyCapPerMailbox: 18 });
  const now = new Date("2026-12-23T12:00:00Z");
  const after = (days: number) =>
    dailyCap(
      mergeSettings(s, {
        sending: { warmupStartedAt: new Date(now.getTime() - days * DAY).toISOString() },
      }),
      now,
    );
  assert.equal(dailyCap(s, now), 5);
  assert.deepEqual([0, 6, 7, 14, 70].map(after), [5, 5, 10, 15, 18]);
});

test("a mailbox sends no more than its cap, and leaves a gap between two sends", async () => {
  for (let i = 0; i < 5; i += 1) await draft(await person());
  const t = fake();
  const capped = settings({ warmupStartCap: 2 });
  assert.equal((await sendDue(capped, { transport: t.transport, mailboxes: [A, B] })).sent, 4);
  assert.deepEqual(t.calls.map((c) => c.box).sort(), [A.address, A.address, B.address, B.address]);
  assert.equal((await sendDue(capped, { transport: t.transport, mailboxes: [A, B] })).sent, 0);

  const gap = settings({ minGapSeconds: 3600 });
  assert.equal(
    (await sendDue(gap, { transport: t.transport, mailboxes: [A] })).sent,
    0,
    "A sent moments ago",
  );
  await q(
    `update growth.emails set sent_at = sent_at - interval '2 hours' where sent_at is not null`,
  );
  assert.equal((await sendDue(gap, { transport: t.transport, mailboxes: [A] })).sent, 1);
});

test("one email per company domain per day", async () => {
  const first = await draft(await person({ domain: "shared.example" }));
  const second = await draft(await person({ domain: "shared.example" }));
  const t = fake();
  const report = await sendDue(settings(), { transport: t.transport, mailboxes: [A] });
  assert.deepEqual([report.sent, report.postponed], [1, 1]);
  assert.equal((await email(first)).status, "sent");
  const waiting = await email(second);
  assert.equal(waiting.status, "approved");
  assert.ok(waiting.send_after!.getTime() > Date.now());
});

test("someone suppressed or answered after approval is cancelled at send time", async () => {
  const gone = await person();
  const domain = await person();
  const replied = await person();
  const list = [await draft(gone), await draft(domain), await draft(replied)];
  await crm.suppress("email", gone.contact.email!, "unsubscribed");
  await crm.suppress("domain", domain.company.domain, "manual");
  await crm.setContactStatus(replied.contact.id, "replied");
  const t = fake();
  assert.equal(
    (await sendDue(settings(), { transport: t.transport, mailboxes: [A] })).cancelled,
    3,
  );
  assert.equal(t.calls.length, 0);
  for (const e of list) assert.equal((await email(e)).status, "cancelled");
});

test("follow-ups use the same mailbox and thread, and the sequence finishes after the last", async () => {
  const p = await person();
  const t = fake();
  const options = { transport: t.transport, mailboxes: [B] };
  await draft(p);
  await sendDue(settings(), options);
  const root = (await emails.firstSent(p.contact.id))!.message_id;
  let contact = await contactOf(p);
  assert.deepEqual([contact.status, contact.sequence_step], ["in_sequence", 1]);
  assert.ok(Math.abs(contact.next_step_at!.getTime() - (Date.now() + 4 * DAY)) < 60_000);

  // A sorts before B and is free, but the person has been written to from B.
  for (const step of [1, 2]) {
    await backdate(5);
    await draft(p, { step, subject: "Following up", body_text: "Hi Test, again." });
    const report = await sendDue(settings(), { transport: t.transport, mailboxes: [A, B] });
    assert.equal(report.sent, 1);
    const { box: from, mail } = t.calls.at(-1)!;
    assert.equal(from, B.address);
    assert.equal(mail.inReplyTo, root);
    assert.equal(mail.subject, "Re: Your open roles");
    contact = await contactOf(p);
  }
  assert.deepEqual(
    [contact.status, contact.sequence_step, contact.next_step_at],
    ["finished", 3, null],
  );
});

test("a second draft of a touch already sent is cancelled", async () => {
  const p = await person();
  const t = fake();
  const options = { transport: t.transport, mailboxes: [A] };
  const first = await draft(p);
  const set = (status: string) =>
    q(`update growth.emails set status = $2 where id = $1`, [first.id, status]);
  await assert.rejects(draft(p), emails.DuplicateEmail);
  await set("rejected");
  const again = await draft(p);
  await set("approved"); // as if both had been written before that rule was there
  await sendDue(settings(), options);
  await backdate(2);
  assert.equal((await email(first)).status, "sent");
  assert.equal((await email(again)).status, "cancelled");
  assert.equal(t.calls.length, 1);
});

test("a reply goes out from the mailbox the person wrote to", async () => {
  const p = await person();
  const incoming = await emails.saveInbound({
    contact_id: p.contact.id,
    company_id: p.company.id,
    kind: "inbound",
    subject: "Question",
    body_text: "?",
    from_addr: p.contact.email!,
    to_addr: B.address,
    message_id: "<q@company.example>",
    in_reply_to: null,
    classification: null,
    received_at: new Date(),
  });
  await crm.setContactStatus(p.contact.id, "replied");
  await draft(p, {
    kind: "reply",
    step: null,
    subject: "Re: Question",
    in_reply_to: incoming!.message_id,
  });
  const t = fake();
  await sendDue(settings(), { transport: t.transport, mailboxes: [A, B] });
  assert.equal(t.calls[0].box, B.address);
  assert.equal(t.calls[0].mail.inReplyTo, "<q@company.example>");
  assert.equal((await contactOf(p)).status, "replied", "a reply is not a step of the sequence");
});

test("a mailbox failure leaves the email approved and the broken mailbox is not hammered", async () => {
  const p = await person();
  const first = await draft(p);
  const second = await draft(await person());
  const t = fake(() =>
    Object.assign(new Error("Invalid login"), { code: "EAUTH", command: "AUTH PLAIN" }),
  );
  const report = await sendDue(settings(), { transport: t.transport, mailboxes: [A] });
  assert.equal(report.failed, 1);
  assert.equal(t.calls.length, 1);
  for (const e of [first, second]) assert.equal((await email(e)).status, "approved");
  assert.ok((await email(first)).send_after!.getTime() > Date.now() + 10 * 60_000);
  assert.equal((await contactOf(p)).status, "new");
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
});

test("when recording a sent message fails, it is not sent again", async () => {
  const p = await person();
  const e = await draft(p);
  const t = fake();
  const taken = await draft(await person(), { status: "draft" });
  await q(`update growth.emails set message_id = '<taken@outreach.example>' where id = $1`, [
    taken.id,
  ]);
  const transport: Transport = async (from, mail) => {
    await t.transport(from, mail);
    return { messageId: "<taken@outreach.example>", response: "250" };
  };
  await assert.rejects(sendDue(settings(), { transport, mailboxes: [A] }));
  assert.equal((await email(e)).status, "sending");
  await sendDue(settings(), { transport: t.transport, mailboxes: [A] });
  assert.equal(t.calls.length, 1);
});

test("over SMTP the message is plain text, threaded, with a one-click unsubscribe header", async () => {
  const server = await smtpServer();
  try {
    const sent = await sendSmtp(box("a", server.port), {
      to: "test@company.example",
      subject: "Re: Hello",
      text: "Plain words.",
      inReplyTo: "<root@outreach.example>",
      unsubscribeUrl: "https://linwerk.example/unsubscribe?t=1.abc",
    });
    assert.match(sent.messageId, /^<[\w-]+@outreach\.example>$/);
    const raw = server.received[0].replace(/\r\n[ \t]+/g, " ");
    assert.match(raw, /^Content-Type: text\/plain/m);
    assert.doesNotMatch(raw, /text\/html|multipart/);
    assert.match(raw, /^In-Reply-To: <root@outreach\.example>/m);
    assert.match(raw, /^References: <root@outreach\.example>/m);
    assert.match(
      raw,
      /^List-Unsubscribe: <https:\/\/linwerk\.example\/api\/growth\/unsubscribe\?t=1\.abc>, <mailto:a@outreach\.example\?subject=unsubscribe%201\.abc>/m,
    );
    assert.match(raw, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click/m);
  } finally {
    await server.close();
  }
});

test("an address the recipient's server refuses is a bounce and is suppressed", async () => {
  const server = await smtpServer({ rcpt: "550 5.1.1 No such user" });
  try {
    const p = await person();
    const e = await draft(p);
    const report = await sendDue(settings(), {
      transport: sendSmtp,
      mailboxes: [box("a", server.port)],
    });
    assert.equal(report.failed, 1);
    const bounced = await email(e);
    assert.equal(bounced.status, "bounced");
    assert.match(bounced.error!, /No such user/);
    assert.deepEqual(await emails.bounceRate(7), { sent: 1, bounced: 1, rate: 1 });
    const contact = await contactOf(p);
    assert.deepEqual([contact.status, contact.email_status], ["bounced", "bounced"]);
    assert.equal(await crm.isSuppressed(p.contact.email!), "bounced");
  } finally {
    await server.close();
  }
});

test("other refusals say nothing about the address and suppress nobody", async () => {
  for (const answers of [
    { mail: "550 5.7.1 Sender rejected" },
    { rcpt: "451 4.7.1 Greylisted, try again later" },
    { rcpt: "554 5.7.1 Relay access denied" },
    { rcpt: "550 5.4.5 Daily sending limit exceeded" },
    { end: "550 5.4.5 Daily sending limit exceeded" },
    { end: "451 4.3.0 Try again later" },
  ]) {
    const server = await smtpServer(answers);
    try {
      const p = await person();
      const e = await draft(p);
      await sendDue(settings(), { transport: sendSmtp, mailboxes: [box("a", server.port)] });
      const what = JSON.stringify(answers);
      assert.equal((await email(e)).status, "approved", what);
      assert.equal(await crm.isSuppressed(p.contact.email!), null, what);
      assert.equal((await contactOf(p)).status, "new", what);
      await q(`delete from growth.emails`);
      await q(`delete from growth.kv where key like 'mailbox:%'`); // the next server is another one
    } finally {
      await server.close();
    }
  }
});

test("too many bounces switch sending off", async () => {
  const p = await person();
  for (let i = 0; i < 20; i += 1) await draft(p, { step: i, status: i < 2 ? "bounced" : "sent" });
  await q(`update growth.emails set sent_at = now() - interval '2 days'`);
  const e = await draft(await person());
  await saveSettings({ sending: { mode: "live" } as Settings["sending"] });
  const t = fake();
  const report = await sendDue(settings(), { transport: t.transport, mailboxes: [A] });
  assert.match(report.skipped!, /2 of 20 emails bounced/);
  assert.equal(t.calls.length, 0);
  assert.equal((await email(e)).status, "approved");
  assert.equal((await getSettings()).sending.mode, "off");
});

test("two ticks at once never send an email twice, even without the lease", async () => {
  const list = [
    await draft(await person()),
    await draft(await person()),
    await draft(await person()),
  ];
  const t = fake();
  const both = await Promise.all(
    [1, 2].map(() => sendDue(settings(), { transport: t.transport, mailboxes: [A] })),
  );
  assert.equal(both[0].sent + both[1].sent, 3);
  assert.equal(t.calls.length, 3);

  // A lease that ran out under a slow tick leaves only the claim on each row between two senders.
  await q(`delete from growth.emails`);
  list.length = 0;
  for (let i = 0; i < 3; i += 1) list.push(await draft(await person()));
  const calls: string[] = [];
  let nested = false;
  const transport: Transport = async (from, mail) => {
    calls.push(mail.to);
    if (!nested) {
      nested = true;
      await releaseLease("send");
      await sendDue(settings(), { transport, mailboxes: [A] });
    }
    return t.transport(from, mail);
  };
  await sendDue(settings(), { transport, mailboxes: [A] });
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls).size, 3);
});

// ---------------------------------------------------------------------------------------------------------------------
// Incoming mail

const jobs = () =>
  q<{ agent: string; kind: string; payload: { email_id: number } }>(`select * from growth.jobs`);
test("a reply stops the sequence and queues one triage job, however often it is read", async () => {
  const p = await inSequence();
  const r = report();
  const m = incoming(p.contact.email!, { inReplyTo: p.first.message_id });
  await ingest(m, r);
  await ingest(m, r);
  assert.equal(r.replies, 1);
  const [saved, ...rest] = await inbound();
  assert.equal(rest.length, 0);
  assert.equal(saved.body_text, "Tell me more.");
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal((await contactOf(p)).status, "replied");
  assert.equal((await crm.getCompany(p.company.id))!.stage, "engaged");
  const queued = await jobs();
  assert.equal(queued.length, 1);
  assert.deepEqual(
    [queued[0].agent, queued[0].kind, queued[0].payload.email_id],
    ["inbox", "triage", saved.id],
  );

  // A draft answer written since is not withdrawn by a second read; a job lost in a crash is made good.
  const answer = await draft(p, { kind: "reply", step: null, status: "pending_approval" });
  await q(`delete from growth.jobs`);
  await ingest(m, r);
  assert.equal((await email(answer)).status, "pending_approval");
  assert.equal((await jobs()).length, 1);
});

test("a reply without a Message-ID is still filed once", async () => {
  const p = await inSequence();
  const m = incoming(p.contact.email!, { messageId: null, text: "Yes\u0000 please." });
  await ingest(m, report());
  await ingest(m, report());
  const rows = await inbound();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].body_text, "Yes please.");
  assert.equal((await jobs()).length, 1);
});

const dsn = (address: string, over: Partial<RawMail> = {}, status = "5.1.1") =>
  incoming("mailer-daemon@mx.example", {
    subject: "Delivery Status Notification",
    text: `Final-Recipient: rfc822; ${address}\nStatus: ${status}\n`,
    ...over,
  });

test("a hard bounce of a message we sent suppresses; a delay does not", async () => {
  const p = await inSequence();
  const returned = `Message-ID: ${p.first.message_id}`;
  const r = report();
  await ingest(dsn(p.contact.email!, { returned }, "4.4.1"), r);
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
  assert.equal((await contactOf(p)).email_status, "risky");
  assert.equal((await email(p.next)).status, "approved");
  await ingest(dsn(p.contact.email!, { returned }), r);
  assert.equal(r.bounces, 2);
  assert.equal(await crm.isSuppressed(p.contact.email!), "bounced");
  const contact = await contactOf(p);
  assert.deepEqual([contact.status, contact.email_status], ["bounced", "bounced"]);
  assert.equal((await email(p.first)).status, "bounced");
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal((await jobs()).length, 0);
});

test("a notice that returns only our link proves the same", async () => {
  const p = await inSequence();
  const link = unsubscribeUrl("https://linwerk.example", p.contact.id, p.contact.email!);
  await ingest(dsn(p.contact.email!, { returned: `List-Unsubscribe: <${link}>` }), report());
  assert.equal(await crm.isSuppressed(p.contact.email!), "bounced");
  assert.equal((await email(p.first)).status, "bounced");
});

test("a notice that returns only our link also finds an email whose sending was interrupted", async () => {
  const p = await person();
  const cut = await draft(p);
  await q(`update growth.emails set status = 'failed', sent_at = now() where id = $1`, [cut.id]);
  const link = unsubscribeUrl("https://linwerk.example", p.contact.id, p.contact.email!);
  await ingest(dsn(p.contact.email!, { returned: `List-Unsubscribe: <${link}>` }), report());
  assert.equal((await email(cut)).status, "bounced");
});

test("a mail program's own unsubscribe, sent from another address, stops whom we wrote to", async () => {
  const server = await smtpServer();
  try {
    const p = await person();
    await draft(p);
    await sendDue(settings(), { transport: sendSmtp, mailboxes: [box("a", server.port)] });
    const raw = server.received[0].replace(/\r\n[ \t]+/g, " ");
    const mailto = new URL(/<(mailto:[^>]+)>/.exec(raw)![1]);
    assert.equal(mailto.pathname, "a@outreach.example");
    const subject = mailto.searchParams.get("subject")!;
    await ingest(incoming("someone@gmail.com", { subject, text: "" }), report());
    assert.equal((await contactOf(p)).status, "unsubscribed");
    assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  } finally {
    await server.close();
  }
});

test("a follow-up does not repeat a subject that named somebody who was erased", async () => {
  const p = await person();
  const t = fake();
  const options = { transport: t.transport, mailboxes: [A] };
  const first = await draft(p, { subject: "Your note to Robin" });
  await sendDue(settings(), options);
  await q(`update growth.emails set subject = 'Your note to [erased]' where id = $1`, [first.id]);
  await backdate(5);
  await draft(p, { step: 1, subject: "Following up", body_text: "Hi Test, again." });
  assert.equal((await sendDue(settings(), options)).sent, 1);
  assert.equal(t.calls.at(-1)!.mail.subject, "Following up");
});

test("a bounce of an answer sent to another address stops that address, not the one on record", async () => {
  const p = await inSequence();
  const other = "alias@elsewhere.example";
  const id = "<answer@outreach.example>";
  await q(
    `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, to_addr, status, sent_at, transport, message_id)
     values ($1, $2, 'out', 'reply', 'x', 'x', $3, 'sent', now(), 'smtp', $4)`,
    [p.contact.id, p.company.id, other, id],
  );
  await ingest(dsn(other, { returned: `Message-ID: ${id}` }, "4.4.1"), report());
  await ingest(dsn(other, { returned: `Message-ID: ${id}` }), report());
  assert.equal(await crm.isSuppressed(other), "bounced");
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
  const contact = await contactOf(p);
  assert.deepEqual([contact.status, contact.email_status], ["in_sequence", p.contact.email_status]);
  assert.equal((await emails.findByMessageId(id))!.status, "bounced");
  assert.equal((await email(p.first)).status, "sent");
});

test("a notice that names only the address ends the sequence and counts for nothing else", async () => {
  const p = await inSequence();
  await ingest(dsn(p.contact.email!), report());
  const contact = await contactOf(p);
  assert.deepEqual([contact.status, contact.email_status], ["bounced", "bounced"]);
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
  assert.deepEqual(await emails.bounceRate(7), { sent: 1, bounced: 0, rate: 0 });
});

test("a forged failure notice silences nobody and is shown to a person", async () => {
  // Never written to from the mailbox the notice came to; not written to lately; and not written to at all.
  const other = await inSequence();
  const old = await inSequence();
  await q(`update growth.emails set sent_at = now() - interval '9 days' where id = $1`, [
    old.first.id,
  ]);
  const never = await person();
  const r = report();
  await ingest(dsn(other.contact.email!, { to: B.address }), r);
  await ingest(dsn(old.contact.email!), r);
  await ingest(dsn(never.contact.email!, { inReplyTo: "<made-up@outreach.example>" }), r);
  for (const p of [other, old, never]) {
    assert.equal(await crm.isSuppressed(p.contact.email!), null);
    assert.notEqual((await contactOf(p)).email_status, "bounced");
  }
  for (const e of [other.next, old.next]) assert.equal((await email(e)).status, "approved");
  assert.equal((await emails.bounceRate(30)).bounced, 0);
  const asked = await emails.listHandoffs({ status: "open" });
  assert.equal(asked.length, 3);
  assert.ok(asked.every((h) => h.kind === "review" && /matches no email/.test(h.title)));
});

test("an out-of-office note postpones the next touch, already written or not", async () => {
  const p = await inSequence();
  const before = (await contactOf(p)).next_step_at!.getTime();
  const r = report();
  await ingest(
    incoming(p.contact.email!, { subject: "Automatic reply: away", text: "Back in January." }),
    r,
  );
  assert.equal(r.autoReplies, 1);
  const contact = await contactOf(p);
  assert.equal(contact.status, "in_sequence");
  assert.equal(contact.next_step_at!.getTime() - before, 5 * DAY);
  const next = await email(p.next);
  assert.equal(next.status, "approved");
  assert.ok(next.send_after!.getTime() > Date.now() + 4.9 * DAY);
});

test("an opt-out suppresses, also the other address it was sent from", async () => {
  const p = await inSequence();
  const r = report();
  await ingest(
    incoming("alias@elsewhere.example", {
      inReplyTo: p.first.message_id,
      text: "Please remove me.",
    }),
    r,
  );
  assert.equal(r.unsubscribes, 1);
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  assert.equal(await crm.isSuppressed("alias@elsewhere.example"), "unsubscribed");
  assert.equal((await contactOf(p)).status, "unsubscribed");
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal((await jobs()).length, 0);
});

test("an absence note with a date holds the sequence until the day after it", async () => {
  const p = await inSequence();
  const back = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10);
  await ingest(
    incoming(p.contact.email!, { subject: "Out of office", text: `I am on leave until ${back}.` }),
    report(),
  );
  const resume = Date.parse(back) + DAY;
  assert.equal((await email(p.next)).send_after!.getTime(), resume);
  const next = (await contactOf(p)).next_step_at!.getTime();
  assert.ok(next >= resume && next < resume + DAY);
});

test("an automatic answer that is no plain absence note stops the sequence and goes to a person", async () => {
  const p = await inSequence();
  await ingest(
    incoming(p.contact.email!, {
      text: "No thanks, we do this ourselves.",
      headers: { "auto-submitted": "auto-generated" },
    }),
    report(),
  );
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal((await contactOf(p)).status, "replied");
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
  const [asked] = await emails.listHandoffs({ status: "open" });
  assert.match(asked.title, /^Read the automatic answer from Test Person/);
  assert.equal(asked.email_id, (await inbound())[0].id);
});

test("a doubtful automatic answer from a company where several were written to stops them all until a person reads it", async () => {
  const p = await inSequence();
  const { domain } = p.company;
  const second = await person({ domain });
  await q(
    `insert into growth.emails (contact_id, company_id, direction, kind, step, subject, body_text, to_addr, status, sent_at, transport)
     values ($1, $2, 'out', 'sequence', 0, 'x', 'x', $3, 'sent', now(), 'smtp')`,
    [second.contact.id, p.company.id, second.contact.email],
  );
  const typed = { headers: { "auto-submitted": "auto-generated" } };
  const r = report();
  await ingest(incoming(`desk@${domain}`, { ...typed, text: "We have received your message." }), r);
  assert.deepEqual([r.unmatched, (await email(p.next)).status], [1, "approved"]);
  const m = incoming(`desk@${domain}`, { ...typed, text: "No thanks, we do this ourselves." });
  await ingest(m, r);
  await ingest(m, r);
  assert.equal((await email(p.next)).status, "cancelled");
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.match(asked.title, /^Read the automatic answer from Someone at /);
  assert.equal(asked.company_id, p.company.id);
  assert.ok(!asked.brief.includes(`desk@${domain}`));
});

test("an opt-out from an unknown address stops that address, and a person is asked who it is", async () => {
  await inSequence();
  const r = report();
  const from = "stranger@unknown.example";
  await ingest(incoming(from, { text: "unsubscribe, I keep a secret" }), r);
  assert.deepEqual([r.unmatched, r.unsubscribes], [1, 1]);
  assert.equal(await crm.isSuppressed(from), "unsubscribed");
  assert.equal((await inbound()).length, 0);
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.match(asked.brief, /\*\*\*@unknown\.example/);
  await ingest(incoming("second@unknown.example", { text: "unsubscribe" }), r);
  assert.equal((await emails.listHandoffs({ status: "open" })).length, 1);
  // Nothing the stranger wrote is kept, and their address only on the list.
  const kept = JSON.stringify([
    await emails.listHandoffs(),
    await q(`select * from growth.events`),
    await q(`select * from growth.jobs`),
  ]);
  assert.ok(!kept.includes("secret") && !kept.includes(from));
});

test("mail from strangers that asks for nothing is counted and not stored", async () => {
  await inSequence();
  const r = report();
  await ingest(incoming("stranger@unknown.example", { text: "Buy our things" }), r);
  assert.deepEqual([r.unmatched, r.unsubscribes, r.replies], [1, 0, 0]);
  assert.equal((await inbound()).length, 0);
  assert.equal((await crm.listSuppressions()).length, 0);
  assert.equal((await emails.listHandoffs()).length, 0);
});

test("an opt-out from any address reaches the person through our link, in the subject or the text", async () => {
  for (const over of [
    (token: string) => ({ subject: `unsubscribe ${token}`, text: "" }),
    (token: string) => ({
      subject: "Fwd: Your open roles",
      text: `Please stop.\n\nOn Wed, 23 Dec 2026, Test Sender <a@outreach.example> wrote:\n> https://linwerk.example/unsubscribe?t=${token} and`,
    }),
  ]) {
    const p = await inSequence();
    const token = unsubscribeToken(p.contact.id, p.contact.email!, "third@gmail.com");
    await ingest(incoming("me@gmail.com", over(token)), report());
    assert.equal((await contactOf(p)).status, "unsubscribed");
    assert.equal((await email(p.next)).status, "cancelled");
    for (const address of [p.contact.email!, "me@gmail.com", "third@gmail.com"])
      assert.equal(await crm.isSuppressed(address), "unsubscribed", address);
    assert.ok((await crm.getCompany(p.company.id))!.outreach_stopped_at);
  }
  assert.equal((await emails.listHandoffs()).length, 0);
});

test("a colleague's fresh opt-out stops the company we wrote to", async () => {
  const p = await inSequence();
  const { domain } = p.company;
  await ingest(incoming(`boss@${domain}`, { text: "Do not contact us again." }), report());
  assert.equal(await crm.isSuppressed(`boss@${domain}`), "unsubscribed");
  assert.equal((await email(p.next)).status, "cancelled");
  assert.ok((await crm.getCompany(p.company.id))!.outreach_stopped_at);

  // A company that was never written to, and a mailbox provider's domain, are no match.
  const quiet = await person();
  await ingest(incoming(`x@${quiet.company.domain}`, { text: "unsubscribe" }), report());
  assert.equal((await crm.getCompany(quiet.company.id))!.outreach_stopped_at, null);
  const free = await person({ domain: "gmail.com" });
  await draft(free);
  await sendDue(settings(), { transport: fake().transport, mailboxes: [A] });
  await ingest(incoming("x@gmail.com", { text: "unsubscribe" }), report());
  assert.equal((await crm.getCompany(free.company.id))!.outreach_stopped_at, null);
});

test("fresh mail from a company we wrote to reaches the agent, or a person when it is unclear whom it is about", async () => {
  const p = await inSequence();
  const { domain } = p.company;
  const r = report();
  await ingest(incoming(`news@${domain}`, { headers: { "list-id": "<n>" } }), r);
  assert.deepEqual([r.unmatched, r.replies], [1, 0]);
  await ingest(incoming(`colleague@mail.${domain}`), r);
  assert.equal(r.replies, 1);
  assert.equal((await inbound())[0].contact_id, p.contact.id);
  assert.equal((await jobs()).length, 1);

  const second = await person({ domain });
  await draft(second);
  await sendDue(settings({ maxPerCompanyDomainPerDay: 9 }), {
    transport: fake().transport,
    mailboxes: [A],
  });
  await q(`update growth.emails set status = 'sent', sent_at = now() where contact_id = $1`, [
    second.contact.id,
  ]);
  await ingest(incoming(`third@${domain}`, { text: "We would like to talk." }), r);
  const saved = (await inbound()).at(-1)!;
  assert.deepEqual(
    [saved.contact_id, saved.company_id, saved.classification],
    [null, p.company.id, "other"],
  );
  const [asked] = await emails.listHandoffs({ status: "open" });
  assert.deepEqual([asked.kind, asked.email_id], ["reply_needed", saved.id]);
  assert.match(asked.brief, /We would like to talk/);
  assert.equal((await jobs()).length, 1);
});

test("an opt-out that asks for the data to be deleted is applied, and a person gets the deadline", async () => {
  const p = await inSequence();
  const m = incoming(p.contact.email!, {
    text: "Remove me and delete my personal data under the GDPR.",
    date: new Date("2026-12-24T09:00:00Z"),
  });
  await ingest(m, report());
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.equal(asked.kind, "review");
  assert.match(asked.title, /answer by 24 January 2027$/);
  assert.equal(asked.email_id, (await inbound())[0].id);
  assert.equal((await contactOf(p)).email, p.contact.email, "nothing is erased by itself");

  // Without an opt-out the reply still goes to the agent, whose reading must not close this request.
  const other = await inSequence();
  await ingest(
    incoming(other.contact.email!, { text: "Which personal data do you hold on me?" }),
    report(),
  );
  const mine = (await emails.listHandoffs()).filter((h) => h.contact_id === other.contact.id);
  assert.deepEqual(
    mine.map((h) => [h.kind, h.email_id]),
    [["review", null]],
  );
  assert.equal((await jobs()).length, 1);
  assert.equal(await crm.isSuppressed(other.contact.email!), null);

  const stranger = incoming("someone@unknown.example", { text: "Please delete all my data." });
  await ingest(stranger, report());
  await ingest(stranger, report());
  const unknown = (await emails.listHandoffs()).filter((h) => h.contact_id === null);
  assert.equal(unknown.length, 1);
  assert.ok(!unknown[0].brief.includes("someone@") && !unknown[0].title.includes("someone@"));
});

test("a request about personal data is not lost when only the link says whose it is", async () => {
  const token = unsubscribeToken(999_999, "gone@company.example");
  await ingest(
    incoming("gone@company.example", {
      text: `Unsubscribe. Which personal data do you hold on me?\n\n> https://linwerk.example/unsubscribe?t=${token}`,
    }),
    report(),
  );
  assert.equal(await crm.isSuppressed("gone@company.example"), "unsubscribed");
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.match(asked.title, /request about their data/);
});

test("a month after the last day of January is the last day of February", () => {
  const by = (iso: string) => answerBy(new Date(iso)).toISOString().slice(0, 10);
  assert.deepEqual(
    [by("2027-01-31T10:00:00Z"), by("2026-12-31T10:00:00Z"), by("2027-03-05T00:00:00Z")],
    ["2027-02-28", "2027-01-31", "2027-04-05"],
  );
});

test("a header the database refuses does not stop a message from being filed", async () => {
  const p = await inSequence();
  const r = report();
  const long = `<${"x".repeat(9000)}@company.example>`;
  const m = incoming(p.contact.email!, {
    messageId: long,
    inReplyTo: `<\u0000${"y".repeat(9000)}>`,
    references: [long, `\u0000${p.first.message_id}`],
    fromName: "Test\u0000 Person",
    subject: "Re: \ud800 roles",
    text: "unsubscribe\u0000",
  });
  await ingest(m, r);
  await ingest(m, r);
  assert.equal(r.unsubscribes, 1);
  const rows = await inbound();
  assert.equal(rows.length, 1);
  assert.match(rows[0].message_id!, /^<long-[0-9a-f]{32}@linwerk\.invalid>$/);

  // The same in the copy that a failure notice returns.
  const other = await inSequence();
  const returned = `Message-ID: <\u0000x@mx.example>\nMessage-ID: ${other.first.message_id}`;
  await ingest(dsn(other.contact.email!, { returned }), r);
  assert.equal(await crm.isSuppressed(other.contact.email!), "bounced");
});

test("each mailbox keeps its own cursor, and a failing one does not stop the others", async () => {
  const p = await inSequence();
  const mail = incoming(p.contact.email!);
  const cursors: unknown[] = [];
  const fetch: typeof fetchNew = async (from, cursor) => {
    cursors.push([from.address, cursor]);
    if (from.address === A.address) throw new Error("connection refused");
    return { mails: [mail], cursor: { uidValidity: "1", lastUid: 7 } };
  };
  const first = await pollInboxes({ mailboxes: [A, B], fetch });
  assert.deepEqual([first.read, first.replies], [1, 1]);
  assert.match(first.errors.join(), /a@outreach\.example: connection refused/);
  const second = await pollInboxes({ mailboxes: [A, B], fetch });
  assert.deepEqual([second.read, second.replies], [1, 0]);
  assert.deepEqual(cursors.slice(2), [
    [A.address, null],
    [B.address, { uidValidity: "1", lastUid: 7 }],
  ]);
  assert.equal((await jobs()).length, 1);
  assert.match((await pollInboxes({ mailboxes: [{ ...A, imap: null }] })).skipped!, /IMAP/);
});

const kv = async (key: string) =>
  (await q<{ value: unknown }>(`select value from growth.kv where key = $1`, [key]))[0]?.value;
const events = (type: string) =>
  q<{ summary: string; agent: string; data: Record<string, unknown> }>(
    `select summary, agent, data from growth.events where type = $1 order by id`,
    [type],
  );

test("a mailbox is read to its end in batches, and only then counts as read", async () => {
  await mailboxRead([A.address, B.address], null);
  assert.equal(await mailboxReadAt(A.address), null);
  const p = await inSequence();
  await mailboxRead([A.address], null);
  const waiting = [1, 2, 3].map((i) => ({
    ...incoming(p.contact.email!, { text: `Note ${i}` }),
    uid: i,
  }));
  const seen: (number | undefined)[] = [];
  const fetch: typeof fetchNew = async (_box, cursor) => {
    const last = cursor?.lastUid ?? 0;
    seen.push(cursor?.lastUid);
    assert.equal(await mailboxReadAt(A.address), null);
    return {
      mails: [waiting[last]],
      cursor: { uidValidity: "1", lastUid: last + 1 },
      ...(last < 2 ? { more: true } : {}),
    };
  };
  const from = Date.now();
  const r = await pollInboxes({ mailboxes: [A], fetch });
  assert.deepEqual([seen, r.replies, r.unfinished], [[undefined, 1, 2], 3, undefined]);
  assert.ok((await mailboxReadAt(A.address))!.getTime() >= from);
});

test("out of time, or with a message held back, a mailbox does not count as read", async () => {
  const p = await inSequence();
  const colleague = await inSequence();
  await mailboxRead([A.address], null);
  const endless: typeof fetchNew = async (_box, cursor) => {
    await new Promise((done) => setTimeout(done, 20));
    return {
      mails: [],
      cursor: { uidValidity: "1", lastUid: (cursor?.lastUid ?? 0) + 1 },
      more: true,
    };
  };
  const cut = await pollInboxes({ mailboxes: [A], fetch: endless, budgetMs: 50 });
  assert.deepEqual(cut.unfinished, [A.address]);
  assert.equal(await mailboxReadAt(A.address), null);
  assert.ok(
    ((await kv(`imap:${A.address}`)) as { lastUid: number }).lastUid > 0,
    "it goes on there",
  );

  const stuck: typeof fetchNew = async () => ({
    mails: [],
    cursor: { uidValidity: "1", lastUid: 1 },
    more: true,
  });
  await q(`delete from growth.kv where key like 'imap:a@%'`);
  assert.match(
    (await pollInboxes({ mailboxes: [A], fetch: stuck })).errors[0],
    /does not get any further/,
  );

  // An opt-out that cannot be filed is applied when it is set aside, and then the mailbox counts as read.
  const broken = incoming(p.contact.email!, { text: "unsubscribe", date: new Date("nonsense") });
  // Only the company of this one is known: the person there who was written to has answered already.
  await crm.setContactStatus(colleague.contact.id, "replied");
  const fromColleague = incoming(`desk@${colleague.company.domain}`, {
    text: "unsubscribe",
    messageId: null,
    date: new Date("nonsense"),
  });
  await q(
    `create function growth.refuse() returns trigger language plpgsql as $$ begin raise 'refused'; end $$`,
  );
  await q(
    `create trigger refuse before insert on growth.emails for each row when (new.direction = 'in') execute function growth.refuse()`,
  );
  try {
    const fetch: typeof fetchNew = async () => ({
      mails: [
        { ...broken, date: new Date(), uid: 8 },
        { ...fromColleague, uid: 9 },
      ],
      cursor: { uidValidity: "2", lastUid: 9 },
      unreadable: [5, 6],
    });
    assert.equal((await pollInboxes({ mailboxes: [A], fetch })).errors.length, 1);
    assert.equal(await mailboxReadAt(A.address), null);
    assert.deepEqual((await pollInboxes({ mailboxes: [A], fetch })).errors, []);
  } finally {
    await q(`drop function growth.refuse() cascade`);
  }
  assert.ok(await mailboxReadAt(A.address));
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  assert.ok(
    (await crm.getCompany(colleague.company.id))!.outreach_stopped_at,
    "also where only the company is known",
  );
  const skipped = await events("mailbox.skipped");
  assert.match(skipped[0].summary, /UID 8\).*It is an opt-out/);
  assert.match(skipped[2].summary, /2 message\(s\).*UID 5, 6/);
});

test("a mailbox that cannot be read is reported when it starts and when it is over", async () => {
  await inSequence();
  let broken = true;
  const pass = "hunter2-hunter2";
  const boxes = [{ ...A, pass }];
  process.env.OUTREACH_MAILBOXES = JSON.stringify(boxes);
  const fetch: typeof fetchNew = async () => {
    if (broken) throw new Error(`Refused the sign-in with ${pass}`);
    return { mails: [], cursor: { uidValidity: "1", lastUid: 1 } };
  };
  const key = `mailbox:${A.address}:trouble`;
  try {
    for (let i = 0; i < 3; i += 1) await pollInboxes({ mailboxes: boxes, fetch });
    const [started, ...again] = await events("mailbox.error");
    assert.equal(again.length, 0);
    assert.equal(started.agent, "system");
    assert.match(started.summary, /a@outreach\.example cannot be read: Refused/);
    const trouble = (await kv(key)) as Record<string, string>;
    assert.equal(trouble.side, "read");
    assert.ok(Date.parse(trouble.nextTry) > Date.parse(trouble.since));
    assert.ok(!JSON.stringify([started, trouble]).includes(pass));

    broken = false;
    for (let i = 0; i < 2; i += 1) await pollInboxes({ mailboxes: boxes, fetch });
    assert.equal((await events("mailbox.recovered")).length, 1);
    assert.equal(await kv(key), undefined);

    // What the sender has noted is not the reader's to clear.
    await kvSet(key, { since: trouble.since, reason: "x", nextTry: trouble.nextTry, side: "send" });
    await pollInboxes({ mailboxes: boxes, fetch });
    assert.equal(((await kv(key)) as Record<string, string>).side, "send");
  } finally {
    delete process.env.OUTREACH_MAILBOXES;
  }
});

test("mail in the spam folder is pointed out, at most once a day", async () => {
  let uidNext = 10;
  const fetch: typeof fetchNew = async () => ({
    mails: [],
    cursor: { uidValidity: "1", lastUid: 1 },
    junk: { path: "Spam", uidNext },
  });
  const read = () => pollInboxes({ mailboxes: [A], fetch });
  await read();
  assert.equal((await events("mailbox.junk")).length, 0, "what was there before is not counted");
  uidNext = 12;
  await read();
  uidNext = 13;
  await read();
  const warned = await events("mailbox.junk");
  assert.equal(warned.length, 1);
  assert.match(warned[0].summary, /^2 new message\(s\) in the spam folder of a@outreach\.example/);
});

test("a message that cannot be filed does not hide the ones after it, and is read again", async () => {
  const p = await inSequence();
  const broken = incoming(p.contact.email!, { date: new Date("nonsense") });
  const optOut = incoming(p.contact.email!, { text: "unsubscribe" });
  const fetch: typeof fetchNew = async () => ({
    mails: [broken, optOut],
    cursor: { uidValidity: "1", lastUid: 9 },
  });
  const result = await pollInboxes({ mailboxes: [A], fetch });
  assert.equal(result.errors.length, 1);
  assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
  assert.deepEqual(await q(`select * from growth.kv where key = 'imap:a@outreach.example'`), []);
});

test("a real delivery failure report is read as one", async () => {
  const source = [
    "From: Microsoft Outlook <MicrosoftExchange@mx.example>",
    "To: a@outreach.example",
    "Subject: Sorry",
    "Message-ID: <dsn@mx.example>",
    'Content-Type: multipart/report; boundary="b"; report-type=delivery-status',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Your message did not arrive.",
    "--b",
    "Content-Type: message/delivery-status",
    "",
    "Final-Recipient: rfc822; gone@company.example",
    "Status: 5.1.1",
    "",
    "--b--",
    "",
  ].join("\r\n");
  const m = (await toRawMail(source, A.address))!;
  const received = new Date("2026-12-23T10:00:00Z");
  const undated = await toRawMail(
    "From: x@company.example\r\nDate: nonsense\r\n\r\nHi",
    A.address,
    received,
  );
  assert.ok(!Number.isNaN(undated!.date.getTime()));
  const { rawKind, bounceDetails } = await import("@/lib/growth/inbound");
  assert.equal(rawKind(m), "bounce");
  assert.deepEqual(bounceDetails(m), { addresses: ["gone@company.example"], permanent: true });
});

// ---------------------------------------------------------------------------------------------------------------------
// Configuration and the team's own mail

test("a wrong mailbox variable is explained without repeating its values", () => {
  assert.deepEqual(readMailboxes(""), { mailboxes: [], problem: null });
  assert.match(readMailboxes("{secret-pass").problem!, /not valid JSON/);
  const bad = readMailboxes(
    JSON.stringify([{ address: "a@outreach.example", pass: "secret-pass" }]),
  );
  assert.match(bad.problem!, /0\.smtp/);
  assert.doesNotMatch(bad.problem!, /secret-pass/);
  const good = readMailboxes(
    JSON.stringify([{ address: "A@Outreach.example", pass: "p", smtp: { host: "h", port: 465 } }]),
  );
  assert.deepEqual(
    [good.mailboxes[0].address, good.mailboxes[0].imap],
    ["a@outreach.example", null],
  );
});

test("team mail ignores blank recipients", async (t) => {
  process.env.RESEND_API_KEY = "test-key";
  delete process.env.CONTACT_TO;
  const sent: { to: string[] }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
    sent.push(JSON.parse(init.body));
    return new Response("{}");
  });
  const m = { subject: "s", text: "t", html: "<p>t</p>" };
  await sendTeamEmail({ ...m, to: [" owner@linwerk.example ", ""] });
  await sendTeamEmail({ ...m, to: ["  "] });
  assert.deepEqual(sent[0].to, ["owner@linwerk.example"]);
  assert.ok(sent[1].to.length > 0 && sent[1].to.every(Boolean));
  delete process.env.RESEND_API_KEY;
});
