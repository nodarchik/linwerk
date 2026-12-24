import "server-only";
import type {
  Company,
  Contact,
  Email,
  EmailStatus,
  GuardVerdict,
  Handoff,
  ReplyClass,
} from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { domainCovered } from "./crm";

export interface DraftInput {
  contact_id: number;
  company_id: number;
  campaign_id?: number | null;
  run_id?: number | null;
  kind?: "sequence" | "reply";
  step: number | null;
  variant?: string | null;
  subject: string;
  body_text: string;
  to_addr: string;
  status: EmailStatus;
  guard: GuardVerdict;
  in_reply_to?: string | null;
  send_after?: Date | null;
}

/** Stores a message. One created already approved was approved by no person: an agent in auto mode wrote it. */
export async function createOutbound(d: DraftInput): Promise<Email> {
  const row = await one<Email>(
    `insert into growth.emails
       (contact_id, company_id, campaign_id, run_id, direction, kind, step, variant, subject, body_text,
        original_body, to_addr, status, guard, in_reply_to, send_after, approved_by)
     values ($1, $2, $3, $4, 'out', $5, $6, $7, $8, $9, $9, $10, $11, $12::jsonb, $13, $14, $15) returning *`,
    [
      d.contact_id,
      d.company_id,
      d.campaign_id ?? null,
      d.run_id ?? null,
      d.kind ?? "sequence",
      d.step,
      d.variant ?? null,
      d.subject.trim(),
      d.body_text.trim(),
      d.to_addr,
      d.status,
      JSON.stringify(d.guard),
      d.in_reply_to ?? null,
      d.send_after ?? null,
      d.status === "approved" ? "auto" : null,
    ],
  );
  return row!;
}

export function getEmail(id: number) {
  return one<Email>(`select * from growth.emails where id = $1`, [id]);
}

/** An email with the person and company it belongs to, as the review screens show it. */
export interface EmailRow extends Email {
  contact_name: string | null;
  contact_title: string | null;
  contact_email: string | null;
  company_name: string | null;
  company_domain: string | null;
  company_country: string | null;
  segment: string | null;
}

const ROW = `select e.*, k.full_name as contact_name, k.title as contact_title, k.email as contact_email,
  c.name as company_name, c.domain as company_domain, coalesce(k.country, c.country) as company_country,
  c.segment as segment
  from growth.emails e
  left join growth.contacts k on k.id = e.contact_id
  left join growth.companies c on c.id = e.company_id`;

export function listEmails(
  o: { statuses?: EmailStatus[]; direction?: "out" | "in"; limit?: number; offset?: number } = {},
) {
  return q<EmailRow>(
    `${ROW} where ($1::text[] is null or e.status = any($1)) and ($2::text is null or e.direction = $2)
     order by coalesce(e.sent_at, e.received_at, e.created_at) desc, e.id desc limit $3 offset $4`,
    [o.statuses ?? null, o.direction ?? null, o.limit ?? 50, o.offset ?? 0],
  );
}

export function getEmailRow(id: number) {
  return one<EmailRow>(`${ROW} where e.id = $1`, [id]);
}

/** Every message to and from one person, oldest first. */
export function thread(contactId: number) {
  return q<Email>(
    `select * from growth.emails where contact_id = $1 and status not in ('rejected', 'cancelled', 'blocked')
     order by coalesce(sent_at, received_at, created_at), id`,
    [contactId],
  );
}

export function companyEmails(companyId: number) {
  return q<Email>(
    `select * from growth.emails where company_id = $1 order by coalesce(sent_at, received_at, created_at) desc, id desc`,
    [companyId],
  );
}

export async function countByStatus(): Promise<Record<string, number>> {
  const rows = await q<{ status: string; n: number }>(
    `select status, count(*)::int as n from growth.emails where direction = 'out' group by status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

/** A person's edit before approval. The agent's own text stays in original_body: the coach learns from the difference. */
export async function editEmail(id: number, subject: string, body: string, guard: GuardVerdict) {
  await q(
    `update growth.emails set subject = $2, body_text = $3, guard = $4::jsonb, updated_at = now()
     where id = $1 and status in ('draft', 'blocked', 'pending_approval', 'approved')`,
    [id, subject.trim(), body.trim(), JSON.stringify(guard)],
  );
}

/** Approves a message for sending. Returns false when it was not waiting for approval. */
export async function approveEmail(
  id: number,
  sendAfter: Date | null,
  by: "person" | "auto" = "person",
): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'approved', approved_by = $3, send_after = coalesce($2, send_after, now()),
       updated_at = now()
     where id = $1 and status = 'pending_approval' returning id`,
    [id, sendAfter, by],
  );
  return row !== null;
}

