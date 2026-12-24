import "server-only";
import { randomUUID } from "node:crypto";
import { mailFailure } from "@/lib/admin/failure";
import { plural } from "@/lib/admin/format";
import { judgeRecipient, senderProblems } from "@/lib/growth/compliance";
import { UTC_OFFSET } from "@/lib/growth/compliance-rules";
import { causeOfRefusal } from "@/lib/growth/refusals";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, Email, GuardVerdict } from "@/lib/growth/types";
import { kvGet, kvSet, one, q } from "../db";
import { judgeStoredCopy } from "../guards";
import { clip, messageOf, redact } from "../redact";
import {
  contactedAtCompany,
  emailDomain,
  getCompany,
  getContact,
  isSuppressed,
  normalizeEmail,
  setEmailStatus,
  stoppedCompanyFor,
  suppress,
} from "../store/crm";
import {
  blockApproved,
  claimForSending,
  deliveriesSince,
  dueToSend,
  findByMessageId,
  firstLeft,
  firstMailboxes,
  firstSent,
  getEmail,
  interruptedSends,
  laterAnswer,
  mailboxStart,
  mailboxUsage,
  markBouncedAtSend,
  markCancelled,
  markFailed,
  postponeSend,
  reopenAnswerTasks,
  resetRehearsal,
  returnForApproval,
  sentByCountry,
  sentToDomainSince,
  settleInterrupted,
  settleSent,
  stepHasLeft,
  unclaim,
  waitingBy,
  type Move,
  type Sendable,
} from "../store/emails";
import { acquireLease, logEvent, releaseLease } from "../store/runs";
import { isKilled, saveSettings } from "../store/settings";
import { composeBody, disclosure, footer, threadSubject } from "./compose";
import { pausedWork, planHold } from "./holds";
import { mailboxReadAt } from "./inbound";
import { readMailboxes, type Mailbox } from "./mailboxes";
import {
  MAX_SEND_MS,
  newMessageId,
  sendSmtp,
  verifySmtp,
  type OutgoingMail,
  type SendError,
  type SentMail,
} from "./smtp";
import { hasSecret, masked, stopContact, unsubscribeUrl } from "./unsubscribe";

export { mailboxStart };

export type Transport = (box: Mailbox, mail: OutgoingMail) => Promise<SentMail>;

