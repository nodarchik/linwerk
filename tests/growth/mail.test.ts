import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { ReactElement, ReactNode } from "react";
import { mergeSettings, type Settings } from "@/lib/growth/settings";
import type { RawMail } from "@/lib/growth/inbound";
import { FREE_MAIL } from "@/lib/growth/compliance-rules";
import { kvSet, q } from "@/lib/server/growth/db";
import { sendTeamEmail } from "@/lib/server/mail";
import { fetchNew, toRawMail } from "@/lib/server/growth/mail/imap";
import { answerBy, ingest, mailboxReadAt, pollInboxes } from "@/lib/server/growth/mail/inbound";
import { readMailboxes } from "@/lib/server/growth/mail/mailboxes";
import { dailyCap, nextSendTime, sendDue, type Transport } from "@/lib/server/growth/mail/sender";
import { sendSmtp } from "@/lib/server/growth/mail/smtp";
import {
  companyOptOut,
  findToken,
  hasSecret,
  readToken,
  stopContact,
  unsubscribeByToken,
  unsubscribeToken,
  unsubscribeUrl,
} from "@/lib/server/growth/mail/unsubscribe";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { finishHandoff } from "@/lib/server/growth/admin/inbox";
import { erasePerson } from "@/lib/server/growth/retention";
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

