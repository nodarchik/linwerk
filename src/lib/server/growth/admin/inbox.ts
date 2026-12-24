import "server-only";
import type { PoolClient } from "pg";
import { shortDate } from "@/lib/admin/format";
import type { View } from "@/lib/admin/view";
import type {
  CompanyStage,
  Contact,
  ContactStatus,
  Email,
  EmailStatus,
  Handoff,
  ReplyClass,
} from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { withoutDisclosure } from "../mail/compose";
import { stopContact } from "../mail/unsubscribe";
import {
  domainCovered,
  getContact,
  isSuppressed,
  normalizeEmail,
  setComeBackDate,
  setContactStatus,
  suppress,
} from "../store/crm";
import { cancelUnsent, classify, getEmail, type HandoffRow } from "../store/emails";
import { logEvent } from "../store/runs";
import { getSettings } from "../store/settings";
import { Refusal } from "./perform";

/*
 * The inbox of the panel: what a person has to pick up, every reply, the people to come back to, and what was closed.
 * The actions live here as plain functions so that they can be tested; actions.ts only checks the form.
 */

export const OUTCOMES = {
  meeting: "Meeting booked",
  answered: "Answered",
  not_a_fit: "Not a fit",
  other: "Other",
} as const;
export type Outcome = keyof typeof OUTCOMES;
export const OUTCOME_KEYS = ["meeting", "answered", "not_a_fit", "other"] as const;

export const HANDOFF_KINDS = [
  "meeting",
  "reply_needed",
  "review",
  "other",
  "linkedin_touch",
] as const;

/** Set between a handoff's brief and what the person wrote when closing it. The brief is erased under retention. */
const NOTE_MARK = "\n\nClosing note: ";

/** Asked to be left alone, as opposed to an address that only bounced. */
const STOPPED: ContactStatus[] = ["unsubscribed", "do_not_contact"];

// ---------------------------------------------------------------------------------------------------------------------
// Messages

export interface Message {
  id: number;
  out: boolean;
  at: Date;
  subject: string;
  text: string;
  from: string | null;
  status: EmailStatus;
  classification: ReplyClass | null;
  /** Recorded as sent in a dry run: it never left. */
  rehearsed: boolean;
}

/** A sent email without the AI line above it and the opt-out footer below: what was actually said. */
const said = (body: string) =>
  withoutDisclosure(body).split(/\n+Not relevant\? Reply "unsubscribe"/)[0];

const toMessage = (e: Email): Message => ({
  id: e.id,
  out: e.direction === "out",
  at: e.sent_at ?? e.received_at ?? e.created_at,
  subject: e.subject,
  text: e.direction === "out" ? said(e.body_text) : e.body_text,
  from: e.from_addr,
  status: e.status,
  classification: e.classification,
  rehearsed: e.direction === "out" && e.status === "sent" && e.transport === "dry_run",
});

/** Withdrawn and refused drafts are not part of what was said. */
const inThread = (e: Email) => !["rejected", "cancelled", "blocked"].includes(e.status);

/** Every email of these people, oldest first. */
function emailsOf(contactIds: number[]) {
  return q<Email>(
    `select * from growth.emails where contact_id = any($1)
     order by coalesce(sent_at, received_at, created_at), id`,
    [contactIds],
  );
}

/** The message written in answer to a reply: drafted, waiting or sent. */
function answerTo(reply: Email | undefined, emails: Email[]): Email | undefined {
  if (!reply?.message_id) return undefined;
  return emails
    .filter(
      (e) => e.direction === "out" && e.kind === "reply" && e.in_reply_to === reply.message_id,
    )
    .sort((a, b) => b.id - a.id)[0];
}

/**
 * SQL: whether the suppression list covers the person `k` at the company `c` for having asked, by their address or
 * their company's domain.
 */
