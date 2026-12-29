import "server-only";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { mailFailure } from "@/lib/admin/failure";
import { text } from "@/lib/admin/fields";
import { count, exactTime, plural } from "@/lib/admin/format";
import type { View } from "@/lib/admin/view";
import { senderProblems } from "@/lib/growth/compliance";
import type { Settings } from "@/lib/growth/settings";
import type {
  Company,
  Contact,
  Email,
  EmailStatus,
  GuardVerdict,
  Handoff,
  ResearchBrief,
} from "@/lib/growth/types";
import { ANSWERED, hasAnswer } from "../agents/inbox";
import { one, q, tx } from "../db";
import { checkRecipient, judgeStoredCopy } from "../guards";
import { disclosure, footer, threadSubject } from "../mail/compose";
import { heldByPlan, pausedWork, planHold } from "../mail/holds";
import { readMailboxes } from "../mail/mailboxes";
import {
  dailyCap,
  mailboxStart,
  mailboxTrouble,
  nextSendTime,
  unreadMail,
  type MailboxTrouble,
} from "../mail/sender";
import { hasSecret } from "../mail/unsubscribe";
import { lastTick } from "../orchestrator/api";
import { standstill, stoppedBy } from "../orchestrator/runner";
import { logFailure, redact } from "../redact";
import { briefForEmail, latestBrief } from "../store/briefs";
import { isSuppressed, normalizeEmail, suppress } from "../store/crm";
import {
  approvedAhead,
  approveEmail,
  approveWithText,
  bounceRate,
  countByStatus,
  dueToSend,
  findByMessageId,
  firstSent,
  getEmail,
  HOLD,
  holdFor,
  laterAnswer,
  mailboxUsage,
  notBefore,
  rejectEmail,
  reopenAnswerTasks,
  settleFailed,
  type ApproveOptions,
} from "../store/emails";
import { byVariant, type Breakdown } from "../store/metrics";
import { answersUnderWay } from "../store/runs";
import { getSettings } from "../store/settings";
import { anotherMessage, joined } from "../targets";
import { Refusal } from "./perform";
import { blockCompany, researchProblem, stopPerson } from "./pipeline";
import { pausedItself, tickIsLate } from "./scheduler";

/* The Outreach page: every email the system wants to send, what a person decides about it, and the state of sending. */

const DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------------------------------
// The lists

export const VIEWS = ["approval", "scheduled", "sent", "blocked", "failed", "rejected"] as const;
export type OutreachView = (typeof VIEWS)[number];

const STATUSES: Record<OutreachView, EmailStatus[]> = {
  approval: ["pending_approval"],
  scheduled: ["approved", "sending"],
  sent: ["sent", "bounced"],
  blocked: ["blocked"],
  failed: ["failed"],
  rejected: ["rejected", "cancelled"],
};

const ORDER: Record<OutreachView, string> = {
  // Someone who wrote to us is waiting; a follow-up has its day; a first email can wait longest.
  approval: "(e.kind = 'reply') desc, (e.step > 0) desc, e.created_at, e.id",
  scheduled: "(e.status = 'sending') desc, e.send_after nulls first, e.id",
  sent: "e.sent_at desc nulls last, e.id desc",
  blocked: "e.created_at, e.id",
  // What a person has set aside is over; it stays below what still waits for them.
  failed: "(e.settled_at is not null), e.updated_at desc, e.id desc",
  rejected: "e.updated_at desc, e.id desc",
};

/** The conditions a filter stands for. The values in the URL are only ever keys of these objects. */
const TOUCH = {
  first: "e.kind = 'sequence' and e.step = 0",
  "follow-up": "e.kind = 'sequence' and e.step > 0",
  answer: "e.kind = 'reply'",
};
const NO_WARNINGS =
  "(e.guard->>'ok')::boolean and jsonb_array_length(coalesce(e.guard->'warnings', '[]')) = 0";
const CHECK = { clean: NO_WARNINGS, warnings: `not coalesce(${NO_WARNINGS}, false)` };
const RESULT = {
  replied: "e.replied_at is not null",
  bounced: "e.status = 'bounced'",
  rehearsal: "e.transport = 'dry_run'",
};

export const EMAIL_FILTERS = {
  view: ["scheduled", "sent", "blocked", "failed", "rejected"],
  touch: Object.keys(TOUCH),
  check: Object.keys(CHECK),
  result: Object.keys(RESULT),
} as const;
export type EmailView = View<keyof typeof EMAIL_FILTERS>;

export const viewOf = (view: EmailView) => (view.filters.view ?? "approval") as OutreachView;

const FROM = `from growth.emails e
  left join growth.contacts k on k.id = e.contact_id
  left join growth.companies c on c.id = e.company_id`;

function where(view: EmailView): { sql: string; params: unknown[] } {
  const which = viewOf(view);
  const { touch, check, result } = view.filters;
  const parts = [
    "e.direction = 'out'",
    "e.status = any($1)",
    `($2 = '' or k.full_name ilike $3 or coalesce(k.email, e.to_addr) ilike $3 or c.name ilike $3
      or c.domain ilike $3 or e.subject ilike $3)`,
  ];
  if (touch) parts.push(TOUCH[touch as keyof typeof TOUCH]);
  if (check && which === "approval") parts.push(CHECK[check as keyof typeof CHECK]);
  if (result && which === "sent") parts.push(RESULT[result as keyof typeof RESULT]);
  return {
    sql: `where ${parts.join(" and ")}`,
    params: [STATUSES[which], view.q, `%${view.q.replace(/[\\%_]/g, "\\$&")}%`],
  };
}

/** An email with the whole records of the person and the company, as the checks need them. */
export interface EmailItem {
  email: Email;
  contact: Contact | null;
  company: Company | null;
}

async function withPeople(emails: Email[]): Promise<EmailItem[]> {
  if (!emails.length) return [];
  const [contacts, companies] = await Promise.all([
    q<Contact>(`select * from growth.contacts where id = any($1)`, [
      emails.map((e) => e.contact_id),
    ]),
    q<Company>(`select * from growth.companies where id = any($1)`, [
      emails.map((e) => e.company_id),
    ]),
  ]);
  return emails.map((email) => ({
    email,
    contact: contacts.find((k) => k.id === email.contact_id) ?? null,
    company: companies.find((c) => c.id === email.company_id) ?? null,
  }));
}

