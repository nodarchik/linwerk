import "server-only";
import type { PoolClient } from "pg";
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
  /** Only a person approves, so a new message waits for one or is stopped by a rule. */
  status: "pending_approval" | "blocked";
  guard: GuardVerdict;
  /** The research it was written with. Without any, only an answer can be approved and sent. */
  research_brief_id: number | null;
  in_reply_to?: string | null;
  send_after?: Date | null;
  /** The days of the emails as in the settings, by which a follow-up that is written early is held. */
  sequenceDays?: number[];
}

/** The person already has an email of this step, waiting or sent, so a second one is not stored. */
export class DuplicateEmail extends Error {
  constructor(step: number) {
    super(`Email ${step + 1} to this person has already been written`);
    this.name = "DuplicateEmail";
  }
}

/** The person already has a LinkedIn note that waits. Two of them could both be sent. */
export class DuplicateNote extends Error {
  constructor() {
    super("This person already has a note waiting");
    this.name = "DuplicateNote";
  }
}

/** The person's details were erased while something about them was being written, so nothing of it may be stored. */
export class ErasedContact extends Error {
  constructor() {
    super("The details of this person were erased in the meantime, so nothing is written to them");
    this.name = "ErasedContact";
  }
}

/**
 * Stores a message, which then waits for a person or is stopped by a rule. No other status is accepted.
 *
 * Throws DuplicateEmail for a second email of the same step to the same person, unless the earlier one was rejected or
 * withdrawn: two of them could both be approved, and both would go out. Throws ErasedContact when the person is no
 * longer on record: the address in `d` was read before a model wrote for a minute, and no clean-up looks at them again.
 *
 * A follow-up may be written before it is due, because a person asked for it. It is then held as earliestFollowUp says.
 * What is held here is what holdOn holds when it is sent: a first email and an answer are not.
 */
export async function createOutbound(d: DraftInput): Promise<Email> {
  const kind = d.kind ?? "sequence";
  // The type says so too, but a value may come from code that the types do not reach.
  if (d.status !== "pending_approval" && d.status !== "blocked") {
    throw new Error(
      `A new message cannot be stored as "${String(d.status)}": a person approves it`,
    );
  }
  return tx(async (client) => {
    let notBefore = d.send_after ?? null;
    if (d.contact_id) {
      // The person's row is the lock: of two runs that write at the same moment, the second sees the first one's email,
      // and an erasure is either over or waits until this email is there to be erased with the rest.
      const { rows } = await client.query<{ purged_at: Date | null }>(
        `select purged_at from growth.contacts where id = $1 for update`,
        [d.contact_id],
      );
      if (!rows.length || rows[0].purged_at) throw new ErasedContact();
      const due =
        kind === "sequence" && d.step
          ? await earliestFollowUp(d.contact_id, d.step, d.sequenceDays ?? [], client)
          : null;
      if (due && due > (notBefore ?? new Date())) notBefore = due;
    }
    if (kind === "sequence" && d.step !== null) {
      const { rowCount } = await client.query(
        `select 1 from growth.emails where contact_id = $1 and direction = 'out' and kind = 'sequence' and step = $2
           and status not in ('rejected', 'cancelled') limit 1`,
        [d.contact_id, d.step],
      );
      if (rowCount) throw new DuplicateEmail(d.step);
    }
    const { rows } = await client.query<Email>(
      `insert into growth.emails
         (contact_id, company_id, campaign_id, run_id, direction, kind, step, variant, subject, original_subject,
          body_text, original_body, to_addr, status, guard, in_reply_to, send_after, research_brief_id)
       values ($1, $2, $3, $4, 'out', $5, $6, $7, $8, $8, $9, $9, $10, $11, $12::jsonb, $13, $14, $15)
       returning *`,
      [
        d.contact_id,
        d.company_id,
        d.campaign_id ?? null,
        d.run_id ?? null,
        kind,
        d.step,
        d.variant ?? null,
        d.subject.trim(),
        d.body_text.trim(),
        d.to_addr,
        d.status,
        JSON.stringify(d.guard),
        d.in_reply_to ?? null,
        notBefore,
        d.research_brief_id,
      ],
    );
    return rows[0];
  });
}

