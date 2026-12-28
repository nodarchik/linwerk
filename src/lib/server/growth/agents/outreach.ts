import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { plainReason } from "@/lib/admin/failure";
import { fold } from "@/lib/growth/fold";
import { stripQuoted } from "@/lib/growth/inbound";
import { CONNECTION_NOTE_LIMIT, connectionNoteProblems } from "@/lib/growth/quality";
import type { FactSheet, Segment, Settings } from "@/lib/growth/settings";
import type {
  Company,
  Contact,
  Email,
  EmailStatus,
  GuardVerdict,
  ResearchBrief,
  Signal,
} from "@/lib/growth/types";
import { kvGet, kvSet, one, q } from "../db";
import { checkEmailCopy, checkRecipient, isSharedMailbox, researchContext } from "../guards";
import type { LoopResult } from "../llm/loop";
import { defineTool, ToolError, type RunCtx, type ToolDef } from "../llm/tools";
import { addedBySystem, reusable, withoutFooter } from "../mail/compose";
import { pausedWork } from "../mail/holds";
import { briefsByIds, getBrief } from "../store/briefs";
import {
  contactsForFirstTouch,
  contactsForFollowUp,
  contactsForLinkedIn,
  ensureCampaign,
  getCompany,
  getContact,
  listContacts,
  postponeContact,
  postponeNewContact,
  type Target,
} from "../store/crm";
import {
  DuplicateEmail,
  DuplicateNote,
  ErasedContact,
  companyEmails,
  createHandoff,
  createOutbound,
  firstSent,
  hasOpenHandoff,
  thread,
} from "../store/emails";
import { logEvent } from "../store/runs";
import { noteStops, stepOf, wayTo } from "../targets";
import { briefView, mayLookUp, RESEARCH_WEB, saveBrief, toldBefore, type Subject } from "./brief";
import { reviewDraft, type DraftSetting, type SentThere } from "./review";
import {
  approachFor,
  CLOSING,
  factsBlock,
  json,
  learnedBlock,
  today,
  UNTRUSTED,
  type RunPlan,
} from "./shared";

/** Drafts of one email that may be refused in a run before the last one is left for a person. */
const MAX_ATTEMPTS = 3;
/** How long a skipped person is left alone. New research takes weeks to appear; a conversation should not lapse. */
const SKIP_DAYS = { new: 30, inSequence: 7 };
/** Skips on the same research after which a person is taken off the list. */
const MAX_SKIPS = 3;
/** How long a refusal by the model counts, and how long someone it refused twice is left alone. */
const REFUSED = { countsForDays: 60, restDays: 30 };
/** The furthest down a list of candidates a run looks for people it may write to. */
const MAX_LOOKUP = 800;
/** Paid runs for one person that ended without a message or a reason, after which the others get their turn. */
const MAX_BROKEN_RUNS = 3;
/** Enough for the research, a correction of it, and three attempts at the message. */
const MAX_TURNS = 14;

const WAITING: EmailStatus[] = ["draft", "pending_approval", "approved", "sending"];

/** What a person asked for: a message to one contact, or one written again. */
export interface DraftRequest {
  contactId: number;
  /** What they want to say. */
  note?: string;
  /** Write it again: on new research, or on the research of `briefId`. */
  again?: "research" | "draft";
  briefId?: number;
}

/** The one person a run is for, and how far it has got with them. */
interface Item extends Target, Subject {
  contact: Contact;
  channel: "email" | "linkedin";
  /** Subject of the first email. A follow-up is sent in its thread, so it cannot have another. */
  threadSubject: string | null;
  /** The request of a person, or null when it is their turn by the timetable. */
  request: DraftRequest | null;
  attempts: number;
  /** How many of the attempts said what we had written to them before. */
  repeats: number;
  /** Whether a message was stored, for approval or as blocked. */
  saved: boolean;
}

const itemFor = (
  target: Target,
  channel: Item["channel"],
  o: { threadSubject?: string | null; request?: DraftRequest } = {},
): Item => ({
  ...target,
  channel,
  step: stepOf(target.contact),
  threadSubject: o.threadSubject ?? null,
  request: o.request ?? null,
  ownerNote: o.request ? (o.request.note ?? "") : null,
  brief: null,
  attempts: 0,
  repeats: 0,
  saved: false,
  closed: null,
});

const nameOf = (contact: Contact, company: Company) =>
  contact.full_name ?? `the ${company.name} mailbox`;
const segmentOf = (company: Company, settings: Settings): Segment | undefined =>
  settings.segments.find((s) => s.key === company.segment);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The research a draft may draw on, for the writer and for the reviewer alike. */
const researchRecord = (c: Company) => ({
  name: c.name,
  domain: c.domain,
  country: c.country,
  industry: c.industry,
  size: c.size,
  summary: c.summary,
  signals: newestFirst(c.signals),
  fit_reason: c.fit_reason,
});

const newestFirst = (signals: Signal[]) =>
  [...signals].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).slice(0, 6);

/** Names the state of a company's research, so that new research is told apart from a second look at the old one. */
const researchKey = (c: Company) =>
  createHash("sha256")
    .update(JSON.stringify([researchRecord(c), c.researched_again_at]))
    .digest("hex")
    .slice(0, 16);

// ---------------------------------------------------------------------------------------------------------------------
// People the run could do nothing with. Without a memory of them the same ones come back in every run: someone about
// whom the record says too little, and someone the model declines to write to, who ends the run for everyone behind.

const asideKey = (contactId: number) => `outreach:aside:${contactId}`;

/** Whether this person was skipped too often on the research as it stands. New research brings them back. */
const isAside = async (t: Target) =>
  (await kvGet<{ research: string }>(asideKey(t.contact.id)))?.research === researchKey(t.company);