export interface SendReport {
  sent: number;
  postponed: number;
  /** Withdrawn, blocked or handed back to a person instead of being sent. */
  cancelled: number;
  failed: number;
  /** Why nothing was sent, or nothing but answers, or why it stopped before the end. */
  skipped?: string;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/**
 * One email is tried at least this often, and for at least a day, before it is given up and a person has to look: many
 * servers put a message off for hours, and an outage of the recipient's lasts longer than an hour and a half.
 */
const MAX_ATTEMPTS = 5;
const GIVE_UP_AFTER_MS = DAY;
/** The wait after a failed try doubles from a quarter of an hour up to this, so that a day is no hundred tries. */
const LONGEST_WAIT = 12 * 60 * MINUTE;
/**
 * How long a follow-up steps aside when its own mailbox rests or has used up the day while another one is free. Several
 * ticks long, because the list is read from the front: a backlog of one mailbox would hide the emails of the others.
 */
const STEP_ASIDE = 30 * MINUTE;

/** Longer than any function may run (800 seconds, see the tick route), so a slow send is never taken for a dead one. */
const INTERRUPTED_MINUTES = 20;

/**
 * No email is started later than this after the first. Together with the longest single send it stays inside the time
 * of one tick, which also has to read the mail before and to run the agents after.
 */
const SEND_BUDGET_MS = 120_000;

/** Longer than sending can take, so that a second tick never starts while a slow server is still being waited for. */
const SEND_LEASE_SECONDS = (SEND_BUDGET_MS + MAX_SEND_MS + MINUTE) / 1000;

/** A mailbox that was not read to its end for this long may hold an opt-out nobody has seen. Ticks come every five. */
export const READ_WITHIN_MS = 15 * MINUTE;

/** How far down the list of due emails to look past those that are held, before the rest waits for the next tick. */
const MAX_LOOKUP = 1000;

/** A rehearsal: nothing leaves, everything else happens as it would. */
const dryRun: Transport = async (box, mail) => ({
  messageId: mail.messageId ?? rehearsalId(box.address),
  response: "dry run",
});
const rehearsalId = (address: string) => `<dry-run-${randomUUID()}@${address.split("@")[1]}>`;

const DRY_MAILBOX: Mailbox = {
  address: "rehearsal@outreach.invalid",
  name: "Rehearsal",
  user: "",
  pass: "",
  smtp: { host: "", port: 0 },
  imap: null,
};

/**
 * How many emails one mailbox may send in a day right now: a new mailbox starts low and grows by the week. `startedAt`
 * is when it first really sent something (mailboxStart), null when it never has. The date in the settings is a later
 * start for all of them, for the case that someone resets the clock. Without `startedAt` that date alone counts.
 */
export function dailyCap(settings: Settings, now: Date, startedAt?: Date | null): number {
  const s = settings.sending;
  const reset = s.warmupStartedAt ? new Date(s.warmupStartedAt).getTime() : null;
  const start =
    startedAt === undefined
      ? reset
      : startedAt === null
        ? null
        : Math.max(startedAt.getTime(), reset ?? -Infinity);
  const weeks = start === null ? 0 : Math.max(0, Math.floor((now.getTime() - start) / (7 * DAY)));
  return Math.min(s.dailyCapPerMailbox, s.warmupStartCap + weeks * s.warmupWeeklyStep);
}

/** Where the working week runs from Sunday to Thursday. The United Arab Emirates rest on Saturday and Sunday. */
const FRIDAY_WEEKEND = new Set("SA QA KW BH OM JO EG IL DZ IQ".split(" "));

/**
 * When an email may next arrive in the recipient's working day: now if it is inside the window, else the start of
 * the next one. The offset is the country's standard time, so the window drifts an hour in summer.
 */
export function nextSendTime(settings: Settings, country: string | null, now: Date): Date {
  const s = settings.sending;
  const offset = UTC_OFFSET[(country ?? "").toUpperCase()] ?? 0;
  const local = new Date(now.getTime() + offset * 3_600_000); // read with getUTC*: the recipient's wall clock
  const weekend = FRIDAY_WEEKEND.has((country ?? "").toUpperCase()) ? [5, 6] : [6, 0];
  const open = (d: Date) => !s.weekdaysOnly || !weekend.includes(d.getUTCDay());
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60;
  if (open(local) && hour >= s.windowStartHour && hour < s.windowEndHour) return now;
  const next = new Date(local);
  if (hour >= s.windowStartHour || !open(local)) next.setUTCDate(next.getUTCDate() + 1);
  while (!open(next)) next.setUTCDate(next.getUTCDate() + 1);
  // Another minute each day, but the same for all emails of a window: were each to get its own, chance would decide who
  // goes first and not the queue.
  const day = Math.floor(next.getTime() / DAY);
  next.setUTCHours(s.windowStartHour, (day * 17 + Math.round(offset * 4) * 7 + 400) % 40, 0, 0);
  return new Date(next.getTime() - offset * 3_600_000);
}

// ---------------------------------------------------------------------------------------------------------------------
// The pause after too many bounces

/** With fewer emails than this in the window, one bounce would already be over the limit. */
const ENOUGH_TO_JUDGE = 20;

/** The last time sending paused itself, and when a person turned it on again after that. */
interface PauseRecord {
  at: string;
  resumedAt: string | null;
}
const PAUSE = "sending:bounce_pause";

/**
 * Whether too many of the last seven days' emails bounced for sending to go on. This one rule makes the sender pause
 * and the panel refuse to go live. `clearsAt` is when it lets go by itself if nothing is sent until then.
 *
 * Emails from before a person last turned sending on again after such a pause do not count: they have been judged once,
 * and would switch it off again at the next tick. With `settings` in which sending is live, that moment is now at the
 * latest, so pass the settings as they are stored: with the ones about to be saved the answer is always "go on".
 */
export async function bouncePause(
  settings: Settings,
  now = new Date(),
): Promise<{ over: boolean; sent: number; bounced: number; rate: number; clearsAt: Date | null }> {
  const pause = await kvGet<PauseRecord>(PAUSE);
  const resumed =
    pause && (pause.resumedAt ?? (settings.sending.mode === "live" ? now.toISOString() : null));
  const from = Math.max(now.getTime() - 7 * DAY, resumed ? new Date(resumed).getTime() : 0);
  const mails = await deliveriesSince(new Date(from));
  let sent = mails.length;
  let bounced = mails.filter((m) => m.bounced).length;
  const rate = sent ? bounced / sent : 0;
  const over = () => sent >= ENOUGH_TO_JUDGE && bounced / sent > settings.sending.pauseAtBounceRate;
  const verdict = { over: over(), sent, bounced, rate, clearsAt: null as Date | null };
  for (const mail of mails) {
    if (!over()) break;
    sent -= 1;
    if (mail.bounced) bounced -= 1;
    verdict.clearsAt = new Date(mail.sent_at.getTime() + 7 * DAY + 1);
  }
  return verdict;
}

/** Switches sending off when bouncePause says so, and returns the reason. */
async function pauseIfBouncing(settings: Settings): Promise<string | null> {
  const pause = await kvGet<PauseRecord>(PAUSE);
  // Sending is live, so whoever paused it is over it: from here on the count starts anew.
  if (pause && !pause.resumedAt) {
    await kvSet(PAUSE, { at: pause.at, resumedAt: new Date().toISOString() });
  }
  const b = await bouncePause(settings);
  if (!b.over) return null;
  await saveSettings((current) =>
    current.sending.mode === "live" ? { sending: { mode: "off" } } : {},
  );
  // After the settings: were this stored alone, the next tick would take the pause for one that is over.
  await kvSet(PAUSE, { at: new Date().toISOString(), resumedAt: null });
  const why = `Sending paused itself: ${b.bounced} of ${b.sent} emails bounced in 7 days (${(b.rate * 100).toFixed(1)}%)`;
  await logEvent("sending.paused", why, {
    agent: "system",
    data: { sent: b.sent, bounced: b.bounced, clears_at: b.clearsAt },
  });
  return why;
}

// ---------------------------------------------------------------------------------------------------------------------
// Mailboxes that do not work

/**
 * What is stored about a mailbox that cannot send, under troubleKey. Reading mail (inbound.ts) writes the same shape
 * under `${troubleKey(address)}:read`, with its own `side`, so that neither hides the other.
 */
interface Trouble {
  since: string;
  reason: string;
  nextTry: string | null;
  side: "send" | "read";
  /**
   * What would show that it is over. "sign-in": the server was not reached or refused the sign-in, which can be tried
   * again without an email. "sending": the server refused an email or did not confirm one, so only the next one tells.
   */
  kind?: "sign-in" | "sending";
}
const troubleKey = (address: string) => `mailbox:${address}:trouble`;

const FIRST_REST = 15 * MINUTE;
const LONGEST_REST = 4 * 60 * MINUTE;

export interface MailboxTrouble {
  address: string;
  side: "send" | "read";
  since: Date;
  reason: string;
  nextTry: Date | null;
  /** Why it could not send, when that is known: see Trouble. */
  kind?: "sign-in" | "sending";
}

/**
 * The mailboxes that cannot send or cannot be read at the moment, for the panel and the report. One that can do neither
 * is in the list twice.
 */
export async function mailboxTrouble(): Promise<MailboxTrouble[]> {
  const rows = await q<{ key: string; value: Trouble | null }>(
    `select key, value from growth.kv
     where key like 'mailbox:%:trouble' or key like 'mailbox:%:trouble:read' order by key`,
  );
  // One that was taken out of the variable is nobody's trouble any more.
  const configured = readMailboxes().mailboxes.map((m) => m.address);
  return rows.flatMap(({ key, value }) => {
    const address = key.slice("mailbox:".length, key.lastIndexOf(":trouble"));
    if (!value || (configured.length && !configured.includes(address))) return [];
    return [
      {
        address,
        side: key.endsWith(":read") ? "read" : (value.side ?? "send"),
        since: new Date(value.since),
        reason: value.reason,
        nextTry: value.nextTry ? new Date(value.nextTry) : null,
        ...(value.kind ? { kind: value.kind } : {}),
      },
    ];
  });
}

/**
 * Notes that a mailbox could not send and leaves it alone for a while: a quarter of an hour at first, then for as long
 * as the trouble has lasted, up to four hours. Only its beginning is an event. Returns when to try again.
 */
async function rest(
  address: string,
  reason: string,
  now: Date,
  kind: "sign-in" | "sending",
): Promise<Date> {
  const known = await kvGet<Trouble>(troubleKey(address));
  const since = known?.side === "send" ? new Date(known.since) : now;
  const pause = Math.min(LONGEST_REST, Math.max(FIRST_REST, now.getTime() - since.getTime()));
  const nextTry = new Date(now.getTime() + pause);
  await kvSet(troubleKey(address), {
    since: since.toISOString(),
    reason,
    nextTry: nextTry.toISOString(),
    side: "send",
    // A mailbox whose emails were refused is not well again because it can be signed in to: a line that dropped at the
    // next try changes nothing about that.
    kind: known?.side === "send" && known.kind === "sending" ? "sending" : kind,
  } satisfies Trouble);
  if (known?.side !== "send") {
    await logEvent(
      "mailbox.error",
      clip(
        `Could not send from ${address}. Its emails wait until it works again: ${mailFailure(reason)}`,
        400,
      ),
      { agent: "system", data: { mailbox: address, side: "send" } },
    );
  }
  return nextTry;
}

/**
 * The trouble is over: with an email that was sent, or, as long as only the sign-in had failed, with a server that
 * answered. One that refuses our emails for their content still knows which addresses do not exist.
 */
async function recovered(address: string, how: "sent" | "answered") {
  const gone = await q<{ value: Trouble }>(
    `delete from growth.kv where key = $1 and value->>'side' = 'send'
       and ($2 or value->>'kind' = 'sign-in') returning value`,
    [troubleKey(address), how === "sent"],
  );
  if (!gone.length) return;
  await logEvent("mailbox.recovered", `${address} sends again`, {
    agent: "system",
    data: { mailbox: address, side: "send", since: gone[0].value.since },
  });
}

/**
 * Signs in to the mailboxes whose sign-in failed and whose rest is over. Without this the trouble would last until the
 * next email happens to be due, which after a hiccup on a Friday afternoon is on Monday, and the owners would be told
 * every day of a mailbox that works.
 */
async function probe(
  boxes: Mailbox[],
  verify: (box: Mailbox) => Promise<void>,
  now: Date,
): Promise<void> {
  await Promise.all(
    boxes.map(async (box) => {
      const trouble = await kvGet<Trouble>(troubleKey(box.address));
      if (trouble?.side !== "send" || trouble.kind !== "sign-in") return;
      if (!trouble.nextTry || new Date(trouble.nextTry) > now) return;
      try {
        await verify(box);
      } catch (err) {
        await rest(box.address, sayable(err), now, "sign-in");
        return;
      }
      await recovered(box.address, "answered");
    }),
  );
}

/**
 * Why no email of a sequence may leave now, or null. An opt-out may arrive in any of our mailboxes, so all of them
 * must have been read to the end lately, not only the one that sends. The time is the real one, as is the mark.
 */
export async function unreadMail(
  boxes: Mailbox[] = readMailboxes().mailboxes,
): Promise<string | null> {
  const why: string[] = [];
  for (const { address, imap } of boxes) {
    if (!imap) {
      why.push(`${address} has no imap setting, so answers to it are never read`);
      continue;
    }
    const at = await mailboxReadAt(address);
    const age = at ? Date.now() - at.getTime() : null;
    if (age === null) why.push(`${address} has not been read yet`);
    else if (age > READ_WITHIN_MS)
      why.push(`${address} was last read ${Math.round(age / MINUTE)} minutes ago`);
  }
  if (!why.length) return null;
  return `First emails and follow-ups wait, because an opt-out may be lying unread: ${why.join("; ")}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// What a failure means

const says = (e: SendError, status: RegExp) => status.test(e.response ?? "");

/** The server answered to this one email. Before that, and when the line is cut, every email would have failed alike. */
const refused = (e: SendError) =>
  (e.command === "RCPT TO" || e.command === "DATA") && (e.responseCode ?? 0) >= 400;

/** The recipient's server takes nothing from a stranger at the first try, which is about nobody else. */
const greylisted = (e: SendError) => (e.responseCode ?? 0) < 500 && says(e, /gr[ae]y-?list/i);

/**
 * Whose fault a failed send is, when it is certain that nothing has left.
 *
 * recipient: a permanent refusal of the address itself, a bounce we learn of at once. Only the answer to RCPT TO
 *   speaks of the recipient, and only when its words or its code do (see causeOfRefusal): it comes from our own
 *   provider's server, which states its limits and its rules at the same point. Suppressing a person for those would
 *   silence everybody we write to. `from` is our own address.
 * message: a permanent refusal of the content; the same text would be refused again.
 * mailbox: the connection, the sign-in, our address as the sender, a sending limit, or a server in passing trouble.
 *   The same would happen to every other email, so it says nothing about this one.
 * passing: anything else about this one email, worth another try later.
 */
function faultOf(e: SendError, from: string): "recipient" | "message" | "mailbox" | "passing" {
  const code = e.responseCode ?? 0;
  if (e.command === "RCPT TO" || e.command === "DATA") {
    if (greylisted(e)) return "passing";
    const cause = causeOfRefusal(e.response ?? "");
    // 4.3.x: their system.
    if (code === 421 || cause === "account" || says(e, /\b4\.3\.\d+/)) return "mailbox";
    if (e.command === "DATA") {
      if (code < 500) return "mailbox";
      return says(e, /\b5\.4\.\d+/) ? "passing" : "message";
    }
    // Any other answer may be about this recipient only, so it does not stop the others. Two in a row do: see blame.
    // So does one that names our own address: whatever does not exist by its words may be that one.
    const ours = (e.response ?? "").toLowerCase().includes(from.toLowerCase());
    return code >= 550 && code <= 554 && cause === "address" && !ours ? "recipient" : "passing";
  }
  const lost = ["EAUTH", "ECONNECTION", "EDNS", "ESOCKET", "ETIMEDOUT", "ETLS", "EPROTOCOL"];
  if (lost.includes(e.code ?? "")) return "mailbox";
  // "API" is the client itself refusing what it was given, such as an address that is none.
  return e.command && e.command !== "API" ? "mailbox" : "passing";
}

/** What a server or the client said, without credentials and without the recipient's address. */
function sayable(err: unknown, to?: string) {
  const said = redact(messageOf(err));
  return clip(to ? said.replaceAll(to, masked(to)) : said, 300);
}

/** What a mailbox has done lately, for telling its own trouble from that of one email. */
interface Doings {
  /** How many emails it has sent. Compared, never shown: a count needs no clock. */
  sends: number;
  /** The different emails that were refused since the last one it sent, for a reason nobody knows. */
  refused: number[];
  /** When it last gave up an email that was refused for such a reason. */
  gaveUp?: string;
}
const recordKey = (address: string) => `mailbox:${address}:record`;
const recordOf = async (address: string) =>
  (await kvGet<Doings>(recordKey(address))) ?? { sends: 0, refused: [] };

/** What happened to one email that failed and is tried again. It goes when the email is sent or given up. */
interface Tries {
  mailbox: string;
  /** How many emails the mailbox had sent when this one failed for the first time. */
  sends: number;
  tries: number;
  first: string;
  /** Since when the failures are put down to the email itself and counted in its attempts. */
  charged: string | null;
}
const triesKey = (id: number) => `email:${id}:tries`;
/** The emails that a mailbox was tried with, in vain, since it last sent one. */
async function failedSinceLastSend(address: string): Promise<number[]> {
  const { sends, refused } = await recordOf(address);
  const rows = await q<{ id: number }>(
    `select split_part(key, ':', 2)::int as id from growth.kv
     where key like 'email:%:tries' and value->>'mailbox' = $1 and (value->>'sends')::int >= $2`,
    [address, sends],
  );
  return [...refused, ...rows.map((r) => r.id)];
}
const forgetTries = (id: number) => q(`delete from growth.kv where key = $1`, [triesKey(id)]);

/**
 * What follows from a failure that leaves an email unsent, other than a refusal of the address.
 *
 * rest: the mailbox is at fault or may be. It rests, and the email waits unharmed.
 * retry: the email is at fault, as far as one can tell. It is tried again, less and less often.
 * fail: it is given up, and a person has to look.
 */
interface Blame {
  verdict: "rest" | "retry" | "fail";
  /** How often the email has failed for a reason of its own, with this one. */
  attempts: number;
  /** Whether the emails after it should be tried first when the mailbox has rested. */
  behind: boolean;
}

/**
 * Whether an email that its mailbox keeps refusing, in words nobody knows, may be given up. Not more than one a day:
 * should it be the mailbox after all, that is what the mistake costs.
 *
 * The only one that is refused has nothing it could be compared with. Several that nothing else is due beside would
 * wait for ever, with an alert every day, so after a week they go as well, unless the mailbox has sent something since
 * yesterday: a provider that lets a few out a day does, and there each of them still gets its turn.
 */
async function mayGiveUp(
  email: Email,
  box: Mailbox,
  record: Doings,
  first: string,
  now: Date,
): Promise<boolean> {
  const yesterday = new Date(now.getTime() - DAY);
  if (record.gaveUp && new Date(record.gaveUp) > yesterday) return false;
  // Those that were given up, withdrawn or turned down since are no company.
  const others = await one(
    `select 1 from growth.emails where id = any($1) and id <> $2 and status in ('approved', 'sending') limit 1`,
    [record.refused, email.id],
  );
  if (!others) return true;
  if (now.getTime() - new Date(first).getTime() < 7 * DAY) return false;
  return !(await one(
    `select 1 from growth.emails where direction = 'out' and status = 'sent' and from_addr = $1 and sent_at > $2 limit 1`,
    [box.address, yesterday],
  ));
}

/**
 * Tells an email that cannot be sent from a mailbox that cannot send. No list of codes knows every provider's words for
 * "your account is suspended", and a queue of forty approved emails must not be used up to find out. So the first
 * refusal nobody knows is charged to its email, and from the second email in a row on it is the mailbox that rests.
 * The other way round, an email that fails again after the mailbox has sent others is itself at fault, whatever the
 * server says: it must not make the mailbox rest at every try.
 */
async function blame(
  email: Email,
  box: Mailbox,
  e: SendError,
  fault: "message" | "mailbox" | "passing",
  now: Date,
): Promise<Blame> {
  const record = await recordOf(box.address);
  const known = refused(e) && causeOfRefusal(e.response ?? "") === "account";
  const unknown = refused(e) && !known && !greylisted(e);
  if (unknown && !record.refused.includes(email.id)) {
    record.refused.push(email.id);
    await kvSet(recordKey(box.address), record);
  }
  const stored = await kvGet<Tries>(triesKey(email.id));
  const last: Tries =
    stored?.mailbox === box.address
      ? stored
      : // What the email has been through at another mailbox counts: a bad one would start afresh at every change.
        {
          tries: stored?.tries ?? 0,
          first: stored?.first ?? "",
          charged: stored?.charged ?? null,
          mailbox: box.address,
          sends: record.sends,
        };
  const tries = { ...last, tries: last.tries + 1, first: last.first || now.toISOString() };
  const longAgo = (since: string) => now.getTime() - new Date(since).getTime() >= GIVE_UP_AFTER_MS;

  // Trouble that is noted began after the last email it sent, so then the others fail as well.
  const trouble = await kvGet<Trouble>(troubleKey(box.address));
  // Several in a row speak against the mailbox, also for an email that had failed before: a provider that lets a few
  // out a day would otherwise use up all that have waited once.
  const inARow = unknown && record.refused.length > 1;
  // What another mailbox has shown about the email holds here too, unless this one cannot even be signed in to.
  const elsewhere =
    stored && stored.mailbox !== box.address
      ? (await recordOf(stored.mailbox)).sends > stored.sends
      : false;
  // A suspension in known words, a line that is cut and a server in passing trouble say nothing new about it.
  const again = (tries.charged !== null || elsewhere) && unknown && e.responseCode !== 421;
  const itself = (record.sends > tries.sends || again) && trouble?.side !== "send" && !inARow;
  let verdict: Blame["verdict"];
  if (!itself && (fault === "mailbox" || inARow)) {
    const enough = unknown && tries.tries > MAX_ATTEMPTS && longAgo(tries.first);
    verdict = enough && (await mayGiveUp(email, box, record, tries.first, now)) ? "fail" : "rest";
  } else {
    tries.charged ??= now.toISOString();
    const spent = email.attempts + 1 > MAX_ATTEMPTS && longAgo(tries.charged);
    verdict = fault === "message" || spent ? "fail" : "retry";
  }
  if (verdict === "fail") {
    await forgetTries(email.id);
    if (unknown) await kvSet(recordKey(box.address), { ...record, gaveUp: now.toISOString() });
  } else {
    // With those of the emails that a person has turned down since.
    await q(`delete from growth.kv k where k.key like 'email:%:tries' and not exists (
      select 1 from growth.emails e where k.key = 'email:' || e.id || ':tries' and e.status in ('approved', 'sending'))`);
    await kvSet(triesKey(email.id), tries);
  }
  return {
    verdict,
    // claimForSending has counted this one. What was refunded is not in it.
    attempts: verdict === "fail" && !tries.charged ? tries.tries : email.attempts + 1,
    behind: inARow || tries.tries > 1,
  };
}

/** After an email of a sequence: the person moves to the next one, due the sequence's gap after `sentAt`. */
function moveAfter(
  email: Pick<Email, "kind" | "contact_id" | "company_id" | "step">,
  sentAt: Date,
  settings: Settings,
): Move | null {
  if (email.kind !== "sequence") return null;
  const days = settings.outreach.sequenceDays;
  const step = email.step ?? 0;
  const gap = step + 1 < days.length ? days[step + 1] - days[step] : null;
  return {
    contactId: email.contact_id,
    companyId: email.company_id,
    step,
    nextAt: gap === null ? null : new Date(sentAt.getTime() + gap * DAY),
  };
}

const nameOf = (email: Pick<Email, "kind" | "step">) =>
  email.kind === "reply" ? "Reply" : `Email ${(email.step ?? 0) + 1}`;

/**
 * Settles the emails a killed function left in "sending". They are not tried again: the function may have died after
 * the mail server took the message and before that was written down, and a prospect who gets the same email twice sees
 * a machine at work. One email lost costs less. The person goes on to the next touch as if this one had arrived,
 * because otherwise nothing would ever pick them up again.
 */
async function recoverInterrupted(settings: Settings) {
  for (const email of await interruptedSends(INTERRUPTED_MINUTES)) {
    if (email.transport === "dry_run") {
      await unclaim(email.id, new Date()); // nothing can have left
      continue;
    }
    const failed = await settleInterrupted(
      email.id,
      "The send was interrupted; it is unknown whether the message left; not retried to avoid sending twice",
      moveAfter(email, email.updated_at, settings),
    );
    if (!failed) continue;
    await logEvent(
      "email.failed",
      `${nameOf(email)} to ${masked(email.to_addr ?? "")}: the send was interrupted. It is unknown whether it left, so it is not sent again`,
      {
        agent: "outreach",
        refType: "email",
        refId: email.id,
        data: { interrupted: true, from: email.from_addr },
      },
    );
  }
}

/** Before anything real is sent: whoever was only written to in a rehearsal has received nothing yet. */
async function endRehearsal(settings: Settings) {
  const reset = await resetRehearsal(settings.outreach.sequenceDays);
  if (!reset) return;
  const { emails, contacts, answers } = reset;
  await logEvent(
    "sending.rehearsal_reset",
    `Sending is live: ${plural(emails, "rehearsed email no longer counts", "rehearsed emails no longer count")} as sent, and ${plural(contacts, "contact went back to where they were", "contacts went back to where they were")} before the rehearsal${
      answers
        ? `. ${answers} of the emails answered someone who wrote to us and is still waiting`
        : ""
    }`,
    { agent: "system", data: { ...reset } },
  );
}

/** The country whose working hours an email waits for. */
const countryOf = ({ contact, company }: Sendable) => contact.country ?? company.country;

/** Countries on the same standard time share a send window. */
const windowAt = (country: string | null) => UTC_OFFSET[(country ?? "").toUpperCase()] ?? 0;
const windowOf = (item: Sendable) => windowAt(countryOf(item));

/**
 * How the day's limit of a mailbox is divided among the send windows that have emails waiting. `waiting` counts them by
 * window, the window of the email that has waited longest first. Every window gets one place as long as there are
 * enough, and the rest goes by the number of emails, so that all of the limit is given out and no more.
 */
export function divideLimit(cap: number, waiting: Map<number, number>): Map<number, number> {
  const share = new Map<number, number>();
  if (!waiting.size) return share;
  for (const window of waiting.keys()) share.set(window, share.size < cap ? 1 : 0);
  for (let left = cap - waiting.size; left > 0; left -= 1) {
    // One place after the other to the window with the most emails for each place it has.
    const [next] = [...waiting].sort(([a, n], [b, m]) => m / share.get(b)! - n / share.get(a)!)[0];
    share.set(next, share.get(next)! + 1);
  }
  return share;
}

/**
 * What each send window may still use of each mailbox's limit, or null when only one has emails waiting. The limit runs
 * over the last 24 hours and the Gulf and Europe open before America: without a share of its own, a window that opens
 * late finds the places taken every day, and the emails that took them free them again only for the same window.
 */
async function shares(
  settings: Settings,
  boxes: Mailbox[],
  usage: Map<string, { cap: number }>,
  now: Date,
) {
  const soon = now.getTime() + DAY;
  const items = await waitingBy(new Date(soon), MAX_LOOKUP);
  if (new Set(items.map(windowOf)).size < 2) return null;
  const paused = await pausedWork(settings);
  // By mailbox: a follow-up leaves only from the one its first email came from. Counted at the others as well, those of
  // a mailbox that is suspended would hold places there that nobody can use.
  const waiting = new Map(boxes.map((b) => [b.address, new Map<number, number>()]));
  const own = await firstMailboxes(items.map((i) => i.contact.id));
  for (const item of [...items].sort((a, b) => a.email.id - b.email.id)) {
    const from = item.email.send_after && item.email.send_after > now ? item.email.send_after : now;
    // One that cannot go today, such as over a weekend there, leaves its place to the others.
    if (nextSendTime(settings, countryOf(item), from).getTime() >= soon) continue;
    if (await planHold(item, paused)) continue;
    const window = windowOf(item);
    const only = waiting.get(own.get(item.contact.id) ?? "");
    for (const at of only ? [only] : waiting.values()) at.set(window, (at.get(window) ?? 0) + 1);
  }
  if ([...waiting.values()].every((at) => at.size < 2)) return null;

  const used = new Map<string, number>();
  const key = (address: string, window: number) => `${address} ${window}`;
  const take = (address: string, window: number, n = 1) =>
    used.set(key(address, window), (used.get(key(address, window)) ?? 0) + n);
  const addresses = boxes.map((b) => b.address);
  for (const s of await sentByCountry(addresses, new Date(now.getTime() - DAY)))
    take(s.from_addr, windowAt(s.country), s.n);
  const part = new Map(addresses.map((a) => [a, divideLimit(usage.get(a)!.cap, waiting.get(a)!)]));
  return {
    take,
    left: (address: string, window: number) =>
      // An email that was held when this was counted has no share. The limit as a whole still holds it back.
      (part.get(address)?.get(window) ?? 1) - (used.get(key(address, window)) ?? 0),
  };
}

/** The approved emails that are due, that no pause holds back and that `may` let through, answers first. */
async function sendable(
  limit: number,
  settings: Settings,
  answersOnly: boolean,
  may: (item: Sendable) => boolean,
) {
  const paused = await pausedWork(settings);
  const out: Sendable[] = [];
  for (let offset = 0; out.length < limit && offset < MAX_LOOKUP; offset += limit) {
    const rows = await dueToSend(limit, { offset, answersOnly });
    // Left out here, or a paused campaign would fill the list and hide everyone behind it.
    for (const row of rows)
      if ((row.email.kind === "reply" || may(row)) && !(await planHold(row, paused))) out.push(row);
    if (rows.length < limit) break;
  }
  return out.slice(0, limit);
}

export interface SendOptions {
  now?: Date;
  transport?: Transport;
  /**
   * Signs in to a mailbox and sends nothing. Left out together with a transport of the caller's own it is not done at
   * all, because that transport's mailboxes are not real ones.
   */
  verify?: (box: Mailbox) => Promise<void>;
  mailboxes?: Mailbox[];
  limit?: number;
  /**
   * Reads the settings in force. It is asked before every email and again right before it leaves, so that switching
   * something off also stops a tick that is under way. Without it `settings` holds for the whole call, and only the
   * kill switch is looked up.
   */
  current?: () => Promise<Settings>;
}

/**
 * Sends the approved emails whose time has come, one mailbox-slot at a time. Before each send the recipient and the
 * words are checked again (they may have unsubscribed since approval, or a claim may have been withdrawn), then the
 * working-hours window, the per-company and per-mailbox limits and the gap between sends. Anything that cannot go now
 * is put off, not dropped.
 *
 * An answer to someone who wrote to us is not cold email: the window, the limits, the gap and mail that could not be
 * read do not hold it back.
 */
export async function sendDue(settings: Settings, o: SendOptions = {}): Promise<SendReport> {
  const report: SendReport = { sent: 0, postponed: 0, cancelled: 0, failed: 0 };
  const read = async (): Promise<Settings> => {
    const s = o.current ? await o.current() : settings;
    return s.killSwitch || (await isKilled()) ? { ...s, killSwitch: true } : s;
  };
  let inForce = await read();
  if (inForce.killSwitch)
    return { ...report, skipped: "Everything is stopped (the kill switch is on)" };
  await recoverInterrupted(inForce);
  const { mode } = inForce.sending;
  if (mode === "off") return { ...report, skipped: "Sending is switched off" };

  const problems = senderProblems(inForce);
  if (!hasSecret())
    problems.push("GROWTH_SECRET is not set, so unsubscribe links cannot be signed");
  const config = o.mailboxes ? { mailboxes: o.mailboxes, problem: null } : readMailboxes();
  const configured = config.mailboxes;
  if (mode === "live" && !configured.length)
    problems.push(config.problem ?? "No outreach mailbox is configured");
  if (problems.length) return { ...report, skipped: problems.join("; ") };

  const live = mode === "live";
  const boxes = configured.length ? configured : [DRY_MAILBOX];
  const transport = live ? (o.transport ?? sendSmtp) : dryRun;
  const now = o.now ?? new Date();

  const lease = await acquireLease("send", SEND_LEASE_SECONDS);
  if (!lease) return { ...report, skipped: "Another tick is sending" };
  try {
    // Read once more: the tick that held the lease until now may have paused sending.
    inForce = await read();
    const switched = () =>
      inForce.killSwitch || inForce.sending.mode !== mode
        ? "Stopped, because sending was switched off or changed in the meantime"
        : null;
    if (switched()) return { ...report, skipped: switched()! };

    // First, so that rehearsed emails do not dilute the bounce rate either.
    if (live) await endRehearsal(inForce);
    const why = live ? await pauseIfBouncing(inForce) : null;
    if (why) return { ...report, skipped: why };

    const unread = live ? await unreadMail(boxes) : null;
    if (unread) report.skipped = unread;

    const started = Date.now();
    const verify = o.verify ?? (o.transport ? null : verifySmtp);
    if (live && verify) await probe(boxes, verify, now);

    const since = new Date(now.getTime() - DAY);
    const usage = new Map<string, { sent: number; last: Date | null; cap: number }>();
    // A mailbox that failed is left alone, not tried once per waiting email.
    const resting = new Set<string>();
    const inTrouble = new Set<string>();
    const failedBefore = new Set<number>();
    for (const { address } of boxes) {
      const cap = dailyCap(inForce, now, live ? await mailboxStart(address) : undefined);
      usage.set(address, { ...(await mailboxUsage(address, since)), cap });
      if (live) for (const id of await failedSinceLastSend(address)) failedBefore.add(id);
      const trouble = live ? await kvGet<Trouble>(troubleKey(address)) : null;
      if (trouble?.side !== "send") continue;
      inTrouble.add(address);
      if (trouble.nextTry && new Date(trouble.nextTry) > now) resting.add(address);
    }
    const works = (box: Mailbox) => !resting.has(box.address);
    const free = (box: Mailbox) => {
      const u = usage.get(box.address)!;
      const gap = inForce.sending.minGapSeconds * 1000;
      return works(box) && u.sent < u.cap && (!u.last || now.getTime() - u.last.getTime() >= gap);
    };

    const share = unread ? null : await shares(inForce, boxes, usage, now);
    const within = (box: Mailbox, item: Sendable) =>
      !share || share.left(box.address, windowOf(item)) > 0;

    const list = await sendable(o.limit ?? 40, inForce, unread !== null, (item) =>
      boxes.some((box) => within(box, item)),
    );
    // Those that failed since the mailbox last sent something come last. A resting mailbox is tried with one email
    // at a time, and were these older ones to take turns at it, the good emails behind them would never be tried.
    const again = (item: Sendable) => failedBefore.has(item.email.id);
    const due = [...list.filter((item) => !again(item)), ...list.filter(again)];
    let warmupStarted = !!inForce.sending.warmupStartedAt;
    for (const item of due) {
      const isReply = item.email.kind === "reply";
      if (!boxes.some(isReply ? works : free)) continue;
      // Its part of the day's limit is used up. It stays due, in its place: the next window's emails go first today.
      if (!isReply && !boxes.some((box) => free(box) && within(box, item))) continue;
      if (Date.now() - started > SEND_BUDGET_MS) {
        report.skipped ??= "The time for sending was used up; the rest goes with the next turn";
        break;
      }
      inForce = await read();
      if (switched()) {
        report.skipped = switched()!;
        break;
      }
      const available = isReply ? works : (box: Mailbox) => free(box) && within(box, item);
      const gapOnly = (box: Mailbox) => {
        const u = usage.get(box.address)!;
        return works(box) && u.sent < u.cap && within(box, item);
      };
      const outcome = await sendOne(item, {
        settings: inForce,
        read,
        now,
        boxes,
        available,
        pause: (box) =>
          isReply || !box || gapOnly(box) ? inForce.sending.minGapSeconds * 1000 : STEP_ASIDE,
        transport,
        mode,
      });
      report[outcome.result] += 1;
      if ("from" in outcome && outcome.from) {
        const u = usage.get(outcome.from)!;
        usage.set(outcome.from, { ...u, sent: u.sent + 1, last: now });
        if (!isReply) share?.take(outcome.from, windowOf(item));
      } else if ("tried" in outcome && outcome.tried) {
        // Nothing left, so it uses up no place, but the server has seen a try: the gap to the next one is kept.
        usage.set(outcome.tried, { ...usage.get(outcome.tried)!, last: now });
      }
      if ("broken" in outcome && outcome.broken) {
        resting.add(outcome.broken);
        inTrouble.add(outcome.broken);
      } else if ("reached" in outcome && outcome.reached && inTrouble.has(outcome.reached)) {
        const sent = outcome.result === "sent";
        if (sent) inTrouble.delete(outcome.reached);
        await recovered(outcome.reached, sent ? "sent" : "answered");
      }
      if (outcome.result === "sent" && live && !warmupStarted) {
        await saveSettings((current) =>
          current.sending.warmupStartedAt
            ? {}
            : { sending: { warmupStartedAt: now.toISOString() } },
        );
        warmupStarted = true;
      }
    }
  } finally {
    await releaseLease("send", lease);
  }
  return report;
}

/**
 * `from`: the mailbox a message left through, or may have. `tried`: the one whose server refused a message. `broken`:
 * the mailbox at fault. `reached`: the mailbox that is known to work, because its server sent the message or knew for
 * certain that the address does not exist.
 */
type Outcome =
  | { result: "postponed" | "cancelled" }
  | { result: "failed"; from?: string; tried?: string; broken?: string; reached?: string }
  | { result: "sent"; from: string; reached: string };

interface SendContext {
  settings: Settings;
  /** The settings as they are at this moment. */
  read: () => Promise<Settings>;
  now: Date;
  boxes: Mailbox[];
  /** Whether a mailbox may send this email now. */
  available: (b: Mailbox) => boolean;
  /** How long this email waits, in milliseconds, for a mailbox that may not send it now. */
  pause: (b: Mailbox | undefined) => number;
  transport: Transport;
  mode: Settings["sending"]["mode"];
}

/** Whether this person may still be written to: the approval may be days old. */
async function judgeNow(
  { email, contact, company }: Sendable,
  to: string,
  settings: Settings,
): Promise<{ verdict: GuardVerdict; stops: string[] }> {
  const isReply = email.kind === "reply";
  const own = contact.email && normalizeEmail(contact.email) !== to ? contact.email : null;
  // An answer may go to another address than the one on record. An objection from either of them counts.
  const suppressed =
    (await isSuppressed(to, company.domain)) ?? (own ? await isSuppressed(own) : null);
  // The stop of a company on record under a domain above or below this one. An answer leaves in spite of it.
  const related = isReply
    ? null
    : await stoppedCompanyFor([company.domain, emailDomain(to)], company.id);
  const verdict = judgeRecipient(
    {
      // What is known about the address on record says nothing about the one they wrote from.
      contact: { ...contact, email: to, email_status: own ? "unverified" : contact.email_status },
      company,
      relatedStop: related?.name ?? null,
      step: email.step ?? 0,
      suppressed,
      othersContacted: email.step === 0 ? await contactedAtCompany(company.id, contact.id) : 0,
      isReply,
    },
    settings,
  );
  // A sequence email to someone mid-sequence is expected; only the reasons that stop a person count here.
  return { verdict, stops: verdict.blocks.filter((b) => !b.startsWith("The fit score")) };
}

/**
 * Where an answer goes: the address stored on it, which is the one the person wrote from. It has to be one they are
 * known by, the address on record or the sender of the message it answers. Null when it is neither.
 */
async function answerAddress(email: Email, contact: Contact): Promise<string | null> {
  const own = normalizeEmail(contact.email ?? "");
  const to = normalizeEmail(email.to_addr ?? own);
  if (to === own) return to;
  const theirs = email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  const wrote =
    theirs?.direction === "in" &&
    theirs.contact_id === contact.id &&
    normalizeEmail(theirs.from_addr ?? "") === to;
  return wrote ? to : null;
}

/** Why an email that nobody has read needs a person after all, or null. */
function needsPerson(email: Email, verdict: GuardVerdict, settings: Settings): string | null {
  if (verdict.needsReview && email.approved_by !== "person")
    return "The rule for this country asks for a person's approval";
  // "bulk" was a person's decision too, although an unread one.
  if (email.approved_by !== "auto") return null;
  const agent = email.kind === "reply" ? "inbox" : "outreach";
  return settings.agents[agent].autonomy === "auto"
    ? null
    : `The ${agent} agent no longer sends on its own, so this one waits for you as well`;
}

async function sendOne(item: Sendable, x: SendContext): Promise<Outcome> {
  const { settings, now } = x;
  // Read again: the list was made before the emails ahead of this one were sent.
  const [email, contact, company] = await Promise.all([
    getEmail(item.email.id),
    getContact(item.contact.id),
    getCompany(item.company.id),
  ]);
  if (email?.status !== "approved" || !contact || !company) return { result: "postponed" };
  const target = { email, contact, company };
  const isReply = email.kind === "reply";
  const cancel = async (why: string, saidNo = false): Promise<Outcome> => {
    await markCancelled(email.id, why);
    await forgetTries(email.id);
    await logEvent(
      "email.withdrawn",
      clip(
        `${nameOf(email)} to ${contact.full_name ?? masked(contact.email ?? "")} at ${company.name} was approved and is withdrawn: ${why}`,
        400,
      ),
      { agent: "system", refType: "email", refId: email.id },
    );
    if (isReply && !saidNo && (await stillWaits(contact.id, email, company))) {
      await reopenAnswerTasks([email.id]);
    }
    return { result: "cancelled" };
  };
  const wait = async (until: Date): Promise<Outcome> => {
    await postponeSend(email.id, until);
    return { result: "postponed" };
  };
  const block = async (guard: GuardVerdict): Promise<Outcome> => {
    if (await blockApproved(email.id, guard)) {
      await logEvent(
        "email.stopped",
        clip(
          `${nameOf(email)} to ${contact.full_name ?? masked(contact.email ?? "")} at ${company.name} was approved and is blocked now: ${guard.blocks[0]}`,
          400,
        ),
        { agent: "system", refType: "email", refId: email.id, data: { blocks: guard.blocks } },
      );
    }
    return { result: "cancelled" };
  };

  if (!contact.email) return cancel("The contact no longer has an address");
  // Two drafts of one touch (a race, or a person approving both) must not both go out, and a follow-up written while
  // a rehearsal was being undone must not reach someone who never got the first email.
  if (!isReply && email.step !== null) {
    if (email.step < contact.sequence_step || (await stepHasLeft(email)))
      return cancel("This step of the sequence has already been sent");
    if (email.step > contact.sequence_step)
      return cancel("The email before this one has not been sent");
  }

  const to = isReply ? await answerAddress(email, contact) : normalizeEmail(contact.email);
  if (!to) {
    return block({
      ok: false,
      blocks: [
        // Masked, because the reason is told in the activity feed as well.
        `The address on this answer (${masked(email.to_addr ?? "")}) is neither the one on record nor the one the message it answers came from`,
      ],
      warnings: email.guard?.warnings ?? [],
    });
  }
  const { verdict, stops } = await judgeNow(target, to, settings);
  if (stops.length) return cancel(stops.join("; "));

  if (isReply) {
    const later = await laterAnswer(email);
    if (later === "no")
      return cancel("They have said no since they wrote the message this answers", true);
    // What they have written since may be a no. The inbox agent or a person reads it first.
    if (later === "unread") return wait(new Date(now.getTime() + 10 * MINUTE));
  }

  const warnings = (more: string[]) => [
    ...new Set([...more, ...verdict.warnings, ...(email.guard?.warnings ?? [])]),
  ];
  const handBack = async (why: string, guard: GuardVerdict): Promise<Outcome> => {
    if (await returnForApproval(email.id, guard)) {
      await logEvent(
        "email.returned",
        `${nameOf(email)} to ${contact.full_name ?? masked(to)} at ${company.name} is back under Needs approval. ${why}`,
        { agent: "system", refType: "email", refId: email.id },
      );
    }
    return { result: "cancelled" };
  };
  const person = needsPerson(email, verdict, settings);
  if (person) return handBack(person, { ...verdict, warnings: warnings([person]) });

  // Looked at with the others when the list was made; a person may have paused the work since.
  if (await planHold(target, await pausedWork(settings))) return { result: "postponed" };

  // A claim may have been withdrawn or a word forbidden since the text was approved.
  const copy = await judgeStoredCopy(email, { contact, company }, settings);
  if (!copy.ok) {
    return block({ ...verdict, ok: false, blocks: copy.blocks, warnings: warnings(copy.warnings) });
  }
  // The claim that let it through unread may be gone from the fact sheet, and only their own record speaks for it now.
  if (copy.needsReview && email.approved_by !== "person") {
    const why =
      "It speaks of a certificate, a partnership or an award that Linwerk may not claim, so a person has to read it";
    return handBack(why, {
      ...verdict,
      needsReview: true,
      warnings: warnings([why, ...copy.warnings]),
    });
  }

  if (!isReply) {
    const when = nextSendTime(settings, contact.country ?? company.country, now);
    if (when.getTime() > now.getTime()) return wait(when);
    const sameDomain = await sentToDomainSince(emailDomain(to), new Date(now.getTime() - DAY));
    if (sameDomain >= settings.sending.maxPerCompanyDomainPerDay)
      return wait(new Date(now.getTime() + DAY / 2));
  }

  // Every email to one person comes from the same mailbox; a reply goes out from the mailbox they wrote to.
  const first = await firstSent(contact.id);
  const answered = isReply && email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  const sticky =
    (answered?.direction === "in" ? answered.to_addr : answered?.from_addr) ??
    first?.from_addr ??
    (await firstLeft(contact.id))?.from_addr ??
    null;
  const box =
    (sticky ? x.boxes.find((b) => b.address === sticky) : undefined) ??
    [...x.boxes].filter(x.available).sort((a, b) => a.address.localeCompare(b.address))[0];
  if (!box || !x.available(box)) return wait(new Date(now.getTime() + x.pause(box)));

  const live = x.mode === "live";
  const kind = live ? "smtp" : "dry_run";
  // Made and stored before the send: were the answer to it lost, a bounce or a reply would still find this email.
  const messageId = live ? newMessageId(box.address) : rehearsalId(box.address);
  if (!(await claimForSending(email.id, { from: box.address, transport: kind, messageId })))
    return { result: "postponed" };

  // It is ours now and nobody else can stop it, so what may have changed until this moment is looked up once more.
  const giveBack = async (): Promise<Outcome> => {
    await unclaim(email.id, email.send_after ?? now, { refund: true });
    return { result: "postponed" };
  };
  const claimed = await lastLook(target, to, x).catch(async (err) => {
    await giveBack();
    throw err;
  });
  if (claimed === "again") return giveBack();
  if (claimed) return cancel(claimed);

  const label = `${nameOf(email)} to ${contact.full_name ?? masked(to)} at ${company.name}`;
  const ref = { agent: "outreach", refType: "email", refId: email.id };
  let sent: SentMail;
  let text: string;
  try {
    const link = unsubscribeUrl(
      settings.sending.publicBaseUrl,
      contact.id,
      contact.email,
      to === normalizeEmail(contact.email) ? undefined : to,
    );
    text = composeBody(
      email.body_text,
      footer(settings, contact, company, link, email.kind, to !== normalizeEmail(contact.email)),
      disclosure(settings, email.approved_by),
    );
    const threadRoot = isReply ? email.in_reply_to : (first?.message_id ?? null);
    const subject =
      !isReply && first && email.step ? threadSubject(first.subject, email.subject) : email.subject;
    sent = await x.transport(box, {
      to,
      subject,
      text,
      messageId,
      inReplyTo: threadRoot,
      unsubscribeUrl: link,
    });
  } catch (err) {
    const e = err as SendError;
    const message = sayable(err, to);
    // Not the error itself: a server's answer in it may quote the person's address.
    console.error(`[growth] sending email ${email.id} from ${box.address} failed`, {
      code: e?.code,
      command: e?.command,
      responseCode: e?.responseCode,
      mayHaveLeft: e?.mayHaveLeft,
    });

    if (e?.mayHaveLeft) {
      await settleInterrupted(
        email.id,
        `The mail server took the message and did not confirm it (${message}). It may have arrived, so it is not sent again; a person must check`,
        moveAfter(email, now, settings),
      );
      await logEvent(
        "email.failed",
        `${label}: the mail server took it and did not confirm. It may have arrived, so it is not sent again. Look in the Sent folder of ${box.address}`,
        { ...ref, data: { interrupted: true, from: box.address } },
      );
      // The next email would most likely end the same way.
      await rest(box.address, `It did not confirm an email: ${message}`, now, "sending");
      await forgetTries(email.id);
      return { result: "failed", broken: box.address, from: box.address };
    }

    const fault = faultOf(e ?? {}, box.address);
    if (fault === "recipient") {
      const why = `The recipient's server refused the address: ${message}`;
      await markBouncedAtSend(email.id, box.address, why);
      if (to === normalizeEmail(contact.email)) {
        await setEmailStatus(contact.id, "bounced");
        await stopContact(contact.id, to, "bounced", "refused at delivery");
      } else {
        // The address they wrote from is gone; the one on record is another and may well work.
        await suppress("email", to, "bounced", "refused at delivery");
      }
      await forgetTries(email.id);
      // Approving the answer closed the task about their message, and they still wait: another way has to be found.
      if (isReply) await reopenAnswerTasks([email.id]);
      return { result: "failed", from: box.address, reached: box.address };
    }
    const { verdict, attempts, behind } = await blame(email, box, e ?? {}, fault, now);
    if (verdict === "rest") {
      const early = !e?.signedIn && !["MAIL FROM", "RCPT TO", "DATA"].includes(e?.command ?? "");
      const nextTry = await rest(box.address, message, now, early ? "sign-in" : "sending");
      // One that has failed before comes after the others that are due: if it is at fault, they get through.
      const until = behind ? new Date(nextTry.getTime() + FIRST_REST) : nextTry;
      await unclaim(email.id, until, { refund: true });
      return { result: "failed", broken: box.address };
    }
    if (verdict === "fail") {
      await markFailed(email.id, message);
      const why =
        fault === "message"
          ? "was refused by the mail server"
          : `was given up after ${attempts} attempts`;
      await logEvent("email.failed", `${label} ${why}: ${message}`, {
        ...ref,
        data: { attempts, refused: fault === "message", from: box.address },
      });
    } else {
      // It stays approved and is tried again.
      const pause = Math.min(LONGEST_WAIT, FIRST_REST * 2 ** (attempts - 1));
      await unclaim(email.id, new Date(now.getTime() + pause));
    }
    // "API" is the client itself, which never spoke to the server.
    const tried = e?.command && e.command !== "API" ? box.address : undefined;
    return { result: "failed", tried };
  }

  // Outside the try: the message has left, so no failure from here on may put it back in the queue.
  await settleSent(
    email.id,
    { from: box.address, transport: kind, messageId: sent.messageId, body: text },
    moveAfter(email, now, settings),
  );
  await logEvent("email.sent", label, { ...ref, data: { mode: x.mode, from: box.address } });
  if (live) {
    const { sends } = await recordOf(box.address);
    await kvSet(recordKey(box.address), { sends: sends + 1, refused: [] } satisfies Doings);
    await forgetTries(email.id);
  }
  return { result: "sent", from: box.address, reached: box.address };
}