/**
 * Before when a follow-up may not leave, or null when it may leave now: the days between two emails are not over, or the
 * person is held (they are away, or a server sent the last email back). The planned date alone does not count: it is
 * also moved when the agent found nothing to write, which is no reason to hold what a person asks for.
 */
export async function earliestFollowUp(
  contactId: number,
  step: number,
  sequenceDays: number[],
  db?: PoolClient,
): Promise<Date | null> {
  const gap =
    step > 0 && step < sequenceDays.length ? sequenceDays[step] - sequenceDays[step - 1] : null;
  const sql = `select greatest(k.hold_until, case when l.at is not null and $2::float8 is not null
      then least(k.next_step_at, l.at + make_interval(secs => $2 * 86400)) end) as at
    from growth.contacts k
    left join lateral (
      select max(e.sent_at) as at from growth.emails e
      where e.contact_id = k.id and e.direction = 'out' and e.kind = 'sequence' and e.sent_at is not null
        and e.status in ('sent', 'bounced', 'failed')) l on true
    where k.id = $1`;
  const params = [contactId, gap];
  const rows: { at: Date | null }[] = db
    ? (await db.query(sql, params)).rows
    : await q(sql, params);
  const at = rows[0]?.at ?? null;
  return at && at > new Date() ? at : null;
}

/**
 * SQL: until when the person an email goes to is held, or null when they are not or the email is no follow-up. It is
 * looked at when the email is sent and not only when it is written: a note may be filed after that, or at a moment when
 * the email could not be moved. `email` names the row.
 */
const holdOn = (email: string) => `(select k.hold_until from growth.contacts k
  where k.id = ${email}.contact_id and k.hold_until > now()
    and ${email}.kind = 'sequence' and coalesce(${email}.step, 0) > 0)`;

/** The same for a statement that changes growth.emails. */
export const HOLD = holdOn("emails");

/** SQL: whether the email `e` is held for longer than until a moment. */
const heldPast = (moment: string) => `coalesce(${holdOn("e")} > ${moment}, false)`;

/** The hold on the person, when the email is one that it holds: holdOn for records that have been read. */
export const holdFor = (email: Email, contact: Contact | null): Date | null =>
  email.kind === "sequence" && (email.step ?? 0) > 0 ? (contact?.hold_until ?? null) : null;

/** The time before which an email may not leave: its own, or the end of a hold on the person when that is later. */
export function notBefore(email: Email, contact: Contact | null): Date | null {
  const hold = holdFor(email, contact);
  return hold && (!email.send_after || hold > email.send_after) ? hold : email.send_after;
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

/** What a person had in front of them when they decided: the text, and the research it rests on. */
export type ReadEmail = Pick<Email, "subject" | "body_text" | "research_brief_id">;

export interface ApproveOptions {
  /** The address the person read on the screen. When it has been changed since, nothing is approved. */
  to?: string | null;
  /** The transaction to do it in. */
  db?: PoolClient;
}

/** Whether a statement changed a row, on the connection of a transaction or on any. */
const changed = async (db: PoolClient | undefined, sql: string, params: unknown[]) =>
  db ? (await db.query(sql, params)).rows.length > 0 : (await one(sql, params)) !== null;

/**
 * Approves one message for sending, because a person has read it. `seen` is what they read: when something else is
 * stored by now, or the message is not waiting for approval, nothing changes and the result is false.
 * This and approveWithText are the only two places that approve anything. A later date that was stored after `sendAfter`
 * was worked out is kept by both: they may have told us in between that they are away.
 */
export async function approveEmail(
  id: number,
  seen: ReadEmail,
  sendAfter: Date | null,
  o: ApproveOptions = {},
): Promise<boolean> {
  return changed(
    o.db,
    `update growth.emails set status = 'approved', approved_by = 'person', approved_body = body_text,
       send_after = coalesce(greatest(send_after, $2, ${HOLD}), now()), updated_at = now()
     where id = $1 and status = 'pending_approval' and ($3::boolean or to_addr is not distinct from $4)
       and subject = $5 and body_text = $6 and research_brief_id is not distinct from $7 returning id`,
    [
      id,
      sendAfter,
      o.to === undefined,
      o.to ?? null,
      seen.subject,
      seen.body_text,
      seen.research_brief_id,
    ],
  );
}

/**
 * Saves a person's text and approves it, in one statement: `seen` is what the person read, and when something else is
 * stored by now, or the email has been decided, nothing changes and the result is false. The agent's own text stays in
 * original_subject and original_body. This is also the way out for a blocked draft.
 */
export async function approveWithText(
  id: number,
  seen: ReadEmail,
  next: { subject: string; body: string; guard: GuardVerdict; sendAfter: Date | null },
  o: ApproveOptions = {},
): Promise<boolean> {
  return changed(
    o.db,
    `update growth.emails set subject = $4, body_text = $5, approved_body = $5, guard = $6::jsonb,
       status = 'approved', approved_by = 'person',
       send_after = coalesce(greatest(send_after, $7, ${HOLD}), now()), updated_at = now()
     where id = $1 and direction = 'out' and status in ('pending_approval', 'blocked')
       and subject = $2 and body_text = $3 and ($8::boolean or to_addr is not distinct from $9)
       and research_brief_id is not distinct from $10 returning id`,
    [
      id,
      seen.subject,
      seen.body_text,
      next.subject.trim(),
      next.body.trim(),
      JSON.stringify(next.guard),
      next.sendAfter,
      o.to === undefined,
      o.to ?? null,
      seen.research_brief_id,
    ],
  );
}

/** Takes an approval back at the moment of sending, because a person has to judge the email after all. */
export async function returnForApproval(id: number, guard: GuardVerdict): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'pending_approval', approved_by = null, approved_body = null,
       guard = $2::jsonb, updated_at = now()
     where id = $1 and status = 'approved' returning id`,
    [id, JSON.stringify(guard)],
  );
  return row !== null;
}

/** Blocks an approved email that breaks a rule by now, with the reasons, so that a person can correct it. */
export async function blockApproved(id: number, guard: GuardVerdict): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'blocked', approved_by = null, approved_body = null, guard = $2::jsonb,
       updated_at = now()
     where id = $1 and status = 'approved' returning id`,
    [id, JSON.stringify(guard)],
  );
  return row !== null;
}