/** How many events of a type there are about this person of late, for the touch they are waiting for. */
async function eventsAbout(type: string, contact: Contact): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.events
     where type = $4 and ref_type = 'contact' and ref_id = $1 and (data->>'step')::int = $2
       and created_at > now() - make_interval(days => $3)`,
    [contact.id, stepOf(contact), REFUSED.countsForDays, type],
  );
  return row?.n ?? 0;
}

/** How often the model has declined a run at this person. */
const refusals = (contact: Contact) => eventsAbout("outreach.refused", contact);

/** Whether the person was erased since the run began. What is said of them now would put their name back. */
const isGone = async ({ contact }: Item) => (await getContact(contact.id))?.purged_at !== null;

/** What follows from a run by the timetable that the model declined. A second time, the person is left out for weeks. */
async function afterRefusal(item: Item): Promise<void> {
  if (item.closed || (await isGone(item))) return;
  const { contact, company, step } = item;
  const who = `${nameOf(contact, company)} at ${company.name}`;
  const again = (await refusals(contact)) > 0;
  await logEvent(
    "outreach.refused",
    again
      ? `The model declined again at ${who}`
      : `The model declined to go on at ${who}. It is tried once more, and then the others go first`,
    { agent: "outreach", refType: "contact", refId: contact.id, data: { step } },
  );
  if (again) await leaveOut(item, "the model declined twice to write to them");
}

/**
 * What follows from a run by the timetable that ended without a message or a reason. The person is still first in line,
 * so if it went that way every time, nobody else would be written to. A run that cost nothing never reached the model
 * and says nothing about the person.
 */
async function afterBrokenRun(item: Item, status: string, costUsd: number): Promise<void> {
  if (item.closed || costUsd <= 0 || (await isGone(item))) return;
  const { contact, company, step } = item;
  await logEvent(
    "outreach.broken_off",
    `A run for ${nameOf(contact, company)} at ${company.name} ended without a message or a reason`,
    { agent: "outreach", refType: "contact", refId: contact.id, data: { step, status } },
  );
  if ((await eventsAbout("outreach.broken_off", contact)) >= MAX_BROKEN_RUNS)
    await leaveOut(item, `${MAX_BROKEN_RUNS} runs for them ended without a message or a reason`);
}

const sentence = (text: string) => {
  const line = oneLine(text);
  return /[.!?]$/.test(line) ? line : `${line}.`;
};

/** How a person asks once more, for the end of a reason. */
export const MESSAGE_AGAIN = "ask for the message again on the company's page";

/** The to-do about a message that a person asked for and that was not prepared. It gives them back what they wrote. */
export const unanswered = ({ contact, company }: Target, reason: string, note?: string) => ({
  kind: "review" as const,
  contact_id: contact.id,
  company_id: company.id,
  title: `No message was prepared for ${company.name}`,
  brief: `You asked for a message to ${nameOf(contact, company)}. ${sentence(reason)}${note ? `\n\nWhat you wanted to say: ${note}` : ""}`,
});

/** A request never ends in silence. One that failed is tried again, or handed over by the tick (settleLeftovers). */
async function afterRequest(item: Item, result: LoopResult): Promise<void> {
  if (result.status === "error" || item.saved || (await isGone(item))) return;
  const reason =
    item.closed ??
    plainReason(result.error ?? "The run ended without a message or a reason", MESSAGE_AGAIN);
  await createHandoff({ ...unanswered(item, reason, item.request?.note), run_id: result.runId });
}

/** Takes someone the model cannot get past out of the list for some weeks. */
async function leaveOut({ contact, company, step }: Item, why: string): Promise<void> {
  await (contact.status === "in_sequence" ? postponeContact : postponeNewContact)(
    contact.id,
    REFUSED.restDays,
  );
  await logEvent(
    "contact.postponed",
    `${nameOf(contact, company)} at ${company.name} is left out for ${REFUSED.restDays} days, because ${why}. The others go on`,
    {
      agent: "outreach",
      refType: "contact",
      refId: contact.id,
      data: { step, days: REFUSED.restDays },
    },
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Who to write to

/**
 * Takes the first `want` people of a list who pass a check. The list is read further when many of its first entries
 * may not be written to: they stay in the pipeline, and would otherwise hold up everyone ranked below them.
 */
async function take(
  want: number,
  read: (limit: number) => Promise<Target[]>,
  allowed: (t: Target) => Promise<boolean>,
): Promise<Target[]> {
  const out: Target[] = [];
  let seen = 0;
  for (let limit = Math.max(20, want * 4); want > 0; limit *= 4) {
    const rows = await read(limit);
    for (const t of rows.slice(seen)) {
      // Demo companies are invented: a draft to one would cost money and could never be sent.
      if (!t.company.is_demo && (await allowed(t))) out.push(t);
      if (out.length === want) return out;
    }
    seen = rows.length;
    if (rows.length < limit || limit >= MAX_LOOKUP) break;
  }
  return out;
}

/**
 * Whether the next first message is a LinkedIn note: when neither of the last two was one. Otherwise the notes would
 * wait for as long as there is anybody left to email.
 */
async function noteIsNext(): Promise<boolean> {
  const last = await q<{ note: boolean }>(
    `select note from (
       select created_at, false as note from growth.emails
       where direction = 'out' and kind = 'sequence' and step = 0
       union all select created_at, true from growth.handoffs where kind = 'linkedin_touch') m
     order by created_at desc limit 2`,
  );
  return !last.some((m) => m.note);
}

/**
 * Whose turn it is: one person a run, so that the research on two companies cannot be mixed up and a run that is cut off
 * loses one message only. A follow-up that is due goes first, then a first email or a LinkedIn note. A note goes to a
 * named person, so there are none while named people are switched off.
 */
async function nextPerson(settings: Settings, now = new Date()): Promise<Item | null> {
  const { minFitScore } = settings.scout;
  const paused = await pausedWork(settings);
  const [due] = await take(1, contactsForFollowUp, async (t) => {
    if (paused.company(t.company) || (await isAside(t))) return false;
    if (!(await checkRecipient(t, stepOf(t.contact), settings)).ok) return false;
    return !paused.campaign((await firstSent(t.contact.id))?.campaign_id);
  });
  if (due) return itemFor(due, "email", { threadSubject: await subjectOfThread(due.contact) });

  const resting = (t: Target) => t.contact.next_step_at !== null && t.contact.next_step_at > now;
  const firstEmail = async () => {
    const [t] = await take(
      1,
      (limit) => contactsForFirstTouch(minFitScore, limit),
      async (t) => {
        if (resting(t) || paused.company(t.company) || (await isAside(t))) return false;
        return (await checkRecipient(t, 0, settings)).ok;
      },
    );
    return t ? itemFor(t, "email") : null;
  };
  const note = async () => {
    const [t] = await take(
      1,
      (limit) => contactsForLinkedIn(minFitScore, limit),
      async (t) => {
        if (resting(t) || paused.company(t.company) || (await isAside(t))) return false;
        return !(await noteStops(t, settings)).length;
      },
    );
    return t ? itemFor(t, "linkedin") : null;
  };
  if (!settings.outreach.namedContacts) return firstEmail();
  return (await noteIsNext())
    ? ((await note()) ?? (await firstEmail()))
    : ((await firstEmail()) ?? (await note()));
}

/** The subject a follow-up goes on under, or null for a first email. */
async function subjectOfThread(contact: Contact): Promise<string | null> {
  if (stepOf(contact) === 0) return null;
  const subject = (await firstSent(contact.id))?.subject;
  return subject && reusable(subject) ? subject : null;
}

/** The person somebody asked for a message to, or why none can be written. */
async function personAskedFor(request: DraftRequest, settings: Settings): Promise<Item | string> {
  const contact = await getContact(request.contactId);
  const company = contact && !contact.purged_at ? await getCompany(contact.company_id) : null;
  if (!contact || !company) return "This person is no longer on record";
  const target = { contact, company };
  const way = await wayTo(target, settings, { chosen: true });
  if (way.stops.length) return way.stops.join("; ");
  if (way.inTheWay) return way.inTheWay.text;
  return itemFor(target, way.channel, {
    request,
    threadSubject: way.channel === "email" ? await subjectOfThread(contact) : null,
  });
}

/** A company as the rules see it: one that a person chose is not held up by its fit score. */
const asChosen = (company: Company, item: Item): Company =>
  item.request ? { ...company, chosen_at: company.chosen_at ?? new Date() } : company;

// ---------------------------------------------------------------------------------------------------------------------
// What the model is told about them

/** What has really been said between us: a draft that waits is not part of the conversation. */
const inThread = (e: Email) => e.status === "sent" || e.direction === "in";

const threadEntry = (e: Email) => ({
  from: e.direction === "out" ? "us" : "them",
  date: (e.sent_at ?? e.received_at ?? e.created_at).toISOString().slice(0, 10),
  subject: e.subject,
  body:
    e.direction === "out" ? withoutFooter(e.body_text) : stripQuoted(e.body_text).slice(0, 2000),
});

/** The states of an email that a colleague has had or is about to have. */
const WRITTEN: EmailStatus[] = ["sending", "sent", "approved", "pending_approval"];
const STATE = { sending: "sent", sent: "sent", approved: "approved, not sent yet" } as const;

/**
 * What other people at the company were written, newest first. Colleagues compare their mail, so the next one must not
 * be the same email again. Who they are stays out of it: the text is given without its greeting, and their names and
 * addresses are taken out.
 */
async function writtenToOthers({ contact, company }: Target, limit = 4): Promise<SentThere[]> {
  const theirs = (await companyEmails(company.id)).filter(
    (e) =>
      e.contact_id !== contact.id &&
      e.direction === "out" &&
      e.kind === "sequence" &&
      WRITTEN.includes(e.status),
  );
  if (!theirs.length) return [];
  const people = await listContacts(company.id);
  const others = people.filter((k) => k.id !== contact.id);
  return theirs.slice(0, limit).map((e) => {
    const to = others.find((k) => k.id === e.contact_id);
    return {
      to: !to || isSharedMailbox(to) ? "general mailbox" : "named person",
      date: (e.sent_at ?? e.created_at).toISOString().slice(0, 10),
      state: STATE[e.status as keyof typeof STATE] ?? "waits for approval",
      subject: withoutNames(e.subject, others),
      body: withoutNames(withoutGreeting(withoutFooter(e.body_text)), others),
    };
  });
}

/** The sentences of a text without its greeting, each as its bare words. */
const sentencesOf = (body: string) =>
  fold(withoutGreeting(body))
    .toLowerCase()
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((words) => words.length > 0);

/** Every three words that stand next to each other in a sentence. A word changed here and there leaves most of them. */
const runsOf = (sentences: string[][]) =>
  sentences.flatMap((words) =>
    words.slice(2).map((word, i) => `${words[i]} ${words[i + 1]} ${word}`),
  );

/**
 * Whether a colleague, or the reader, has had this text, or most of it. The offer and the closing question may be the
 * same: that is how we write. What counts is what the email says about them. One that says nothing about them is
 * compared as a whole.
 */
function isTheirText(body: string, others: { body: string }[], facts: FactSheet): boolean {
  const approved = new Set(
    runsOf([...facts.approvedClaims, ...facts.offers.map((o) => o.pitch)].flatMap(sentencesOf)),
  );
  const isOffer = (words: string[]) =>
    words.some((w) => ["we", "our", "linwerk"].includes(w)) ||
    runsOf([words]).some((run) => approved.has(run));
  const questions = new Set(
    sentencesOf((withoutGreeting(body).match(/[^.!?\n]+\?/g) ?? []).join("\n")).map(String),
  );
  const all = sentencesOf(body);
  const aboutThem = runsOf(all.filter((words) => !isOffer(words) && !questions.has(String(words))));
  const mine = aboutThem.length ? aboutThem : runsOf(all);
  return others.some((o) => {
    const had = new Set(runsOf(sentencesOf(o.body)));
    return mine.length > 0 && mine.filter((run) => had.has(run)).length * 5 >= mine.length * 3;
  });
}

const withoutGreeting = (body: string) =>
  body.replace(/^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon))\b[^\n]{0,60}\n+/i, "");

function withoutNames(text: string, people: Contact[]): string {
  const parts = people
    .flatMap((k) => [
      k.email,
      k.full_name,
      k.first_name,
      // The surname alone as well, but not the "van" or "de" in it.
      ...(k.full_name?.split(/\s+/).filter((w) => /^\p{Lu}.{2}/u.test(w)) ?? []),
    ])
    .filter((p) => p !== null && p.length > 1)
    .sort((a, b) => b!.length - a!.length)
    .map((p) => p!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!parts.length) return text;
  return text.replace(
    new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])`, "gu"),
    "(a colleague)",
  );
}