export async function rejectEmail(id: number, reason: string): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'rejected', reject_reason = $2, updated_at = now()
     where id = $1 and status in ('draft', 'blocked', 'pending_approval', 'approved') returning id`,
    [id, reason.trim().slice(0, 1000) || null],
  );
  return row !== null;
}

/** Withdraws everything not yet sent to a person: they replied, bounced or asked to be left alone. */
export async function cancelUnsent(contactId: number, reason: string): Promise<number> {
  const rows = await q(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
     where contact_id = $1 and direction = 'out' and status in ('draft', 'blocked', 'pending_approval', 'approved')
     returning id`,
    [contactId, reason],
  );
  return rows.length;
}

/** The same for every person at a domain or one of its subdomains, as a suppression of the domain covers them. */
export async function cancelUnsentForDomain(domain: string, reason: string): Promise<number> {
  const rows = await q(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
     where direction = 'out' and status in ('draft', 'blocked', 'pending_approval', 'approved')
       and ${domainCovered("$1::text", "lower(split_part(to_addr, '@', 2))")} returning id`,
    [domain, reason],
  );
  return rows.length;
}

export interface Sendable {
  email: Email;
  contact: Contact;
  company: Company;
}

/**
 * Approved messages whose time has come: answers to people who wrote to us, then the rest, oldest first. Were the
 * answers not first, a queue of cold emails held back by the daily cap would fill the list and hide them. Reading
 * them does not claim them: see claimForSending.
 */
export async function dueToSend(limit: number): Promise<Sendable[]> {
  const emails = await q<Email>(
    `select e.* from growth.emails e
     where e.direction = 'out' and e.status = 'approved' and coalesce(e.send_after, now()) <= now()
       and e.contact_id is not null and e.company_id is not null
       -- Demo data shows approved emails; none of them may ever reach a mail server.
       and not exists (select 1 from growth.companies c where c.id = e.company_id and c.is_demo)
     order by (e.kind = 'reply') desc, e.send_after nulls first, e.id limit $1`,
    [limit],
  );
  if (!emails.length) return [];
  const [contacts, companies] = await Promise.all([
    q<Contact>(`select * from growth.contacts where id = any($1)`, [
      emails.map((e) => e.contact_id),
    ]),
    q<Company>(`select * from growth.companies where id = any($1)`, [
      emails.map((e) => e.company_id),
    ]),
  ]);
  const contact = new Map(contacts.map((k) => [k.id, k]));
  const company = new Map(companies.map((c) => [c.id, c]));
  return emails.flatMap((email) => {
    const k = contact.get(email.contact_id!);
    const c = company.get(email.company_id!);
    return k && c ? [{ email, contact: k, company: c }] : [];
  });
}

/**
 * Marks one approved message as being sent, and counts the attempt. False means another tick took it first. The
 * mailbox is noted now, so that a send that is cut off still counts against that mailbox.
 */
export async function claimForSending(
  id: number,
  via: { from?: string; transport?: string } = {},
): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'sending', attempts = attempts + 1, from_addr = $2, transport = $3,
       updated_at = now()
     where id = $1 and status = 'approved' returning id`,
    [id, via.from ?? null, via.transport ?? null],
  );
  return row !== null;
}

export async function postponeSend(id: number, until: Date) {
  await q(`update growth.emails set send_after = $2, updated_at = now() where id = $1`, [
    id,
    until,
  ]);
}

/** Puts a message whose send failed for a passing reason back in the queue. */
export async function unclaim(id: number, until: Date) {
  await q(
    `update growth.emails set status = 'approved', send_after = $2, from_addr = null, transport = null,
       updated_at = now()
     where id = $1 and status = 'sending'`,
    [id, until],
  );
}

/** Messages whose send began over `minutes` ago and never ended, because the function was killed. */
export function interruptedSends(minutes: number) {
  return q<Email>(
    `select e.* from growth.emails e
     where e.direction = 'out' and e.status = 'sending' and e.updated_at < now() - make_interval(mins => $1)
       -- Demo data shows an email in this state; it is not a send that went wrong.
       and not exists (select 1 from growth.companies c where c.id = e.company_id and c.is_demo)
     order by e.id`,
    [minutes],
  );
}

/**
 * Fails a message whose send was cut off. The moment it was tried is kept in sent_at, because it may have arrived:
 * this is what makes it count towards the day's limits (see MAY_HAVE_LEFT). False when it was settled meanwhile.
 */
