import { createServer, type Server } from "node:net";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import type { RawMail } from "@/lib/growth/inbound";
import type { Contact, Email } from "@/lib/growth/types";
import { kvSet, q } from "@/lib/server/growth/db";
import type { InboundReport } from "@/lib/server/growth/mail/inbound";
import type { Mailbox } from "@/lib/server/growth/mail/mailboxes";
import { sendDue, type Transport } from "@/lib/server/growth/mail/sender";
import type { OutgoingMail } from "@/lib/server/growth/mail/smtp";
import * as crm from "@/lib/server/growth/store/crm";
import * as emails from "@/lib/server/growth/store/emails";
import { resetDatabase } from "./helpers";
import { storeEmail, type ToStore } from "./stored-email";

/** What the tests of the mail path share: settings, invented people, a fake transport and a local mail server. */

export const SECRET = "test-secret-that-is-long-enough";
export const DAY = 86_400_000;

/** A fresh schema for a test file. */
export async function startMailTests() {
  await resetDatabase();
  delete process.env.OUTREACH_MAILBOXES;
}

/** Empty tables for a test. */
export async function clearMailTables() {
  process.env.GROWTH_SECRET = SECRET;
  await crm.listSuppressions(); // makes the schema on the first run
  await q(`truncate growth.companies, growth.contacts, growth.emails, growth.suppressions, growth.events,
    growth.jobs, growth.kv, growth.settings restart identity cascade`);
  await mailboxRead();
}

/**
 * Notes that these mailboxes were read to the end at a moment, as a tick does before it sends: a live send from a
 * mailbox that has not been read lately is held. Every test starts with A and B just read; `null` takes the mark away.
 */
export async function mailboxRead(
  addresses: string[] = [A.address, B.address],
  at: Date | null = new Date(),
) {
  for (const address of addresses)
    await kvSet(`imap:${address}:read_at`, at?.toISOString() ?? null);
}

export async function endMailTests() {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
}

const base: Settings = mergeSettings(DEFAULT_SETTINGS, {
  // The people here are named ones; whether they may be written to is tested with the recipient rules.
  outreach: { namedContacts: true },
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
export const settings = (sending: Partial<Settings["sending"]> = {}) =>
  mergeSettings(base, { sending });

export const box = (name: string, port = 1): Mailbox => ({
  address: `${name}@outreach.example`,
  name: "Test Sender",
  user: `${name}@outreach.example`,
  pass: "x",
  smtp: { host: "127.0.0.1", port },
  imap: { host: "127.0.0.1", port: 1 },
});
export const A = box("a");
export const B = box("b");

export function fake(fail?: (mail: OutgoingMail) => unknown) {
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
export async function person(o: { domain?: string; country?: string; email_source?: string } = {}) {
  n += 1;
  const domain = o.domain ?? `company${n}.example`;
  const { company } = await crm.upsertCompany({
    name: `Test Company ${n}`,
    domain,
    country: o.country ?? "US",
    // The United Kingdom's rule asks for it.
    legal_form: "Ltd",
    legal_form_source: `https://${domain}/imprint`,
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

/** A first email as short as the rules on the words allow: they are checked again right before a send. */
export const BODY =
  "Hi Test, a short note. Your careers page lists three open roles in the support team. Would it help if part of the routine questions were answered before they reach anyone?";

/** An email that a person has approved, with research on the company, unless `over` says otherwise. */
export async function draft(p: { contact: Contact }, over: Partial<ToStore> = {}) {
  const stored = await storeEmail({
    contact_id: p.contact.id,
    company_id: p.contact.company_id,
    step: 0,
    subject: "Your open roles",
    body_text: BODY,
    to_addr: p.contact.email!,
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });
  if (!stored.step || over.send_after) return stored;
  // A follow-up whose day has come: these tests do not wait for the days between two emails.
  await q(
    `update growth.emails set send_after = case when status = 'approved' then now() end where id = $1`,
    [stored.id],
  );
  return email(stored);
}

export const email = async (e: Email) => (await emails.getEmail(e.id))!;
export const contactOf = async (p: { contact: Contact }) => (await crm.getContact(p.contact.id))!;
export const backdate = (days: number) =>
  q(
    `update growth.emails set sent_at = sent_at - make_interval(days => $1) where sent_at is not null`,
    [days],
  );

/** A mail server on this machine that answers as told, so the real client's error objects are what is judged. */
export async function smtpServer(answers: { mail?: string; rcpt?: string; end?: string } = {}) {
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

export const report = (): InboundReport => ({
  read: 0,
  replies: 0,
  bounces: 0,
  autoReplies: 0,
  unsubscribes: 0,
  unmatched: 0,
  errors: [],
});

export const incoming = (from: string, over: Partial<RawMail> = {}): RawMail => ({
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
export async function inSequence(domain?: string) {
  const p = await person({ domain });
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

export const inbound = () =>
  q<Email>(`select * from growth.emails where direction = 'in' order by id`);
