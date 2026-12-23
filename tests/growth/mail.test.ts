import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import type { RawMail } from "@/lib/growth/inbound";
import type { Contact, Email } from "@/lib/growth/types";
import { q } from "@/lib/server/growth/db";
import { sendTeamEmail } from "@/lib/server/mail";
import { fetchNew, toRawMail } from "@/lib/server/growth/mail/imap";
import { ingest, pollInboxes, type InboundReport } from "@/lib/server/growth/mail/inbound";
import { readMailboxes, type Mailbox } from "@/lib/server/growth/mail/mailboxes";
import { dailyCap, nextSendTime, sendDue, type Transport } from "@/lib/server/growth/mail/sender";
import { sendSmtp, type OutgoingMail } from "@/lib/server/growth/mail/smtp";
import {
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
import { resetDatabase } from "./helpers";

const SECRET = "test-secret-that-is-long-enough";
const DAY = 86_400_000;

before(async () => {
  await resetDatabase();
  delete process.env.OUTREACH_MAILBOXES;
});
beforeEach(async () => {
  process.env.GROWTH_SECRET = SECRET;
  await crm.listSuppressions(); // makes the schema on the first run
  await q(`truncate growth.companies, growth.contacts, growth.emails, growth.suppressions, growth.events,
    growth.jobs, growth.kv, growth.settings restart identity cascade`);
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

// ---------------------------------------------------------------------------------------------------------------------
// Fixtures

const base: Settings = mergeSettings(DEFAULT_SETTINGS, {
  sender: { name: "Test Sender", title: "Founder", postalAddress: "1 Test Street, Testville" },
  sending: {
    mode: "live",
    windowStartHour: 0,
    windowEndHour: 24,
    weekdaysOnly: false,
    minGapSeconds: 0,
    warmupStartCap: 30,
    publicBaseUrl: "https://linwerk.example",
  },
});
const settings = (sending: Partial<Settings["sending"]> = {}) => mergeSettings(base, { sending });

const box = (name: string, port = 1): Mailbox => ({
  address: `${name}@outreach.example`,
  name: "Test Sender",
  user: `${name}@outreach.example`,
  pass: "x",
  smtp: { host: "127.0.0.1", port },
  imap: { host: "127.0.0.1", port: 1 },
});
const A = box("a");
const B = box("b");

function fake(fail?: (mail: OutgoingMail) => unknown) {
  const calls: { box: string; mail: OutgoingMail }[] = [];
  const transport: Transport = async (from, mail) => {
    calls.push({ box: from.address, mail });
    const error = fail?.(mail);
    if (error) throw error;
    return {
      messageId: `<sent-${calls.length}-${Math.random()}@outreach.example>`,
      response: "250 ok",
    };
  };
  return { calls, transport };
}

let n = 0;
async function person(o: { domain?: string; country?: string; email_source?: string } = {}) {
  n += 1;
  const domain = o.domain ?? `company${n}.example`;
  const { company } = await crm.upsertCompany({
    name: `Test Company ${n}`,
    domain,
    country: o.country ?? "US",
    fit_score: 90,
    qualify: true,
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    email: `test${n}@${domain}`,
    email_kind: "named",
    email_source: o.email_source ?? `https://www.${domain}/team`,
  });
  return { company, contact };
}

function draft(p: { contact: Contact }, over: Partial<emails.DraftInput> = {}) {
  return emails.createOutbound({
    contact_id: p.contact.id,
    company_id: p.contact.company_id,
    step: 0,
    subject: "Your open roles",
    body_text: "Hi Test, a short note.",
    to_addr: p.contact.email!,
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });
}

const email = async (e: Email) => (await emails.getEmail(e.id))!;
const contactOf = async (p: { contact: Contact }) => (await crm.getContact(p.contact.id))!;
const backdate = (days: number) =>
  q(
    `update growth.emails set sent_at = sent_at - make_interval(days => $1) where sent_at is not null`,
    [days],
  );

// ---------------------------------------------------------------------------------------------------------------------
// Unsubscribe links

test("an unsubscribe token is valid only as issued, for that contact, with the secret", async () => {
  const one = await person();
  const two = await person();
  const token = unsubscribeToken(one.contact.id, one.contact.email!);
  assert.deepEqual(await readToken(token), { contactId: one.contact.id, email: one.contact.email });
  const [, mac] = token.split(".");
  for (const bad of [
    `${two.contact.id}.${mac}`,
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
    assert.equal(await readToken(bad), null, bad);
    assert.equal(await unsubscribeByToken(bad, "test"), false, bad);
  }
  assert.equal(await crm.isSuppressed(one.contact.email!), null);
  assert.equal(
    unsubscribeUrl("https://linwerk.example/", one.contact.id, one.contact.email!),
    `https://linwerk.example/unsubscribe?t=${token}`,
  );

  process.env.GROWTH_SECRET = "another-secret-long-enough";
  assert.equal(await readToken(token), null);
  process.env.GROWTH_SECRET = "short";
  assert.equal(hasSecret(), false);
  assert.equal(await readToken(token), null);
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
    /^Hi Test, a short note\.\n\nTest Sender\nFounder, Linwerk\n1 Test Street/,
  );
  assert.ok(mail.text.includes(mail.unsubscribeUrl!));
  assert.match(
    mail.text,
    /I found this address on directory\.example\. How we handle data: \S+\/privacy/,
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
  const e = await draft(odd);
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
  await draft(p);
  await sendDue(settings(), options);
  await backdate(2);
  const again = await draft(p);
  assert.equal((await sendDue(settings(), options)).cancelled, 1);
  assert.equal((await email(again)).status, "cancelled");
  assert.equal(t.calls.length, 1);
});

test("a live follow-up is not threaded under a rehearsal that never left", async () => {
  const p = await person();
  await draft(p);
  await sendDue(settings({ mode: "dry_run" }), { mailboxes: [] });
  await backdate(5);
  await draft(p, { step: 1, subject: "Following up" });
  const t = fake();
  await sendDue(settings(), { transport: t.transport, mailboxes: [A] });
  assert.equal(t.calls[0].mail.subject, "Following up");
  assert.equal(t.calls[0].mail.inReplyTo, null);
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

/** A mail server on this machine that answers as told, so the real client's error objects are what is judged. */
async function smtpServer(answers: { mail?: string; rcpt?: string; end?: string } = {}) {
  const received: string[] = [];
  const server: Server = createServer((socket) => {
    let data: string[] | null = null;
    let buffer = "";
    socket.on("error", () => {});
    socket.write("220 test.example\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\r\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (data) {
          if (line !== ".") {
            data.push(line);
            continue;
          }
          received.push(data.join("\r\n"));
          data = null;
          socket.write(`${answers.end ?? "250 queued"}\r\n`);
        } else if (/^EHLO/i.test(line)) socket.write("250-test.example\r\n250 AUTH PLAIN\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
        else if (/^MAIL/i.test(line)) socket.write(`${answers.mail ?? "250 ok"}\r\n`);
        else if (/^RCPT/i.test(line)) socket.write(`${answers.rcpt ?? "250 ok"}\r\n`);
        else if (/^DATA/i.test(line)) {
          data = [];
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  return { port, received, close: () => new Promise((done) => server.close(done)) };
}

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
      /^List-Unsubscribe: <https:\/\/linwerk\.example\/api\/growth\/unsubscribe\?t=1\.abc>, <mailto:a@outreach\.example\?subject=unsubscribe>/m,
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
    { end: "554 5.6.0 Message rejected" },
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
    } finally {
      await server.close();
    }
  }
});

test("too many bounces switch sending off", async () => {
  const p = await person();
  for (let i = 0; i < 20; i += 1) await draft(p, { status: i < 2 ? "bounced" : "sent" });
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

const report = (): InboundReport => ({
  read: 0,
  replies: 0,
  bounces: 0,
  autoReplies: 0,
  unsubscribes: 0,
  unmatched: 0,
  errors: [],
});

const incoming = (from: string, over: Partial<RawMail> = {}): RawMail => ({
  messageId: `<in-${(n += 1)}@company.example>`,
  inReplyTo: null,
  references: [],
  from,
  fromName: "Test Person",
  to: A.address,
  subject: "Re: Your open roles",
  text: "Tell me more.\n\nOn Wed, 23 Dec 2026, Test Sender <a@outreach.example> wrote:\n> Hi",
  headers: {},
  date: new Date(),
  ...over,
});

/** A person who has had the first email and has a follow-up waiting. */
async function inSequence() {
  const p = await person();
  await draft(p);
  await sendDue(settings(), { transport: fake().transport, mailboxes: [A] });
  const first = (await emails.firstSent(p.contact.id))!;
  const next = await draft(p, {
    step: 1,
    status: "approved",
    send_after: new Date(Date.now() + DAY),
  });
  return { ...p, first, next };
}

const jobs = () =>
  q<{ agent: string; kind: string; payload: { email_id: number } }>(`select * from growth.jobs`);
const inbound = () => q<Email>(`select * from growth.emails where direction = 'in' order by id`);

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

test("a hard bounce suppresses; a delay does not", async () => {
  const p = await inSequence();
  const dsn = (status: string) =>
    incoming("mailer-daemon@mx.example", {
      subject: "Delivery Status Notification",
      text: `Final-Recipient: rfc822; ${p.contact.email}\nStatus: ${status}\n`,
    });
  const r = report();
  await ingest(dsn("4.4.1"), r);
  assert.equal(await crm.isSuppressed(p.contact.email!), null);
  assert.equal((await contactOf(p)).email_status, "risky");
  assert.equal((await email(p.next)).status, "approved");
  await ingest(dsn("5.1.1"), r);
  assert.equal(r.bounces, 2);
  assert.equal(await crm.isSuppressed(p.contact.email!), "bounced");
  const contact = await contactOf(p);
  assert.deepEqual([contact.status, contact.email_status], ["bounced", "bounced"]);
  assert.equal((await email(p.first)).status, "bounced");
  assert.equal((await email(p.next)).status, "cancelled");
  assert.equal((await jobs()).length, 0);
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

test("mail from strangers is not stored", async () => {
  await inSequence();
  const r = report();
  await ingest(incoming("stranger@unknown.example", { text: "unsubscribe" }), r);
  assert.equal(r.unmatched, 1);
  assert.equal((await inbound()).length, 0);
  assert.equal((await crm.listSuppressions()).length, 0);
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
