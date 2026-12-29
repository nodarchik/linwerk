import "server-only";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { mailFailure } from "@/lib/admin/failure";
import { plural, shortDate } from "@/lib/admin/format";
import type { View } from "@/lib/admin/view";
import { namedIn, needsPerson, onlyOptsOut, type RawMail } from "@/lib/growth/inbound";
import { connectionNoteProblems, isToCompare } from "@/lib/growth/quality";
import { stageProblem } from "@/lib/growth/compliance";
import type { Settings } from "@/lib/growth/settings";
import type {
  Company,
  CompanyStage,
  Contact,
  ContactStatus,
  Email,
  EmailStatus,
  Handoff,
  ReplyClass,
  ResearchBrief,
} from "@/lib/growth/types";
import { ANSWERED } from "../agents/inbox";
import { one, q, tx } from "../db";
import { checkEmailCopy, researchContext } from "../guards";
import { withoutDisclosure } from "../mail/compose";
import { mailboxTrouble } from "../mail/sender";
import { stopAddress, stopCompany, stopContact } from "../mail/unsubscribe";
import { getBrief, latestBrief } from "../store/briefs";
import {
  advanceCompanyStage,
  contactedAtCompany,
  domainCovered,
  emailDomain,
  getCompany,
  getContact,
  isSuppressed,
  normalizeEmail,
  setComeBackDate,
  setContactStatus,
  stoppedCompanyFor,
  type StoppedCompany,
  suppress,
} from "../store/crm";
import {
  cancelUnsent,
  classify,
  createHandoff,
  getEmail,
  NOTE_MARK,
  type HandoffRow,
} from "../store/emails";
import { answersUnderWay, logEvent, type UnderWay } from "../store/runs";
import { getSettings } from "../store/settings";
import { againProblem, regionStops } from "../targets";
import { answerProblem, textKey } from "./emails";
import { Refusal } from "./perform";
import {
  clearComeBacks,
  datesCleared,
  endOutreach,
  researchProblem,
  type Runner,
  TOLD,
  type StopReason,
} from "./pipeline";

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

/** The other record of the company whose stop holds for the people these notes are to, by the to-do. */
async function stoppedElsewhere(notes: Handoff[]): Promise<Map<number, StoppedCompany>> {
  const rows = await q<{ id: number; company_id: number | null; domains: (string | null)[] }>(
    `select h.id, c.id as company_id, array[c.domain, split_part(k.email, '@', 2)] as domains
     from growth.handoffs h
     left join growth.contacts k on k.id = h.contact_id
     left join growth.companies c on c.id = coalesce(h.company_id, k.company_id)
     where h.id = any($1)`,
    [notes.map((h) => h.id)],
  );
  const found = await Promise.all(
    rows.map(async (r) => [r.id, await stoppedCompanyFor(r.domains, r.company_id ?? undefined)]),
  );
  return new Map(found.filter((f): f is [number, StoppedCompany] => f[1] !== null));
}

/** The first word of a rule in lower case, for the middle of a sentence. */
const inSentence = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Why a LinkedIn note must not be sent, by the to-do it is in: named people may not be contacted at all, the person is
 * stopped, outreach to their company is, or their region or the stage of the company is closed by now. Notes wait here
 * for days, so what was right when one was written may not be. The people contacted there are not counted again: an
 * open note is among them already. One that was dismissed is not, so reopenHandoff counts them. What its words may not
 * say is for noteWords.
 */
async function noteProblems(handoffs: Handoff[]): Promise<Map<number, string>> {
  const notes = handoffs.filter((h) => h.kind === "linkedin_touch");
  if (!notes.length) return new Map();
  const companyIds = notes.flatMap((h) => (h.company_id ? [h.company_id] : []));
  const contactIds = notes.flatMap((h) => (h.contact_id ? [h.contact_id] : []));
  const [settings, stopped, people, companies, paused] = await Promise.all([
    getSettings(),
    askedToStop(contactIds),
    q<Pick<Contact, "id" | "country">>(
      `select id, country from growth.contacts where id = any($1)`,
      [contactIds],
    ),
    q<Pick<Company, "id" | "country" | "stage">>(
      `select id, country, stage from growth.companies where id = any($1)`,
      [companyIds],
    ),
    q<{ id: number; name: string }>(
      `select id, name from growth.companies where id = any($1) and outreach_stopped_at is not null`,
      [companyIds],
    ),
  ]);
  // The stop may be on another record of the company, above or below it by its web address, as for an email.
  const elsewhere = await stoppedElsewhere(notes);
  const out = new Map<number, string>();
  for (const h of notes) {
    const company = paused.find((c) => c.id === h.company_id) ?? elsewhere.get(h.id);
    const there = companies.find((c) => c.id === h.company_id);
    const closed = there && [
      ...regionStops(
        people.find((k) => k.id === h.contact_id) ?? { country: null },
        there,
        settings,
      ),
      ...[stageProblem(there.stage)].filter((s) => s !== null),
    ];
    const why =
      h.contact_id !== null && stopped.has(h.contact_id)
        ? "they are not to be contacted"
        : company
          ? `outreach to ${company.name} is stopped`
          : !settings.outreach.namedContacts
            ? `"Contacting named people" is switched off in Settings`
            : closed?.length
              ? closed.map(inSentence).join("; ")
              : null;
    if (why) out.set(h.id, why);
  }
  return out;
}

interface NoteWords {
  /** What has to change before it is sent. */
  fixes: string[];
  /** What the person who sends it has to look at. */
  warnings: string[];
}

/**
 * What the rules say about the words of a LinkedIn note. A person sends each one, so a head count, a year or a percentage
 * that the research has is for them to judge, as in an email (judgeStoredCopy). Of the warnings only those count that
 * name a sentence about the reader: the others are about emails.
 */