test("a link that is pressed again and again leaves one line in the activity feed", async () => {
  const p = await person();
  const token = unsubscribeToken(p.contact.id, p.contact.email!);
  const lines = async () => (await events("contact.unsubscribed")).map((e) => e.summary);
  const start = (await lines()).length;
  const since = async () => (await lines()).slice(start);
  // An opt-out by reply comes first. The link is a second objection, and has to be on record as one: the panel takes an
  // opt-out back only while a single reply is all there is.
  await companyOptOut(p.contact, "reply");
  for (let i = 0; i < 3; i++) assert.equal(await unsubscribeByToken(token, "one-click"), true);
  assert.equal((await since()).length, 2);
  assert.match((await since())[1], /\(one-click\)$/);
  await companyOptOut(await contactOf(p), "reply");
  assert.equal((await since()).length, 3, "every reply is on record");

  // Whoever was taken off the list by a person and presses the link once more is stopped and logged again.
  await q(`update growth.contacts set status = 'interested' where id = $1`, [p.contact.id]);
  assert.equal(await unsubscribeByToken(token, "one-click"), true);
  assert.equal((await contactOf(p)).status, "unsubscribed");
  assert.equal((await since()).length, 4);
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
    /^Hi Test, a short note\. .+\?\n\nTest Sender\nFounder, Linwerk\n1 Test Street/,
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
  await emails.approveEmail(e.id, e, null); // the rule for France asks for a person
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
    { rcpt: "550 Requested action not taken" },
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

test("a notice about our limit, a filter or a full mailbox suppresses nobody and holds the sequence", async () => {
  for (const [status, said, why] of [
    ["5.4.5", "550 5.4.5 Daily user sending limit exceeded", /our own mailbox a@outreach/],
    ["5.7.1", "554 5.7.1 Message rejected as spam by policy", /not because of the address/],
    ["5.2.2", "552 5.2.2 The email account is over quota", /not because of the address/],
  ] as const) {
    for (const named of [true, false]) {
      await clearMailTables();
      const p = await inSequence();
      const text = `Final-Recipient: rfc822; ${p.contact.email}\nStatus: ${status}\nDiagnostic-Code: smtp; ${said}`;
      const over = named ? { returned: `Message-ID: ${p.first.message_id}` } : {};
      await ingest(dsn(p.contact.email!, { text, ...over }), report());
      assert.equal(await crm.isSuppressed(p.contact.email!), null, status);
      const contact = await contactOf(p);
      assert.deepEqual([contact.status, contact.email_status], ["in_sequence", "risky"]);
      const next = await email(p.next);
      assert.equal(next.status, "approved");
      assert.ok(next.send_after!.getTime() > Date.now() + 6.9 * DAY);
      assert.ok(contact.hold_until!.getTime() > Date.now() + 6.9 * DAY);
      assert.match((await events("contact.refused"))[0].summary, why);
      // Only a notice that names the email counts towards the pause, whatever it was refused for.
      assert.equal((await emails.bounceRate(7)).bounced, named ? 1 : 0);
    }
  }
});

test("a late notice does not silence somebody who has written to us since", async () => {
  const p = await inSequence();
  await ingest(incoming(p.contact.email!, { inReplyTo: p.first.message_id }), report());
  const answer = await draft(p, { kind: "reply", step: null, status: "approved" });
  const returned = `Message-ID: ${p.first.message_id}`;
  await ingest(dsn("colleague@other.example", { returned }), report());
  assert.equal((await email(p.first)).status, "bounced");
  assert.equal((await email(answer)).status, "approved");
  assert.equal((await contactOf(p)).status, "replied");
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
  assert.equal((await events("contact.late_bounce")).length, 1);

  // The same when the notice names the address and not the email.
  const later = await inSequence();
  await ingest(incoming(later.contact.email!, { inReplyTo: later.first.message_id }), report());
  const waiting = await draft(later, { kind: "reply", step: null, status: "approved" });
  await ingest(dsn(later.contact.email!), report());
  assert.equal((await email(waiting)).status, "approved");
  assert.equal((await contactOf(later)).email_status, later.contact.email_status);
  assert.equal((await events("contact.address_failed")).length, 0);
  assert.equal((await events("contact.late_bounce")).length, 2);
});

test("when an answer bounces, or is withdrawn because the address does, its task is open again", async () => {
  const closedTask = async (p: { contact: { id: number } }, answerId: number) => {
    const { id } = await emails.createHandoff({
      kind: "reply_needed",
      contact_id: p.contact.id,
      title: "Answer them",
      brief: "x",
    });
    await emails.closeHandoff(id, "done");
    await q(
      `insert into growth.events (type, summary, ref_type, ref_id, data) values ('handoff.closed', 'x', 'handoff', $1, $2)`,
      [id, { answer_id: answerId }],
    );
    return async () =>
      (await emails.listHandoffs({ status: "open" })).some((handoff) => handoff.id === id);
  };
  const p = await inSequence();
  const answer = await draft(p, { kind: "reply", step: null });
  const id = "<answer@outreach.example>";
  await q(
    `update growth.emails set status = 'sent', sent_at = now(), transport = 'smtp', message_id = $2 where id = $1`,
    [answer.id, id],
  );
  const bounced = await closedTask(p, answer.id);
  await ingest(dsn(p.contact.email!, { returned: `Message-ID: ${id}` }), report());
  assert.equal(await bounced(), true);

  const other = await inSequence();
  const waiting = await draft(other, { kind: "reply", step: null, status: "approved" });
  const withdrawn = await closedTask(other, waiting.id);
  await ingest(
    dsn(other.contact.email!, { returned: `Message-ID: ${other.first.message_id}` }),
    report(),
  );
  assert.equal((await email(waiting)).status, "cancelled");
  assert.equal(await withdrawn(), true);

  // A notice that names no email of ours ends the waiting answer in the same way.
  const unnamed = await inSequence();
  const held = await draft(unnamed, { kind: "reply", step: null, status: "approved" });
  const dropped = await closedTask(unnamed, held.id);
  await ingest(dsn(unnamed.contact.email!), report());
  assert.equal((await email(held)).status, "cancelled");
  assert.equal(await dropped(), true);

  // After an opt-out nobody waits for an answer.
  const gone = await inSequence();
  const last = await draft(gone, { kind: "reply", step: null, status: "approved" });
  const stopped = await closedTask(gone, last.id);
  await ingest(incoming(gone.contact.email!, { text: "unsubscribe" }), report());
  assert.equal((await email(last)).status, "cancelled");
  assert.equal(await stopped(), false);
});

test("where somebody asked for the answer is noted with their message, and only when it is elsewhere", async () => {
  const p = await inSequence();
  const from = p.contact.email!;
  await ingest(incoming(from, { replyTo: "other@elsewhere.example" }), report());
  await ingest(incoming(from, { replyTo: from }), report());
  const noted = await events("email.reply");
  assert.deepEqual(
    noted.map((e) => e.data),
    [{ reply_to: "other@elsewhere.example" }, {}],
  );
  assert.ok(!noted.some((e) => e.summary.includes("elsewhere")));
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
  assert.ok(contact.hold_until!.getTime() > Date.now() + 4.9 * DAY, "and one written later");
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
  assert.equal((await contactOf(p)).hold_until!.getTime(), resume);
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
  assert.match(asked.brief, /follow-ups are stopped, and marking this done does not start them/);
  await finishHandoff(asked.id, "other");
  assert.equal((await contactOf(p)).status, "replied", "as the to-do says");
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
  const second = incoming("second@other.example", { text: "unsubscribe" });
  await ingest(second, r);
  await ingest(second, r);
  // One to-do, which names everyone it is about, and a second read adds nobody.
  const [both, ...others] = await emails.listHandoffs({ status: "open" });
  assert.equal(others.length, 0);
  assert.match(both.brief, /^2 messages/);
  assert.match(both.brief, /\*\*\*@unknown\.example[^]*\*\*\*@other\.example/);
  assert.equal(both.brief.match(/^- /gm)!.length, 2);
  assert.equal((await events("address.unsubscribed")).length, 2);
  // Nothing the stranger wrote is kept, and their address only on the list.
  const kept = JSON.stringify([
    await emails.listHandoffs(),
    await q(`select * from growth.events`),
    await q(`select * from growth.jobs`),
  ]);
  assert.ok(!kept.includes("secret") && !kept.includes(from));
});

test("a second no from an address we cannot place is put before a person again", async () => {
  const from = "test.reader@icloud.com";
  const first = incoming(from, { text: "Please unsubscribe me." });
  await ingest(first, report());
  await ingest(first, report());
  assert.equal((await events("address.unsubscribed")).length, 1);
  await q(`update growth.handoffs set status = 'done'`);
  await ingest(first, report());
  assert.equal((await emails.listHandoffs({ status: "open" })).length, 0, "the same message again");

  await ingest(incoming(from, { text: "I asked you before. Please unsubscribe me." }), report());
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.match(asked.brief, /They had asked before/);
  assert.match((await events("address.unsubscribed"))[1].summary, /asked again/);

  // A mail system may mark all that a firm sends as bulk. A newsletter that opens with its footer says more than a no.
  await q(`update growth.handoffs set status = 'done'`);
  const headers = { "list-unsubscribe": "<https://firm.example/u>" };
  await ingest(
    incoming(from, {
      headers,
      text: "Unsubscribe | View in browser\n\nOur spring offers are here.",
    }),
    report(),
  );
  assert.equal((await emails.listHandoffs({ status: "open" })).length, 0);
  await ingest(incoming(from, { headers, text: "Please unsubscribe me." }), report());
  assert.equal((await emails.listHandoffs({ status: "open" })).length, 1);
});

const followUpsSent = async () => {
  await q(
    `update growth.emails set send_after = now() - interval '1 hour' where status = 'approved'`,
  );
  await backdate(5);
  await mailboxRead();
  const t = fake();
  await sendDue(settings(), { transport: t.transport, mailboxes: [A] });
  return t.calls.map((c) => c.mail.to);
};

test("a no that names the address we wrote to stops that person, whoever sends it", async () => {
  for (const over of [
    (a: string) => ({ text: `Please remove ${a} from your mailing list.\n\nThanks` }),
    (a: string) => ({ text: `Guten Tag,\n\nbitte nehmen Sie ${a} aus Ihrem Verteiler.` }),
    (a: string) => ({ subject: `Unsubscribe ${a}`, text: "" }),
    // The company by its domain, as a signature has it.
    (a: string) => ({ text: `Please unsubscribe us.\n\nTest\nwww.${a.split("@")[1]}` }),
  ]) {
    const p = await inSequence();
    const r = report();
    await ingest(
      incoming("test.private@gmail.com", { subject: "Hello", ...over(p.contact.email!) }),
      r,
    );
    assert.deepEqual([r.unsubscribes, r.unmatched], [1, 0]);
    assert.equal((await contactOf(p)).status, "unsubscribed");
    assert.equal(await crm.isSuppressed(p.contact.email!), "unsubscribed");
    assert.ok((await crm.getCompany(p.company.id))!.outreach_stopped_at);
    assert.deepEqual(await followUpsSent(), []);
  }
  assert.equal((await emails.listHandoffs()).length, 0, "an ordinary opt-out is no to-do");
});

test("an address in a message decides nothing when the message is bulk or automatic, or the address is ours or quoted", async () => {
  const p = await inSequence();
  const r = report();
  const stranger = "test.private@gmail.com";
  await ingest(
    incoming(stranger, {
      text: `Speakers: ${p.contact.email} and others from ${p.company.domain}.`,
      headers: { "list-unsubscribe": "<mailto:u@events.example>" },
    }),
    r,
  );
  // The automatic answer of a ticket system, or of somebody who is away, repeats an address and refuses nothing.
  for (const text of [
    `Thank you for contacting us. Your message to ${p.contact.email} has been received. Ticket #4711.`,
    `I am out of office until 4 January. In urgent cases write to ${p.contact.email}.`,
    `Thank you for contacting us. We will get back to you. See ${p.company.domain} for our opening hours.`,
  ])
    await ingest(incoming(stranger, { text, headers: { "auto-submitted": "auto-replied" } }), r);
  await ingest(
    incoming(stranger, {
      text: `Please unsubscribe me.\n\nOn Wed, 23 Dec 2026, Test Sender <a@outreach.example> wrote:\n> To: ${p.contact.email}`,
    }),
    r,
  );
  await ingest(incoming(stranger, { text: `Please remove ${stranger} from ${A.address}.` }), r);
  assert.equal(r.unmatched, 6);
  assert.equal((await contactOf(p)).status, "in_sequence");
  assert.equal((await inbound()).length, 0);
  const asked = (await emails.listHandoffs()).map((h) => h.title);
  assert.deepEqual(asked, ["Someone we cannot place asked not to be contacted"]);
});

test("a stranger's message that may be a no from somebody we write to holds the next email and asks a person", async () => {
  const stranger = "test.private@gmail.com";
  for (const text of [
    "Your emails to X are unwanted. Stop.",
    "You wrote to X. Please don't do that again.",
    "Do not use X any more.",
    "X is my old address. Please remove it.",
    // An advertisement that begins like an opt-out must not stop its customer for good.
    "Stop emailing leads by hand. Teams like D use our tool. Book a demo.",
    "No more emails lost: our CRM works for D and others.",
    // Whatever is said about an address we wrote to: no list of words could hold all of these.
    "X has retired.",
    "Please let X be.",
    "Who gave you X?",
    "Bitte verschonen Sie X mit solchen Nachrichten.",
    "X m'a transmis votre message. Pouvez-vous m'appeler ?",
    "Hi, I met X at a fair, can you introduce me?",
    "Nothing for us, thank you.\n-- \nTest Person\nX",
    // The same for their site alone, which is all that many a signature names.
    "No one at D wishes to be emailed.",
    "We at www.D do not want this.",
    "Kindly leave D alone.",
    "No, thank you. We have our own people.\n\nTest Person\nTest Company\nwww.D | 555 0100",
    "Interesting, please call me.\n-- \nTest Person\nhttps://www.D ",
    "I used to work at D . Are you hiring?",
  ]) {
    await clearMailTables();
    const p = await inSequence();
    const [, domain] = p.contact.email!.split("@");
    const r = report();
    const words = text.replace("X", p.contact.email!).replace(/\bD(?= )/, domain);
    await ingest(incoming(stranger, { subject: "Your email", text: words }), r);
    assert.equal((await email(p.next)).status, "cancelled", text);
    assert.equal((await contactOf(p)).status, "finished", "they have not answered");
    assert.equal(await crm.isSuppressed(p.contact.email!), null, text);
    assert.equal((await crm.getCompany(p.company.id))!.outreach_stopped_at, null, text);
    assert.equal((await inbound()).length, 0, "the words are not theirs, so nothing is stored");
    const asked = await emails.listHandoffs({ status: "open" });
    assert.deepEqual(
      asked.map((h) => h.title),
      [`Does this ask us to stop writing to Test Person at ${p.company.name}?`],
    );
    assert.equal(asked[0].contact_id, p.contact.id);
  }
});

const offered = async () => (await crm.contactsForFirstTouch(0, 50)).map((t) => t.contact.id);

test("closing a to-do about a whole company starts nothing again, and says rightly who can still be written to", async () => {
  const cases: Record<string, [(domain: string) => RawMail, RegExp]> = {
    "a stranger names them": [
      (domain) =>
        incoming("test.private@gmail.com", { text: `Teams like ${domain} use our tool.` }),
      /does not start again by itself: nobody who was on record there when this to-do was opened gets a first email or a follow-up any more\. People added to the company later can be written to/,
    ],
    "an automatic answer from an unknown address": [
      (domain) =>
        incoming(`desk@${domain}`, {
          text: "She has left the company. We need nothing.",
          headers: { "auto-submitted": "auto-replied" },
        }),
      /does not start again what was stopped: only people added to the company later can be written to/,
    ],
    "an answer from an unknown address": [
      (domain) => incoming(`desk@${domain}`, { subject: "Hello", text: "Who are you?" }),
      /does not start again what was stopped, and the system writes no first email to anybody else there either/,
    ],
  };
  for (const [name, [message, promise]] of Object.entries(cases)) {
    await clearMailTables();
    const p = await inSequence();
    // A second person who has had an email, so that an unknown address there could be anybody's.
    const written = await colleague(p, "written");
    await draft(written);
    await q(
      `update growth.emails set status = 'sent', sent_at = now(), transport = 'smtp' where contact_id = $1`,
      [written.contact.id],
    );
    const before = await colleague(p, "before");
    assert.ok((await offered()).includes(before.contact.id), name);

    await ingest(message(p.company.domain), report());
    const [todo, ...more] = await emails.listHandoffs({ status: "open" });
    assert.equal(more.length, 0, name);
    assert.match(todo.brief, promise, name);
    await finishHandoff(todo.id, "other");

    const later = await colleague(p, "later");
    // An answer moves the company to "engaged", where the system writes no first emails.
    const { stage } = (await crm.getCompany(p.company.id))!;
    assert.equal(stage, name.startsWith("an answer") ? "engaged" : "contacted", name);
    assert.deepEqual(await offered(), stage === "contacted" ? [later.contact.id] : [], name);
    assert.equal((await contactOf(before)).status, "finished", name);
    assert.equal((await contactOf(later)).status, "new", name);
    await q(`update growth.contacts set next_step_at = now() - interval '1 day'`);
    assert.deepEqual(await crm.contactsForFollowUp(50), [], name);
    assert.deepEqual(await followUpsSent(), [], name);
  }
});

/** Somebody else at the same company, who has had no email. */
async function colleague({ company }: { company: { id: number; domain: string } }, name: string) {
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Colleague",
    email: `${name}@${company.domain}`,
    email_kind: "named",
    email_source: `https://www.${company.domain}/team`,
  });
  return { contact };
}

