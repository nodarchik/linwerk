import "server-only";
import { createHash } from "node:crypto";
import { exactTime, plural } from "@/lib/admin/format";
import type { View } from "@/lib/admin/view";
import { senderProblems } from "@/lib/growth/compliance";
import type { Settings } from "@/lib/growth/settings";
import type {
  Company,
  Contact,
  Email,
  EmailStatus,
  GuardVerdict,
  Signal,
} from "@/lib/growth/types";
import { one, q } from "../db";
import { checkEmailCopy, checkRecipient } from "../guards";
import { disclosure, footer } from "../mail/compose";
import { readMailboxes } from "../mail/mailboxes";
import { dailyCap, nextSendTime } from "../mail/sender";
import { hasSecret } from "../mail/unsubscribe";
import { lastTick } from "../orchestrator/api";
import { stoppedBy } from "../orchestrator/runner";
import {
  approveEmail,
  bounceRate,
  countByStatus,
  editEmail,
  findByMessageId,
  firstSent,
  getEmail,
  mailboxUsage,
  rejectEmail,
} from "../store/emails";
import { byVariant, type Breakdown } from "../store/metrics";
import { getSettings } from "../store/settings";
import { Refusal } from "./perform";
import { tickIsLate } from "./scheduler";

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
  failed: "e.updated_at desc, e.id desc",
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
  return { rows: await withPeople(emails), total: total?.n ?? 0 };
}

export async function countViews(): Promise<Record<OutreachView, number>> {
  const n = await countByStatus();
  return Object.fromEntries(
    VIEWS.map((v) => [v, STATUSES[v].reduce((sum, s) => sum + (n[s] ?? 0), 0)]),
  ) as Record<OutreachView, number>;
}

// ---------------------------------------------------------------------------------------------------------------------
// What a person sees of one draft

/** A short print of the words of an email, so that a decision is only taken on the text that was on the screen. */
export const textKey = (e: Pick<Email, "subject" | "body_text">) =>
  createHash("sha256").update(`${e.subject}\n${e.body_text}`).digest("hex").slice(0, 12);

/** Whether a person changed the agent's text. A sent email holds the footer too, so the text may only contain it. */
export const wasEdited = (e: Pick<Email, "original_body" | "body_text">) =>
  e.original_body !== null && !e.body_text.includes(e.original_body);

/** Its longer words and its numbers. */
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\d]+/gu) ?? []).filter((w) => w.length > 3 || /\d/.test(w)),
  );

/**
 * The event on the company's record that a text speaks of. The agent does not note which one it used, so this takes
 * the one that shares the most words with the text. `found` is false when none clearly does: then it is the newest.
 */
export function signalFor(
  text: string,
  signals: Signal[],
): { signal: Signal; found: boolean } | null {
  if (!signals.length) return null;
  const used = words(text);
  const scored = [...signals]
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))
    .map((signal) => ({
      signal,
      shared: [...words(signal.detail)].filter((w) => used.has(w)).length,
    }));
  const best = scored.reduce((a, b) => (b.shared > a.shared ? b : a));
  return best.shared >= 3
    ? { signal: best.signal, found: true }
    : { signal: scored[0].signal, found: false };
}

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
  signal: ReturnType<typeof signalFor>;
  /** The message this answers, for an answer. */
  answers: Email | null;
  /** What was written before, oldest first, without `answers`. */
  earlier: Email[];
  /** Why this may not be sent as things stand now, whatever the text says. Empty when it may. */
  stops: string[];
  /** What is known about the recipient now and was not when it was written. */
  news: string[];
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
      const thread = exchanged.filter((e) => e.contact_id === email.contact_id);
      const first = thread.find((e) => e.direction === "out" && e.status === "sent");
      const fixed = isFollowUp(email) && first !== undefined;
      const answers =
        (email.in_reply_to && thread.find((e) => e.message_id === email.in_reply_to)) || null;
      const why = reasons.find((r) => r.ref_id === email.id)?.why?.trim() || null;
      const { stops, warnings } = await standing(item, settings);
      return {
        ...item,
        key: textKey(email),
        subject: fixed ? threadSubject(first.subject) : email.subject,
        subjectFixed: fixed,
        ...frame(item, settings),
        why,
        signal:
          company && email.kind !== "reply"
            ? signalFor(`${email.body_text}\n${why ?? ""}`, company.signals)
            : null,
        answers,
        earlier: thread.filter((e) => e !== answers),
        stops,
        news: warnings.filter((w) => !email.guard?.warnings.includes(w)),
      };
    }),
  );
}

const isFollowUp = (e: Email) => e.kind !== "reply" && (e.step ?? 0) > 0;

/** As the sender writes it (mail/sender.ts). */
const threadSubject = (first: string) => `Re: ${first.replace(/^re:\s*/i, "")}`;