/** One page of a view, and how many emails are in it in all. */
export async function findEmails(view: EmailView): Promise<{ rows: EmailItem[]; total: number }> {
  const w = where(view);
  const [emails, total] = await Promise.all([
    q<Email>(`select e.* ${FROM} ${w.sql} order by ${ORDER[viewOf(view)]} limit $4 offset $5`, [
      ...w.params,
      view.perPage,
      view.offset,
    ]),
    one<{ n: number }>(`select count(*)::int as n ${FROM} ${w.sql}`, w.params),
  ]);
  // A mail server may quote a credential back. New errors are cleaned when they are stored, older ones were not.
  for (const e of emails) if (e.error) e.error = redact(e.error);
  return { rows: await withPeople(emails), total: total?.n ?? 0 };
}

/** How many emails are in each view. Under "failed" only those that a person has not set aside: the rest is over. */
export async function countViews(): Promise<Record<OutreachView, number>> {
  const [n, settled] = await Promise.all([
    countByStatus(),
    one<{ n: number }>(
      `select count(*)::int as n from growth.emails
       where direction = 'out' and status = 'failed' and settled_at is not null`,
    ),
  ]);
  n.failed = (n.failed ?? 0) - (settled?.n ?? 0);
  return Object.fromEntries(
    VIEWS.map((v) => [v, STATUSES[v].reduce((sum, s) => sum + (n[s] ?? 0), 0)]),
  ) as Record<OutreachView, number>;
}

/** Why approved emails wait although their time may have come, by email id: what a person has paused holds them. */
export async function heldEmails(
  items: EmailItem[],
  settings: Settings,
): Promise<Map<number, string>> {
  const approved = items.filter((i) => i.email.status === "approved" && i.company);
  if (!approved.length) return new Map();
  // Looked up once for the whole list: it is the same for every row.
  const paused = await pausedWork(settings);
  const why = await Promise.all(
    approved.map(({ email, company }) => planHold({ email, company: company! }, paused)),
  );
  return new Map(approved.flatMap(({ email }, i) => (why[i] ? [[email.id, why[i]]] : [])));
}

// ---------------------------------------------------------------------------------------------------------------------
// What a person sees of one draft

/**
 * A short print of an email's words, of where it goes and of the research it rests on, so that a decision is only taken
 * on what was on the screen.
 */
export const textKey = (
  e: Pick<Email, "subject" | "body_text" | "to_addr" | "research_brief_id">,
) =>
  createHash("sha256")
    .update(`${e.to_addr ?? ""}\n${e.research_brief_id ?? ""}\n${e.subject}\n${e.body_text}`)
    .digest("hex")
    .slice(0, 12);

/** Where an email goes: an answer to the address stored on it, any other to the one on record, as the sender does it. */
export const recipientOf = ({ email, contact }: EmailItem): string | null =>
  (email.kind === "reply" ? email.to_addr : null) ?? contact?.email ?? email.to_addr;

/** Whether a person changed the agent's text. A sent email holds the footer too, so the text may only contain it. */
export const wasEdited = (e: Pick<Email, "original_body" | "body_text">) =>
  e.original_body !== null && !e.body_text.includes(e.original_body);

/** What is added to a text when it is sent. The link is shown without its token: a click on it would unsubscribe. */
export function frame(item: EmailItem, settings: Settings) {
  const base = settings.sending.publicBaseUrl.replace(/\/+$/, "");
  return {
    opening: disclosure(
      settings,
      item.email.status === "approved" || item.email.status === "sending"
        ? item.email.approved_by
        : "person",
    ),
    footer: footer(
      settings,
      item.contact ?? { email_source: null, country: null },
      item.company ?? { country: null },
      `${base}/unsubscribe?t=…`,
      item.email.kind,
      item.email.kind === "reply" &&
        !!item.email.to_addr &&
        normalizeEmail(item.email.to_addr) !== normalizeEmail(item.contact?.email ?? ""),
    ),
  };
}

export interface Draft extends EmailItem {
  key: string;
  /** The subject as it will be sent: a follow-up goes out in the thread of the first email, under that subject. */
  subject: string;
  /** Whether the subject is that of the thread, so that a change to it would have no effect. */
  subjectFixed: boolean;
  opening: string | null;
  footer: string;
  /** What the agent told the person who approves. Drafts written before the agent kept a reason have none. */
  why: string | null;
  /** The time before which it is not sent, also when it is approved now: its own date or a hold on the person. */
  notBefore: Date | null;
  /** The research it was written with. For an answer without any of its own, the newest on the company. */
  brief: ResearchBrief | null;
  /**
   * For an answer: research on the company that is newer than the one it was written with. Only shown: the key and the
   * checks of the text stay with the research of its own.
   */
  newerBrief: ResearchBrief | null;
  /** The message this answers, for an answer. */
  answers: Email | null;
  /** What was written before, oldest first, without `answers`. */
  earlier: Email[];
  /** Why this may not be sent as things stand now, whatever the text says. Empty when it may. */
  stops: string[];
  /** What the rules in force now refuse in the text. It can be corrected. */
  fixes: string[];
  /** What is known now and was not when it was written. */
  news: string[];
  /** For an answer: the other address it could go to, when they wrote from another one than the one on record. */
  instead: AnswerAddress | null;
  /** For a first email or a follow-up: why no other can be written in its place, or null. */
  againProblem: string | null;
  /** For an answer: why no other can be asked for in its place, or null (see answerProblem). */
  answerProblem: string | null;
  /** Everything in againProblem or answerProblem stands in `stops` already, so the card need not say it twice. */
  againSaid: boolean;
  /** For an answer: why their company may not be researched now, or null. */
  researchProblem: string | null;
}

/** The emails that really went back and forth. */
const EXCHANGED: EmailStatus[] = ["sent", "bounced", "received"];