/**
 * Whether somebody whose answer is withdrawn is still waiting for one. Not after an objection, in whatever form it was
 * recorded, and not when their details were erased.
 */
async function stillWaits(contactId: number, email: Email, company: Company): Promise<boolean> {
  const contact = await getContact(contactId);
  if (!contact || contact.purged_at) return false;
  if (["unsubscribed", "do_not_contact", "not_interested"].includes(contact.status)) return false;
  for (const address of new Set([contact.email, email.to_addr])) {
    const listed = address && (await isSuppressed(address, company.domain));
    // An address that bounced is no objection: a person can call them, or write to another one.
    if (listed && listed !== "bounced") return false;
  }
  return true;
}

/**
 * The checks that can turn out differently in the moment between the first look and the claim. Null when the email may
 * leave, "again" when it goes back into the queue as it was, else the reason to withdraw it.
 */
async function lastLook(
  { email, contact, company }: Sendable,
  to: string,
  x: SendContext,
): Promise<"again" | string | null> {
  const settings = await x.read();
  if (settings.killSwitch || settings.sending.mode !== x.mode) return "again";
  const [e, k, c] = await Promise.all([
    getEmail(email.id),
    getContact(contact.id),
    getCompany(company.id),
  ]);
  if (!e || !k || !c) return "again";
  // Another text than the one that was checked just now.
  if (e.body_text !== email.body_text || e.subject !== email.subject) return "again";
  const { verdict, stops } = await judgeNow({ email: e, contact: k, company: c }, to, settings);
  if (stops.length) return stops.join("; ");
  // Their country may have been corrected to one that asks for a person. The next look hands it back.
  if (needsPerson(e, verdict, settings)) return "again";
  if (e.kind === "reply" && (await laterAnswer(e))) return "again";
  return null;
}