// ---------------------------------------------------------------------------------------------------------------------
// The checks that run again

/** Whether this email may go to this person as things stand now: they may have answered or opted out meanwhile. */
async function standing(
  { email, contact, company }: EmailItem,
  settings: Settings,
): Promise<{ stops: string[]; warnings: string[]; verdict: GuardVerdict | null }> {
  if (!contact || !company) {
    return { stops: ["The person is no longer on record"], warnings: [], verdict: null };
  }
  const isReply = email.kind === "reply";
  const verdict = await checkRecipient({ contact, company }, email.step ?? 0, settings, {
    isReply,
  });
  const stops = [...verdict.blocks];
  // The sender drops an email that is out of step, so approving it would only look like sending it.
  if (!isReply && email.step !== null && email.step !== contact.sequence_step) {
    stops.push(
      email.step < contact.sequence_step
        ? "This step of the sequence has already been sent"
        : "The email before this one has not been sent",
    );
  }
  return { stops, warnings: verdict.warnings, verdict };
}

/**
 * The checks on a person's text. An answer may repeat a figure from the message it answers: the inbox agent lets that
 * through with a warning (judgeReply in agents/inbox.ts), so correcting a word next to it must not be refused.
 */
async function judgeText(
  email: Email,
  draft: { subject: string; body: string },
  target: { contact: Contact; company: Company },
  settings: Settings,
): Promise<GuardVerdict> {
  const step = email.kind === "reply" ? null : email.step;
  const copy = checkEmailCopy({ ...draft, step }, target, settings);
  const theirs =
    step === null && email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  if (copy.ok || !theirs) return copy;
  const { company } = target;
  const summary = `${company.summary ?? ""}\n${theirs.subject}\n${theirs.body_text}`;
  const known = checkEmailCopy(
    { ...draft, step },
    { ...target, company: { ...company, summary } },
    settings,
  ).blocks;
  const echoed = copy.blocks.filter(
    (b) => / is a (?:company figure|percentage) that /.test(b) && !known.includes(b),
  );
  const blocks = copy.blocks.filter((b) => !echoed.includes(b));
  return {
    ok: !blocks.length,
    blocks,
    warnings: [
      ...echoed.map(
        (b) =>
          `${b}; it repeats a figure from their message, check that it is not a claim about us`,
      ),
      ...copy.warnings,
    ],
  };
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

async function mustBe(id: number, statuses: EmailStatus[]): Promise<EmailItem> {
  const email = await getEmail(id);
  if (!email || email.direction !== "out") throw new Refusal("This email no longer exists.");
  if (!statuses.includes(email.status)) throw decided(email);
  return (await withPeople([email]))[0];
}

const decided = (email: Email | null) =>
  new Refusal((email && DECIDED[email.status]) ?? "This email has been decided already.");

const CHANGED = "The text has changed since this page was loaded. Read it again, then decide.";

/**
 * When an approved email may leave: at once for an answer, in the recipient's next working hours for the rest. A
 * pause that is already on it (they are away) is kept.
 */
function sendTime({ email, contact, company }: EmailItem, settings: Settings): Date {
  const from = new Date(Math.max(Date.now(), email.send_after?.getTime() ?? 0));
  if (email.kind === "reply") return from;
  return nextSendTime(settings, contact?.country ?? company?.country ?? null, from);
}

/** What keeps approved emails from leaving, in a sentence, or null. */
export function heldBack(settings: Settings, isDemo: boolean, many = false): string | null {
  const waits = many ? "they wait" : "it waits";
  if (isDemo)
    return many
      ? "They belong to the demo data, so they are never sent."
      : "It belongs to the demo data, so it is never sent.";
  if (settings.killSwitch) return `The kill switch is on, so ${waits} until that is off.`;
  if (settings.sending.mode === "off") return `Sending is off, so ${waits} until you turn it on.`;
  if (settings.sending.mode === "dry_run")
    return `Sending is a dry run: ${many ? "they are" : "it is"} marked as sent and nothing leaves.`;
  return null;
}

function confirmation(item: EmailItem, when: Date, settings: Settings): string {
  const held = heldBack(settings, item.company?.is_demo ?? false);
  if (held) return `Approved. ${held}`;
  if (when.getTime() - Date.now() < 60_000) return "Approved. It goes out within minutes.";
  return `Approved. It goes out from ${exactTime(when, settings.timezone)}.`;
}

/** Approves a draft as it stands. `seen` is the textKey of what the person read. */
export async function approveDraft(id: number, seen: string): Promise<string> {
  const settings = await getSettings();
  const item = await mustBe(id, ["pending_approval"]);
  if (textKey(item.email) !== seen) throw new Refusal(CHANGED);
  const { stops } = await standing(item, settings);
  if (stops.length) throw new Refusal(`This may not be sent: ${stops.join("; ")}`);
  const when = sendTime(item, settings);
  // Only one approval can win here: the statement changes a row that is still waiting, or nothing.
  if (!(await approveEmail(id, when))) throw decided(await getEmail(id));
  return confirmation(item, when, settings);
}

/**
 * Saves a person's text and approves it. It passes the same checks as the agent's text. The agent's own words stay in
 * original_body for the coach. This is also the way out for a blocked draft, once the cause is gone.
 */
export async function approveEdited(
  id: number,
  seen: string,
  text: { subject: string; body: string },
): Promise<string> {
  const settings = await getSettings();
  const item = await mustBe(id, ["pending_approval", "blocked"]);
  const { email, contact, company } = item;
  if (textKey(email) !== seen) throw new Refusal(CHANGED);

  const fixed = isFollowUp(email) && (await firstSent(email.contact_id!)) !== null;
  const subject = fixed ? email.subject : text.subject.replace(/\s+/g, " ").trim();
  const body = text.body.trim();
  const same = subject === email.subject && body === email.body_text;
  const blocked = email.status === "blocked";
  if (same && !blocked) return approveDraft(id, seen);

  const { stops, verdict } = await standing(item, settings);
  if (stops.length || !verdict || !contact || !company)
    throw new Refusal(`This may not be sent: ${stops.join("; ")}`);
  const copy = await judgeText(email, { subject, body }, { contact, company }, settings);
  if (copy.blocks.length)
    throw new Refusal(`Not approved. Change this first: ${copy.blocks.join("; ")}`);
  // The second reading was done by a model and is not repeated here, so its refusal stands for the text it read.
  const reviewer = email.guard?.blocks.filter((b) => b.startsWith("Reviewer:")) ?? [];
  if (same && reviewer.length)
    throw new Refusal(`Not approved. The second reading refused this text: ${reviewer.join("; ")}`);

  await editEmail(id, subject, body, {
    ok: true,
    blocks: [],
    warnings: [...verdict.warnings, ...copy.warnings],
    policy: verdict.policy,
    needsReview: verdict.needsReview,
  });
  if (blocked) {
    await q(
      `update growth.emails set status = 'pending_approval', updated_at = now()
       where id = $1 and status = 'blocked'`,
      [id],
    );
  }
  const when = sendTime(item, settings);
  if (!(await approveEmail(id, when))) throw decided(await getEmail(id));
  return confirmation(item, when, settings);
}

/** Rejects a draft, or discards a blocked one, with the reason the agent and the coach learn from. */
export async function rejectDraft(id: number, reason: string): Promise<string> {
  const { email } = await mustBe(id, ["pending_approval", "blocked"]);
  if (!(await rejectEmail(id, reason))) throw decided(await getEmail(id));
  return email.status === "blocked" ? "Draft discarded" : "Draft rejected";
}

export const CANCELLED = "Cancelled by a person before it was sent";

/** Takes an approved email back before it is sent. The store files it as rejected, so it can never be due again. */
export async function cancelScheduled(id: number, reason: string): Promise<string> {
  await mustBe(id, ["approved"]);
  if (!(await rejectEmail(id, reason || CANCELLED))) throw decided(await getEmail(id));
  return "Cancelled. It will not be sent.";
}

/** Whether a failed email certainly never left. An interrupted send has a time of sending, because it may have. */
export const neverLeft = (e: Email) => e.status === "failed" && e.sent_at === null;

/** Puts an email that could not be sent back in front of a person, who can approve it again, change it or reject it. */
export async function reopenFailed(id: number): Promise<string> {
  const { email } = await mustBe(id, ["failed"]);
  if (!neverLeft(email))
    throw new Refusal("This email may have arrived, so it is not sent a second time.");
  const row = await one(
    `update growth.emails set status = 'pending_approval', approved_by = null, error = null, attempts = 0,
       from_addr = null, transport = null, updated_at = now()
     where id = $1 and status = 'failed' and sent_at is null returning id`,
    [id],
  );
  if (!row) throw decided(await getEmail(id));
  return "Moved back to Needs approval";
}

// ---------------------------------------------------------------------------------------------------------------------
// Approving the clean ones together

/** More than this is not a morning's queue; the rest is offered again after the first lot. */
const MAX_TOGETHER = 100;

/**
 * Whether a draft may be approved unread among others. Not an answer to someone who wrote to us, and not one that a
 * country's rule wants a person to judge.
 */
const isClean = ({ kind, guard }: Email) =>
  kind === "sequence" &&
  guard !== null &&
  guard.ok &&
  !guard.blocks.length &&
  !guard.warnings.length &&
  !guard.needsReview;

const mayGo = async (item: EmailItem, settings: Settings) => {
  const { stops, warnings } = await standing(item, settings);
  return !stops.length && !warnings.length;
};

export interface DraftRef {
  id: number;
  key: string;
}

/** The drafts of the approval queue, narrowed as the list is, that can be approved together. */
export async function cleanDrafts(view: EmailView, settings: Settings): Promise<DraftRef[]> {
  const w = where(view);
  const emails = await q<Email>(
    `select e.* ${FROM} ${w.sql} and e.kind = 'sequence' and ${NO_WARNINGS} order by e.id limit 500`,
    w.params,
  );
  const items = await withPeople(emails.filter(isClean).slice(0, MAX_TOGETHER));
  const go = await Promise.all(items.map((i) => mayGo(i, settings)));
  return items.filter((_, i) => go[i]).map(({ email }) => ({ id: email.id, key: textKey(email) }));
}

/** Approves the drafts that were counted on the screen, each only if it is unchanged and still clean. */
export async function approveClean(refs: DraftRef[]): Promise<string> {
  const settings = await getSettings();
  let approved = 0;
  let demo = 0;
  // One after the other: a request of this size must not take every connection of the pool.
  for (const { id, key } of refs.slice(0, MAX_TOGETHER)) {
    const email = await getEmail(id);
    if (email?.status !== "pending_approval" || textKey(email) !== key || !isClean(email)) continue;
    const [item] = await withPeople([email]);
    if (!(await mayGo(item, settings))) continue;
    if (!(await approveEmail(id, sendTime(item, settings)))) continue;
    approved += 1;
    if (item.company?.is_demo) demo += 1;
  }
  const left = refs.length - approved;
  if (!approved)
    throw new Refusal("None was approved: they have been decided already, or something changed.");
  const fate =
    heldBack(settings, demo === approved, approved > 1) ??
    "The queue sends them in the recipients' working hours.";
  return [
    `${plural(approved, "draft", "drafts")} approved.`,
    left > 0 && `${plural(left, "draft was", "drafts were")} left, because something changed.`,
    fate,
  ]
    .filter(Boolean)
    .join(" ");
}

// ---------------------------------------------------------------------------------------------------------------------
// The state of sending

export interface SendingState {
  mode: Settings["sending"]["mode"];
  /** Why nothing is sent although sending is on or could be: what is missing from the setup. */
  problems: string[];
  /** The kill switch or demo data, in words, or null. */
  stopped: string | null;
  /** The addresses only. The records they come from hold passwords and stay in this function. */
  mailboxes: { address: string; sent: number; last: Date | null }[];
  /** No mailbox is set up, and the line in `mailboxes` stands for the dry run. */
  rehearsal: boolean;
  cap: number;
  bounces: { sent: number; bounced: number; rate: number };
  /** When sending switched itself off because of bounces, and nobody has turned it on since. */
  paused: { at: Date; why: string } | null;
  /** Approved emails that can be sent; demo ones are counted apart because they never are. */
  waiting: { due: number; total: number; demo: number; next: Date | null };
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
  const [stopped, usage, bounces, pause, waiting, tick] = await Promise.all([
    stoppedBy(settings),
    Promise.all(addresses.map((address) => mailboxUsage(address, since))),
    bounceRate(7),
    // Changing the mode leaves no trace, so a real send after the pause is what says that it is over.
    mode === "off"
      ? one<{ at: Date; why: string }>(
          `select v.created_at as at, v.summary as why from growth.events v
           where v.type = 'sending.paused' and not exists (
             select 1 from growth.emails e where e.transport = 'smtp' and e.sent_at > v.created_at)
           order by v.id desc limit 1`,
        )
      : null,
    one<SendingState["waiting"]>(
      `select count(*) filter (where not c.is_demo and coalesce(e.send_after, now()) <= now())::int as due,
         count(*) filter (where not c.is_demo)::int as total,
         count(*) filter (where c.is_demo)::int as demo,
         min(coalesce(e.send_after, now())) filter (where not c.is_demo) as next
       from growth.emails e join growth.companies c on c.id = e.company_id
       where e.direction = 'out' and e.status = 'approved'`,
    ),
    lastTick(),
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
    mailboxes: addresses.map((address, i) => ({ address, ...usage[i] })),
    rehearsal,
    cap: dailyCap(settings, now),
    bounces,
    paused: pause,
    waiting: waiting ?? { due: 0, total: 0, demo: 0, next: null },
    schedulerLate: tickIsLate(tick, now),
  };
}

export const RESULT_DAYS = 90;
/** People per variant below which a difference says nothing: the same bar as the coach's (agents/coach.ts). */
export const ENOUGH_TO_COMPARE = 100;

/** First emails of the last 90 days by the approach they took. */
export function variantResults(now = new Date()): Promise<Breakdown[]> {
  return byVariant(new Date(now.getTime() - RESULT_DAYS * DAY), now);
}