/** A person has looked at an email that failed and sets it aside. False when it is not failed, or was set aside. */
export async function settleFailed(id: number): Promise<boolean> {
  const row = await one(
    `update growth.emails set settled_at = now(), updated_at = now()
     where id = $1 and direction = 'out' and status = 'failed' and settled_at is null returning id`,
    [id],
  );
  return row !== null;
}

/**
 * Turns an email down. `from` names the states the caller decides about, so that of two people at once the second is
 * told: whoever rejects a draft must not undo an approval they have not seen. False when it is in none of them.
 */
export async function rejectEmail(
  id: number,
  reason: string,
  from: EmailStatus[] = ["draft", "blocked", "pending_approval"],
): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'rejected', reject_reason = $2, updated_at = now()
     where id = $1 and status = any($3) returning id`,
    [id, reason.trim().slice(0, 1000) || null, from],
  );
  return row !== null;
}

/**
 * Withdraws everything not yet sent to a person: they replied, bounced or asked to be left alone. With `reopen` the
 * Inbox task of an approved answer among them is opened again, because they still wait for one. Never for somebody who
 * wants to hear nothing more.
 */
export async function cancelUnsent(
  contactId: number,
  reason: string,
  o: { reopen?: boolean } = {},
): Promise<number> {
  const rows = await q<{ id: number; kind: string }>(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
     where contact_id = $1 and direction = 'out' and status in ('draft', 'blocked', 'pending_approval', 'approved')
     returning id, kind`,
    [contactId, reason],
  );
  if (o.reopen) await reopenAnswerTasks(rows.filter((e) => e.kind === "reply").map((e) => e.id));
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

/** SQL: an approved message that can be sent. Demo data shows some too; none of them may ever reach a mail server. */
const WAITING = `e.direction = 'out' and e.status = 'approved' and e.contact_id is not null and e.company_id is not null
  and not exists (select 1 from growth.companies c where c.id = e.company_id and c.is_demo)`;

/** SQL: whether an email is a follow-up. They go before first emails: a conversation that was begun goes on in time. */
const FOLLOW_UP = `(coalesce(e.step, 0) > 0)`;