test("a request that names two companies stops the first and holds the other for a person", async () => {
  const [one, two] = [await inSequence("alpha-one.example"), await inSequence("beta-two.example")];
  await ingest(
    incoming("test.private@gmail.com", {
      text: `Please remove ${one.contact.email} and ${two.contact.email} from your list.`,
    }),
    report(),
  );
  assert.equal((await contactOf(one)).status, "unsubscribed");
  assert.equal((await contactOf(two)).status, "finished");
  assert.equal((await email(two.next)).status, "cancelled");
  const [asked, ...rest] = await emails.listHandoffs({ status: "open" });
  assert.equal(rest.length, 0);
  assert.equal(
    asked.title,
    `Does this ask us to stop writing to Test Person at ${two.company.name}?`,
  );
  assert.ok(
    asked.brief.includes(`stop writing to Test Person at ${one.company.name}, which is done`),
  );
});

test("a request that names the domain above or below the one on record holds that company", async () => {
  for (const [record, named] of [
    ["eu.family.example", "family.example"],
    ["family.example", "info@mail.family.example"],
  ]) {
    await clearMailTables();
    const p = await inSequence(record);
    const text = `Please remove ${named} from your list.`;
    await ingest(incoming("test.private@gmail.com", { text }), report());
    assert.equal((await email(p.next)).status, "cancelled", named);
    assert.equal((await crm.getCompany(p.company.id))!.outreach_stopped_at, null, named);
    const titles = (await emails.listHandoffs({ status: "open" })).map((h) => h.title);
    assert.deepEqual(titles, [
      `Does this ask us to stop writing to Test Person at ${p.company.name}?`,
    ]);
  }
  // A sister, a name that only ends in the same letters, and the neighbours at a hosting service are nobody's relatives.
  await clearMailTables();
  const free = [
    await inSequence("us.family.example"),
    await inSequence("notfamily.example"),
    await inSequence("one.github.io"),
  ];
  for (const named of ["eu.family.example", "github.io", "two.github.io"]) {
    const text = `Please remove ${named} from your list.`;
    await ingest(incoming("test.private@gmail.com", { text }), report());
  }
  for (const p of free) assert.equal((await contactOf(p)).status, "in_sequence");
});