/** Everything needed to decide about drafts without opening another page. */
export async function describeDrafts(items: EmailItem[], settings: Settings): Promise<Draft[]> {
  if (!items.length) return [];
  const [exchanged, reasons] = await Promise.all([
    q<Email>(
      `select * from growth.emails where contact_id = any($1) and status = any($2)
       order by coalesce(sent_at, received_at, created_at), id`,
      [items.map((i) => i.email.contact_id), EXCHANGED],
    ),
    q<{ ref_id: number; why: string | null }>(
      `select distinct on (ref_id) ref_id, data->>'why' as why from growth.events
       where ref_type = 'email' and type in ('email.drafted', 'email.blocked') and ref_id = any($1)
       order by ref_id, id desc`,
      [items.map((i) => i.email.id)],
    ),
  ]);
  return Promise.all(
    items.map(async (item): Promise<Draft> => {
      const { email, company } = item;
      const isReply = email.kind === "reply";
      const thread = exchanged.filter((e) => e.contact_id === email.contact_id);
      const first = thread.find((e) => e.direction === "out" && e.status === "sent");
      const fixed = isFollowUp(email) && first !== undefined;
      const answers =
        (email.in_reply_to && thread.find((e) => e.message_id === email.in_reply_to)) || null;
      const why = reasons.find((r) => r.ref_id === email.id)?.why?.trim() || null;
      const [{ stops, fixes, warnings, addresses }, brief, newerBrief, other, noResearch] =
        await Promise.all([
          standing(item, settings),
          briefForEmail(email),
          newerResearch(email),
          isReply ? null : anotherMessage(item, settings, { emailId: email.id }),
          isReply && company ? researchProblem(company, settings) : null,
        ]);
      const earliest = notBefore(email, item.contact);
      const against = other ? other.stops : stops;
      return {
        ...item,
        key: textKey(email),
        subject: fixed ? threadSubject(first.subject, email.subject) : email.subject,
        subjectFixed: fixed,
        ...frame(item, settings),
        why,
        notBefore: earliest && earliest > new Date() ? earliest : null,
        brief,
        newerBrief,
        answers,
        earlier: thread.filter((e) => e !== answers),
        stops,
        fixes,
        news: warnings.filter((w) => !email.guard?.warnings.includes(w)),
        instead: addresses.find((a) => a.address !== normalizeEmail(email.to_addr ?? "")) ?? null,
        againProblem: other?.problem ?? null,
        answerProblem: isReply ? await answerProblem(item, settings, stops) : null,
        againSaid: against.length > 0 && against.every((r) => stops.includes(r)),
        researchProblem: noResearch,
      };
    }),
  );
}

/** The newest research on the company, when an answer was written with an older one. */
async function newerResearch(email: Email): Promise<ResearchBrief | null> {
  const own = email.research_brief_id;
  if (email.kind !== "reply" || own === null || email.company_id === null) return null;
  const latest = await latestBrief(email.company_id, email.contact_id);
  return latest && latest.id > own ? latest : null;
}

const isFollowUp = (e: Email) => e.kind !== "reply" && (e.step ?? 0) > 0;

// ---------------------------------------------------------------------------------------------------------------------
// The checks that run again

/** An address an answer may go to: the one on record, or the one they wrote from. The sender accepts no other. */
export interface AnswerAddress {
  address: string;
  /** Whether the message this answers came from it. */
  wrote: boolean;
}

function answerAddresses(contact: Contact, theirs: Email | null): AnswerAddress[] {
  const own = normalizeEmail(contact.email ?? "");
  const from =
    theirs?.direction === "in" && theirs.contact_id === contact.id
      ? normalizeEmail(theirs.from_addr ?? "")
      : "";
  return [
    ...(own ? [{ address: own, wrote: from === own }] : []),
    ...(from && from !== own ? [{ address: from, wrote: true }] : []),
  ];
}

interface Standing {
  /** Why it may not go to this person, whatever it says. */
  stops: string[];
  /** What the rules in force now refuse in the text. */
  fixes: string[];
  warnings: string[];
  /** What the rules say about the recipient. */
  verdict: GuardVerdict | null;
  /** For an answer: where it may go. */
  addresses: AnswerAddress[];
}

/**
 * Whether this email may be sent as things stand now, to this person and in these words. They may have answered or
 * opted out since it was written, and a claim in it may have been withdrawn. The sender looks at the same things.
 */
export async function standing(
  { email, contact, company }: EmailItem,
  settings: Settings,
): Promise<Standing> {
  if (!contact || !company) {
    return {
      stops: ["The person is no longer on record"],
      fixes: [],
      warnings: [],
      verdict: null,
      addresses: [],
    };
  }
  const isReply = email.kind === "reply";
  const stops: string[] = [];
  let recipient = contact;
  let addresses: AnswerAddress[] = [];
  if (isReply && contact.email) {
    const theirs = email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
    addresses = answerAddresses(contact, theirs);
    const to = normalizeEmail(email.to_addr ?? contact.email);
    if (!addresses.some((a) => a.address === to)) {
      stops.push(
        `The address on this answer (${to}) is neither the one on record nor the one they wrote from`,
      );
    }
    if (to !== normalizeEmail(contact.email)) {
      // The address it goes to is the one to judge. What is known about the other one says nothing about it, but an
      // objection from either of them counts.
      recipient = { ...contact, email: to, email_status: "unverified" };
      const why = await isSuppressed(contact.email);
      if (why) stops.push(`${contact.email}, the address on record, is suppressed (${why})`);
    }
    const later = await laterAnswer(email);
    if (later === "no") stops.push("They have said no since they wrote the message this answers");
    if (later === "unread") {
      stops.push(
        "They have written again since the message this answers, and nobody has read that yet. Read it in the Inbox first",
      );
    }
  }
  const [verdict, copy] = await Promise.all([
    checkRecipient({ contact: recipient, company }, email.step ?? 0, settings, { isReply }),
    judgeStoredCopy(email, { contact, company }, settings),
  ]);
  stops.unshift(...verdict.blocks);
  // The sender hands such an email back, whoever approved it.
  if (!isReply && email.research_brief_id === null) stops.push(NO_RESEARCH);
  // The sender drops an email that is out of step, so approving it would only look like sending it.
  if (!isReply && email.step !== null && email.step !== contact.sequence_step) {
    stops.push(
      email.step < contact.sequence_step
        ? "This email has already been sent"
        : "The email before this one has not been sent",
    );
  }
  return {
    stops,
    fixes: copy.blocks,
    warnings: [...verdict.warnings, ...copy.warnings],
    verdict,
    addresses,
  };
}