const SUPPRESSED = `exists (
  select 1 from growth.suppressions s where s.reason <> 'bounced' and (
    (s.kind = 'email' and s.value = k.email)
    or (s.kind = 'domain' and (${domainCovered("s.value", "c.domain")}
      or ${domainCovered("s.value", "split_part(k.email, '@', 2)")}))))`;

/** Which of these people asked not to be written to. */
async function askedToStop(contactIds: number[]): Promise<Set<number>> {
  if (!contactIds.length) return new Set();
  const rows = await q<{ id: number }>(
    `select k.id from growth.contacts k join growth.companies c on c.id = k.company_id
     where k.id = any($1) and (k.status = any($2) or ${SUPPRESSED})`,
    [contactIds, STOPPED],
  );
  return new Set(rows.map((r) => r.id));
}

/** The one-line summary the inbox agent wrote when it read each reply. */
async function summaries(emailIds: number[]): Promise<Map<number, string>> {
  if (!emailIds.length) return new Map();
  const rows = await q<{ ref_id: number; summary: string; classification: string | null }>(
    `select distinct on (ref_id) ref_id, summary, data->>'classification' as classification
     from growth.events where type = 'reply.classified' and ref_type = 'email' and ref_id = any($1)
     order by ref_id, id desc`,
    [emailIds],
  );
  const out = new Map<number, string>();
  for (const r of rows) {
    // The event reads "Who at Company: class. What they said." and only the last part is wanted here.
    const mark = `: ${String(r.classification).replace(/_/g, " ")}. `;
    const at = r.summary.indexOf(mark);
    const gist = at < 0 ? "" : r.summary.slice(at + mark.length).trim();
    if (gist) out.set(r.ref_id, gist);
  }
  return out;
}