/** Somebody on record under brand.example whose address is at mail-brand.example, with a follow-up waiting. */
async function atAnotherDomain(name = "brand", at = "mail-brand.example") {
  const { company } = await crm.upsertCompany({
    name: `Test ${name}`,
    domain: `${name}.example`,
    country: "US",
    fit_score: 90,
    qualify: true,
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    email: `${name}@${at}`,
    email_kind: "named",
    email_source: `https://${name}.example/team`,
  });
  const p = { company, contact };
  const first = await draft(p);
  await q(
    `update growth.emails set status = 'sent', sent_at = now(), transport = 'smtp', from_addr = $2 where id = $1`,
    [first.id, A.address],
  );
  await q(`update growth.contacts set status = 'in_sequence', sequence_step = 1 where id = $1`, [
    contact.id,
  ]);
  return { ...p, next: await draft(p, { step: 1, send_after: new Date(Date.now() + DAY) }) };
}

test("a request that names the domain we wrote to, and not the one on record, holds that company", async () => {
  for (const text of [
    "Please remove mail-brand.example from your mailing list.",
    "Kindly leave mail-brand.example alone.",
    "boss@mail-brand.example wants nothing from you.",
    "No, thank you.\n\nTest Person\nwww.mail-brand.example",
  ]) {
    await clearMailTables();
    const [p, other] = [await atAnotherDomain(), await inSequence()];
    await ingest(incoming("test.private@gmail.com", { subject: "Hello", text }), report());
    assert.equal((await contactOf(p)).status, "finished", text);
    assert.equal((await crm.getCompany(p.company.id))!.outreach_stopped_at, null, text);
    const asked = await emails.listHandoffs({ status: "open" });
    assert.deepEqual(
      asked.map((h) => h.title),
      ["Does this ask us to stop writing to Someone at Test brand?"],
      text,
    );
    assert.match(asked[0].brief, /names the domain of an address at which we wrote to them\./);
    assert.deepEqual(await followUpsSent(), [other.contact.email], text);
  }
  // A provider of mailboxes ties nobody together.
  await clearMailTables();
  const p = await atAnotherDomain("small", "gmail.com");
  const text = "Please remove gmail.com from your list.";
  await ingest(incoming("test.private@icloud.com", { text }), report());
  assert.equal((await contactOf(p)).status, "in_sequence");
});

