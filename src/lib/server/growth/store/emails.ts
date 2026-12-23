import "server-only";
import type { Company, Contact, Email, EmailStatus, GuardVerdict, Handoff, ReplyClass } from "@/lib/growth/types";
import { one, q } from "../db";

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

export async function createOutbound(d: DraftInput): Promise<Email> {
  const row = await one<Email>(
    `insert into growth.emails
       (contact_id, company_id, campaign_id, run_id, direction, kind, step, variant, subject, body_text,
        original_body, to_addr, status, guard, in_reply_to, send_after)
     values ($1, $2, $3, $4, 'out', $5, $6, $7, $8, $9, $9, $10, $11, $12::jsonb, $13, $14) returning *`,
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
export async function approveEmail(id: number, sendAfter: Date | null): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'approved', send_after = coalesce($2, send_after, now()), updated_at = now()
     where id = $1 and status = 'pending_approval' returning id`,
    [id, sendAfter],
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

/** The same for every person at a domain. */
export async function cancelUnsentForDomain(domain: string, reason: string): Promise<number> {
  const rows = await q(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
     where direction = 'out' and status in ('draft', 'blocked', 'pending_approval', 'approved')
       and lower(split_part(to_addr, '@', 2)) = $1 returning id`,
    [domain, reason],
  );
  return rows.length;
}

export interface Sendable {
  email: Email;
  contact: Contact;
  company: Company;
}

/** Approved messages whose time has come, oldest first. Reading them does not claim them: see claimForSending. */
export async function dueToSend(limit: number): Promise<Sendable[]> {
  const emails = await q<Email>(
    `select e.* from growth.emails e
     where e.direction = 'out' and e.status = 'approved' and coalesce(e.send_after, now()) <= now()
       and e.contact_id is not null and e.company_id is not null
       -- Demo data shows approved emails; none of them may ever reach a mail server.
       and not exists (select 1 from growth.companies c where c.id = e.company_id and c.is_demo)
     order by e.send_after nulls first, e.id limit $1`,
    [limit],
  );
  if (!emails.length) return [];
  const [contacts, companies] = await Promise.all([
    q<Contact>(`select * from growth.contacts where id = any($1)`, [emails.map((e) => e.contact_id)]),
    q<Company>(`select * from growth.companies where id = any($1)`, [emails.map((e) => e.company_id)]),
  ]);
  const contact = new Map(contacts.map((k) => [k.id, k]));
  const company = new Map(companies.map((c) => [c.id, c]));
  return emails.flatMap((email) => {
    const k = contact.get(email.contact_id!);
    const c = company.get(email.company_id!);
    return k && c ? [{ email, contact: k, company: c }] : [];
  });
}

/** Marks one approved message as being sent. False means another tick took it first. */
export async function claimForSending(id: number): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'sending', updated_at = now() where id = $1 and status = 'approved' returning id`,
    [id],
  );
  return row !== null;
}

export async function postponeSend(id: number, until: Date) {
  await q(`update growth.emails set send_after = $2, updated_at = now() where id = $1`, [id, until]);
}

export async function unclaim(id: number, until: Date) {
  await q(
    `update growth.emails set status = 'approved', send_after = $2, updated_at = now() where id = $1 and status = 'sending'`,
    [id, until],
  );
}

export async function markSent(
  id: number,
  s: { from: string; transport: string; messageId: string; providerId?: string | null; body: string },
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

/** Messages sent from one mailbox since a moment, and the time of the last one. */
export async function mailboxUsage(address: string, since: Date): Promise<{ sent: number; last: Date | null }> {
  const row = await one<{ sent: number; last: Date | null }>(
    `select count(*)::int as sent, max(sent_at) as last from growth.emails
     where direction = 'out' and status = 'sent' and from_addr = $1 and sent_at >= $2`,
    [address, since],
  );
  return row ?? { sent: 0, last: null };
}

export async function sentToDomainSince(domain: string, since: Date): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.emails
     where direction = 'out' and status = 'sent' and sent_at >= $2 and lower(split_part(to_addr, '@', 2)) = $1`,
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
  await q(`update growth.emails set classification = $2, updated_at = now() where id = $1`, [id, classification]);
}

/** Files a received message as the notice it turned out to be, so it is not counted among people's replies. */
export async function refileInbound(id: number, kind: "bounce" | "auto") {
  await q(`update growth.emails set kind = $2, updated_at = now() where id = $1 and direction = 'in'`, [id, kind]);
}

export async function markReplied(id: number) {
  await q(`update growth.emails set replied_at = now(), updated_at = now() where id = $1`, [id]);
}

/** Share of sent messages that bounced over a number of days. */
export async function bounceRate(days: number): Promise<{ sent: number; bounced: number; rate: number }> {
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
  await q(`update growth.emails set status = 'bounced', updated_at = now() where id = $1 and status = 'sent'`, [id]);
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
  await q(`update growth.handoffs set brief = coalesce($2, brief), draft = coalesce($3, draft) where id = $1`, [
    id,
    h.brief ?? null,
    h.draft ?? null,
  ]);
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