/**
 * Approved messages whose time has come: answers to people who wrote to us, then follow-ups, then the rest, oldest
 * first. Were the answers not first, a queue of first emails held back by the daily cap would fill the list and hide
 * them. send_after decides only whether an email is due: it is moved each time an email misses its turn, so a queue
 * ordered by it would forget who has waited longest. A follow-up to somebody who is held is not due, whatever its own
 * date says. Reading them does not claim them: see claimForSending. `offset` reads further down the list; `answersOnly`
 * leaves out every email of a sequence.
 */
export async function dueToSend(
  limit: number,
  o: { offset?: number; answersOnly?: boolean } = {},
): Promise<Sendable[]> {
  return withRecipients(
    await q<Email>(
      `select e.* from growth.emails e
       where ${WAITING} and coalesce(e.send_after, now()) <= now() and not ${heldPast("now()")}
         and (not $3::boolean or e.kind = 'reply')
       order by (e.kind = 'reply') desc, ${FOLLOW_UP} desc, e.created_at, e.id limit $1 offset $2`,
      [limit, o.offset ?? 0, o.answersOnly ?? false],
    ),
  );
}

/** The approved emails of sequences that are due by a moment, in the order in which they are sent. */
export async function waitingBy(until: Date, limit: number): Promise<Sendable[]> {
  return withRecipients(
    await q<Email>(
      `select e.* from growth.emails e
       where ${WAITING} and e.kind = 'sequence' and coalesce(e.send_after, now()) <= $1
         and not ${heldPast("$1::timestamptz")}
       order by ${FOLLOW_UP} desc, e.created_at, e.id limit $2`,
      [until, limit],
    ),
  );
}