test("somebody who was passed our email and says no holds whom it was sent to, also without our link", async () => {
  const blocks: Record<string, (to: string) => string> = {
    Gmail: (to) =>
      `---------- Forwarded message ---------\nFrom: Test Sender <a@outreach.example>\nDate: Wed, 23 Dec 2026\nSubject: Your open roles\nTo: <${to}>\n\nHi Test, a short note.`,
    Outlook: (to) =>
      `Von: Test Sender\nGesendet: Mittwoch, 23. Dezember 2026\nAn: ${to}\nBetreff: Your open roles\n\nHi Test, a short note.`,
    Apple: (to) =>
      `Begin forwarded message:\n\n> From: Test Sender <a@outreach.example>\n> Subject: Your open roles\n> To: ${to}\n>\n> Hi Test, a short note.`,
  };
  for (const [name, copy] of Object.entries(blocks))
    for (const said of ["Please stop writing to us.", "No thanks, not for us."]) {
      await clearMailTables();
      const p = await inSequence();
      const text = `${said}\n\n${copy(p.contact.email!)}`;
      await ingest(incoming("owner.private@gmail.com", { text }), report());
      assert.equal((await contactOf(p)).status, "finished", `${name}: ${said}`);
      const asked = await emails.listHandoffs({ status: "open" });
      assert.deepEqual(
        asked.map((h) => h.title),
        [`Does this ask us to stop writing to Test Person at ${p.company.name}?`],
      );
      assert.match(asked[0].brief, /holds a copy of an email we sent them\./);
      assert.deepEqual(await followUpsSent(), [], name);
    }
  // An email between other people is about nobody, and the law's month is told whoever is held.
  await clearMailTables();
  const p = await inSequence();
  const copy = blocks.Gmail(p.contact.email!);
  const foreign = `No thanks.\n\n${copy.replace("a@outreach.example", "ann@other.example")}`;
  await ingest(incoming("owner.private@gmail.com", { text: foreign }), report());
  assert.equal((await contactOf(p)).status, "in_sequence");
  const text = `What data do you hold about me?\n\n${copy}`;
  await ingest(incoming("owner.private@gmail.com", { text }), report());
  const titles = (await emails.listHandoffs({ status: "open" })).map((h) => h.title).join("\n");
  assert.match(titles, /Does this ask us to stop/);
  assert.match(titles, /request about their data or a complaint, answer by/);
});

test("a request through a mailing tool that names an address holds that person, and a newsletter nobody", async () => {
  const headers = { "list-unsubscribe": "<mailto:u@tool.example>", precedence: "bulk" };
  const footer = "\n\nUnsubscribe";
  for (const [text, held] of [
    ["Thanks for your email, but please remove X from your list.", true],
    ["Thanks for your email, but please take us off your list.\n\nTest Person\nX", true],
    ["Speakers this year: X and others.", false],
    ["Speakers this year: X. Unsubscribe.", false],
    ["If you do not want this, tell us to remove X from the list.", false],
  ] as const) {
    await clearMailTables();
    const p = await inSequence();
    const words = text.replace("X", p.contact.email!) + footer;
    await ingest(
      incoming("someone@tool.example", { subject: "Hello", text: words, headers }),
      report(),
    );
    assert.equal((await contactOf(p)).status, held ? "finished" : "in_sequence", text);
    assert.equal((await emails.listHandoffs({ status: "open" })).length, held ? 1 : 0, text);
    assert.equal((await followUpsSent()).length, held ? 0 : 1, text);
  }
});

test("a request that names many addresses is heard for every one of them", async () => {
  const all = [];
  for (let i = 0; i < 25; i += 1) all.push(await atAnotherDomain(`firm${i}`, `firm${i}.example`));
  const text = `Please remove ${all.map((p) => p.contact.email).join(", ")} from your list.`;
  await ingest(incoming("test.private@gmail.com", { text }), report());
  for (const p of all) assert.equal((await email(p.next)).status, "cancelled", p.company.domain);
  const asked = await emails.listHandoffs({ status: "open" });
  assert.equal(asked.filter((h) => h.title.startsWith("Does this ask us to stop")).length, 24);
  assert.equal((await contactOf(all[0])).status, "unsubscribed");
  assert.deepEqual(await followUpsSent(), []);
});