export async function markInterrupted(id: number, error: string): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'failed', error = $2, sent_at = updated_at, updated_at = now()
     where id = $1 and status = 'sending' returning id`,
    [id, error],
  );
  return row !== null;
}

export async function markSent(
  id: number,
  s: {
    from: string;
    transport: string;
    messageId: string;
    providerId?: string | null;
    body: string;
  },
) {
  await q(
    `update growth.emails set status = 'sent', sent_at = now(), from_addr = $2, transport = $3, message_id = $4,
       provider_id = $5, body_text = $6, error = null, updated_at = now() where id = $1`,
    [id, s.from, s.transport, s.messageId, s.providerId ?? null, s.body],
  );
}

export async function markFailed(id: number, error: string) {
  await q(
    `update growth.emails set status = 'failed', error = $2, updated_at = now() where id = $1`,
    [id, error.slice(0, 2000)],
  );
}

export async function markCancelled(id: number, reason: string) {
  await q(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now() where id = $1`,
    [id, reason.slice(0, 1000)],
  );
}

/** The recipient's server refused the address while we were handing the message over: a bounce like any other. */
export async function markBouncedAtSend(id: number, from: string, error: string) {
  await q(
    `update growth.emails set status = 'bounced', sent_at = now(), from_addr = $2, transport = 'smtp', error = $3,
       updated_at = now() where id = $1 and status = 'sending'`,
    [id, from, error.slice(0, 2000)],
  );
}

/** Holds back the follow-ups already written for someone who is away, approved or not. */
export async function postponeUnsent(contactId: number, until: Date) {
  await q(
    `update growth.emails set send_after = greatest(coalesce(send_after, now()), $2), updated_at = now()
     where contact_id = $1 and direction = 'out' and kind = 'sequence'
       and status in ('draft', 'blocked', 'pending_approval', 'approved')`,
    [contactId, until],
  );
}

/** After a send: where the person is in the sequence and when the next touch is due (null when it was the last). */
export async function advanceSequence(contactId: number, step: number, nextAt: Date | null) {
  await q(
    `update growth.contacts set status = case when $3::timestamptz is null then 'finished' else 'in_sequence' end,
       sequence_step = $2, last_contacted_at = now(), next_step_at = $3, updated_at = now()
     where id = $1 and status in ('new', 'queued', 'in_sequence')`,
    [contactId, step + 1, nextAt],
  );
}

export interface RehearsalReset {
  /** Rehearsed emails that no longer count as sent. */
  emails: number;
  /** Those of them that answered someone who had written to us, and is still waiting. */
  answers: number;
  /** People put back to where they really are in their sequence. */
  contacts: number;
  /** Unsent follow-ups withdrawn, because the email they follow never left. */
  followUps: number;
}

/**
 * Undoes what a dry run recorded, or returns null when there is nothing to undo. Its emails no longer count as sent,
 * and the people it moved along return to their last real email, which for most is the start. Someone who has been
 * stopped since (they answered, opted out, or a colleague answered) stays stopped.
 */
export function resetRehearsal(sequenceDays: number[]): Promise<RehearsalReset | null> {
  return tx(async (client) => {
    const { rows: rehearsed } = await client.query<{ contact_id: number | null; kind: string }>(
      `update growth.emails set status = 'cancelled', reject_reason = 'A rehearsal: this email never left',
         sent_at = null, updated_at = now()
       where direction = 'out' and transport = 'dry_run' and status in ('sent', 'bounced')
       returning contact_id, kind`,
    );
    if (!rehearsed.length) return null;
    const people = rehearsed.filter((e) => e.kind !== "reply" && e.contact_id !== null);
    const { rows: contacts } = await client.query<{ id: number }>(
      `update growth.contacts k set
         status = case when r.step is null then 'new' when r.step + 1 >= cardinality($2::float8[]) then 'finished'
                       else 'in_sequence' end,
         sequence_step = coalesce(r.step + 1, 0),
         last_contacted_at = r.sent_at,
         -- Null when nothing really left, or when the last touch did.
         next_step_at = r.sent_at
           + make_interval(secs => (($2::float8[])[r.step + 2] - ($2::float8[])[r.step + 1]) * 86400),
         updated_at = now()
       from growth.contacts c
       left join lateral (
         select e.step, e.sent_at from growth.emails e
         where e.contact_id = c.id and e.direction = 'out' and e.kind = 'sequence' and e.sent_at is not null
           and e.status in ('sent', 'failed')
         order by e.step desc limit 1) r on true
       where c.id = k.id and k.id = any($1) and k.purged_at is null
         -- Finished before the last touch means stopped, not finished.
         and (k.status = 'in_sequence' or (k.status = 'finished' and k.sequence_step >= cardinality($2::float8[])))
       returning k.id`,
      [people.map((e) => e.contact_id), sequenceDays],
    );
    const { rowCount: followUps } = await client.query(
      `update growth.emails e set status = 'cancelled', updated_at = now(),
         reject_reason = 'It follows an email that was only rehearsed'
       from growth.contacts k
       where k.id = e.contact_id and k.id = any($1) and e.direction = 'out' and e.kind = 'sequence'
         and e.step > k.sequence_step and e.status in ('draft', 'blocked', 'pending_approval', 'approved')`,
      [contacts.map((k) => k.id)],
    );
    return {
      emails: rehearsed.length,
      answers: rehearsed.filter((e) => e.kind === "reply").length,
      contacts: contacts.length,
      followUps: followUps ?? 0,
    };
  });
}