/** How many approved emails of sequences go before this one when their time comes too. One held for longer does not. */
export async function approvedAhead(id: number): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.emails e
     join growth.emails me on me.id = $1 and me.kind = 'sequence' and me.id <> e.id
     where ${WAITING} and e.kind = 'sequence' and not ${heldPast("greatest(now(), me.send_after)")}
       and (not ${FOLLOW_UP}, e.created_at, e.id) < (coalesce(me.step, 0) = 0, me.created_at, me.id)`,
    [id],
  );
  return row?.n ?? 0;
}

async function withRecipients(emails: Email[]): Promise<Sendable[]> {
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
 * SQL: what an email needs to leave: a person approved it, its text is still the one that was approved, and a first
 * email or a follow-up rests on research. Answers approved before approved_body existed have null there.
 */
const MAY_LEAVE = `(approved_by is not distinct from 'person' and (approved_body is null or approved_body = body_text)
  and (kind = 'reply' or research_brief_id is not null))`;

/**
 * Marks one approved message as being sent, and counts the attempt. False means another tick took it first, or that it
 * may not leave (MAY_LEAVE), or that the person is held by now (holdOn). The mailbox is noted now, so that a send that is
 * cut off still counts against that mailbox, and so is the Message-ID, so that an answer to it or a notice of its
 * failure still finds the person.
 */
export async function claimForSending(
  id: number,
  via: { from?: string; transport?: string; messageId?: string } = {},
): Promise<boolean> {
  const row = await one(
    `update growth.emails set status = 'sending', attempts = attempts + 1, from_addr = $2, transport = $3,
       message_id = $4, updated_at = now()
     where id = $1 and status = 'approved' and ${MAY_LEAVE} and ${HOLD} is null returning id`,
    [id, via.from ?? null, via.transport ?? null, via.messageId ?? null],
  );
  return row !== null;
}

/**
 * Puts an email that is due off until a moment. When its own date is ahead by now, somebody has moved it since it was
 * read, and the later of the two holds.
 */
export async function postponeSend(id: number, until: Date) {
  await q(
    `update growth.emails set updated_at = now(),
       send_after = greatest($2, ${HOLD}, case when send_after > now() then send_after end)
     where id = $1`,
    [id, until],
  );
}

/**
 * Puts a message that has not left back in the queue, or back to a person when it may not leave (MAY_LEAVE). With
 * `refund` the attempt does not count, because the message was not at fault. A hold that came while it was being sent
 * moves it now, because postponeUnsent leaves such an email alone. Never for one that may have left: see
 * settleInterrupted.
 */
export async function unclaim(id: number, until: Date, o: { refund?: boolean } = {}) {
  await q(
    `update growth.emails set status = case when ${MAY_LEAVE} then 'approved' else 'pending_approval' end,
       approved_by = case when ${MAY_LEAVE} then approved_by end,
       approved_body = case when ${MAY_LEAVE} then approved_body end, send_after = greatest($2, ${HOLD}),
       from_addr = null, transport = null, message_id = null,
       attempts = greatest(0, attempts - case when $3::boolean then 1 else 0 end), updated_at = now()
     where id = $1 and status = 'sending'`,
    [id, until, o.refund ?? false],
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
export const markInterrupted = (id: number, error: string) => settleInterrupted(id, error, null);

/** Where a person goes in the sequence when one of its emails has left. */
export interface Move {
  contactId: number | null;
  companyId: number | null;
  /** The step that was sent. */
  step: number;
  /** When the next one is due; null when it was the last. */
  nextAt: Date | null;
}

/** markInterrupted, and the person goes on as if the email had arrived: both happen, or neither. */
export function settleInterrupted(id: number, error: string, move: Move | null): Promise<boolean> {
  return tx(async (client) => {
    if (move) await lockContact(client, move);
    const { rowCount } = await client.query(
      `update growth.emails set status = 'failed', error = $2, sent_at = updated_at, updated_at = now()
       where id = $1 and status = 'sending'`,
      [id, error.slice(0, 2000)],
    );
    if (!rowCount) return false;
    if (move) await advance(client, move);
    return true;
  });
}

interface SentRecord {
  from: string;
  transport: string;
  messageId: string;
  providerId?: string | null;
  body: string;
}

/**
 * Records that a message has left and moves the person on, in one transaction: were only the first stored, the same
 * step would be written and sent a second time. When this fails the message stays "sending", which is never sent again
 * (see interruptedSends).
 */
export function settleSent(id: number, s: SentRecord, move: Move | null): Promise<void> {
  return tx(async (client) => {
    if (move) await lockContact(client, move);
    await client.query(
      `update growth.emails set status = 'sent', sent_at = now(), from_addr = $2, transport = $3, message_id = $4,
         provider_id = $5, body_text = $6, error = null, updated_at = now() where id = $1`,
      [id, s.from, s.transport, s.messageId, s.providerId ?? null, s.body],
    );
    if (move) await advance(client, move);
  });
}

export const markSent = (id: number, s: SentRecord) => settleSent(id, s, null);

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

/**
 * Holds back the follow-ups to someone who is away or whose server sent the last one back: those already written,
 * approved or not, and by hold_until those written later and those that cannot be moved now, because they are being sent
 * or have failed. The person comes first, as createOutbound locks them. Nothing is noted of somebody who was erased.
 */
export async function postponeUnsent(contactId: number, until: Date) {
  await q(
    `update growth.contacts set hold_until = greatest(hold_until, $2), updated_at = now()
     where id = $1 and purged_at is null`,
    [contactId, until],
  );
  await q(
    `update growth.emails set send_after = greatest(coalesce(send_after, now()), $2), updated_at = now()
     where contact_id = $1 and direction = 'out' and kind = 'sequence'
       and status in ('draft', 'blocked', 'pending_approval', 'approved')`,
    [contactId, until],
  );
}

/** SQL: after a send, where the person is in the sequence and when the next touch is due. */
const ADVANCE = `update growth.contacts set
     status = case when $3::timestamptz is null then 'finished' else 'in_sequence' end,
     sequence_step = $2, last_contacted_at = now(), next_step_at = $3, updated_at = now()
   where id = $1 and status in ('new', 'queued', 'in_sequence')`;

/** Moves a person past a step (`nextAt` is null when it was the last). Someone who was stopped stays stopped. */
export async function advanceSequence(contactId: number, step: number, nextAt: Date | null) {
  await q(ADVANCE, [contactId, step + 1, nextAt]);
}

/**
 * The person before the email, as an erasure takes its locks. The other way round the two could wait for each other, and
 * an email that has arrived would be left as "sending".
 */
const lockContact = (client: PoolClient, m: Move) =>
  client.query(`select 1 from growth.contacts where id = $1 for update`, [m.contactId]);

async function advance(client: PoolClient, m: Move) {
  if (m.contactId !== null) await client.query(ADVANCE, [m.contactId, m.step + 1, m.nextAt]);
  // Forward only, as advanceCompanyStage in crm.ts does it: a company in a meeting stays there.
  await client.query(
    `update growth.companies set stage = 'contacted', updated_at = now()
     where id = $1 and stage in ('new', 'qualified')`,
    [m.companyId],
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
 * stopped since (they answered, opted out, or a colleague answered) stays stopped. An answer that was only rehearsed
 * opens its Inbox task again, unless its writer has said no since.
 */
export function resetRehearsal(sequenceDays: number[]): Promise<RehearsalReset | null> {
  return tx(async (client) => {
    const { rows: rehearsed } = await client.query<Pick<Email, "id" | "contact_id" | "kind">>(
      `update growth.emails set status = 'cancelled', reject_reason = 'A rehearsal: this email never left',
         sent_at = null, updated_at = now()
       where direction = 'out' and transport = 'dry_run' and status in ('sent', 'bounced')
       returning id, contact_id, kind`,
    );
    if (!rehearsed.length) return null;
    const answers = rehearsed.filter((e) => e.kind === "reply");
    const { rows: waiting } = await client.query<{ id: number }>(
      `select e.id from growth.emails e join growth.contacts k on k.id = e.contact_id
       where e.id = any($1) and k.purged_at is null
         and k.status not in ('unsubscribed', 'do_not_contact', 'not_interested')`,
      [answers.map((e) => e.id)],
    );
    await reopenAnswerTasks(
      waiting.map((e) => e.id),
      client,
    );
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
    // "Contacted" is said of a company once an email has left. What a person has made of it since stays.
    await client.query(
      `update growth.companies c set stage = 'qualified', updated_at = now()
       where c.stage = 'contacted' and c.id in (select company_id from growth.emails where id = any($1))
         and not exists (
           select 1 from growth.emails e where e.company_id = c.id and e.direction = 'out'
             and e.sent_at is not null and coalesce(e.transport, 'smtp') <> 'dry_run')
         -- A LinkedIn note that a person marked as sent has reached them whatever the emails did.
         and not exists (
           select 1 from growth.handoffs h where h.company_id = c.id and h.kind = 'linkedin_touch'
             and h.status = 'done')`,
      [rehearsed.map((e) => e.id)],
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
      answers: answers.length,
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

/** How many emails of sequences went out from these mailboxes since a moment, by the country of the recipient. */
export function sentByCountry(addresses: string[], since: Date) {
  return q<{ from_addr: string; country: string | null; n: number }>(
    `select e.from_addr, coalesce(k.country, c.country) as country, count(*)::int as n
     from (select * from growth.emails where from_addr = any($1) and kind = 'sequence' and ${MAY_HAVE_LEFT}) e
     left join growth.contacts k on k.id = e.contact_id
     left join growth.companies c on c.id = e.company_id
     group by 1, 2`,
    [addresses, since],
  );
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

/**
 * The first message of a sequence that reached a person or may have, a bounced or an interrupted one included. Where
 * firstSent names the thread to go on in, this names the mailbox and the campaign the person belongs to.
 */
export function firstLeft(contactId: number) {
  return one<Email>(
    `select * from growth.emails where contact_id = $1 and direction = 'out' and kind = 'sequence'
       and status in ('sent', 'bounced', 'failed') and sent_at is not null
     order by sent_at, id limit 1`,
    [contactId],
  );
}

/** The mailbox that the first message of each of these people's sequences left from, as firstLeft names it. */
export async function firstMailboxes(contactIds: number[]): Promise<Map<number, string>> {
  const rows = await q<{ contact_id: number; from_addr: string }>(
    `select distinct on (contact_id) contact_id, from_addr from growth.emails
     where contact_id = any($1) and direction = 'out' and kind = 'sequence'
       and status in ('sent', 'bounced', 'failed') and sent_at is not null
     order by contact_id, sent_at, id`,
    [contactIds],
  );
  return new Map(rows.map((r) => [r.contact_id, r.from_addr]));
}

/** Whether another email of the same step has left, or may have. */
export async function stepHasLeft(email: Pick<Email, "id" | "contact_id" | "step">) {
  const row = await one(
    `select 1 from growth.emails where contact_id = $1 and step = $2 and id <> $3 and direction = 'out'
       and kind = 'sequence' and (status = 'sending' or (status in ('sent', 'bounced', 'failed') and sent_at is not null))
     limit 1`,
    [email.contact_id, email.step, email.id],
  );
  return row !== null;
}

/** When the first email really left a mailbox: a rehearsal and the demo data do not count. Null before that. */
export async function mailboxStart(address: string): Promise<Date | null> {
  const row = await one<{ at: Date | null }>(
    `select min(sent_at) as at from growth.emails
     where direction = 'out' and from_addr = $1 and transport = 'smtp' and status in ('sent', 'bounced', 'failed')`,
    [address],
  );
  return row?.at ?? null;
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

/**
 * Stores a received message once: a second delivery of the same Message-ID returns null. A person who was erased in the
 * meantime is not named with it: it is kept like a message from somebody at the company who is not on record.
 */
export function saveInbound(m: InboundInput): Promise<Email | null> {
  return tx(async (client) => {
    // The person's row is the lock, as for createOutbound: an erasure is either over or finds the message.
    const { rows: known } = await client.query<{ purged_at: Date | null }>(
      `select purged_at from growth.contacts where id = $1 for update`,
      [m.contact_id],
    );
    const { rows } = await client.query<Email>(
      `insert into growth.emails
       (contact_id, company_id, direction, kind, subject, body_text, from_addr, to_addr, status, message_id,
        in_reply_to, classification, received_at)
     values ($1, $2, 'in', $3, $4, $5, $6, $7, 'received', $8, $9, $10, $11)
     on conflict (message_id) where message_id is not null do nothing returning *`,
      [
        known.length && !known[0].purged_at ? m.contact_id : null,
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
    return rows[0] ?? null;
  });
}

/**
 * What the person has written since the message an answer is for: "no" when they declined or opted out, "unread" when
 * nobody has classified a later message yet, null when there is nothing newer or it is no refusal. Later means that it
 * was filed later or carries a later date, since two mailboxes are read one after the other. An answer to the refusal
 * itself is not caught, because that message is not later than itself.
 */
export async function laterAnswer(
  email: Pick<Email, "contact_id" | "in_reply_to" | "created_at">,
): Promise<"no" | "unread" | null> {
  const row = await one<{ no: boolean | null; unread: boolean | null }>(
    `select bool_or(m.classification in ('unsubscribe', 'not_interested')) as no,
       bool_or(m.classification is null) as unread
     from growth.emails m
     left join growth.emails a on a.message_id = $2 and a.direction = 'in'
     where m.contact_id = $1 and m.direction = 'in' and m.kind = 'inbound'
       and case when a.id is null then m.created_at > $3
                else m.id <> a.id and (m.id > a.id or m.received_at > a.received_at) end`,
    [email.contact_id, email.in_reply_to, email.created_at],
  );
  return row?.no ? "no" : row?.unread ? "unread" : null;
}

/**
 * Whether an answer must wait or be dropped because of a newer message: the person has refused since they wrote the one
 * it answers, or has written something that nobody has read yet.
 */
export const newerRefusal = async (email: Email): Promise<boolean> =>
  (await laterAnswer(email)) !== null;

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

/** The emails that left and bounced, or did not, since a moment, oldest first. Rehearsals and demo data do not count. */
export function deliveriesSince(since: Date) {
  return q<{ sent_at: Date; bounced: boolean }>(
    `select sent_at, status = 'bounced' as bounced from growth.emails
     where direction = 'out' and status in ('sent', 'bounced') and sent_at >= $1
       and coalesce(transport, 'smtp') not in ('dry_run', 'demo')
     order by sent_at`,
    [since],
  );
}

/** A delivery failure notice came back. An email whose send was cut off has left after all, if it bounced. */
export async function markBounced(id: number) {
  await q(
    `update growth.emails set status = 'bounced', updated_at = now()
     where id = $1 and (status = 'sent' or (status = 'failed' and sent_at is not null))`,
    [id],
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Handoffs: the things only a person should do (take a call, answer a warm lead, send a LinkedIn message).

/** Set between a handoff's brief and what the person wrote when closing it. The brief is erased under retention. */
export const NOTE_MARK = "\n\nClosing note: ";

export interface HandoffRow extends Handoff {
  contact_name: string | null;
  contact_email: string | null;
  contact_title: string | null;
  linkedin_url: string | null;
  company_name: string | null;
  company_domain: string | null;
}

type NewHandoff = {
  contact_id?: number | null;
  company_id?: number | null;
  email_id?: number | null;
  run_id?: number | null;
  title: string;
  brief: string;
  draft?: string | null;
} & (
  | { kind: Exclude<Handoff["kind"], "linkedin_touch">; research_brief_id?: number | null }
  /** A note is a message to a potential client, so whoever stores one has to say which research it rests on. */
  | { kind: "linkedin_touch"; research_brief_id: number | null }
);

/**
 * Raises a task for a person. When the details of whom it is about were erased while it was being written, only the
 * fact that there is something to look at is kept. Throws DuplicateNote for a LinkedIn note to somebody who has one
 * waiting.
 */
export function createHandoff(h: NewHandoff): Promise<Handoff> {
  return tx(async (client) => {
    const isNote = h.kind === "linkedin_touch";
    // The lock lets an erasure that comes next wait until this task is there to be erased with the rest. For a note it
    // is the full one, so that of two notes to one person the second sees the first (reopenHandoff takes it as well).
    const { rows: known } = await client.query<{ purged_at: Date | null }>(
      `select purged_at from growth.contacts where id = $1 for ${isNote ? "update" : "key share"}`,
      [h.contact_id ?? null],
    );
    const erased = known.some((k) => k.purged_at !== null);
    if (isNote && !erased) {
      const { rowCount } = await client.query(
        `select 1 from growth.handoffs where contact_id = $1 and kind = 'linkedin_touch' and status = 'open' limit 1`,
        [h.contact_id ?? null],
      );
      if (rowCount) throw new DuplicateNote();
    }
    const { rows } = await client.query<Handoff>(
      `insert into growth.handoffs (kind, contact_id, company_id, email_id, run_id, title, brief, draft,
         research_brief_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
      [
        h.kind,
        erased ? null : (h.contact_id ?? null),
        h.company_id ?? null,
        h.email_id ?? null,
        h.run_id ?? null,
        erased ? "About someone whose details were erased" : h.title.slice(0, 200),
        erased
          ? "Their details were erased while this task was being written, so it says nothing more."
          : h.brief,
        erased ? null : (h.draft ?? null),
        erased ? null : (h.research_brief_id ?? null),
      ],
    );
    return rows[0];
  });
}