test("while a person has to decide about a company, a colleague who is added later is not written to either", async () => {
  const cases = {
    "a stranger names them": async () => {
      const p = await inSequence();
      const text = `Why are you writing to ${p.contact.email}?`;
      await ingest(incoming("test.private@gmail.com", { text }), report());
      return p;
    },
    "an automatic answer from an unknown address": async () => {
      const p = await inSequence();
      await draft(await colleague(p, "second"));
      await backdate(2);
      await sendDue(settings(), { transport: fake().transport, mailboxes: [A] });
      await ingest(
        incoming(`desk@${p.company.domain}`, {
          text: "She has left the company. We need nothing.",
          headers: { "auto-submitted": "auto-replied" },
        }),
        report(),
      );
      return p;
    },
  };
  for (const [name, make] of Object.entries(cases)) {
    await clearMailTables();
    const p = await make();
    const later = await colleague(p, "later");
    const offered = async () =>
      (await crm.contactsForFirstTouch(0, 50)).map((t) => t.contact.id).includes(later.contact.id);
    assert.equal(await offered(), false, name);
    const first = await draft(later);
    const send = async () => {
      const f = fake();
      const now = mergeSettings(settings(), { outreach: { maxContactsPerCompany: 3 } });
      await sendDue(now, { transport: f.transport, mailboxes: [A] });
      return f.calls.map((c) => c.mail.to);
    };
    assert.deepEqual(await send(), [], name);
    assert.equal((await email(first)).status, "approved", "it waits and is not withdrawn");
    const [todo] = await emails.listHandoffs({ status: "open" });
    await emails.closeHandoff(todo.id, "done");
    await backdate(2);
    assert.deepEqual(await send(), [later.contact.email], "and leaves once a person has decided");
  }
});

test("a stranger's doubtful no leaves an answer to somebody who wrote to us alone", async () => {
  const p = await inSequence();
  await crm.setContactStatus(p.contact.id, "interested");
  const answer = await draft(p, { kind: "reply", step: null, status: "pending_approval" });
  await ingest(
    incoming("test.private@gmail.com", {
      text: `Stop spam! Our filter is trusted by ${p.contact.email!.split("@")[1]}.`,
    }),
    report(),
  );
  assert.equal((await contactOf(p)).status, "interested");
  assert.equal((await email(answer)).status, "pending_approval");
  assert.equal((await emails.listHandoffs({ status: "open" })).length >= 1, true);
});

test("a hold says that an answer still leaves whenever one waits at the company, and only then", async () => {
  for (const waits of [true, false]) {
    await clearMailTables();
    const p = await inSequence();
    // Two people were written to, so the domain alone says of neither that it is them.
    const second = await colleague(p, "second");
    await draft(second);
    await q(
      `update growth.emails set status = 'sent', sent_at = now(), transport = 'smtp' where contact_id = $1`,
      [second.contact.id],
    );
    if (waits) await draft(second, { kind: "reply", step: null });
    const text = `Kindly leave ${p.company.domain} alone.`;
    await ingest(incoming("test.private@gmail.com", { text }), report());
    const [asked] = await emails.listHandoffs({ status: "open" });
    assert.equal(/an answer to somebody who wrote to us still leaves/.test(asked.brief), waits);
  }
});

test("a failure notice that comes after an opt-out does not take its place", async () => {
  const p = await inSequence();
  await unsubscribeByToken(unsubscribeToken(p.contact.id, p.contact.email!), "link");
  const [sent] = (await emails.thread(p.contact.id)).filter((e) => e.status === "sent");
  await ingest(
    incoming("mailer-daemon@outreach.example", {
      subject: "Undeliverable: Your open roles",
      inReplyTo: sent.message_id,
      text: `Final-Recipient: rfc822; ${p.contact.email}\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 no such user`,
    }),
    report(),
  );
  assert.equal((await email(sent)).status, "bounced");
  assert.equal((await contactOf(p)).status, "unsubscribed");
  // A bounce for anybody else stops them as before.
  const other = await inSequence();
  const [first] = (await emails.thread(other.contact.id)).filter((e) => e.status === "sent");
  await ingest(
    incoming("mailer-daemon@outreach.example", {
      subject: "Undeliverable: Your open roles",
      inReplyTo: first.message_id,
      text: `Final-Recipient: rfc822; ${other.contact.email}\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 no such user`,
    }),
    report(),
  );
  assert.equal((await contactOf(other)).status, "bounced");
});

test("an opt-out at the very moment an address turns out dead is the one that stays", async () => {
  const p = await inSequence();
  const { tx } = await import("@/lib/server/growth/db");
  let bounce: Promise<void> | undefined;
  // The opt-out is written, but not yet to be seen by others, when the refusal is dealt with.
  await tx(async (db) => {
    await db.query(`update growth.contacts set status = 'unsubscribed' where id = $1`, [
      p.contact.id,
    ]);
    bounce = stopContact(p.contact.id, p.contact.email, "bounced", "refused at delivery");
    await new Promise((done) => setTimeout(done, 300));
  });
  await bounce;
  assert.equal((await contactOf(p)).status, "unsubscribed");
});

test("a data request marked automatic gets its deadline when only the company is known", async () => {
  const p = await inSequence();
  await erasePerson(p.contact.id, { suppress: false });
  await ingest(
    incoming(`desk@${p.company.domain}`, {
      text: "Which data do you hold about me? Please send me a copy.",
      headers: { "auto-submitted": "auto-generated" },
    }),
    report(),
  );
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.match(asked.title, /request about their data or a complaint, answer by/);
  assert.equal(asked.company_id, p.company.id);
});

test("a message filed while its sender is erased is stored without them", async () => {
  const p = await inSequence();
  await q(`update growth.contacts set full_name = 'Quentin Zoller' where id = $1`, [p.contact.id]);
  // The erasure holds the person's row while the message is being filed, and is over before it is stored.
  const { tx } = await import("@/lib/server/growth/db");
  let filing: Promise<void> | undefined;
  await tx(async (db) => {
    await db.query(`select 1 from growth.contacts where id = $1 for key share`, [p.contact.id]);
    filing = ingest(incoming(p.contact.email!, { text: "What do you charge?" }), report());
    await new Promise((done) => setTimeout(done, 300));
    await db.query(
      `update growth.contacts set purged_at = now(), full_name = null, email = null, status = 'finished' where id = $1`,
      [p.contact.id],
    );
  });
  await filing;
  const [stored] = await inbound();
  assert.equal(stored.contact_id, null);
  assert.equal(stored.company_id, p.company.id);
  assert.equal((await contactOf(p)).status, "finished");
  const left = await q<{ text: string }>(
    `select summary as text from growth.events union all select title || brief from growth.handoffs`,
  );
  assert.equal(left.filter((l) => /quentin|zoller/i.test(l.text)).length, 0);
  const [asked] = await emails.listHandoffs({ status: "open" });
  assert.match(asked.title, /^Someone at Test Company \d+ wrote to us/);
});