export const ANSWER_COMING = "Another answer to this message is on its way already.";

/**
 * Why no other answer can be asked for now in place of this one, which waits or was turned down, in a sentence, or null.
 * The actions and the pages that offer it ask here, so no button leads to a refusal. Whoever wrote to us counts as
 * "replied" or "interested", which rightly ends the first emails and follow-ups, so an answer is judged as it is before
 * an approval and not by wayTo. What stands against it for good comes first. `stops` are those of standing(), where they
 * are known.
 */
export async function answerProblem(
  item: EmailItem,
  settings: Settings,
  stops?: string[],
): Promise<string | null> {
  const { email } = item;
  const because = (...why: string[]) => `No other answer can be written: ${joined(why)}.`;
  const against = stops ?? (await standing(item, settings)).stops;
  if (against.length) return because(...against);
  const theirs = email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  if (theirs?.direction !== "in")
    return "The message this answers is not on record, so no other answer is written.";
  if (!theirs.classification || !ANSWERED.includes(theirs.classification))
    return "No answer is written to a message that was read like this one.";
  if (await hasAnswer(theirs, email.id))
    return "There is another answer to this message already. It is under Outreach.";
  if ((await answersUnderWay([theirs.id])).size) return ANSWER_COMING;
  const held = settings.agents.inbox.enabled
    ? await standstill(settings)
    : "The inbox agent is switched off in Settings";
  return held && because(held);
}

/** It does not say to ask again: that is not possible for everybody, and the card says whether it is. */
const NO_RESEARCH = "No research was done for this message";