/** The first words of a message, for when nobody has summed it up. */
export function snippet(text: string, max = 160): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max).trimEnd()}...` : line;
}

const pattern = (search: string) => (search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : null);

async function countRows(sql: string, params: unknown[]): Promise<number> {
  return (await one<{ n: number }>(sql, params))?.n ?? 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// The counts above the views

export interface InboxCounts {
  open: number;
  /** People whose date has arrived, who may be written to and are not in To do yet. */
  due: number;
  /** Replies that nobody has read and that were never put in front of a person. */
  unread: number;
}

export async function inboxCounts(now = new Date()): Promise<InboxCounts> {
  const row = await one<InboxCounts>(
    `select
       (select count(*)::int from growth.handoffs where status = 'open') as open,
       (select count(*)::int from growth.contacts k join growth.companies c on c.id = k.company_id
          where k.status = 'replied' and k.next_step_at <= $1 and k.purged_at is null and not ${SUPPRESSED}
            and not exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open')) as due,
       (select count(*)::int from growth.emails e
          where e.direction = 'in' and e.kind = 'inbound' and e.classification is null
            and not exists (select 1 from growth.handoffs h where h.email_id = e.id)) as unread`,
    [now],
  );
  return row!;
}

// ---------------------------------------------------------------------------------------------------------------------
// To do

export interface Todo {
  handoff: HandoffRow;
  /** They asked not to be written to. */
  stopped: boolean;
  contactStatus: ContactStatus | null;
  /** Someone else at the company has written back. */
  colleagueAnswered: boolean;
  /** The message the to-do is about. */
  reply: Message | null;
  /** A message they sent after that one. */
  newer: Message | null;
  /** The answer drafted or sent, as it stands in Outreach. */
  answer: Message | null;
  thread: Message[];
}

const HANDOFF_ROW = `select h.*, k.full_name as contact_name, k.email as contact_email, k.title as contact_title,
  k.linkedin_url as linkedin_url, c.name as company_name, c.domain as company_domain`;
const HANDOFF_FROM = `from growth.handoffs h
  left join growth.contacts k on k.id = h.contact_id
  left join growth.companies c on c.id = h.company_id`;
const HANDOFF_SEARCH = `($1::text is null or h.kind = $1)
  and ($2::text is null or h.title ilike $2 or k.full_name ilike $2 or k.email ilike $2 or c.name ilike $2)`;

/** Open handoffs: meetings and replies to write first, LinkedIn notes last, the longest waiting at the top. */
export async function listTodos(
  view: View<"view" | "kind">,
): Promise<{ items: Todo[]; total: number }> {
  const params = [view.filters.kind ?? null, pattern(view.q)];
  const where = `where h.status = 'open' and ${HANDOFF_SEARCH}`;
  const [rows, total] = await Promise.all([
    q<HandoffRow & { contact_status: ContactStatus | null }>(
      `${HANDOFF_ROW}, k.status as contact_status ${HANDOFF_FROM} ${where}
       order by case when h.kind in ('meeting', 'reply_needed') then 0 when h.kind = 'linkedin_touch' then 2 else 1 end,
         h.created_at, h.id
       limit $3 offset $4`,
      [...params, view.perPage, view.offset],
    ),
    countRows(`select count(*)::int as n ${HANDOFF_FROM} ${where}`, params),
  ]);
  const contactIds = [...new Set(rows.flatMap((h) => (h.contact_id ? [h.contact_id] : [])))];
  const companyIds = [...new Set(rows.flatMap((h) => (h.company_id ? [h.company_id] : [])))];
  const [emails, stopped, answered] = await Promise.all([
    emailsOf(contactIds),
    askedToStop(contactIds),
    companyIds.length
      ? q<{ company_id: number; contact_id: number | null }>(
          `select distinct company_id, contact_id from growth.emails
           where direction = 'in' and kind = 'inbound' and company_id = any($1)`,
          [companyIds],
        )
      : [],
  ]);

  const items = rows.map(({ contact_status, ...handoff }): Todo => {
    const theirs = emails.filter((e) => e.contact_id === handoff.contact_id);
    const reply = theirs.find((e) => e.id === handoff.email_id && e.direction === "in");
    const newer = reply
      ? theirs.filter((e) => e.direction === "in" && e.kind === "inbound" && e.id > reply.id).pop()
      : undefined;
    // A to-do raised over a draft the rules stopped has no reply to hang it on.
    const answer =
      answerTo(reply, theirs) ??
      (!reply && handoff.kind === "review"
        ? theirs.filter((e) => e.direction === "out" && e.status === "blocked").pop()
        : undefined);
    return {
      handoff,
      contactStatus: contact_status,
      stopped: handoff.contact_id !== null && stopped.has(handoff.contact_id),
      colleagueAnswered: answered.some(
        (a) => a.company_id === handoff.company_id && a.contact_id !== handoff.contact_id,
      ),
      reply: reply ? toMessage(reply) : null,
      newer: newer ? toMessage(newer) : null,
      answer: answer ? toMessage(answer) : null,
      thread: theirs.filter(inThread).map(toMessage),
    };
  });
  return { items, total };
}

// ---------------------------------------------------------------------------------------------------------------------
// Replies

export interface ReplyRow {
  id: number;
  kind: Email["kind"];
  classification: ReplyClass | null;
  at: Date;
  name: string;
  companyId: number | null;
  companyName: string | null;
  summary: string;
  /** A to-do about this message is open. */
  open: boolean;
}

const REPLY_SORTS: Record<string, string> = {
  from: "lower(coalesce(k.full_name, e.from_addr, ''))",
  received: "coalesce(e.received_at, e.created_at)",
};

const REPLY_FROM = `from growth.emails e
  left join growth.contacts k on k.id = e.contact_id
  left join growth.companies c on c.id = e.company_id`;

export async function listReplies(
  view: View<"view" | "class">,
): Promise<{ rows: ReplyRow[]; total: number }> {
  const params = [view.filters.class ?? null, pattern(view.q)];
  const where = `where e.direction = 'in'
    and ($1::text is null or coalesce(e.classification, 'unread') = $1)
    and ($2::text is null or e.subject ilike $2 or e.body_text ilike $2 or e.from_addr ilike $2
      or k.full_name ilike $2 or c.name ilike $2)`;
  const column = REPLY_SORTS[view.sort] ?? REPLY_SORTS.received;
  const [rows, total] = await Promise.all([
    q<Email & { contact_name: string | null; company_name: string | null; open: boolean }>(
      `select e.*, k.full_name as contact_name, c.name as company_name,
         exists (select 1 from growth.handoffs h where h.email_id = e.id and h.status = 'open') as open
       ${REPLY_FROM} ${where}
       order by ${column} ${view.desc ? "desc" : "asc"}, e.id desc limit $3 offset $4`,
      [...params, view.perPage, view.offset],
    ),
    countRows(`select count(*)::int as n ${REPLY_FROM} ${where}`, params),
  ]);
  const gists = await summaries(rows.map((r) => r.id));
  return {
    total,
    rows: rows.map((e) => ({
      id: e.id,
      kind: e.kind,
      classification: e.classification,
      at: e.received_at ?? e.created_at,
      name: e.contact_name ?? e.from_addr ?? "Unknown sender",
      companyId: e.company_id,
      companyName: e.company_name,
      summary: gists.get(e.id) ?? snippet(e.body_text || e.subject),
      open: e.open,
    })),
  };
}

export interface ReplyDetail {
  message: Message;
  kind: Email["kind"];
  summary: string | null;
  contact: Contact | null;
  company: { id: number; name: string; stage: CompanyStage } | null;
  stopped: boolean;
  thread: Message[];
  todos: { id: number; kind: Handoff["kind"]; title: string }[];
}

export async function getReply(id: number): Promise<ReplyDetail | null> {
  const email = await getEmail(id);
  if (!email || email.direction !== "in") return null;
  const [contact, company] = await Promise.all([
    email.contact_id ? getContact(email.contact_id) : null,
    email.company_id
      ? one<{ id: number; name: string; stage: CompanyStage }>(
          `select id, name, stage from growth.companies where id = $1`,
          [email.company_id],
        )
      : null,
  ]);
  const [emails, gists, stopped, todos] = await Promise.all([
    contact ? emailsOf([contact.id]) : [email],
    summaries([email.id]),
    askedToStop(contact ? [contact.id] : []),
    q<ReplyDetail["todos"][number]>(
      `select id, kind, title from growth.handoffs
       where status = 'open' and (email_id = $1 or contact_id = $2) order by created_at, id`,
      [email.id, contact?.id ?? null],
    ),
  ]);
  return {
    message: toMessage(email),
    kind: email.kind,
    summary: gists.get(email.id) ?? null,
    contact,
    company,
    stopped: contact !== null && stopped.has(contact.id),
    thread: emails.filter(inThread).map(toMessage),
    todos,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Come back later

export interface ComeBack {
  contactId: number;
  name: string;
  title: string | null;
  companyId: number;
  companyName: string;
  /** The day they named, or the agent's estimate. */
  date: Date;
  due: boolean;
  /** Their reply, if one is on record. */
  emailId: number | null;
  said: string | null;
  saidAt: Date | null;
  stopped: boolean;
  open: boolean;
}

export async function listComeBacks(
  view: View<"view">,
  now = new Date(),
): Promise<{ rows: ComeBack[]; total: number }> {
  const from = `from growth.contacts k join growth.companies c on c.id = k.company_id`;
  const where = `where k.status = 'replied' and k.next_step_at is not null and k.purged_at is null
    and ($1::text is null or k.full_name ilike $1 or k.email ilike $1 or c.name ilike $1)`;
  const search = pattern(view.q);
  const [rows, total] = await Promise.all([
    q<{
      id: number;
      full_name: string | null;
      email: string | null;
      title: string | null;
      company_id: number;
      company_name: string;
      next_step_at: Date;
      email_id: number | null;
      body_text: string | null;
      said_at: Date | null;
      open: boolean;
    }>(
      `select k.id, k.full_name, k.email, k.title, k.company_id, c.name as company_name, k.next_step_at,
         said.id as email_id, said.body_text, said.at as said_at,
         exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open') as open
       ${from}
       left join lateral (
         select e.id, e.body_text, coalesce(e.received_at, e.created_at) as at from growth.emails e
         where e.contact_id = k.id and e.direction = 'in' and e.kind = 'inbound'
         order by (e.classification = 'not_now') desc nulls last, at desc, e.id desc limit 1) said on true
       ${where} order by k.next_step_at, k.id limit $2 offset $3`,
      [search, view.perPage, view.offset],
    ),
    countRows(`select count(*)::int as n ${from} ${where}`, [search]),
  ]);
  const [gists, stopped] = await Promise.all([
    summaries(rows.flatMap((r) => (r.email_id ? [r.email_id] : []))),
    askedToStop(rows.map((r) => r.id)),
  ]);
  return {
    total,
    rows: rows.map((r) => ({
      contactId: r.id,
      name: r.full_name ?? r.email ?? "Unknown person",
      title: r.title,
      companyId: r.company_id,
      companyName: r.company_name,
      date: r.next_step_at,
      due: r.next_step_at.getTime() <= now.getTime(),
      emailId: r.email_id,
      said: r.email_id ? (gists.get(r.email_id) ?? snippet(r.body_text ?? "")) : null,
      saidAt: r.said_at,
      stopped: stopped.has(r.id),
      open: r.open,
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Done

export interface Closed {
  id: number;
  kind: Handoff["kind"];
  status: Handoff["status"];
  title: string;
  emailId: number | null;
  companyId: number | null;
  companyName: string | null;
  /** How a person said it ended; null when the system closed it. */
  outcome: string | null;
  note: string | null;
  at: Date | null;
}

export async function listDone(
  view: View<"view" | "kind">,
): Promise<{ rows: Closed[]; total: number }> {
  const params = [view.filters.kind ?? null, pattern(view.q)];
  const where = `where h.status <> 'open' and ${HANDOFF_SEARCH}`;
  const direction = view.desc ? "desc" : "asc";
  const [rows, total] = await Promise.all([
    q<HandoffRow & { outcome: string | null }>(
      `${HANDOFF_ROW},
         (select v.data->>'outcome' from growth.events v
          where v.ref_type = 'handoff' and v.ref_id = h.id and v.type in ('handoff.closed', 'linkedin.sent')
          order by v.id desc limit 1) as outcome
       ${HANDOFF_FROM} ${where}
       order by h.closed_at ${direction} nulls last, h.id ${direction} limit $3 offset $4`,
      [...params, view.perPage, view.offset],
    ),
    countRows(`select count(*)::int as n ${HANDOFF_FROM} ${where}`, params),
  ]);
  return {
    total,
    rows: rows.map((h) => {
      const mark = h.brief.lastIndexOf(NOTE_MARK);
      return {
        id: h.id,
        kind: h.kind,
        status: h.status,
        title: h.title,
        emailId: h.email_id,
        companyId: h.company_id,
        companyName: h.company_name,
        outcome:
          h.outcome === "sent"
            ? "Note sent"
            : h.outcome && h.outcome in OUTCOMES
              ? OUTCOMES[h.outcome as Outcome]
              : null,
        note: mark < 0 ? null : h.brief.slice(mark + NOTE_MARK.length),
        at: h.closed_at,
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Closing a to-do

/** The same as logEvent, inside a transaction. A person did it, so there is no agent. */
async function record(
  db: PoolClient,
  type: string,
  summary: string,
  refType: string,
  refId: number,
  data: Record<string, unknown>,
) {
  await db.query(
    `insert into growth.events (type, summary, ref_type, ref_id, data) values ($1, $2, $3, $4, $5::jsonb)`,
    [type, summary.slice(0, 500), refType, refId, JSON.stringify(data)],
  );
}

/** Why a to-do could not be closed: another tab, or the system, got there first. */
async function alreadyClosed(db: PoolClient, id: number): Promise<Refusal> {
  const { rows } = await db.query<{ status: string }>(
    `select status from growth.handoffs where id = $1`,
    [id],
  );
  if (!rows.length) return new Refusal("This to-do no longer exists.");
  return new Refusal(
    rows[0].status === "dismissed"
      ? "This has been dismissed already."
      : "This is marked done already.",
  );
}

export function finishHandoff(id: number, outcome: Outcome, note = ""): Promise<string> {
  return tx(async (db) => {
    const { rows } = await db.query<Handoff>(
      `update growth.handoffs set status = 'done', closed_at = now(), brief = brief || $2
       where id = $1 and status = 'open' and kind <> 'linkedin_touch' returning *`,
      [id, note ? NOTE_MARK + note : ""],
    );
    const handoff = rows[0];
    if (!handoff) {
      const open = await db.query(
        `select 1 from growth.handoffs where id = $1 and status = 'open' and kind = 'linkedin_touch'`,
        [id],
      );
      if (open.rows.length)
        throw new Refusal("Use Mark as sent for a LinkedIn note, or dismiss it.");
      throw await alreadyClosed(db, id);
    }
    await record(db, "handoff.closed", `${OUTCOMES[outcome]}: ${handoff.title}`, "handoff", id, {
      outcome,
    });
    if (outcome !== "meeting") return "Marked done";

    if (handoff.contact_id) {
      // A booked meeting ends the automated follow-ups. Someone who asked to be left alone stays marked so.
      await db.query(
        `update growth.contacts set status = 'interested', next_step_at = null, updated_at = now()
         where id = $1 and status <> all($2)`,
        [handoff.contact_id, [...STOPPED, "bounced"]],
      );
    }
    const company = (
      await db.query<{ id: number; name: string; stage: CompanyStage }>(
        `select id, name, stage from growth.companies where id = $1 for update`,
        [handoff.company_id],
      )
    ).rows[0];
    if (!company) return "Marked done";
    if (company.stage === "won") return `Marked done. ${company.name} stays at Won`;
    if (company.stage === "meeting") return `Marked done. ${company.name} is at Meeting already`;
    // Also from Lost or Disqualified: a booked meeting puts a company back in play.
    await db.query(
      `update growth.companies set stage = 'meeting', updated_at = now() where id = $1`,
      [company.id],
    );
    // The meetings on the dashboards are counted from this event.
    await record(db, "company.stage", `${company.name} is now "meeting"`, "company", company.id, {
      stage: "meeting",
      from: company.stage,
    });
    return `Marked done. ${company.name} is now at Meeting`;
  });
}

export function dismissHandoff(id: number): Promise<string> {
  return tx(async (db) => {
    const { rows } = await db.query<Handoff>(
      `update growth.handoffs set status = 'dismissed', closed_at = now()
       where id = $1 and status = 'open' returning *`,
      [id],
    );
    if (!rows[0]) throw await alreadyClosed(db, id);
    await record(db, "handoff.dismissed", `Dismissed: ${rows[0].title}`, "handoff", id, {});
    return "Dismissed";
  });
}

/**
 * A person has sent the LinkedIn note by hand. The handoff closed as done is what counts as the touch
 * (linkedinTouchesAtCompany, and the retention rule's "last written to"); the person and company are dated too.
 */
export async function markNoteSent(id: number): Promise<string> {
  const handoff = await one<Handoff>(`select * from growth.handoffs where id = $1`, [id]);
  if (handoff && handoff.kind !== "linkedin_touch") {
    throw new Refusal("This is not a LinkedIn note.");
  }
  if (handoff?.contact_id && (await askedToStop([handoff.contact_id])).size) {
    throw new Refusal(
      "They asked not to be contacted, so this note must not be sent. Dismiss it instead.",
    );
  }
  return tx(async (db) => {
    const { rows } = await db.query<Handoff>(
      `update growth.handoffs set status = 'done', closed_at = now()
       where id = $1 and status = 'open' and kind = 'linkedin_touch' returning *`,
      [id],
    );
    const note = rows[0];
    if (!note) throw await alreadyClosed(db, id);
    await db.query(
      `update growth.contacts set last_contacted_at = now(), updated_at = now() where id = $1`,
      [note.contact_id],
    );
    await db.query(
      `update growth.companies set stage = 'contacted', updated_at = now()
       where id = $1 and stage in ('new', 'qualified')`,
      [note.company_id],
    );
    const who = (
      await db.query<{ name: string | null; company: string }>(
        `select k.full_name as name, c.name as company from growth.contacts k
         join growth.companies c on c.id = k.company_id where k.id = $1`,
        [note.contact_id],
      )
    ).rows[0];
    await record(
      db,
      "linkedin.sent",
      who ? `LinkedIn note sent to ${who.name ?? "a contact"} at ${who.company}` : note.title,
      "handoff",
      id,
      { outcome: "sent" },
    );
    return "Marked as sent";
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Corrections, for when the inbox agent read a reply wrongly

async function received(emailId: number): Promise<{ email: Email; contact: Contact }> {
  const email = await getEmail(emailId);
  if (!email || email.direction !== "in") throw new Refusal("This message no longer exists.");
  const contact = email.contact_id ? await getContact(email.contact_id) : null;
  if (!contact) {
    throw new Refusal("This message is not linked to a person, so there is nothing to change.");
  }
  return { email, contact };
}

const NOT_A_REPLY = "This is a delivery failure notice, not a reply.";

/**
 * Drops the to-dos a correction makes wrong: following up on this message, and any LinkedIn note to the person. A
 * to-do to check something (a complaint, a data request) stays.
 */
async function dropFollowUps(emailId: number, contactId: number): Promise<number> {
  const rows = await q(
    `update growth.handoffs set status = 'dismissed', closed_at = now()
     where status = 'open' and ((email_id = $1 and kind in ('meeting', 'reply_needed'))
       or (contact_id = $2 and kind = 'linkedin_touch')) returning id`,
    [emailId, contactId],
  );
  return rows.length;
}

const dropped = (n: number) =>
  n === 0 ? "" : n === 1 ? " 1 to-do was dismissed." : ` ${n} to-dos were dismissed.`;

function corrected(email: Email, contact: Contact, summary: string, data: Record<string, unknown>) {
  return logEvent("reply.corrected", `${contact.full_name ?? "A reply"}: ${summary}`, {
    refType: "email",
    refId: email.id,
    data: { ...data, was: email.classification },
  });
}

export async function markNotInterested(emailId: number): Promise<string> {
  const { email, contact } = await received(emailId);
  if (email.kind === "bounce") throw new Refusal(NOT_A_REPLY);
  if (STOPPED.includes(contact.status)) {
    throw new Refusal("They are on the do-not-contact list already, which says more than this.");
  }
  if (contact.status === "not_interested" && email.classification === "not_interested") {
    throw new Refusal("They are marked as not interested already.");
  }
  await cancelUnsent(contact.id, "They are not interested");
  await setContactStatus(contact.id, "not_interested");
  await classify(email.id, "not_interested");
  const n = await dropFollowUps(email.id, contact.id);
  await corrected(email, contact, "marked as not interested", { classification: "not_interested" });
  return `Marked as not interested.${dropped(n)}`;
}

export async function comeBackIn(emailId: number, days: number, now = new Date()): Promise<string> {
  const { email, contact } = await received(emailId);
  if (email.kind === "bounce") throw new Refusal(NOT_A_REPLY);
  if (STOPPED.includes(contact.status)) {
    throw new Refusal("They asked not to be contacted, so no date is noted.");
  }
  if (contact.status === "bounced") {
    throw new Refusal("Their address bounced, so no date is noted.");
  }
  if (contact.status !== "replied" && contact.status !== "interested") {
    // Read as an out-of-office note, say: the sequence went on and has to stop.
    if (["new", "queued", "in_sequence"].includes(contact.status)) {
      await cancelUnsent(contact.id, "To be picked up again later");
    }
    await setContactStatus(contact.id, "replied");
  }
  const at = await setComeBackDate(contact.id, days);
  if (!at) throw new Refusal("Their status changed just now. Reload the page and try again.");
  await classify(email.id, "not_now");
  const n = await dropFollowUps(email.id, contact.id);
  await corrected(email, contact, `come back in ${days} days`, {
    classification: "not_now",
    days,
    come_back_at: at.toISOString(),
  });
  const { timezone } = await getSettings();
  return `Noted: come back on ${shortDate(at, timezone, now)}.${dropped(n)}`;
}

export async function stopWriting(emailId: number): Promise<string> {
  const { email, contact } = await received(emailId);
  const theirs = email.kind === "bounce" ? null : email.from_addr;
  const address = contact.email ?? theirs;
  if (!address) throw new Refusal("There is no email address on record to put on the list.");
  if (STOPPED.includes(contact.status)) {
    throw new Refusal("They are on the do-not-contact list already.");
  }
  await stopContact(contact.id, address, "manual", "stopped in the admin panel");
  // They may have written from another address than the one we wrote to: neither is to be used.
  if (theirs && normalizeEmail(theirs) !== normalizeEmail(address)) {
    await suppress("email", theirs, "manual", "stopped in the admin panel");
  }
  const n = await dropFollowUps(email.id, contact.id);
  return `Nothing more will be sent to them.${dropped(n)}`;
}

/**
 * Puts someone whose date has arrived into To do. The date is used up in the same statement, as the daily job does
 * (raiseComeBacks in retention.ts), so neither a second click nor that job makes a second to-do.
 */
export async function raiseComeBack(contactId: number, now = new Date()): Promise<string> {
  const contact = await getContact(contactId);
  if (!contact) throw new Refusal("This person is no longer on record.");
  const listed =
    (await askedToStop([contact.id])).size > 0 ||
    (contact.email !== null && (await isSuppressed(contact.email)));
  if (listed) {
    throw new Refusal("They are on the do-not-contact list, so there is nothing to write.");
  }
  if (contact.status !== "replied" || !contact.next_step_at) {
    throw new Refusal("They are not on this list any more. Look in To do.");
  }
  if (contact.next_step_at.getTime() > now.getTime()) {
    throw new Refusal("Their date has not arrived yet.");
  }
  const company = await one<{ name: string }>(`select name from growth.companies where id = $1`, [
    contact.company_id,
  ]);
  const reply = await one<Email>(
    `select * from growth.emails where contact_id = $1 and direction = 'in' and kind = 'inbound'
     order by (classification = 'not_now') desc nulls last, received_at desc, id desc limit 1`,
    [contactId],
  );
  const { timezone } = await getSettings();
  const day = (at: Date) => shortDate(at, timezone, now);
  const brief = [
    reply &&
      `On ${day(reply.received_at ?? reply.created_at)} they wrote:\n"${snippet(reply.body_text, 1500)}"`,
    `The date to come back to them was ${day(contact.next_step_at)}. Nothing is sent to them automatically: write to them if it still makes sense.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const title = `Come back to ${contact.full_name ?? "the person who replied"} at ${company?.name ?? "the company"}`;
  const raised = await one<{ id: number }>(
    `with due as (
       update growth.contacts k set next_step_at = null, updated_at = now()
       where k.id = $1 and k.status = 'replied' and k.next_step_at <= $2
         and not exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open')
       returning k.id, k.company_id)
     insert into growth.handoffs (kind, contact_id, company_id, email_id, title, brief)
     select 'reply_needed', id, company_id, $3, $4, $5 from due returning id`,
    [contactId, now, reply?.id ?? null, title.slice(0, 200), brief],
  );
  if (!raised) {
    throw new Refusal("There is an open to-do for them already. It is in To do.");
  }
  await logEvent("handoff.created", title, { refType: "handoff", refId: raised.id });
  return "Added to To do";
}