function wordProblems(
  words: string,
  target: { contact: Contact; company: Company; brief: ResearchBrief | null },
  settings: Settings,
): NoteWords {
  const { company, brief } = target;
  // The rules for a reply are the part of the email checks that suits a note, as when the agent saves one.
  const copy = checkEmailCopy(
    { subject: "LinkedIn note", body: words, step: null },
    target,
    settings,
    undefined,
    true,
  );
  return {
    fixes: [
      ...connectionNoteProblems(
        words,
        settings.facts,
        researchContext(company, brief),
        company.name,
      ),
      ...copy.blocks,
    ],
    warnings: copy.warnings.filter(isToCompare),
  };
}

/**
 * What the rules in force now say about the words of a stored note: a word may have been forbidden since it was written,
 * or a claim withdrawn. It can be corrected. A note without research may not be sent whatever it says.
 */
async function noteWords(note: Handoff, settings: Settings): Promise<NoteWords> {
  if (note.kind !== "linkedin_touch" || note.research_brief_id === null || !note.draft)
    return { fixes: [], warnings: [] };
  const [contact, company, brief] = await Promise.all([
    note.contact_id ? getContact(note.contact_id) : null,
    note.company_id ? getCompany(note.company_id) : null,
    getBrief(note.research_brief_id),
  ]);
  return contact && company
    ? wordProblems(note.draft, { contact, company, brief }, settings)
    : { fixes: [], warnings: [] };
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

/**
 * Where these messages asked for answers (Reply-To), when that is another address than the one they came from. Only to
 * be shown: anybody can write that header, so an answer never goes there by itself.
 */
async function askedFor(emailIds: number[]): Promise<Map<number, string>> {
  if (!emailIds.length) return new Map();
  const rows = await q<{ ref_id: number; address: string }>(
    `select distinct on (ref_id) ref_id, data->>'reply_to' as address from growth.events
     where type = 'email.reply' and ref_type = 'email' and ref_id = any($1) and data->>'reply_to' <> ''
     order by ref_id, id desc`,
    [emailIds],
  );
  return new Map(rows.map((r) => [r.ref_id, r.address]));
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
          where k.status = 'replied' and k.next_step_at <= $1 and k.purged_at is null
            and c.outreach_stopped_at is null and not ${SUPPRESSED}
            and not exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open')) as due,
       (select count(*)::int from growth.emails e
          where e.direction = 'in' and e.kind = 'inbound' and e.classification is null
            and not exists (select 1 from growth.handoffs h where h.email_id = e.id)) as unread`,
    [now],
  );
  return row!;
}

/** The mailboxes whose replies are not read at the moment, so that an empty inbox is not taken for silence. */
export const unreadableMailboxes = async () =>
  (await mailboxTrouble())
    .filter((m) => m.side === "read")
    .map((m) => ({ ...m, reason: mailFailure(m.reason) }));

// ---------------------------------------------------------------------------------------------------------------------
// To do

export interface Todo {
  handoff: HandoffRow;
  /** They asked not to be written to. */
  stopped: boolean;
  /** Outreach to their company is stopped: since when and why. */
  companyStop: { at: Date; reason: string | null } | null;
  /** For a LinkedIn note: why it must not be sent, or null. */
  noteProblem: string | null;
  /** For a LinkedIn note that may be sent: what has to change in its words first. */
  noteFixes: string[];
  /** For a LinkedIn note that may be sent: sentences to compare with the research first. */
  noteWarnings: string[];
  /** It is about their personal data, and their details are still here to be erased. */
  erasable: boolean;
  contactStatus: ContactStatus | null;
  /** Someone else at the company has written back. */
  colleagueAnswered: boolean;
  /** The message the to-do is about. */
  reply: Message | null;
  /** Where that message asked for answers, when it is another address. */
  replyTo: string | null;
  /** A message they sent after that one. */
  newer: Message | null;
  /** The answer drafted or sent, as it stands in Outreach. */
  answer: Message | null;
  /** The print of that answer while another one can be asked for in its place, or null. */
  answerKey: string | null;
  /** The last answer was turned down, and another one is still to come. */
  nextAnswer: UnderWay | null;
  /** The last answer was turned down and none is to come, so another one can be asked for from here. */
  mayAskAnother: boolean;
  thread: Message[];
  /** For a LinkedIn note the research it was written with, for a reply the newest on the company. Null without any. */
  brief: ResearchBrief | null;
  /** For a LinkedIn note: the print of what is on the screen, which a decision about it has to name. */
  noteKey: string | null;
  /** For a LinkedIn note: why no other can be written in its place, or null. */
  againProblem: string | null;
  /**
   * Where an answer waits or was turned down: why no other can be asked for now, or null (see answerProblem in
   * emails.ts). While `nextAnswer` is there, that says it.
   */
  answerProblem: string | null;
  /** For a to-do that ends in an answer: why their company may not be researched now, or null. */
  researchProblem: string | null;
}

/** A short print of a LinkedIn note and of the research it rests on, like textKey for an email. */
export const noteKey = (h: Pick<Handoff, "draft" | "research_brief_id">) =>
  createHash("sha256")
    .update(`${h.research_brief_id ?? ""}\n${h.draft ?? ""}`)
    .digest("hex")
    .slice(0, 12);

/** What stands against another note, or against research before an answer, so that neither is offered in vain. */
async function notOffered(
  h: Handoff,
  settings: Settings,
): Promise<Pick<Todo, "againProblem" | "researchProblem">> {
  const note = h.kind === "linkedin_touch";
  const company =
    h.company_id !== null && (note || endsInAnswer(h)) ? await getCompany(h.company_id) : null;
  return {
    againProblem: note
      ? await againProblem(
          { contact: h.contact_id ? await getContact(h.contact_id) : null, company },
          settings,
          { handoffId: h.id },
        )
      : null,
    researchProblem: !note && company ? await researchProblem(company, settings) : null,
  };
}

const endsInAnswer = (h: Handoff) => h.kind === "meeting" || h.kind === "reply_needed";

/** The research that belongs next to a to-do. */
async function briefBeside(h: Handoff): Promise<ResearchBrief | null> {
  if (h.kind === "linkedin_touch")
    return h.research_brief_id === null ? null : getBrief(h.research_brief_id);
  if (!endsInAnswer(h) || h.company_id === null) return null;
  return latestBrief(h.company_id, h.contact_id);
}

const HANDOFF_ROW = `select h.*, k.full_name as contact_name, k.email as contact_email, k.title as contact_title,
  k.linkedin_url as linkedin_url, c.name as company_name, c.domain as company_domain`;
const HANDOFF_FROM = `from growth.handoffs h
  left join growth.contacts k on k.id = h.contact_id
  left join growth.companies c on c.id = h.company_id`;
const HANDOFF_SEARCH = `($1::text is null or h.kind = $1)
  and ($2::text is null or h.title ilike $2 or k.full_name ilike $2 or k.email ilike $2 or c.name ilike $2)`;

/** What a request about someone's data says, in the words of the mail reader and of the inbox agent. */
const ABOUT_DATA =
  /\b(?:(?:their|personal) (?:data|details)|gdpr|eras(?:e[ds]?|ing|ure)|delet(?:e[ds]?|ing|ion))\b/i;

/** Open handoffs: meetings and replies to write first, LinkedIn notes last, the longest waiting at the top. */
export async function listTodos(
  view: View<"view" | "kind">,
): Promise<{ items: Todo[]; total: number }> {
  const params = [view.filters.kind ?? null, pattern(view.q)];
  const where = `where h.status = 'open' and ${HANDOFF_SEARCH}`;
  const [rows, total] = await Promise.all([
    q<
      HandoffRow & {
        contact_status: ContactStatus | null;
        on_record: boolean;
        stopped_at: Date | null;
        stopped_reason: string | null;
      }
    >(
      `${HANDOFF_ROW}, k.status as contact_status, k.id is not null and k.purged_at is null as on_record,
         c.outreach_stopped_at as stopped_at, c.outreach_stopped_reason as stopped_reason
       ${HANDOFF_FROM} ${where}
       order by case when h.kind in ('meeting', 'reply_needed') then 0 when h.kind = 'linkedin_touch' then 2 else 1 end,
         h.created_at, h.id
       limit $3 offset $4`,
      [...params, view.perPage, view.offset],
    ),
    countRows(`select count(*)::int as n ${HANDOFF_FROM} ${where}`, params),
  ]);
  const contactIds = [...new Set(rows.flatMap((h) => (h.contact_id ? [h.contact_id] : [])))];
  const companyIds = [...new Set(rows.flatMap((h) => (h.company_id ? [h.company_id] : [])))];
  const settings = await getSettings();
  const [emails, stopped, problems, answers, answered, briefs, words, coming] = await Promise.all([
    emailsOf(contactIds),
    askedToStop(contactIds),
    noteProblems(rows),
    askedFor(rows.flatMap((h) => (h.email_id ? [h.email_id] : []))),
    companyIds.length
      ? q<{ company_id: number; contact_id: number | null }>(
          `select distinct company_id, contact_id from growth.emails
           where direction = 'in' and kind = 'inbound' and company_id = any($1)`,
          [companyIds],
        )
      : [],
    Promise.all(rows.map(briefBeside)),
    Promise.all(rows.map((h) => noteWords(h, settings))),
    answersUnderWay(rows.flatMap((h) => (h.email_id ? [h.email_id] : []))),
  ]);
  const missing = await Promise.all(rows.map((h) => notOffered(h, settings)));

  /** What stands against another answer in place of the one that is there. */
  const noOther = async (answer: Email): Promise<string | null> => {
    const [contact, company] = await Promise.all([
      answer.contact_id ? getContact(answer.contact_id) : null,
      answer.company_id ? getCompany(answer.company_id) : null,
    ]);
    return answerProblem({ email: answer, contact, company }, settings);
  };

  const build = async (row: (typeof rows)[number], i: number): Promise<Todo> => {
    const { contact_status, on_record, stopped_at, stopped_reason, ...handoff } = row;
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
    const turnedDown = reply !== undefined && answer?.status === "rejected";
    const nextAnswer = (turnedDown && coming.get(reply.id)) || null;
    const open =
      answer?.kind === "reply" && ["pending_approval", "blocked"].includes(answer.status);
    return {
      handoff,
      contactStatus: contact_status,
      stopped: handoff.contact_id !== null && stopped.has(handoff.contact_id),
      companyStop: stopped_at && { at: stopped_at, reason: stopped_reason },
      noteProblem: problems.get(handoff.id) ?? null,
      noteFixes: problems.has(handoff.id) ? [] : words[i].fixes,
      noteWarnings: problems.has(handoff.id) ? [] : words[i].warnings,
      erasable:
        on_record &&
        ["review", "other"].includes(handoff.kind) &&
        ABOUT_DATA.test(`${handoff.title}\n${handoff.brief}`),
      colleagueAnswered: answered.some(
        (a) => a.company_id === handoff.company_id && a.contact_id !== handoff.contact_id,
      ),
      reply: reply ? toMessage(reply) : null,
      replyTo: (reply && answers.get(reply.id)) ?? null,
      newer: newer ? toMessage(newer) : null,
      answer: answer ? toMessage(answer) : null,
      answerKey: open ? textKey(answer) : null,
      answerProblem: open || turnedDown ? await noOther(answer) : null,
      nextAnswer,
      mayAskAnother:
        turnedDown &&
        !nextAnswer &&
        reply.classification !== null &&
        ANSWERED.includes(reply.classification),
      thread: theirs.filter(inThread).map(toMessage),
      brief: briefs[i],
      noteKey: handoff.kind === "linkedin_touch" ? noteKey(handoff) : null,
      ...missing[i],
    };
  };
  return { items: await Promise.all(rows.map(build)), total };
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
  /** Where it asked for answers, when that is another address. */
  replyTo: string | null;
  kind: Email["kind"];
  summary: string | null;
  contact: Contact | null;
  company: { id: number; name: string; stage: CompanyStage } | null;
  stopped: boolean;
  /**
   * For someone who counts as having opted out: whether a person may say that this message was no opt-out, and if not,
   * why. Null for everybody else.
   */
  optOut: { problem: string | null } | null;
  /** The address someone who has opted out wrote from, when it is a new one that is not on the list yet. */
  newAddress: string | null;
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
  const [emails, gists, answers, newAddress, stopped, todos] = await Promise.all([
    contact ? emailsOf([contact.id]) : [email],
    summaries([email.id]),
    askedFor([email.id]),
    contact ? unlisted(email, contact) : null,
    askedToStop(contact ? [contact.id] : []),
    q<ReplyDetail["todos"][number]>(
      `select id, kind, title from growth.handoffs
       where status = 'open' and (email_id = $1 or contact_id = $2) order by created_at, id`,
      [email.id, contact?.id ?? null],
    ),
  ]);
  return {
    message: toMessage(email),
    replyTo: answers.get(email.id) ?? null,
    kind: email.kind,
    summary: gists.get(email.id) ?? null,
    contact,
    company,
    stopped: contact !== null && stopped.has(contact.id),
    optOut:
      contact?.status === "unsubscribed" ? { problem: await optOutProblem(email, contact) } : null,
    newAddress,
    thread: emails.filter(inThread).map(toMessage),
    todos,
  };
}

/** The address of a message from someone who has opted out, when nothing keeps us from writing to that one yet. */
async function unlisted(email: Email, contact: Contact): Promise<string | null> {
  if (contact.status !== "unsubscribed" || email.kind === "bounce" || !email.from_addr) return null;
  const from = normalizeEmail(email.from_addr);
  if (contact.email && normalizeEmail(contact.email) === from) return null;
  return (await isSuppressed(from)) ? null : from;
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
  // A stopped company's people come back to the list once a person lifts the stop.
  const where = `where k.status = 'replied' and k.next_step_at is not null and k.purged_at is null
    and c.outreach_stopped_at is null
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
  /** A person closed it, so a person can open it again. */
  reopenable: boolean;
}

/** SQL: the last thing a person did about the to-do `h`: closed it, dismissed it, sent its note or opened it again. */
const LAST_DECISION = `(select v.type from growth.events v where v.ref_type = 'handoff' and v.ref_id = h.id
  and v.type in ('handoff.closed', 'handoff.dismissed', 'linkedin.sent', 'handoff.reopened')
  order by v.id desc limit 1)`;

/**
 * SQL: whether a person closed the to-do `h`. What the system closed stays closed: someone objected, the notes to
 * named people were withdrawn, a newer reading of the message replaced it, or the details in it were erased.
 */
const CLOSED_BY_PERSON = `(h.status <> 'open' and (h.contact_id is null or not exists (
    select 1 from growth.contacts gone where gone.id = h.contact_id and gone.purged_at is not null))
  and coalesce(${LAST_DECISION}, 'handoff.reopened') <> 'handoff.reopened')`;

export async function listDone(
  view: View<"view" | "kind">,
): Promise<{ rows: Closed[]; total: number }> {
  const params = [view.filters.kind ?? null, pattern(view.q)];
  const where = `where h.status <> 'open' and ${HANDOFF_SEARCH}`;
  const direction = view.desc ? "desc" : "asc";
  const [rows, total] = await Promise.all([
    q<HandoffRow & { outcome: string | null; reopenable: boolean }>(
      `${HANDOFF_ROW}, ${CLOSED_BY_PERSON} as reopenable,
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
        reopenable: h.reopenable,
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

/**
 * A message that no agent has read is read once the person it was handed to closes the to-do. Left without a class it
 * would hold back every later answer to the same person (laterAnswer in store/emails.ts).
 */
const markRead = (db: PoolClient, { email_id }: Handoff) =>
  db.query(
    `update growth.emails set classification = 'other', updated_at = now()
     where id = $1 and direction = 'in' and kind = 'inbound' and classification is null`,
    [email_id],
  );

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
    await markRead(db, handoff);
    await record(db, "handoff.closed", `${OUTCOMES[outcome]}: ${handoff.title}`, "handoff", id, {
      outcome,
    });
    if (outcome === "not_a_fit") return `Marked done.${await setAside(db, handoff)}`;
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
    // Also from Lost or Not a fit: a booked meeting puts a company back in play.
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

/**
 * "Not a fit" is a decision about the company: the follow-ups to everyone there end and it is set aside, like with the
 * same button on its page. It is our reading and no opt-out, so nobody goes on the do-not-contact list, and a won
 * company stays won.
 */
async function setAside(db: PoolClient, handoff: Handoff): Promise<string> {
  const company = (
    await db.query<{ id: number; name: string; stage: CompanyStage }>(
      `select id, name, stage from growth.companies where id = $1 for update`,
      [handoff.company_id],
    )
  ).rows[0];
  if (!company) return "";
  if (company.stage === "won") return ` ${company.name} stays at Won.`;
  await db.query(
    `update growth.contacts set status = 'finished', next_step_at = null, updated_at = now()
     where id = $1 and status in ('replied', 'interested')`,
    [handoff.contact_id],
  );
  const run: Runner = async (sql, params) => (await db.query(sql, params)).rows;
  const cancelled = await endOutreach(company.id, "The company is not a fit", run);
  const dates = await clearComeBacks(company.id, run);
  if (company.stage !== "disqualified" && company.stage !== "lost") {
    await db.query(
      `update growth.companies set stage = 'disqualified', updated_at = now() where id = $1`,
      [company.id],
    );
    const reason = "Closed as not a fit in the Inbox";
    await record(
      db,
      "company.disqualified",
      `${company.name} is not a fit: ${reason}`,
      "company",
      company.id,
      { stage: "disqualified", from: company.stage, reason },
    );
  }
  return ` ${company.name} is set aside and the follow-ups to everyone there are ended${
    cancelled ? `. ${plural(cancelled, "unsent email", "unsent emails")} cancelled` : ""
  }${datesCleared(dates)}.`;
}

/**
 * Throws when the person has another LinkedIn note that waits or was sent: they would get two. The lock on the person
 * is the one createHandoff takes, so a note that is stored or opened at the same moment is seen here or sees this one.
 */
async function onlyNote(db: PoolClient, { id, contact_id }: Handoff) {
  await db.query(`select 1 from growth.contacts where id = $1 for update`, [contact_id]);
  const { rows } = await db.query<{ status: string }>(
    `select status from growth.handoffs
     where contact_id = $1 and id <> $2 and kind = 'linkedin_touch' and status in ('open', 'done')
     order by status = 'open' desc limit 1`,
    [contact_id, id],
  );
  if (!rows.length) return;
  throw new Refusal(
    rows[0].status === "open"
      ? "Another LinkedIn note to them is waiting already, so this one stays closed."
      : "Another LinkedIn note was sent to them already, so this one stays closed.",
  );
}

/**
 * Refuses a note when as many other people at the company as the limit allows have been contacted or have a message
 * waiting. Notes of one company that are opened again at the same moment wait for each other here, so the second counts
 * the first. The lock is not the company's row: an erasure and the stop of a company lock rows in an order of their own.
 */
async function roomForNote(db: PoolClient, { company_id, contact_id }: Handoff, limit: number) {
  if (company_id === null) return;
  await db.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.notes'), $1)", [
    company_id,
  ]);
  const others = await contactedAtCompany(company_id, contact_id ?? undefined, {
    drafts: true,
    notes: true,
    db,
  });
  if (others < limit) return;
  const have = others === 1 ? "has" : "have";
  throw new Refusal(
    `This note stays closed: ${plural(others, "other person", "other people")} at this company ${have} been contacted or ${have} a message waiting (the limit is ${limit}).`,
  );
}

/** Opens a to-do again that a person closed by mistake. What closing it did to the company is not undone. */
export async function reopenHandoff(id: number): Promise<string> {
  const handoff = await one<Handoff & { reopenable: boolean }>(
    `select h.*, ${CLOSED_BY_PERSON} as reopenable from growth.handoffs h where h.id = $1`,
    [id],
  );
  if (!handoff) throw new Refusal("This to-do no longer exists.");
  if (handoff.status === "open") throw new Refusal("This is in To do already.");
  if (handoff.kind === "linkedin_touch" && handoff.reject_reason !== null) {
    throw new Refusal(
      "This note was rejected, so it stays closed. You can ask for another one on the company's page.",
    );
  }
  const problem = (await noteProblems([handoff])).get(id);
  if (problem) throw new Refusal(`This note stays closed: ${problem}.`);
  const followUp = handoff.kind === "meeting" || handoff.kind === "reply_needed";
  if (followUp && handoff.contact_id && (await askedToStop([handoff.contact_id])).size) {
    throw new Refusal("They are not to be contacted, so there is nothing to follow up on.");
  }
  if (!handoff.reopenable) {
    throw new Refusal(
      "The system closed this, not a person, because it no longer applied. It stays closed.",
    );
  }
  const limit = (await getSettings()).outreach.maxContactsPerCompany;
  await tx(async (db) => {
    // While it was closed it did not count, so others may have taken its place.
    if (handoff.kind === "linkedin_touch" && handoff.status === "dismissed")
      await roomForNote(db, handoff, limit);
    const { rows } = await db.query(
      `update growth.handoffs set status = 'open', closed_at = null
       where id = $1 and status <> 'open' returning id`,
      [id],
    );
    if (!rows.length) throw new Refusal("This is in To do already.");
    if (handoff.kind === "linkedin_touch") await onlyNote(db, handoff);
    await record(db, "handoff.reopened", `Opened again: ${handoff.title}`, "handoff", id, {
      was: handoff.status,
    });
  });
  return "Back in To do. The company stays at the stage it has now";
}

export function dismissHandoff(id: number): Promise<string> {
  return tx(async (db) => {
    const { rows } = await db.query<Handoff>(
      `update growth.handoffs set status = 'dismissed', closed_at = now()
       where id = $1 and status = 'open' returning *`,
      [id],
    );
    if (!rows[0]) throw await alreadyClosed(db, id);
    await markRead(db, rows[0]);
    await record(db, "handoff.dismissed", `Dismissed: ${rows[0].title}`, "handoff", id, {});
    return "Dismissed";
  });
}

const NOTE_CHANGED = "This note has changed since the page was loaded. Read it again, then decide.";
/** Also for a note for which asking again is not offered, for example to somebody who may not be written to any more. */
const NOTE_WITHOUT_RESEARCH =
  "No research was done for this note, so dismiss it, or ask again where that is offered.";

/** An open LinkedIn note as the person saw it: `seen` is its noteKey. Throws a Refusal for any other. */
export async function openNote(id: number, seen: string): Promise<Handoff> {
  const note = await one<Handoff>(`select * from growth.handoffs where id = $1`, [id]);
  if (note && note.kind !== "linkedin_touch") throw new Refusal("This is not a LinkedIn note.");
  if (note?.status !== "open") throw await tx((db) => alreadyClosed(db, id));
  if (noteKey(note) !== seen) throw new Refusal(NOTE_CHANGED);
  return note;
}

/** SQL: the open note $1 with the words $2 and the research $3, so that a change in the meantime is never overwritten. */
const SAME_NOTE = `id = $1 and status = 'open' and kind = 'linkedin_touch'
  and draft is not distinct from $2 and research_brief_id is not distinct from $3`;

/** Saves a person's words in a LinkedIn note. They pass the same checks as the agent's. Nothing is sent by it. */
export async function editNote(id: number, seen: string, text: string): Promise<string> {
  const note = await openNote(id, seen);
  if (note.research_brief_id === null) throw new Refusal(NOTE_WITHOUT_RESEARCH);
  const [settings, contact, company, brief] = await Promise.all([
    getSettings(),
    note.contact_id ? getContact(note.contact_id) : null,
    note.company_id ? getCompany(note.company_id) : null,
    getBrief(note.research_brief_id),
  ]);
  if (!contact || !company) throw new Refusal("The person is no longer on record. Dismiss it.");
  const words = text.trim();
  const { fixes: problems } = wordProblems(words, { contact, company, brief }, settings);
  if (problems.length)
    throw new Refusal(`Not saved. Change this first: ${problems.join("; ")}`, "text");
  await tx(async (db) => {
    const { rows } = await db.query(
      `update growth.handoffs set draft = $4 where ${SAME_NOTE} returning id`,
      [id, note.draft, note.research_brief_id, words],
    );
    if (!rows.length) throw new Refusal(NOTE_CHANGED);
    await record(db, "linkedin.edited", `Edited: ${note.title}`, "handoff", id, {});
  });
  return "Note saved";
}

/** Turns a LinkedIn note down, with the reason the agents learn from. The timetable does not write another one. */
export async function rejectNote(id: number, seen: string, reason: string): Promise<string> {
  const note = await openNote(id, seen);
  await tx(async (db) => {
    const { rows } = await db.query(
      `update growth.handoffs set status = 'dismissed', closed_at = now(), reject_reason = $4
       where ${SAME_NOTE} returning id`,
      [id, note.draft, note.research_brief_id, reason.trim().slice(0, 1000)],
    );
    if (!rows.length) throw new Refusal(NOTE_CHANGED);
    // The reason stays on the note alone, where an erasure finds it.
    await record(db, "linkedin.rejected", `Rejected: ${note.title}`, "handoff", id, {});
  });
  return "Note rejected";
}

/** The note was changed after the page was loaded. The old text may have gone out by now, so the person has to decide. */
const otherWords = (note: Handoff) =>
  new Refusal(
    `Not marked as sent: the note has changed since the page was loaded. If you sent other words, put them in with "Edit note" first. It now reads: "${(note.draft ?? "").replace(/\s+/g, " ").trim()}"`,
  );

/**
 * A person has sent the LinkedIn note by hand. The handoff closed as done is what counts as the touch
 * (contactedAtCompany with `notes`, and the retention rule's "last written to"); the person and company are dated too.
 *
 * A note without research may not be sent any more. With `alreadySent` a person says that such a note had gone out
 * before: that is only recorded, so no rule is checked. `seen` is the noteKey of what was on the screen: the record may
 * not hold words that the person never sent.
 */
export async function markNoteSent(
  id: number,
  seen: string,
  { alreadySent = false }: { alreadySent?: boolean } = {},
): Promise<string> {
  const handoff = await one<Handoff>(`select * from growth.handoffs where id = $1`, [id]);
  if (handoff && handoff.kind !== "linkedin_touch") {
    throw new Refusal("This is not a LinkedIn note.");
  }
  if (handoff?.status === "open" && noteKey(handoff) !== seen) throw otherWords(handoff);
  if (alreadySent) {
    if (handoff?.status === "open" && handoff.research_brief_id !== null)
      throw new Refusal("Research was done for this note. Use Mark as sent.");
  } else {
    const problem = handoff && (await noteProblems([handoff])).get(id);
    if (problem) {
      throw new Refusal(`This note must not be sent: ${problem}. Dismiss it instead.`);
    }
    if (handoff?.status === "open" && handoff.research_brief_id === null)
      throw new Refusal(NOTE_WITHOUT_RESEARCH);
    const fixes =
      handoff?.status === "open" ? (await noteWords(handoff, await getSettings())).fixes : [];
    if (fixes.length)
      throw new Refusal(`Not marked as sent. Change this first: ${fixes.join("; ")}`);
  }
  return tx(async (db) => {
    const { rows } = await db.query<Handoff>(
      `update growth.handoffs set status = 'done', closed_at = now()
       where ${SAME_NOTE} and (research_brief_id is null) = $4 returning *`,
      [id, handoff?.draft ?? null, handoff?.research_brief_id ?? null, alreadySent],
    );
    const note = rows[0];
    if (!note) {
      const { rows: open } = await db.query<Handoff>(
        `select * from growth.handoffs where id = $1 and status = 'open'`,
        [id],
      );
      throw open[0] ? otherWords(open[0]) : await alreadyClosed(db, id);
    }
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
    return alreadySent ? "Recorded as sent" : "Marked as sent";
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

/** Stops everything to the person who wrote. `why` says whether they asked for it or we decided it. */
export async function stopWriting(emailId: number, why: StopReason): Promise<string> {
  const { email, contact } = await received(emailId);
  const theirs = email.kind === "bounce" ? null : email.from_addr;
  const address = contact.email ?? theirs;
  if (!address) throw new Refusal("There is no email address on record to put on the list.");
  // Our own decision gives way to theirs, which nobody here can take back.
  if (
    contact.status === "unsubscribed" ||
    (contact.status === "do_not_contact" && why === "ours")
  ) {
    throw new Refusal("They are on the do-not-contact list already.");
  }
  // They may have written from another address than the one we wrote to: neither is to be used.
  const alias = theirs && normalizeEmail(theirs) !== normalizeEmail(address) ? theirs : null;
  if (why === "asked") {
    await stopContact(contact.id, address, "unsubscribed", TOLD);
    if (alias) await stopAddress(alias, TOLD);
    // As with every opt-out: whoever says no at a company says it for the company.
    await stopCompany(contact.company_id, contact.id, TOLD);
  } else {
    await stopContact(contact.id, address, "manual", "stopped in the admin panel");
    if (alias) await suppress("email", alias, "manual", "stopped in the admin panel");
  }
  const n = await dropFollowUps(email.id, contact.id);
  return `Nothing more will be sent to them.${dropped(n)}`;
}

/** Whether a message can be read as interest, which it is not yet. Not for someone who counts as having opted out. */
export const mayBeInterest = (
  kind: Email["kind"],
  classification: ReplyClass | null,
  status: ContactStatus,
) =>
  kind !== "bounce" &&
  !STOPPED.includes(status) &&
  !(classification === "interested" && ["interested", "bounced"].includes(status));

/**
 * Puts a message into To do as interest and says so on its record. Nothing is sent: the person who takes the to-do
 * writes, and what the sequence still held for them is withdrawn, because they have answered.
 */
async function takeAsInterest(email: Email, contact: Contact): Promise<void> {
  // A company that was closed over the wrong reading is open again; advanceCompanyStage leaves closed ones alone.
  const [reopened] = await q<{ name: string }>(
    `update growth.companies set stage = 'engaged', updated_at = now()
     where id = $1 and stage in ('lost', 'disqualified') returning name`,
    [contact.company_id],
  );
  if (reopened) {
    // As on the company page: a loss that was none does not stay in the figures.
    await q(
      `update growth.events set type = 'company.stage.undone'
       where type = 'company.stage' and ref_type = 'company' and ref_id = $1 and data->>'stage' = 'lost'`,
      [contact.company_id],
    );
    await logEvent(
      "company.reopened",
      `${reopened.name} is open again: someone there is interested`,
      {
        refType: "company",
        refId: contact.company_id,
        data: { stage: "engaged", reason: "A reply was corrected to interested in the Inbox" },
      },
    );
  }
  await q(
    `update growth.emails set status = 'cancelled', reject_reason = 'They are interested', updated_at = now()
     where contact_id = $1 and direction = 'out' and kind = 'sequence'
       and status in ('draft', 'blocked', 'pending_approval', 'approved')`,
    [contact.id],
  );
  // Read as an automatic note, it did not count as an answer.
  await q(`update growth.emails set kind = 'inbound' where id = $1 and kind = 'auto'`, [email.id]);
  await classify(email.id, "interested");
  await advanceCompanyStage(contact.company_id, "engaged");
  const open = await one(
    `select 1 from growth.handoffs
     where email_id = $1 and status = 'open' and kind in ('reply_needed', 'meeting') limit 1`,
    [email.id],
  );
  if (!open) {
    const company = await one<{ name: string }>(`select name from growth.companies where id = $1`, [
      contact.company_id,
    ]);
    await createHandoff({
      kind: "reply_needed",
      contact_id: contact.id,
      company_id: contact.company_id,
      email_id: email.id,
      title: `${contact.full_name ?? "Someone"} at ${company?.name ?? "a company"} is interested`,
      brief:
        "This message had been read differently, and a person corrected it. No answer has been drafted: read what they wrote and answer them.",
    });
  }
  await corrected(email, contact, "marked as interested", { classification: "interested" });
}

export async function markInterested(emailId: number): Promise<string> {
  const { email, contact } = await received(emailId);
  if (email.kind === "bounce") throw new Refusal(NOT_A_REPLY);
  if (STOPPED.includes(contact.status)) {
    throw new Refusal(
      "They count as having asked not to be contacted. That is corrected separately, or not at all.",
    );
  }
  if (!mayBeInterest(email.kind, email.classification, contact.status)) {
    throw new Refusal("They are marked as interested already.");
  }
  // An address that does not work stays marked so; the answer goes to the one they wrote from.
  if (contact.status !== "bounced") await setContactStatus(contact.id, "interested");
  await takeAsInterest(email, contact);
  return "Marked as interested. It is in To do for a person to answer; nothing was sent.";
}

/** What a person types to say that a message was no opt-out. */
export const NO_OPT_OUT_PHRASE = "this was no opt-out";

/** What stopCompany notes on a company when the opt-out came as a reply. */
const STOPPED_BY_REPLY = "Someone there asked not to be contacted (reply)";

/**
 * SQL: from when on what is on record can come from reading the message $1 as an opt-out. The inbox agent reads a
 * message that is stored; the rule for opt-outs acts first and stores the message as its last step, moments later.
 */
const READ_FROM = `(select m.created_at - case when exists (
    select 1 from growth.events v where v.type = 'reply.classified' and v.ref_type = 'email' and v.ref_id = m.id)
  then interval '0' else interval '1 minute' end from growth.emails m where m.id = $1)`;

/**
 * SQL: whether the entry `s` can come from that reading. One that is older was made for something else, such as an
 * earlier opt-out from the same address that nobody on record could be found for. When that one came only moments
 * before, the event about it tells.
 */
const BY_THIS_READING = `(s.reason = 'unsubscribed' and s.note = 'reply' and s.created_at >= ${READ_FROM}
  and not exists (
    select 1 from growth.events v join growth.emails m on m.id = $1
    where v.type = 'address.unsubscribed' and v.created_at >= ${READ_FROM} and v.created_at < m.created_at
      and v.data->>'domain' = split_part(s.value, '@', 2)))`;

/** The addresses that the reading of this message as an opt-out put on the list. */
const addressesOf = (email: Email, contact: Contact) => [
  ...new Set([contact.email, email.from_addr].flatMap((a) => (a ? [normalizeEmail(a)] : []))),
];

/**
 * Whether an opt-out came from somebody we cannot place, who answered none of our emails and named this person or the
 * company in their words (matchNamed in mail/inbound.ts).
 */
function namedByAnother(email: Email, contact: Contact, raw: RawMail): boolean {
  const [address, from] = [contact.email, email.from_addr].map((a) => normalizeEmail(a ?? ""));
  if (email.in_reply_to || !address || from === address) return false;
  const domain = emailDomain(address);
  const { addresses, domains } = namedIn(raw);
  return emailDomain(from) !== domain && (addresses.includes(address) || domains.includes(domain));
}

/**
 * Why an opt-out stands, or null when it rests on nothing but how this one message was read, by the inbox agent or by
 * the rule that looks for the words of an opt-out. The rule obeys in doubt, so "Don't send me a deck, call me" stops
 * somebody who is interested. Everything else is a real one or may be: a message that says nothing but that, a click
 * on the link, a second message, a complaint, a request about their data, or somebody here who was told.
 */
async function optOutProblem(email: Email, contact: Contact): Promise<string | null> {
  if (contact.status !== "unsubscribed") return "they have not opted out";
  if (email.classification !== "unsubscribe") {
    return "it is not this message that was read as an opt-out";
  }
  const raw: RawMail = {
    messageId: email.message_id,
    inReplyTo: email.in_reply_to,
    references: [],
    from: email.from_addr ?? "",
    fromName: "",
    to: email.to_addr ?? "",
    subject: email.subject,
    text: email.body_text,
    headers: {},
    date: email.received_at ?? email.created_at,
  };
  // The words of somebody else, who only named them, can be an advertisement whatever they say.
  if (onlyOptsOut(raw) && !namedByAnother(email, contact, raw)) return "their own words ask for it";
  if (needsPerson(raw) === "data") return "their message is about their data or a complaint";
  const seen = await one<{
    stops: number;
    by_reply: number;
    others: number;
    listed: number;
    shared: boolean;
  }>(
    `select
       (select count(*)::int from growth.events where ref_type = 'contact' and ref_id = $2
          and type in ('contact.unsubscribed', 'contact.complaint', 'contact.manual', 'contact.do_not_contact')) as stops,
       (select count(*)::int from growth.events where ref_type = 'contact' and ref_id = $2
          and type = 'contact.unsubscribed' and summary like '% unsubscribed (reply)') as by_reply,
       (select count(*)::int from growth.emails where (contact_id = $2 or lower(from_addr) = any($3)) and id <> $1
          and direction = 'in' and classification = 'unsubscribe') as others,
       (select count(*)::int from growth.suppressions s, unnest($3::text[]) a(email)
        where (s.kind = 'email' and s.value = a.email and not ${BY_THIS_READING})
          or (s.kind = 'domain' and ${domainCovered("s.value", "split_part(a.email, '@', 2)")})) as listed,
       exists (select 1 from growth.contacts where id <> $2 and lower(email) = any($3)) as shared`,
    [email.id, contact.id, addressesOf(email, contact)],
  );
  if (seen!.shared) return "the address they wrote from belongs to somebody else on record";
  if (seen!.stops !== 1 || seen!.by_reply !== 1 || seen!.others > 0 || seen!.listed > 0) {
    return "there is more on record than this message";
  }
  return null;
}

/**
 * Takes back an opt-out that was read into a message which was none. Only while nothing else points to
 * one (optOutProblem). Sequences do not start again; the person who takes the to-do answers.
 */
export async function correctOptOut(emailId: number): Promise<string> {
  const { email, contact } = await received(emailId);
  const problem = await optOutProblem(email, contact);
  if (problem) throw new Refusal(`The opt-out stands: ${problem}.`);
  const lifted = await tx(async (db) => {
    const { rows } = await db.query(
      `update growth.contacts set status = 'interested', next_step_at = null, updated_at = now()
       where id = $1 and status = 'unsubscribed' returning id`,
      [contact.id],
    );
    if (!rows.length) throw new Refusal("Their status changed just now. Reload the page.");
    await db.query(
      `delete from growth.suppressions s
       where s.kind = 'email' and s.value = any($2) and ${BY_THIS_READING}`,
      [email.id, addressesOf(email, contact)],
    );
    // The stop on the company goes with it, unless it is older, has another reason or somebody else there has objected.
    // Someone who is not on record can have done so too, even in the same minute: that shows in the event about their
    // stop or, when the company was stopped already, in the address on the list.
    const { rowCount } = await db.query(
      `update growth.companies c set outreach_stopped_at = null, outreach_stopped_reason = null, updated_at = now()
       where c.id = $2 and c.outreach_stopped_reason = $3 and c.outreach_stopped_at >= ${READ_FROM}
         and not exists (
           select 1 from growth.contacts k where k.company_id = c.id and k.id <> $4 and k.status = any($5))
         and not exists (
           select 1 from growth.events v where v.type = 'company.sequences_stopped' and v.ref_type = 'company'
             and v.ref_id = c.id and v.created_at >= ${READ_FROM}
             and v.data ? 'asked_by' and v.data->>'asked_by' is distinct from $4::int::text)
         and not exists (
           select 1 from growth.suppressions s where s.kind = 'email' and s.reason in ('unsubscribed', 'complaint')
             and s.created_at >= ${READ_FROM} and ${domainCovered("c.domain", "split_part(s.value, '@', 2)")})`,
      [email.id, contact.company_id, STOPPED_BY_REPLY, contact.id, STOPPED],
    );
    const { rows: company } = await db.query<{ stopped: boolean }>(
      `select outreach_stopped_at is not null as stopped from growth.companies where id = $1`,
      [contact.company_id],
    );
    return rowCount === 1 || !company[0]?.stopped;
  });
  // The rule for opt-outs asked somebody to read the message (askAboutData in mail/inbound.ts). That is done now.
  await q(
    `update growth.handoffs set status = 'dismissed', closed_at = now()
     where email_id = $1 and kind = 'review' and status = 'open' and run_id is null`,
    [email.id],
  );
  await takeAsInterest(email, contact);
  return `Corrected. Their message is in To do for a person to answer; nothing was sent.${
    lifted ? "" : " Outreach to their company stays stopped: see its page."
  }`;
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
  const company = await getCompany(contact.company_id);
  if (company?.outreach_stopped_at) {
    throw new Refusal(
      `Outreach to ${company.name} is stopped, so there is nothing to write. Their page says why.`,
    );
  }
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