/** SQL: when a message left; for one being sent at this moment, when it was taken. */
const LEFT_AT = `case when status = 'sending' then updated_at else sent_at end`;

/**
 * SQL: every message that left or may have, whatever became of it. A bounced one went through the mailbox and to the
 * domain like any other, so it must not free a place under the limits. Of the failed ones only an interrupted send
 * has a sent_at.
 */
const MAY_HAVE_LEFT = `direction = 'out' and status in ('sending', 'sent', 'bounced', 'failed') and ${LEFT_AT} >= $2`;

/** How many messages went out from one mailbox since a moment, and the time of the last one. */
export async function mailboxUsage(
  address: string,
  since: Date,
): Promise<{ sent: number; last: Date | null }> {
  const row = await one<{ sent: number; last: Date | null }>(
    `select count(*)::int as sent, max(${LEFT_AT}) as last from growth.emails
     where ${MAY_HAVE_LEFT} and from_addr = $1`,
    [address, since],
  );
  return row ?? { sent: 0, last: null };
}

/** How many messages went out to addresses at one domain since a moment. */
export async function sentToDomainSince(domain: string, since: Date): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.emails
     where ${MAY_HAVE_LEFT} and lower(split_part(to_addr, '@', 2)) = $1`,
    [domain, since],
  );
  return row?.n ?? 0;
}

/** The first message sent to a person: its Message-ID threads the follow-ups, its sender stays the sender. */
export function firstSent(contactId: number) {
  return one<Email>(
    `select * from growth.emails where contact_id = $1 and direction = 'out' and status = 'sent'
     order by sent_at, id limit 1`,
    [contactId],
  );
}

export function findByMessageId(messageId: string) {
  return one<Email>(`select * from growth.emails where message_id = $1`, [messageId]);
}

export interface InboundInput {
  contact_id: number | null;
  company_id: number | null;
  kind: "inbound" | "bounce" | "auto";
  subject: string;
  body_text: string;
  from_addr: string;
  to_addr: string;
  message_id: string | null;
  in_reply_to: string | null;
  classification: ReplyClass | null;
  received_at: Date;
}

/** Stores a received message once: a second delivery of the same Message-ID returns null. */
export function saveInbound(m: InboundInput): Promise<Email | null> {
  return one<Email>(
    `insert into growth.emails
       (contact_id, company_id, direction, kind, subject, body_text, from_addr, to_addr, status, message_id,
        in_reply_to, classification, received_at)
     values ($1, $2, 'in', $3, $4, $5, $6, $7, 'received', $8, $9, $10, $11)
     on conflict (message_id) where message_id is not null do nothing returning *`,
    [
      m.contact_id,
      m.company_id,
      m.kind,
      m.subject.slice(0, 500),
      m.body_text.slice(0, 20_000),
      m.from_addr,
      m.to_addr,
      m.message_id,
      m.in_reply_to,
      m.classification,
      m.received_at,
    ],
  );
}

export async function classify(id: number, classification: ReplyClass) {
  await q(`update growth.emails set classification = $2, updated_at = now() where id = $1`, [
    id,
    classification,
  ]);
}

/** Files a received message as the notice it turned out to be, so it is not counted among people's replies. */
export async function refileInbound(id: number, kind: "bounce" | "auto") {
  await q(
    `update growth.emails set kind = $2, updated_at = now() where id = $1 and direction = 'in'`,
    [id, kind],
  );
}

export async function markReplied(id: number) {
  await q(`update growth.emails set replied_at = now(), updated_at = now() where id = $1`, [id]);
}

/** Share of sent messages that bounced over a number of days. */
export async function bounceRate(
  days: number,
): Promise<{ sent: number; bounced: number; rate: number }> {
  const row = await one<{ sent: number; bounced: number }>(
    `select
       (select count(*)::int from growth.emails where direction = 'out' and status in ('sent', 'bounced')
          and sent_at >= now() - make_interval(days => $1)) as sent,
       (select count(*)::int from growth.emails where direction = 'out' and status = 'bounced'
          and sent_at >= now() - make_interval(days => $1)) as bounced`,
    [days],
  );
  const sent = row?.sent ?? 0;
  const bounced = row?.bounced ?? 0;
  return { sent, bounced, rate: sent ? bounced / sent : 0 };
}

export async function markBounced(id: number) {
  await q(
    `update growth.emails set status = 'bounced', updated_at = now() where id = $1 and status = 'sent'`,
    [id],
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Handoffs: the things only a person should do (take a call, answer a warm lead, send a LinkedIn message).

export interface HandoffRow extends Handoff {
  contact_name: string | null;
  contact_email: string | null;
  contact_title: string | null;
  linkedin_url: string | null;
  company_name: string | null;
  company_domain: string | null;
}

export async function createHandoff(h: {
  kind: Handoff["kind"];
  contact_id?: number | null;
  company_id?: number | null;
  email_id?: number | null;
  run_id?: number | null;
  title: string;
  brief: string;
  draft?: string | null;
}): Promise<Handoff> {
  const row = await one<Handoff>(
    `insert into growth.handoffs (kind, contact_id, company_id, email_id, run_id, title, brief, draft)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
    [
      h.kind,
      h.contact_id ?? null,
      h.company_id ?? null,
      h.email_id ?? null,
      h.run_id ?? null,
      h.title.slice(0, 200),
      h.brief,
      h.draft ?? null,
    ],
  );
  return row!;
}