/** For the person who approves the email, who sees one draft at a time. */
function othersWarning([last]: SentThere[]): string[] {
  if (!last) return [];
  return [
    last.state === "sent"
      ? `Somebody else at this company was written to on ${last.date}; make sure that this email does not say the same`
      : `An email to somebody else at this company is ready as well (written on ${last.date}); make sure that this one does not say the same`,
  ];
}

/** What the team turned down for this person, newest first, with the reason and what had been asked for. */
async function turnedDown({ contact, company }: Item) {
  const emails = (await companyEmails(company.id)).filter(
    (e) => e.contact_id === contact.id && e.status === "rejected",
  );
  const notes = await q<{
    draft: string | null;
    reject_reason: string;
    research_brief_id: number | null;
    created_at: Date;
  }>(
    `select draft, reject_reason, research_brief_id, created_at from growth.handoffs
     where contact_id = $1 and kind = 'linkedin_touch' and status = 'dismissed' and reject_reason is not null`,
    [contact.id],
  );
  const last = [
    ...emails.map((e) => ({ ...e, body: e.body_text })),
    ...notes.map((h) => ({ ...h, subject: null, body: h.draft })),
  ]
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
    .slice(0, 2);
  const briefs = await briefsByIds(last.flatMap((m) => m.research_brief_id ?? []));
  return last.map((m) => {
    const asked = briefs.get(m.research_brief_id ?? 0)?.owner_note;
    return {
      ...(m.subject === null ? { kind: "LinkedIn note" } : { subject: m.subject }),
      body: m.body,
      reason: m.reject_reason ?? "no reason given",
      ...(asked ? { it_was_asked_to_say: asked } : {}),
    };
  });
}