test("somebody erased while a stranger's message names them is not put back into a queue", async () => {
  const p = await inSequence();
  const { tx } = await import("@/lib/server/growth/db");
  let filing: Promise<void> | undefined;
  await tx(async (db) => {
    await db.query(
      `update growth.contacts set purged_at = now(), full_name = null, email = null, status = 'finished' where id = $1`,
      [p.contact.id],
    );
    filing = ingest(
      incoming("test.private@gmail.com", {
        text: `Your emails to ${p.contact.email} are unwanted. Stop.`,
      }),
      report(),
    );
    await new Promise((done) => setTimeout(done, 300));
  });
  await filing;
  assert.equal((await contactOf(p)).status, "finished");
  assert.equal((await email(p.next)).status, "cancelled");
});

test("a request about data names whom it is about, and an opt-out that names another company is shown", async () => {
  const p = await inSequence();
  await ingest(
    incoming("test.private@gmail.com", {
      subject: "Your email",
      text: `Which data do you hold about ${p.contact.email}?`,
    }),
    report(),
  );
  const [asked] = await emails.listHandoffs({ status: "open" });
  assert.equal(asked.contact_id, p.contact.id);
  assert.equal((await email(p.next)).status, "cancelled");

  const [one, two] = [await inSequence(), await inSequence()];
  await ingest(
    incoming(one.contact.email!, { text: `Please remove us and ${two.contact.email} too.` }),
    report(),
  );
  assert.equal((await contactOf(one)).status, "unsubscribed");
  assert.equal((await contactOf(two)).status, "in_sequence");
  const other = (await emails.listHandoffs({ status: "open" })).find(
    (h) => h.contact_id === two.contact.id,
  );
  assert.match(other!.title, /also names Test Company/);
});

test("words from a stranger that may be a no are for a person, automatic answers included", async () => {
  const from = "test.private@gmail.com";
  const desk = { "auto-submitted": "auto-generated" };
  await ingest(incoming(from, { text: "Ich möchte keine weiteren E-Mails erhalten." }), report());
  await ingest(
    incoming("desk@help.example", {
      text: "Hello,\n\nThanks for reaching out. Please take us off your mailing list.",
      headers: desk,
    }),
    report(),
  );
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.match(asked.title, /may have asked not to be contacted/);
  assert.match(asked.brief, /^2 messages[^]*@gmail\.com[^]*@help\.example/);
  assert.equal((await crm.listSuppressions()).length, 0);

  await ingest(
    incoming("desk@help.example", {
      text: "Under the GDPR I ask for a copy of my data.",
      headers: desk,
    }),
    report(),
  );
  assert.match((await emails.listHandoffs())[0].title, /request about their data/);
  // What a sales email from another firm ends with is no request.
  const before = (await emails.listHandoffs()).length;
  await ingest(
    incoming("sales@firm.example", {
      text: "We build apps.\n\nIf you do not want to hear from me, reply unsubscribe.",
    }),
    report(),
  );
  assert.equal((await emails.listHandoffs()).length, before);
});

test("two requests about data on one day are two to-dos, and one read twice is one", async () => {
  const text = "Which data do you hold about me?";
  const first = incoming("one@gmail.com", { text, subject: "x" });
  await ingest(first, report());
  await q(`update growth.handoffs set status = 'done'`);
  await ingest(first, report());
  assert.equal((await emails.listHandoffs()).length, 1);
  await ingest(incoming("two@gmail.com", { text, subject: "x" }), report());
  assert.equal((await emails.listHandoffs()).length, 2);

  // Without a Message-ID the place in the mailbox tells them apart, also when the words and the second are the same.
  const bare = { ...first, messageId: null };
  await ingest(bare, report(), "a 1 7");
  await ingest(bare, report(), "a 1 7");
  assert.equal((await emails.listHandoffs()).length, 3);
  await ingest(bare, report(), "a 1 8");
  assert.equal((await emails.listHandoffs()).length, 4);
});

test("an interested answer that counts as an opt-out in doubt is put before a person", async () => {
  const p = await inSequence();
  await ingest(
    incoming(p.contact.email!, {
      text: "Stop, this is exactly what we need! Can we talk tomorrow?",
    }),
    report(),
  );
  assert.equal((await contactOf(p)).status, "unsubscribed");
  const [asked] = await emails.listHandoffs({ status: "open" });
  assert.match(asked.title, /opted out and wrote more/);
  assert.equal(asked.email_id, (await inbound())[0].id);
});

test("a newsletter that opens with an unsubscribe link stops nobody at the company it comes from", async () => {
  const p = await inSequence();
  const newsletter = (text: string) =>
    incoming(`news@${p.company.domain}`, { text, headers: { "list-id": "<n>" } });
  await ingest(newsletter("Unsubscribe | View in browser\n\nHello, this is our news."), report());
  assert.equal((await contactOf(p)).status, "in_sequence");
  assert.equal((await crm.getCompany(p.company.id))!.outreach_stopped_at, null);
  await ingest(newsletter("Unsubscribe"), report());
  assert.equal((await contactOf(p)).status, "unsubscribed");
});