/**
 * Opens the tasks again that approving these answers had closed, and returns how many: the person wrote to us and got no
 * answer, so somebody has to see them. The approval may be a while ago: the sender withdraws or blocks an answer too, or
 * it bounces. Whether the person still wants one is for the caller to know: after an opt-out this must not be called.
 */
export async function reopenAnswerTasks(answerIds: number[], db?: PoolClient): Promise<number> {
  if (!answerIds.length) return 0;
  // One statement, so that a task is never open without the event that says why.
  const sql = `with opened as (
      update growth.handoffs h set status = 'open', closed_at = null
      where h.status = 'done' and exists (
        select 1 from growth.events v where v.ref_type = 'handoff' and v.ref_id = h.id and v.type = 'handoff.closed'
          and v.data->>'answer_id' = any($1::text[])) returning h.id, h.title)
    insert into growth.events (type, agent, summary, ref_type, ref_id)
    select 'handoff.reopened', 'system', left('Open again, because the answer did not reach them: ' || title, 500), 'handoff', id
    from opened returning id`;
  const params = [answerIds.map(String)];
  return (db ? (await db.query(sql, params)).rows : await q(sql, params)).length;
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

/**
 * With this many messages waiting for a decision the timetable prepares no further one. What a person asks for is not
 * held back by it.
 */
export const MAX_UNDECIDED = 10;

/** How many messages wait for a person to decide: first emails and follow-ups, without answers, and LinkedIn notes. */
export async function waitingForDecision(): Promise<{ emails: number; notes: number }> {
  const row = await one<{ emails: number; notes: number }>(
    `select (select count(*)::int from growth.emails
               where direction = 'out' and status = 'pending_approval' and kind <> 'reply') as emails,
            (select count(*)::int from growth.handoffs where kind = 'linkedin_touch' and status = 'open') as notes`,
  );
  return row!;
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