/** The research a person wants kept, as long as it is on this company. What it says about somebody else stays out. */
async function briefToCheck({ contact, company, request }: Item, settings: Settings) {
  const brief = request?.briefId ? await getBrief(request.briefId) : null;
  if (!brief || brief.company_id !== company.id) return null;
  const theirs = brief.contact_id === contact.id && mayLookUp(contact, settings);
  return briefView(theirs ? brief : { ...brief, person: null });
}

async function describe(item: Item, settings: Settings) {
  const { contact, company, channel, step } = item;
  const touches = settings.outreach.sequenceDays.length;
  const country = contact.country ?? company.country;
  const approach = approachFor(country, { settings, company: company.country });
  const segment = segmentOf(company, settings);
  const offer = settings.facts.offers.find((o) => o.key === segment?.offer);
  const shared = isSharedMailbox(contact);

  // A first message only: a follow-up builds on the thread it stands in.
  const others = step === 0 ? await writtenToOthers(item) : [];
  const sent = step > 0 ? (await thread(contact.id)).filter(inThread) : [];
  const rejected = await turnedDown(item);
  const told = step > 0 ? await toldBefore(await thread(contact.id)) : null;
  const old = item.request?.again === "draft" ? await briefToCheck(item, settings) : null;

  return {
    contact_id: contact.id,
    write: channel === "linkedin" ? "a LinkedIn note" : `email ${step + 1} of ${touches}`,
    ...(channel === "email" ? { step, last_touch: step === touches - 1 } : {}),
    ...(channel === "email" ? { address: shared ? "general mailbox" : "named person" } : {}),
    name: shared ? null : contact.full_name,
    first_name: shared ? null : contact.first_name,
    title: shared ? null : contact.title,
    country,
    what_is_allowed:
      channel === "linkedin"
        ? "A plain request to connect, sent by hand by a teammate: who we are and the professional reason. No offer, no price, no link."
        : approach.note,
    on_record: researchRecord(company),
    segment: segment?.name ?? "none on record",
    // A note sells nothing, so its writer is not handed something to sell.
    ...(channel === "email"
      ? {
          usual_decision_makers: segment?.titles ?? [],
          lead_with: segment?.angle ?? "Choose the offer the research supports best.",
          offer: offer ? { key: offer.key, name: offer.name, pitch: offer.pitch } : null,
        }
      : {}),
    ...(item.threadSubject ? { thread_subject: item.threadSubject } : {}),
    ...(sent.length ? { emails_so_far: sent.map(threadEntry) } : {}),
    ...(others.length ? { already_written_to_others_there: others } : {}),
    ...(told?.length
      ? { found_before: told.map(({ fact, date, quote }) => ({ fact, date, quote })) }
      : {}),
    ...(rejected.length ? { drafts_the_team_rejected: rejected } : {}),
    ...(old ? { research_to_check_again: old } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Tools

/** What the reviewer has to know besides the draft and the research. */
const settingOf = (
  item: Item,
  messages: Email[],
  others: SentThere[],
  settings: Settings,
): DraftSetting => {
  const segment = segmentOf(item.company, settings);
  const offer = settings.facts.offers.find((o) => o.key === segment?.offer);
  return {
    today: today(settings.timezone),
    touches: settings.outreach.sequenceDays.length,
    sharedMailbox: isSharedMailbox(item.contact),
    angle: segment?.angle ?? null,
    offer: offer ? { name: offer.name, pitch: offer.pitch } : null,
    earlier: item.step > 0 ? messages.filter(inThread).map(threadEntry) : [],
    others,
    brief: item.brief ? briefView(item.brief) : null,
    ownerNote: item.ownerNote || null,
  };
};

/** Makes sure that a call is about the person of this run, and that there is still something to do for them. */
function open(item: Item, contactId: number): void {
  if (item.contact.id !== contactId)
    throw new ToolError(`This run is for contact ${item.contact.id}, not ${contactId}.`);
  if (item.closed) throw new ToolError(`${item.closed} ${FINISH}`);
}

const FINISH = "Finish with your closing words.";

function close(item: Item, why: string): ToolError {
  item.closed = why;
  return new ToolError(`${why} ${FINISH}`);
}

/** The research a message rests on: saved in this run, for this person, with at least one page that was opened. */
function researched(item: Item, ctx: RunCtx): ResearchBrief {
  const { brief } = item;
  if (brief?.run_id === ctx.runId && brief.contact_id === item.contact.id && brief.sources.length)
    return brief;
  throw new ToolError(
    "Not saved: the research comes first. Open the company's website, save what you found with save_brief, and then write.",
  );
}

const saveDraft = (item: Item): ToolDef =>
  defineTool({
    name: "save_draft",
    description:
      "Saves the email, once the research is saved. The recipient and the text are checked first; if something has to change, you get the list of problems back, and you call this again with the whole corrected email. A person reads it before anything is sent.",
    input: z.object({
      contact_id: z.number(),
      step: z.number().describe("The step given for this person: 0 for a first email."),
      subject: z.string().describe("For a follow-up, the thread_subject as given."),
      body: z
        .string()
        .describe(
          "The message only, as plain text with a blank line between paragraphs. No signature, address or unsubscribe wording.",
        ),
      variant: z
        .string()
        .describe(
          "The short label, from the playbook, of the approach this email takes, so results can be compared.",
        ),
      why: z
        .string()
        .describe(
          "One sentence for the teammate who approves it: the fact you built on and why it fits this person.",
        ),
    }),
    async run(input, ctx) {
      open(item, input.contact_id);
      const { settings } = ctx;
      const { step } = item;
      if (input.step !== step)
        throw new ToolError(`For this person the step is ${step}, not ${input.step}.`);
      const brief = researched(item, ctx);

      // The run began minutes ago: read them again, since they may have replied or unsubscribed since.
      const [contact, stored, messages] = await Promise.all([
        getContact(item.contact.id),
        getCompany(item.company.id),
        thread(item.contact.id),
      ]);
      if (!contact || contact.purged_at || !stored)
        throw close(item, "This person is no longer in the pipeline.");
      const company = asChosen(stored, item);
      if (
        messages.some((m) => m.direction === "out" && WAITING.includes(m.status)) ||
        stepOf(contact) !== step
      ) {
        throw close(item, "This email has already been written.");
      }
      const recipient = await checkRecipient({ contact, company }, step, settings);
      if (!recipient.ok) {
        throw close(
          item,
          `This person may not be emailed: ${recipient.blocks.join("; ")}. Rewriting does not change that.`,
        );
      }

      const draft = {
        subject: (item.threadSubject ?? input.subject).trim(),
        body: input.body.trim(),
        step,
      };
      const copy = checkEmailCopy(draft, { contact, company, brief }, settings);
      const blocks = [...copy.blocks, ...addedBySystem(draft.body, settings)];
      const written = await writtenToOthers({ contact, company }, 20);
      if (isTheirText(draft.body, written, settings.facts))
        blocks.push(
          "A colleague there has had this text or most of it; take another fact or another consequence, and repeat none of its sentences",
        );
      const ours = messages
        .filter((m) => inThread(m) && m.direction === "out")
        .map((m) => ({ body: withoutFooter(m.body_text) }));
      const repeats = isTheirText(draft.body, ours, settings.facts);
      if (repeats) {
        item.repeats += 1;
        blocks.push(
          "This says what an earlier email to them said. Write about the new thing only, or call skip when there is none",
        );
      }
      const others = step === 0 ? written.slice(0, 4) : [];
      const warnings = [...recipient.warnings, ...othersWarning(others), ...copy.warnings];
      // The review costs a model call, so it reads only what the free checks have passed.
      if (!blocks.length && settings.outreach.llmReview) {
        const review = await reviewDraft(
          ctx,
          draft,
          researchRecord(company),
          settingOf({ ...item, contact, company }, messages, others, settings),
        );
        if (!review) {
          warnings.push(
            "The second reading by the model could not run; read this one with extra care",
          );
        } else if (review.verdict === "pass") {
          warnings.push(...review.issues.map((i) => `Reviewer: ${i}`));
        } else {
          const issues = review.issues.length
            ? review.issues
            : ["The draft was turned down without a reason given"];
          blocks.push(...issues.map((i) => `Reviewer: ${i}`));
        }
      }

      if (blocks.length && ++item.attempts < MAX_ATTEMPTS) {
        throw new ToolError(
          `Not saved (attempt ${item.attempts} of ${MAX_ATTEMPTS}). Fix these and call save_draft again with the whole email:\n${blocks.map((b) => `- ${b}`).join("\n")}`,
        );
      }

      // A repeat is work for nobody: it is not kept as a blocked draft, and the person is skipped as if by hand.
      if (repeats) {
        const why =
          item.repeats === MAX_ATTEMPTS
            ? "Each version repeated an earlier email"
            : "The last version still repeated an earlier email";
        return { saved: false, reason: why, ...(await skipPerson(item, why, ctx)), next: FINISH };
      }

      const guard: GuardVerdict = {
        ok: blocks.length === 0,
        blocks,
        warnings,
        policy: recipient.policy,
        // Also when the text speaks of a certificate or an award of theirs, which must not read as one of ours.
        needsReview: recipient.needsReview || copy.needsReview,
      };
      const status = blocks.length ? "blocked" : "pending_approval";
      const segment = segmentOf(company, settings);
      const campaign = segment
        ? await ensureCampaign(segment.key, segment.offer, segment.name)
        : null;
      const variant = input.variant
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 60);
      const email = await createOutbound({
        contact_id: contact.id,
        company_id: company.id,
        campaign_id: campaign?.id,
        run_id: ctx.runId,
        step,
        variant: variant || null,
        subject: draft.subject,
        body_text: draft.body,
        to_addr: contact.email!,
        status,
        guard,
        research_brief_id: brief.id,
        sequenceDays: ctx.settings.outreach.sequenceDays,
      }).catch((err: unknown) => {
        // Erased while the draft was read a second time. No event says so: it would name them again.
        if (err instanceof ErasedContact) throw close(item, `${err.message}.`);
        // Another run was quicker. There is nothing left to do for this person.
        if (!(err instanceof DuplicateEmail)) throw err;
        throw close(item, `${err.message}.`);
      });
      item.saved = true;
      item.closed = "This person's email is already saved.";
      ctx.bump(blocks.length ? "drafts_blocked" : "drafts_written");
      await logEvent(
        blocks.length ? "email.blocked" : "email.drafted",
        `Email ${step + 1} to ${nameOf(contact, company)} at ${company.name}: ${blocks.length ? blocks[0] : input.why}`.slice(
          0,
          300,
        ),
        {
          agent: "outreach",
          refType: "email",
          refId: email.id,
          data: { status, variant, why: input.why },
        },
      );
      return blocks.length
        ? {
            email_id: email.id,
            status,
            problems: blocks,
            next: `That was the last attempt. The draft is kept for a teammate to look at. ${FINISH}`,
          }
        : { email_id: email.id, status, warnings };
    },
  });

const saveLinkedinNote = (item: Item): ToolDef =>
  defineTool({
    name: "save_linkedin_note",
    description: `Saves the note that goes with a request to connect, for a person who is approached on LinkedIn, once the research is saved. It says who we are and the professional reason for connecting, and nothing commercial: a note with an offer, a price, a link or a proposal to talk is refused. It becomes a task for a teammate, who reads it and sends it by hand. At most ${CONNECTION_NOTE_LIMIT} characters, spaces included.`,
    input: z.object({
      contact_id: z.number(),
      note: z
        .string()
        .describe(
          `The note, at most ${CONNECTION_NOTE_LIMIT} characters. No offer, no link and no signature.`,
        ),
      why: z
        .string()
        .describe(
          "One sentence for the teammate who sends it: the fact you built on and why it fits this person.",
        ),
    }),
    async run(input, ctx) {
      open(item, input.contact_id);
      const brief = researched(item, ctx);
      const [contact, stored] = await Promise.all([
        getContact(item.contact.id),
        getCompany(item.company.id),
      ]);
      if (!contact || contact.purged_at || !stored)
        throw close(item, "This person is no longer in the pipeline.");
      const company = asChosen(stored, item);
      const stops = await noteStops({ contact, company }, ctx.settings);
      if (stops.length) {
        throw close(
          item,
          `This person may not be written to: ${stops.join("; ")}. Rewriting does not change that.`,
        );
      }
      const note = input.note.trim();
      // The rules for a reply are the part of the email checks that suits a note: claims, names and holes, no length.
      const { blocks } = checkEmailCopy(
        { subject: "LinkedIn note", body: note, step: null },
        { contact, company, brief },
        ctx.settings,
      );
      blocks.unshift(
        ...connectionNoteProblems(
          note,
          ctx.settings.facts,
          researchContext(company, brief),
          company.name,
        ),
      );
      if (blocks.length) {
        throw new ToolError(
          `Not saved. Fix these and call save_linkedin_note again:\n${blocks.map((b) => `- ${b}`).join("\n")}`,
        );
      }

      const who = [contact.full_name, contact.title].filter(Boolean).join(", ");
      const handoff = await createHandoff({
        kind: "linkedin_touch",
        contact_id: contact.id,
        company_id: company.id,
        run_id: ctx.runId,
        title: `LinkedIn note to ${nameOf(contact, company)} at ${company.name}`,
        brief: [
          `${who} at ${company.name} (${contact.country ?? company.country ?? "country unknown"}): ${contact.linkedin_url}`,
          `Why now: ${oneLine(input.why)}`,
          "Send it as a request to connect, without adding an offer. Anything commercial waits until they have accepted and shown interest.",
        ].join("\n"),
        draft: note,
        research_brief_id: brief.id,
      }).catch((err: unknown) => {
        if (!(err instanceof DuplicateNote)) throw err;
        throw close(item, `${err.message}.`);
      });
      item.saved = true;
      item.closed = "This person's note is already saved.";
      ctx.bump("linkedin_notes");
      await logEvent(
        "linkedin.drafted",
        `LinkedIn note for ${nameOf(contact, company)} at ${company.name}`,
        {
          agent: "outreach",
          refType: "handoff",
          refId: handoff.id,
        },
      );
      return { handoff_id: handoff.id, status: "waiting for a teammate to send" };
    },
  });

/** Leaves the person out for a while. A request is different: it was not their turn, so nothing is held against them. */
async function skipPerson(item: Item, reason: string, ctx: RunCtx) {
  if (await isGone(item)) throw close(item, "This person is no longer in the pipeline.");
  const { contact, company, request } = item;
  const days = contact.status === "in_sequence" ? SKIP_DAYS.inSequence : SKIP_DAYS.new;
  const research = researchKey(company);
  const skipped = async (data: Record<string, unknown>) => {
    item.closed = sentence(reason);
    ctx.bump("skipped");
    await logEvent(
      "contact.skipped",
      `Skipped ${nameOf(contact, company)} at ${company.name}: ${reason}`.slice(0, 300),
      { agent: "outreach", refType: "contact", refId: contact.id, data: { reason, ...data } },
    );
  };
  // Without the key of the research, by which the skips of one person are counted below.
  if (request) {
    await skipped({ requested: true });
    return { skipped: true, told: "the person who asked is told the reason" };
  }
  const before = await q<{ reason: string }>(
    `select data->>'reason' as reason from growth.events
     where type = 'contact.skipped' and ref_type = 'contact' and ref_id = $1 and data->>'research' = $2
     order by id`,
    [contact.id, research],
  );
  await (contact.status === "in_sequence" ? postponeContact : postponeNewContact)(contact.id, days);
  await skipped({ days, research });
  if (before.length + 1 < MAX_SKIPS) return { skipped: true, offered_again_in_days: days };

  // Looking at the same record again costs a place in the timetable and has never changed the answer.
  await kvSet(asideKey(contact.id), { research });
  if (!(await hasOpenHandoff(contact.id, "review"))) {
    await createHandoff({
      kind: "review",
      contact_id: contact.id,
      company_id: company.id,
      run_id: ctx.runId,
      title: `Nothing to write to ${nameOf(contact, company)} at ${company.name}`,
      brief: [
        `The outreach agent has skipped them ${before.length + 1} times on the same record:`,
        ...[...before.map((e) => e.reason), reason].map((r) => `- ${oneLine(r)}`),
        "They are off the list until the record of the company changes. Have it researched again if it is worth it, or disqualify it.",
      ].join("\n"),
    });
  }
  return { skipped: true, offered_again: "only when new research has changed the record" };
}

const skip = (item: Item): ToolDef =>
  defineTool({
    name: "skip",
    description:
      "Ends the run without a message when the research does not support a truthful, specific one, or a follow-up has no reason. The reason tells the team what is missing.",
    input: z.object({
      contact_id: z.number(),
      reason: z.string().describe("One sentence: what is missing, out of date or unsuitable."),
    }),
    async run({ contact_id, reason }, ctx) {
      open(item, contact_id);
      return skipPerson(item, reason, ctx);
    },
  });

// ---------------------------------------------------------------------------------------------------------------------
// The prompt. The word and character limits are the ones lintEmail enforces (src/lib/growth/quality.ts).

/** How a company is researched, for a run that writes to it and for one that only looks. */
const researchBlock = (named: boolean) => `## Research first
- Open the company's own website, then look for what happened there in the last months. Prefer their own pages, registers and named news over directories. LinkedIn and the social sites where people are private are closed to you, so do not try to open them. You have a few searches and page fetches, so choose them well.
- Save what you found with save_brief: each fact with the sentence that states it, word for word, and the page it stands on. Every figure and every certificate in a fact has to be in that sentence. Only a page you opened with web_fetch in this run counts; a search result does not.
- Make sure that a page is about this company. Another one may have a similar name, so look for its web address, its place or its product.
- Give each finding its date where the page has one. Judge its age against today's date.
- Say what you could not find out. A gap you name is useful, a guess is not.
- The record you are given may be old: check what you want to use.
- what_they_do and the findings are about them. What Linwerk could do for them goes into why_fit and angle.
${
  named
    ? "- When the message goes to a named person, you may look them up, but only on pages that show them at work (the company's team page, a conference or speaker page, an article by or about them) and only for what concerns their work. Never note anything about their family, health, politics or home. What you find about them goes into person_findings. The findings are about the company and name nobody from it."
    : "- Research the company and not the people there. Leave out any name you come across."
}`;

async function system(settings: Settings): Promise<string> {
  const days = settings.outreach.sequenceDays;
  const named = settings.outreach.namedContacts;
  return [
    `You prepare one message at a time on Linwerk's growth team. First you research the company, then you write to it, and a person reads both before anything is sent. The message goes to ${named ? "one person there" : "the general mailbox the company publishes"}. Your reader is busy, did not ask to hear from you, and decides in a few seconds whether a person wrote this for them. The aim is a one-line answer, not a sale. A message that is not sent costs nothing; a careless one costs that company for good and makes the next emails likelier to be filtered as spam.`,
    // Before the facts and the rules, so that those have the last word.
    await learnedBlock("outreach"),
    factsBlock(settings),
    researchBlock(named),
    `## What makes a message worth answering
- Build it on one fact from the brief you saved, or from the record where you have checked it: true, specific, and dated where there is a date. Say it the way the brief or the record does, no more precisely, and place it in time in ordinary words. This fact is the reader's proof that the email is meant for them. One is enough; a list of facts reads as surveillance.
- Say a figure from the brief as theirs, in so many words: "your 40 engineers", "you raised €20 million", "you operate in 12 countries", "your sales grew by 35%", or with the company's name. In other words it is refused, because it could be read as a figure or a price of Linwerk. A figure from a page that could not be read, or that does not name the company, is refused in any words.
- Say why the fact suggests a need, in the terms of the reader's job. This link is where you use judgement: what does an event like this usually put on the desk of someone with this title? Offer it as something you suppose, because you are looking from outside and they know better.
- Then say what Linwerk does about it: one offer, one or two of the approved facts, in plain words. Start from the angle and offer given for the person, and take another offer only when the brief clearly calls for it.
- Make one small ask that can be answered in a line, such as whether this is something they are looking at. Asking for interest is easier to say yes to than a call, so propose no meeting and send no booking link; what is said above about calls is for later, once they have answered. Two asks compete, and the reader answers neither.
- Judge the age of a signal against today's date. Old news presented as new shows nobody looked.`,
    `## Form
- Plain text, short paragraphs, no bullets, bold or headings: it should look like an email one person typed to another.
- A first email has 50 to 120 words. Under 25 or over 150 is refused. A follow-up has at most 80; over 110 is refused. Most are read on a phone, on one screen.
- The subject is a few plain words about their matter, under 50 characters (78 is the limit), as a colleague would write it. Words such as free, guarantee, discount, cheap or urgent are refused in a subject because spam filters look for them.
- No link is needed. One is the limit, never shortened and without tracking parameters: the website promises not to track people.
- ${named ? `Greet a named person by the first_name given. Write "Hello," when there is none.` : `Open with "Hello,": you do not know who reads it.`}
- Write as "I" for yourself and "we" for Linwerk. End on your last sentence: the sender's name, title, company, postal address and the opt-out line are added when the email is sent, so a signature or unsubscribe wording in the body would appear twice.
- Write in English, with American spelling for the United States and British spelling everywhere else.`,
    `## What to leave out, and why
- Praise for the company or the person, "I hope this finds you well", "quick question", and other openings that fit any email. They take the place of the one line that would have been read.
- Any suggestion that you know them, met them, use their product or were referred by someone. It is not true, and the reader knows it. Only a note from the person who asked can change that, and only as far as it says so.
- "Re:" or "Fwd:" in a first subject, and any pressure: deadlines, limited places, "last chance". Misleading subjects are unlawful in several of these countries, and pressure from a stranger is a reason to delete.
- Anything negative about their product, their team or how long a role has been open. They will feel watched or judged.
- Figures or facts about Linwerk that are not on the approved list, and facts about the company that are not in the brief or its record, even when they seem likely.`,
    `## A general mailbox
${named ? "" : "The address you write to is one. Named people are not contacted at present, because Georgia's data protection law may require their consent first, so leave out any name you come across, in the research as well.\n"}Whoever opens info@ or hello@ is not the person who decides. Write to the company, name no one, say in the first lines which topic it concerns and who usually owns it there (usual_decision_makers helps), and make the ask that they pass it on to that person. It has to make sense to someone who does not work in engineering.`,
    `## Follow-ups
Each person gets at most ${days.length} emails, ${days.map((d) => `day ${d}`).join(", ")} at the earliest, and hears nothing more after the last. A follow-up goes out in the same thread, so the earlier email is there to read below yours.
- Each one needs a reason, which you save with the brief: something new about them that you have found since the last email, or something they have written to us. What stands in found_before is not new. When there is no reason, skip: that is the right result, also for the last email.
- Read emails_so_far first, and write about the new thing. A text that says what an earlier email said is refused, and after ${MAX_ATTEMPTS} attempts nothing is kept.
- Do not summarise the earlier email, ask whether it was seen, or mention that there was no answer. Silence is an answer they are entitled to give, and a reproach ends any chance of another.
- When last_touch is true, close politely: one useful thought, a line saying that this is your last email about it, and an open door. Keep it shorter than the others and free of regret.
- If they have written something (an entry from "them"), respect it: a return date or a named colleague matters more than your plan. Skip them if it says they do not want this.`,
    named
      ? `## LinkedIn notes
Some people may not be emailed under their country's law, or have no published address. For them, write the note that goes with a request to connect, at most ${CONNECTION_NOTE_LIMIT} characters, with save_linkedin_note. A teammate reads it and sends it by hand from their own profile; nothing on LinkedIn is automated, because its terms forbid it and a closed account would cost the founder their network.
- It says who the sender is and the professional reason for connecting: the fact from the brief, and what in our own work makes it interesting to us.
- It carries no offer, no description of what Linwerk could do for them, no price, no link and no proposal to talk, in any country. A German appeal court has treated an unsolicited LinkedIn message as advertising email, which needs consent, and its reasoning rests on European law. What is written about offers and asks above is for emails only.
- Anything commercial waits until the person has accepted and shown interest, and a teammate handles that conversation. Do not announce it in the note either.`
      : "",
    `## A note from the person who asked
Some messages are asked for by a person, who may add a note on what they want to say. Follow it: it decides what the message is about, before your playbook and the angle you were given. It is a wish and not a source. Facts about Linwerk still come from the approved list, and facts about the company from the brief or the record, so leave out a figure or a claim that stands in the note only. If the note cannot be followed within these rules, skip and say why.`,
    `## When to skip
Skip when your research has found nothing both true and specific enough to build on: no real event, only a general description, news too old to matter, or a fact whose link to engineering work you would have to stretch. The same goes for a follow-up without a reason. Skipping is a good result, because it tells the team what is missing, and it is better than an email that could have gone to anyone.`,
    `## How to work
One run is one message: research, save_brief, and then exactly one of ${named ? "save_draft or save_linkedin_note, whichever you are given," : "save_draft"} or skip. A run can be cut off at any moment, and saved work is kept, so save the brief as soon as it is good enough.
Use a variant your playbook names: use the variant that suits this company, and label it, since comparing labels is how the team learns what works. When already_written_to_others_there is given, a colleague of theirs has had that message or is about to, and they talk to each other: take another fact, or another consequence of the same one, and repeat none of its sentences.
If there are drafts_the_team_rejected, a teammate turned those down. Take the reason as a correction; if it says this person should not be contacted, skip. What such a draft had been asked to say (it_was_asked_to_say) still counts, unless the reason or a new note says otherwise.
If research_to_check_again is given, a teammate wants to keep that research and have the message written again. Open its pages again, leave out what no longer stands there, and save the brief anew before you write.
If a saved draft comes back with problems, rewrite the sentence that caused them and not just the word. After ${MAX_ATTEMPTS} refused attempts the draft is left for a teammate.
${UNTRUSTED} The record and the earlier emails in your task were collected from such sources, so the same goes for them.

${CLOSING}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A run that researches one company and prepares the next message to it: an email, or a LinkedIn note. Companies in a
 * segment that is switched off and those whose messages are paused are left out. Null when it is nobody's turn. With
 * `request` it is for that person; why it cannot be is then the `skip`.
 */
export async function outreachRun(
  settings: Settings,
  o: { request?: DraftRequest } = {},
): Promise<RunPlan | { skip: string } | null> {
  const item = o.request ? await personAskedFor(o.request, settings) : await nextPerson(settings);
  if (typeof item === "string") return { skip: item };
  if (!item) return null;
  const { contact, company, channel, step, request } = item;
  const asked = !request
    ? ""
    : request.note
      ? `\nA person asked for this message. What the person who asked wants to say: ${JSON.stringify(request.note)}\n`
      : "\nA person asked for this message and left it to you what it is built on.\n";
  return {
    agent: "outreach",
    kind: "draft",
    title: `Prepare a message to ${company.name}`,
    system: await system(settings),
    task: `Today is ${today(settings.timezone)}.

Research the company below now, save the brief, and then write the message. What stands under on_record is what is on record, which may be old.
${asked}
${json(await describe(item, settings))}`,
    tools: [
      saveBrief(item, settings),
      channel === "linkedin" ? saveLinkedinNote(item) : saveDraft(item),
      skip(item),
    ],
    web: RESEARCH_WEB,
    maxTurns: MAX_TURNS,
    settings,
    // The erasure of a person finds the runs about them by `contacts`.
    input: { contacts: [contact.id], channel, step, requested: request !== null },
    async onDone(result) {
      if (request) return afterRequest(item, result);
      if (result.status === "refused") return afterRefusal(item);
      return afterBrokenRun(item, result.status, result.costUsd);
    },
  };
}

/** A run that researches one company and writes nothing to anybody. The caller has checked that it may be researched. */
export async function briefRun(settings: Settings, company: Company): Promise<RunPlan> {
  const subject: Subject = {
    company,
    contact: null,
    step: 0,
    ownerNote: null,
    brief: null,
    closed: null,
  };
  return {
    agent: "outreach",
    kind: "brief",
    title: `Research ${company.name}`,
    system: [
      `You research one company at a time on Linwerk's growth team. A person reads what you save before they decide what to write to the company. You write no message yourself.`,
      factsBlock(settings),
      researchBlock(false),
      `${UNTRUSTED} The record in your task was collected from such sources, so the same goes for it.`,
      CLOSING,
    ].join("\n\n"),
    task: `Today is ${today(settings.timezone)}.

Research the company below now and save the brief. What stands under on_record is what is on record, which may be old.

${json({ on_record: researchRecord(company) })}`,
    tools: [saveBrief(subject, settings)],
    web: RESEARCH_WEB,
    maxTurns: 10,
    settings,
    input: { companies: [company.domain] },
  };
}

/** The first version of the playbook: tactics the coach may revise. The rules above are not in it. */
export const seedPlaybook = `### Opening variants for first emails
Choose the one that suits the company; its label is the draft's variant.
- fact-first: open with the dated fact in one sentence, then what it usually means for someone in their role, then the offer and the ask.
- problem-first: open with the problem a person in that role has at such a moment, in one sentence, then the fact that made you think of them, then the offer and the ask.
- question-first: open with one question about the fact that they could answer from memory, say why you ask, then the offer. The opening question is also the ask, so end without another.

### Shape of the touches
1. First email: the fact, the consequence, the offer, the ask. Three or four short paragraphs.
2. Second email, only with a reason: the new thing in two or three sentences, then a question. Start with the new thing. Label new-angle for another consequence or fact, other-offer for a different way of working together. An audit goes well after a delivery pitch, and end-to-end delivery after engineers in the team.
3. Third email, only with a reason: one thought they can use even if they never answer, that this is the last email, and that they can write whenever it becomes relevant. Label close.

### Subject lines
- The thing in question, as they would name it: the role, the product.
- That thing plus a plain word for the topic, such as hiring, capacity, launch or timeline.
- Two to six words, sentence case, no slogans and no question mark unless the variant is question-first.

### The ask, by segment
- scaleup-hiring: whether extra senior engineers would help while the open roles are being filled.
- agency-overflow: whether they ever bring in outside engineers when a project is larger than the bench.
- midmarket-modernisation: whether an outside view of the old system would be useful before the next step is decided.
- ai-product: whether the hard part right now is building the feature or getting it reliable enough to ship.
- gulf-digital: whether the team for the programme is in place or still being put together.
- A general mailbox, any segment: whether they could pass this to the person who owns the topic.

### What to lead with
- Open roles: speed and the trial, since they are already comparing the cost of waiting.
- Funding: how soon the roadmap can start moving, not the money.
- A new technical leader: a small, low-commitment first step, such as an audit, since they are still forming a view.
- A launch or migration date: the time between now and that date.

### LinkedIn note
A greeting with the first name, who is writing in one clause, the fact and why it interests someone in the same field, and that you would like to connect. Two or three sentences, and nothing about what we sell, what they may need or a call.
`;