test("a stranger at a provider we wrote to stops the company we know, and a person is told of the doubt", async () => {
  for (const known of ["eircom.net", "emirates.net.ae"]) assert.ok(FREE_MAIL.has(known), known);
  // The provider is not on the list of free mail, and a company publishes an address there.
  const p = await person({ domain: "brand.example" });
  await q(`update growth.contacts set email = 'info@provider.example' where id = $1`, [
    p.contact.id,
  ]);
  await draft(p, { to_addr: "info@provider.example" });
  await q(
    `update growth.emails set status = 'sent', sent_at = now() - interval '1 day', transport = 'smtp'`,
  );
  await ingest(incoming("other.reader@provider.example", { text: "What do you offer?" }), report());
  const [saved] = await inbound();
  assert.deepEqual([saved.contact_id, saved.company_id], [null, p.company.id]);
  const r = report();
  await ingest(incoming("third.reader@provider.example", { text: "Please unsubscribe us." }), r);
  assert.equal((await contactOf(p)).status, "unsubscribed");
  const asked = (await emails.listHandoffs({ status: "open" })).find((h) =>
    /cannot place asked/.test(h.title),
  );
  assert.match(asked!.brief, /may belong to another company/);
});

test("a colleague's no while we talk to the company is told to a person, with the answer that still waits", async () => {
  const p = await inSequence();
  await ingest(incoming(p.contact.email!, { text: "What do you charge?" }), report());
  await draft(p, { kind: "reply", step: null, status: "approved" });
  await ingest(
    incoming(`anna@${p.company.domain}`, { text: "Please remove us from your mailing list." }),
    report(),
  );
  const [asked, ...more] = await emails.listHandoffs({ status: "open" });
  assert.equal(more.length, 0);
  assert.equal(asked.company_id, p.company.id);
  assert.match(asked.title, /^Someone at Test Company \d+ asked us not to write/);
  assert.match(asked.brief, /An answer to somebody else there.*is waiting/);
  assert.ok(!asked.brief.includes("anna@"));
  const stops = await events("company.sequences_stopped");
  assert.match(stops.at(-1)!.summary, /asked not to be contacted/);
  assert.doesNotMatch(stops.at(-1)!.summary, /sequence/);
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

test("a request about personal data is not lost when the details of whoever writes were erased", async () => {
  for (const text of [
    "Under the GDPR I ask for a copy of my data.",
    "Unsubscribe. Under the GDPR I ask for a copy of my data.",
  ]) {
    const p = await inSequence();
    await erasePerson(p.contact.id, { suppress: false });
    await ingest(incoming(p.contact.email!, { inReplyTo: p.first.message_id, text }), report());
    const about = (await emails.listHandoffs({ status: "open" })).filter(
      (h) => h.company_id === p.company.id && /request about their data/.test(h.title),
    );
    assert.equal(about.length, 1, text);
    assert.equal(about[0].contact_id, null);
    assert.match(about[0].title, /^Someone at .+, answer by \d+ \w+ \d{4}$/);
    assert.match(about[0].brief, /the law gives one month/);
  }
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
  assert.match(skipped[2].summary, /2 messages in .*UID 5, 6/);
  const read = (await emails.listHandoffs({ status: "open" })).filter((h) =>
    /could not read$/.test(h.title),
  );
  assert.equal(read.length, 3);
  assert.match(read[0].title, /^Read 2 messages in a@outreach\.example/);
  assert.match(read[0].brief, /UID 5, 6/);
});

test("a message set aside is a to-do, once, and whoever it is from is held", async () => {
  const p = await inSequence();
  const other = await inSequence();
  const fetch: typeof fetchNew = async () => ({
    mails: [{ ...incoming(p.contact.email!, { date: new Date("nonsense") }), uid: 8 }],
    cursor: { uidValidity: "1", lastUid: 9 },
    unreadable: [9],
  });
  for (let i = 0; i < 2; i += 1) await pollInboxes({ mailboxes: [A], fetch });
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal((await contactOf(p)).status, "replied");
  assert.equal((await email(other.next)).status, "approved", "the mailbox itself is not held");
  assert.ok(await mailboxReadAt(A.address));
  const asked = await emails.listHandoffs({ status: "open" });
  assert.deepEqual(
    asked.map((h) => h.contact_id),
    [null, p.contact.id],
  );
  // The same messages after a stop before the cursor was saved.
  await q(`update growth.handoffs set status = 'done'`);
  for (let i = 0; i < 2; i += 1) await pollInboxes({ mailboxes: [A], fetch });
  assert.equal((await emails.listHandoffs()).length, 2);
  assert.equal((await events("mailbox.skipped")).length, 2);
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
  const shared = `mailbox:${A.address}:trouble`;
  const key = `${shared}:read`;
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

    // Trouble with sending has its own entry: it neither hides trouble with reading nor ends with it.
    const known = { since: trouble.since, reason: "x", nextTry: trouble.nextTry };
    await kvSet(shared, { ...known, side: "send" });
    broken = true;
    await pollInboxes({ mailboxes: boxes, fetch });
    assert.equal((await events("mailbox.error")).length, 2);
    assert.equal(((await kv(key)) as Record<string, string>).side, "read");
    broken = false;
    await pollInboxes({ mailboxes: boxes, fetch });
    assert.equal(await kv(key), undefined);
    assert.equal(((await kv(shared)) as Record<string, string>).side, "send");
    // One that reading left under the shared key, before it had its own, goes as well.
    await kvSet(shared, { ...known, side: "read" });
    await pollInboxes({ mailboxes: boxes, fetch });
    assert.equal(await kv(shared), undefined);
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
  assert.match(warned[0].summary, /^2 new messages in the spam folder of a@outreach\.example/);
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
  assert.deepEqual(bounceDetails(m), {
    addresses: ["gone@company.example"],
    permanent: true,
    cause: "address",
  });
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