/** Throws when an email may not be sent as it stands. */
function insist({ stops, fixes }: Pick<Standing, "stops" | "fixes">) {
  if (stops.length) throw new Refusal(`This may not be sent: ${stops.join("; ")}`);
  if (fixes.length) throw new Refusal(`Not approved. Change this first: ${fixes.join("; ")}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Decisions

const DECIDED: Partial<Record<EmailStatus, string>> = {
  pending_approval: "This draft is waiting for approval; decide it under Needs approval.",
  approved: "This email has been approved already. It is under Scheduled.",
  sending: "This email is being sent at this moment, so it cannot be changed or stopped.",
  sent: "This email has been sent already.",
  bounced: "This email has been sent already, and it bounced.",
  failed: "Sending this email failed. It is under Failed.",
  rejected: "This email has been rejected already.",
  cancelled: "This email has been withdrawn already. The reason is under Rejected.",
  blocked: "This draft is blocked by a rule. It is under Blocked.",
};

/** What a person can still turn down as a draft. An approval is taken back in its own way, with "Do not send". */
export const OPEN_DRAFTS: EmailStatus[] = ["pending_approval", "blocked"];

export async function mustBe(id: number, statuses: EmailStatus[]): Promise<EmailItem> {
  const email = await getEmail(id);
  if (!email || email.direction !== "out") throw new Refusal("This email no longer exists.");
  if (!statuses.includes(email.status)) throw decided(email);
  return (await withPeople([email]))[0];
}

export const decided = (email: Email | null) =>
  new Refusal((email && DECIDED[email.status]) ?? "This email has been decided already.");

export const CHANGED =
  "The text or the address has changed since this page was loaded. Read it again, then decide.";

/**
 * When an approved email may leave: at once for an answer, in the recipient's next working hours for the rest. A
 * pause that is already on it or on the person (they are away) is kept.
 */
function sendTime({ email, contact, company }: EmailItem, settings: Settings): Date {
  const from = new Date(Math.max(Date.now(), notBefore(email, contact)?.getTime() ?? 0));
  if (email.kind === "reply") return from;
  return nextSendTime(settings, contact?.country ?? company?.country ?? null, from);
}

/** What keeps an approved email from leaving, in a sentence, or null. */
export function heldBack(settings: Settings, isDemo: boolean): string | null {
  if (isDemo) return "It belongs to the demo data, so it is never sent.";
  if (settings.killSwitch) return "The kill switch is on, so it waits until that is off.";
  if (settings.sending.mode === "off") return "Sending is off, so it waits until you turn it on.";
  if (settings.sending.mode === "dry_run")
    return "Sending is a dry run: it is marked as sent and nothing leaves.";
  return null;
}

/** How many emails the mailboxes may send today between them. */
async function capToday(settings: Settings): Promise<number> {
  const now = new Date();
  const caps = await Promise.all(
    readMailboxes().mailboxes.map(async ({ address }) =>
      dailyCap(settings, now, await mailboxStart(address)),
    ),
  );
  return caps.reduce((sum, cap) => sum + cap, 0);
}

/** Said after an approval while no first email or follow-up may leave: the line at the top of the page names the mailbox. */
async function heldForMail(settings: Settings): Promise<string | null> {
  if (settings.sending.mode !== "live" || !(await unreadMail())) return null;
  return "Mail to us lies unread, so it waits until every mailbox has been read. The top of this page says more.";
}

async function confirmation(approved: EmailItem, settings: Settings): Promise<string> {
  // Read again: the approval keeps a later date that was stored since the page was read, such as that of an absence.
  const [item] = await withPeople([(await getEmail(approved.email.id)) ?? approved.email]);
  const when = sendTime(item, settings);
  const { email, company } = item;
  const held = heldBack(settings, company?.is_demo ?? false);
  if (held) return `Approved. ${held}`;
  const paused = company && (await heldByPlan({ email, company }, settings));
  if (paused) return `Approved. ${paused}, so it waits until that is changed.`;
  // An answer takes its turn before everything. The rest can be days behind the time that was worked out for it.
  if (email.kind !== "reply") {
    const unread = await heldForMail(settings);
    if (unread) return `Approved. ${unread}`;
    const [ahead, cap] = await Promise.all([approvedAhead(email.id), capToday(settings)]);
    if (cap > 0 && ahead > cap)
      return `Approved. It goes out from ${exactTime(when, settings.timezone)}, as the daily limit allows; ${count(ahead)} are ahead of it.`;
  }
  if (when.getTime() - Date.now() < 60_000) return "Approved. It goes out within minutes.";
  return `Approved. It goes out from ${exactTime(when, settings.timezone)}.`;
}

/** What the inbox agent writes into a task when its answer leaves something open (agents/inbox.ts). */
const LEFT_OPEN = "Still to be answered by a person:";

/** Why the task about a message is not over once the answer to it is approved, or null. */
function stillOpen(task: Pick<Handoff, "kind" | "brief">, read: Email["classification"]) {
  if (task.brief.includes(LEFT_OPEN)) return "part of their message is still for you to answer";
  if (task.kind === "meeting") return "the call is still to be arranged";
  if (read === "referral") return "you decide whether to write to the colleague they named";
  return null;
}

/**
 * Approves an email with `approve` and closes the Inbox task its answer was drafted for, or does neither. Tasks that
 * were raised about the same message for another reason (a complaint, a data request) hold no draft and are left alone.
 * Returns null when the email had been decided by somebody else, otherwise what to say about the task.
 */
async function approveWithTask(
  { email }: EmailItem,
  approve: (o: ApproveOptions) => Promise<boolean>,
): Promise<string | null> {
  // The address was judged with the text, so an approval holds for that address only.
  const to = email.to_addr;
  if (email.kind !== "reply" || !email.in_reply_to) return (await approve({ to })) ? "" : null;
  const lost = new Error("decided elsewhere");
  try {
    return await tx(async (db) => {
      const { rows } = await db.query<Handoff & { read: Email["classification"] }>(
        `select h.*, m.classification as read from growth.handoffs h join growth.emails m on m.id = h.email_id
         where m.message_id = $1 and m.direction = 'in' and h.status = 'open' and h.draft is not null
           and h.kind in ('reply_needed', 'meeting') order by h.id for update of h`,
        [email.in_reply_to],
      );
      const open = rows.map((task) => stillOpen(task, task.read));
      for (const [i, task] of rows.entries()) {
        if (open[i]) continue;
        await db.query(
          `update growth.handoffs set status = 'done', closed_at = now() where id = $1`,
          [task.id],
        );
        await db.query(
          `insert into growth.events (type, summary, ref_type, ref_id, data)
           values ('handoff.closed', $1, 'handoff', $2, $3::jsonb)`,
          [
            `Answered: ${task.title}`.slice(0, 500),
            task.id,
            JSON.stringify({ outcome: "answered", answer_id: email.id }),
          ],
        );
      }
      // On the same connection: with one more each, a few approvals at once could wait for each other for good.
      if (!(await approve({ to, db }))) throw lost;
      const why = open.find((reason) => reason !== null);
      if (why) return ` The task in the Inbox stays open: ${why}.`;
      return rows.length ? " Its task in the Inbox is closed." : "";
    });
  } catch (err) {
    if (err === lost) return null;
    throw err;
  }
}

const OPEN_AGAIN = "The task about their message is open again in the Inbox.";

/**
 * Opens the task again that approving an answer had closed: they wrote to us and now get no answer, so a person has to
 * see them. The approval may be a while ago: the sender blocks or fails an answer too, and it is turned down after that.
 */
export const reopenTask = async ({ id, kind }: Email): Promise<boolean> =>
  kind === "reply" && (await reopenAnswerTasks([id])) > 0;

/** Approves a draft as it stands. `seen` is the textKey of what the person read. */
export const approveDraft = async (id: number, seen: string): Promise<string> =>
  (await approveAsRead(id, seen)).said;

/** The same, with everything that is still to be checked in the text. The row under Scheduled shows what is stored. */
async function approveAsRead(
  id: number,
  seen: string,
): Promise<{ said: string; warnings: string[] }> {
  const settings = await getSettings();
  const item = await mustBe(id, ["pending_approval"]);
  if (textKey(item.email) !== seen) throw new Refusal(CHANGED);
  const now = await standing(item, settings);
  insist(now);
  const stored = item.email.guard?.warnings ?? [];
  const warnings = [...new Set([...stored, ...now.warnings])];
  const when = sendTime(item, settings);
  // Only one approval can win here: the statement changes a row that is still waiting, or nothing.
  const task = await approveWithTask(item, async (o) => {
    if (now.warnings.every((w) => stored.includes(w))) return approveEmail(id, item.email, when, o);
    // What the checks found since it was written is stored with the approval or not at all: the sender may take the
    // email up at once, and what it stores then must not be written over.
    const both = async (db: PoolClient) => {
      if (!(await approveEmail(id, item.email, when, { ...o, db }))) return false;
      await db.query(
        `update growth.emails set guard =
           coalesce(guard, '{"ok":true,"blocks":[]}') || jsonb_build_object('warnings', $2::jsonb) where id = $1`,
        [id, JSON.stringify(warnings)],
      );
      return true;
    };
    return o.db ? both(o.db) : tx(both);
  });
  if (task === null) {
    const latest = await getEmail(id);
    // Still waiting means that the text, the address or the research was changed, not that somebody has decided.
    throw latest?.status === "pending_approval" ? new Refusal(CHANGED) : decided(latest);
  }
  return { said: `${await confirmation(item, settings)}${task}`, warnings };
}

/**
 * Saves a person's text and approves it, in one step or not at all. It passes the same checks as the agent's text. The
 * agent's own words stay in original_body for the coach. This is also the way out for a blocked draft, once the cause
 * is gone.
 */
export async function approveEdited(
  id: number,
  seen: string,
  text: { subject: string; body: string },
): Promise<string> {
  const settings = await getSettings();
  const item = await mustBe(id, ["pending_approval", "blocked"]);
  const { email } = item;
  if (textKey(email) !== seen) throw new Refusal(CHANGED);

  const fixed = isFollowUp(email) && (await firstSent(email.contact_id!)) !== null;
  const subject = fixed ? email.subject : text.subject.replace(/\s+/g, " ").trim();
  const body = text.body.trim();
  const same = subject === email.subject && body === email.body_text;
  if (same && email.status !== "blocked") {
    const { said, warnings } = await approveAsRead(id, seen);
    return `${said}${toCheck(warnings)}`;
  }

  const now = await standing({ ...item, email: { ...email, subject, body_text: body } }, settings);
  insist(now);
  // The second reading was done by a model and is not repeated here, so its refusal stands for the text it read.
  const reviewer = email.guard?.blocks.filter((b) => b.startsWith("Reviewer:")) ?? [];
  if (same && reviewer.length)
    throw new Refusal(`Not approved. The second reading refused this text: ${reviewer.join("; ")}`);

  const guard: GuardVerdict = {
    ok: true,
    blocks: [],
    warnings: now.warnings,
    policy: now.verdict?.policy,
    needsReview: now.verdict?.needsReview,
  };
  const when = sendTime(item, settings);
  const task = await approveWithTask(item, (o) =>
    approveWithText(id, email, { subject, body, guard, sendAfter: when }, o),
  );
  if (task === null) {
    const latest = await getEmail(id);
    // Still waiting means that a colleague has replaced the text, not that they have decided.
    if (latest && ["pending_approval", "blocked"].includes(latest.status))
      throw new Refusal(CHANGED);
    throw decided(latest);
  }
  return `${await confirmation(item, settings)}${task}${toCheck(now.warnings)}`;
}

/**
 * What a text approved from the form still asks a person to look at. No card has shown what the checks say about their
 * own words. The row under Scheduled has the same from guard.warnings.
 */
const toCheck = (warnings: string[]) =>
  warnings.length
    ? ` Check this: ${joined([...new Set(warnings)])}. Until it is sent it is under Scheduled, where "Do not send" stops it.`
    : "";

/** Sends an answer to the other of the two addresses the person is known by. It still waits for approval after that. */
export async function setAnswerAddress(id: number, seen: string, to: string): Promise<string> {
  const { email, contact, company } = await mustBe(id, ["pending_approval", "blocked"]);
  if (textKey(email) !== seen) throw new Refusal(CHANGED);
  if (email.kind !== "reply" || !contact) {
    throw new Refusal("Only an answer to a message can go to another address.");
  }
  const address = normalizeEmail(to);
  const theirs = email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  const known = answerAddresses(contact, theirs);
  if (!known.some((a) => a.address === address)) {
    throw new Refusal(
      "An answer goes to the address on record or to the one they wrote from, and nowhere else.",
    );
  }
  if (await isSuppressed(address, company?.domain)) {
    throw new Refusal(`${address} is on the do-not-contact list, so nothing is sent there.`);
  }
  const other = known.find((a) => a.address !== address);
  const wrote = known.find((a) => a.wrote)?.address === address;
  const warnings = [
    // The agent's sentence about where the answer goes would be wrong from here on.
    ...(email.guard?.warnings ?? []).filter((w) => !w.startsWith("The answer goes to ")),
    ...(other
      ? [
          wrote
            ? `The answer goes to ${address}, the address they wrote from; the address on record is ${other.address}`
            : `The answer goes to ${address}, the address on record; they wrote from ${other.address}`,
        ]
      : []),
  ];
  const row = await one(
    `update growth.emails set to_addr = $2, guard = $3::jsonb, updated_at = now()
     where id = $1 and status = $4 and to_addr is not distinct from $5 returning id`,
    [
      id,
      address,
      JSON.stringify({ ...(email.guard ?? { ok: true, blocks: [] }), warnings }),
      email.status,
      email.to_addr,
    ],
  );
  if (!row) throw new Refusal(CHANGED);
  return `The answer goes to ${address}. It is sent once you approve it.`;
}

/** What else a person wants when they turn an email down: nothing, or never to write to them or their company again. */
export const STOPS = ["none", "person", "company"] as const;
export type Stop = (typeof STOPS)[number];

/** Rejects a draft, or discards a blocked one, with the reason the agent and the coach learn from. */
export async function rejectDraft(
  id: number,
  reason: string,
  stop: Stop = "none",
): Promise<string> {
  const item = await mustBe(id, OPEN_DRAFTS);
  mayStop(item, stop);
  if (!(await rejectEmail(id, reason, OPEN_DRAFTS))) throw decided(await getEmail(id));
  const said = item.email.status === "blocked" ? "Draft discarded" : "Draft rejected";
  if (stop !== "none") return `${said}. ${await stopToo(item, stop)}`;
  return (await reopenTask(item.email)) ? `${said}. ${OPEN_AGAIN}` : said;
}

function mayStop({ contact, company }: EmailItem, stop: Stop) {
  if ((stop === "person" && !contact) || (stop === "company" && !company)) {
    throw new Refusal(
      "They are no longer on record, so there is nobody to stop. Choose only this email.",
    );
  }
}

/** Puts the person or the company on the do-not-contact list, after the email itself has been turned down. */
async function stopToo({ email, contact, company }: EmailItem, stop: Stop): Promise<string> {
  const listed = async () => {
    try {
      return stop === "company"
        ? await blockCompany(company!.id, "ours")
        : await stopPerson(contact!.id, "ours");
    } catch (err) {
      if (err instanceof Refusal) return err.message; // they were on the list already
      throw err;
    }
  };
  try {
    const said = await listed();
    // Whoever wrote to us may be known by a second address, which neither the record nor the domain covers.
    if (email.kind === "reply" && contact) {
      const theirs = email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
      for (const { address } of answerAddresses(contact, theirs)) {
        if (!(await isSuppressed(address)))
          await suppress("email", address, "manual", "stopped by a person in the panel");
      }
    }
    return said;
  } catch (err) {
    logFailure("[admin] stopping a contact after a rejection failed", err);
    throw new Refusal(
      "The email will not be sent, but adding them to the do-not-contact list failed. Do that on the company's page in Pipeline.",
    );
  }
}

export const CANCELLED = "Cancelled by a person before it was sent";

/** Takes an approved email back before it is sent. The store files it as rejected, so it can never be due again. */
export async function cancelScheduled(
  id: number,
  reason: string,
  stop: Stop = "none",
): Promise<string> {
  const item = await mustBe(id, ["approved"]);
  mayStop(item, stop);
  if (!(await rejectEmail(id, reason || CANCELLED, ["approved"])))
    throw decided(await getEmail(id));
  const said = "Cancelled. It will not be sent.";
  if (stop !== "none") return `${said} ${await stopToo(item, stop)}`;
  return (await reopenTask(item.email)) ? `${said} ${OPEN_AGAIN}` : said;
}

/** Whether a failed email certainly never left. An interrupted send has a time of sending, because it may have. */
export const neverLeft = (e: Email) => e.status === "failed" && e.sent_at === null;

/** Puts an email that could not be sent back in front of a person, who can approve it again, change it or reject it. */
export async function reopenFailed(id: number): Promise<string> {
  const { email } = await mustBe(id, ["failed"]);
  if (!neverLeft(email))
    throw new Refusal("This email may have arrived, so it is not sent a second time.");
  const row = await one<Email>(
    `update growth.emails set status = 'pending_approval', approved_by = null, approved_body = null, error = null,
       attempts = 0, from_addr = null, transport = null, message_id = null, settled_at = null,
       -- An absence note moves no email that has failed, so the hold on the person is put on it here.
       send_after = greatest(send_after, ${HOLD}), updated_at = now()
     where id = $1 and status = 'failed' and sent_at is null returning *`,
    [id],
  );
  if (!row) throw decided(await getEmail(id));
  const [item] = await withPeople([row]);
  const settings = await getSettings();
  // An approval would be refused for these, so none is asked for.
  const { stops } = await standing(item, settings);
  if (stops.length)
    return `It waits under Needs approval again, but it may not be sent: ${joined(stops)}. Its card there says what you can do.`;
  const hold = holdFor(item.email, item.contact);
  if (hold && hold > new Date()) {
    return `It waits under Needs approval again. Once you approve it there, it goes out from ${exactTime(sendTime(item, settings), settings.timezone)}.`;
  }
  return "It waits under Needs approval again. It is sent once you approve it there.";
}

/** A person has looked at a failed email and closes it, so that it no longer counts as waiting for them. */
export async function setAside(id: number): Promise<string> {
  const { email } = await mustBe(id, ["failed"]);
  if (!(await settleFailed(id))) throw new Refusal("This email has been set aside already.");
  const said = "Set aside. It no longer counts as waiting for you.";
  return neverLeft(email) && (await reopenTask(email)) ? `${said} ${OPEN_AGAIN}` : said;
}

// ---------------------------------------------------------------------------------------------------------------------
// Rejecting several drafts at once. Each approval is given for one email that was read, so there is no such way for it.

/** More than this is not a morning's queue; the rest is offered again after the first lot. */
const MAX_TOGETHER = 100;

export interface DraftRef {
  id: number;
  key: string;
}
export const refOf = (email: Email): DraftRef => ({ id: email.id, key: textKey(email) });

/** Rejects the drafts that were selected on the screen, all with one reason, each only if it is unchanged. */
export async function rejectSelected(refs: DraftRef[], reason: string): Promise<string> {
  let rejected = 0;
  let reopened = 0;
  for (const { id, key } of refs.slice(0, MAX_TOGETHER)) {
    const email = await getEmail(id);
    if (
      !email ||
      !OPEN_DRAFTS.includes(email.status) ||
      email.direction !== "out" ||
      textKey(email) !== key
    )
      continue;
    if (!(await rejectEmail(id, reason, OPEN_DRAFTS))) continue;
    rejected += 1;
    if (await reopenTask(email)) reopened += 1;
  }
  const left = refs.length - rejected;
  if (!rejected)
    throw new Refusal("None was rejected: they have been decided already, or something changed.");
  return [
    `${plural(rejected, "draft", "drafts")} rejected.`,
    left > 0 &&
      `${plural(left, "draft was", "drafts were")} left: decided or changed by somebody else.`,
    reopened > 0 && `${plural(reopened, "task is", "tasks are")} open again in the Inbox.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** "12:ab34...,13:cd56...": one hidden field, because the number of drafts varies. */
const draftRefs = z
  .string({ error: "Select at least one draft" })
  .max(5000, `Decide about ${MAX_TOGETHER} at a time`)
  .regex(/^\d{1,10}:[0-9a-f]{12}(,\d{1,10}:[0-9a-f]{12})*$/, "Reload the page and try again")
  .transform((v) =>
    v.split(",").map((pair): DraftRef => {
      const [draft, key] = pair.split(":");
      return { id: Number(draft), key };
    }),
  )
  .refine((refs) => refs.length <= MAX_TOGETHER, `Decide about ${MAX_TOGETHER} at a time`);

/** How the drafts go into that field. */
export const packRefs = (refs: DraftRef[]) => refs.map((d) => `${d.id}:${d.key}`).join(",");

export const rejectSelectedSpec = {
  input: z.object({ drafts: draftRefs, reason: text(500, "a reason") }),
  run: ({ drafts, reason }: { drafts: DraftRef[]; reason: string }) =>
    rejectSelected(drafts, reason),
};

// ---------------------------------------------------------------------------------------------------------------------
// The state of sending

export interface SendingState {
  mode: Settings["sending"]["mode"];
  /** Why nothing is sent although sending is on or could be: what is missing from the setup. */
  problems: string[];
  /** The kill switch or demo data, in words, or null. */
  stopped: string | null;
  /** The addresses only. The records they come from hold passwords and stay in this function. */
  mailboxes: { address: string; sent: number; last: Date | null; cap: number }[];
  /** Mailboxes that cannot send or cannot be read at the moment. */
  trouble: Awaited<ReturnType<typeof mailboxTrouble>>;
  /** No mailbox is set up, and the line in `mailboxes` stands for the dry run. */
  rehearsal: boolean;
  bounces: { sent: number; bounced: number; rate: number };
  /** When sending switched itself off because of bounces, and nobody has turned it on since. */
  paused: { at: Date; why: string } | null;
  /** Approved emails that can be sent; demo ones are counted apart because they never are. */
  waiting: {
    due: number;
    total: number;
    demo: number;
    next: Date | null;
    /** Of those that are not demo: answers that are due, and first emails and follow-ups, due or not. */
    answersDue: number;
    cold: number;
  };
  /** Why first emails and follow-ups wait although sending is live, or null: mail has not been read. */
  unread: string | null;
  /** Why none of the due emails goes out although sending works, or null: their campaign or segment is paused. */
  heldByPlan: string | null;
  /** The scheduler has not called for a quarter of an hour, so nothing goes out by itself. */
  schedulerLate: boolean;
}

/** The address the sender uses for a dry run without a mailbox (mail/sender.ts). */
const REHEARSAL = "rehearsal@outreach.invalid";

export async function sendingState(settings: Settings, now = new Date()): Promise<SendingState> {
  const { mode } = settings.sending;
  const config = readMailboxes();
  const rehearsal = mode === "dry_run" && !config.mailboxes.length;
  const addresses = rehearsal ? [REHEARSAL] : config.mailboxes.map((m) => m.address);
  // The sender counts the last 24 hours, not the calendar day.
  const since = new Date(now.getTime() - DAY);
  const [stopped, mailboxes, bounces, pause, waiting, tick, trouble] = await Promise.all([
    stoppedBy(settings),
    Promise.all(
      addresses.map(async (address) => ({
        address,
        ...(await mailboxUsage(address, since)),
        // As the sender counts: each mailbox warms up from its own first email, and a rehearsal from the date alone.
        cap: dailyCap(settings, now, mode === "dry_run" ? undefined : await mailboxStart(address)),
      })),
    ),
    bounceRate(7),
    pausedItself(settings),
    one<SendingState["waiting"]>(
      `select count(*) filter (where not c.is_demo and coalesce(e.send_after, now()) <= now())::int as due,
         count(*) filter (where not c.is_demo)::int as total,
         count(*) filter (where c.is_demo)::int as demo,
         min(coalesce(e.send_after, now())) filter (where not c.is_demo) as next,
         count(*) filter (where not c.is_demo and e.kind = 'reply'
           and coalesce(e.send_after, now()) <= now())::int as "answersDue",
         count(*) filter (where not c.is_demo and e.kind <> 'reply')::int as cold
       from growth.emails e join growth.companies c on c.id = e.company_id
       where e.direction = 'out' and e.status = 'approved'`,
    ),
    lastTick(),
    mailboxTrouble(),
  ]);

  const problems = senderProblems(settings).map((p) => p.replace(/^Settings: t/, "T"));
  if (!hasSecret())
    problems.push("GROWTH_SECRET is not set, so unsubscribe links cannot be signed");
  if (config.problem) problems.push(config.problem);
  else if (!config.mailboxes.length)
    problems.push("No mailbox is configured. Set OUTREACH_MAILBOXES");

  return {
    mode,
    problems,
    stopped,
    mailboxes,
    trouble: trouble.map((t) => ({ ...t, reason: mailFailure(redact(t.reason)) })),
    rehearsal,
    bounces,
    paused: pause,
    waiting: waiting ?? { due: 0, total: 0, demo: 0, next: null, answersDue: 0, cold: 0 },
    unread: await unreadHold(settings, trouble),
    heldByPlan: waiting?.due ? await holdOnAllDue(settings) : null,
    schedulerLate: tickIsLate(tick, now),
  };
}

/**
 * Why no first email or follow-up leaves although sending is live, or null: an opt-out may lie in mail that has not been
 * read (mail/sender.ts). A mailbox that the list of troubles says cannot be read is not named a second time. Trouble with
 * sending explains nothing here, so it leaves the reason in place.
 */
export async function unreadHold(
  settings: Settings,
  trouble: Pick<MailboxTrouble, "address" | "side">[],
): Promise<string | null> {
  // With the kill switch on nothing is read or sent, and that is said by itself.
  if (settings.sending.mode !== "live" || settings.killSwitch) return null;
  const why = await unreadMail();
  if (!why) return null;
  // The sender writes "<what waits>: <address> <what about it>; <address> <what about it>".
  const colon = why.indexOf(": ");
  if (colon < 0) return why;
  const others = why
    .slice(colon + 2)
    .split("; ")
    .filter((part) => !trouble.some((t) => t.side === "read" && part.startsWith(`${t.address} `)));
  const what = why.slice(0, colon);
  return others.length ? `${what}: ${others.join("; ")}` : what;
}

/** How far down the due emails the sender looks past those that are held (mail/sender.ts). */
const MAX_LOOKUP = 1000;
const LOOKUP_PAGE = 100;

/** Why none of the due emails may go, or null when one of them may: the sender looks past those that are held. */
async function holdOnAllDue(settings: Settings): Promise<string | null> {
  const paused = await pausedWork(settings);
  let first: string | null = null;
  for (let offset = 0; offset < MAX_LOOKUP; offset += LOOKUP_PAGE) {
    const rows = await dueToSend(LOOKUP_PAGE, { offset });
    for (const item of rows) {
      const why = await planHold(item, paused);
      if (!why) return null;
      first ??= why;
    }
    if (rows.length < LOOKUP_PAGE) break;
  }
  return first;
}

export const RESULT_DAYS = 90;
/** People per variant below which a difference says nothing: the same bar as the coach's (agents/coach.ts). */
export const ENOUGH_TO_COMPARE = 100;

/** First emails of the last 90 days by the approach they took. */
export function variantResults(now = new Date()): Promise<Breakdown[]> {
  return byVariant(new Date(now.getTime() - RESULT_DAYS * DAY), now);
}