export function listHandoffs(o: { status?: Handoff["status"]; limit?: number } = {}) {
  return q<HandoffRow>(
    `select h.*, k.full_name as contact_name, k.email as contact_email, k.title as contact_title,
       k.linkedin_url as linkedin_url, c.name as company_name, c.domain as company_domain
     from growth.handoffs h
     left join growth.contacts k on k.id = h.contact_id
     left join growth.companies c on c.id = h.company_id
     where ($1::text is null or h.status = $1)
     order by h.created_at desc, h.id desc limit $2`,
    [o.status ?? null, o.limit ?? 100],
  );
}

export async function closeHandoff(id: number, status: "done" | "dismissed") {
  await q(`update growth.handoffs set status = $2, closed_at = now() where id = $1`, [id, status]);
}

/** How many people at a company a LinkedIn note has been written for (notes a person dismissed do not count). */
export async function linkedinTouchesAtCompany(companyId: number): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(distinct contact_id)::int as n from growth.handoffs
     where company_id = $1 and kind = 'linkedin_touch' and status <> 'dismissed'`,
    [companyId],
  );
  return row?.n ?? 0;
}

/** Whether a person already has an open handoff of a kind, so the agent does not raise it twice. */
export async function hasOpenHandoff(contactId: number, kind: Handoff["kind"]): Promise<boolean> {
  const row = await one(
    `select 1 from growth.handoffs where contact_id = $1 and kind = $2 and status = 'open' limit 1`,
    [contactId, kind],
  );
  return row !== null;
}

/** Adds to an open handoff what was found or written after it was raised. Fields left out are kept. */
export async function updateHandoff(id: number, h: { brief?: string; draft?: string }) {
  await q(
    `update growth.handoffs set brief = coalesce($2, brief), draft = coalesce($3, draft) where id = $1`,
    [id, h.brief ?? null, h.draft ?? null],
  );
}

/** Dismisses the open handoffs about one message, when a newer reading of it replaces them. */
export async function dismissHandoffsForEmail(emailId: number) {
  await q(
    `update growth.handoffs set status = 'dismissed', closed_at = now() where email_id = $1 and status = 'open'`,
    [emailId],
  );
}

/**
 * Replies that nobody has read: not classified, never handed to a person, and either without a job that would read
 * them or waiting for one for longer than `minutes`.
 */
export function unreadReplies(minutes: number) {
  return q<Email>(
    `select e.* from growth.emails e
     where e.direction = 'in' and e.kind = 'inbound' and e.classification is null
       and not exists (select 1 from growth.handoffs h where h.email_id = e.id)
       and (e.created_at < now() - make_interval(mins => $1) or not exists (
         select 1 from growth.jobs j where j.agent = 'inbox' and j.kind = 'triage' and j.status in ('queued', 'running')
           and j.payload->>'email_id' = e.id::text))
     order by e.id limit 50`,
    [minutes],
  );
}
