import "server-only";
import { randomUUID } from "node:crypto";
import { judgeRecipient, senderProblems } from "@/lib/growth/compliance";
import { UTC_OFFSET } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Email } from "@/lib/growth/types";
import {
  advanceCompanyStage,
  contactedAtCompany,
  emailDomain,
  isSuppressed,
  setEmailStatus,
} from "../store/crm";
import {
  advanceSequence,
  bounceRate,
  claimForSending,
  dueToSend,
  findByMessageId,
  firstSent,
  getEmail,
  interruptedSends,
  mailboxUsage,
  markBouncedAtSend,
  markCancelled,
  markFailed,
  markInterrupted,
  markSent,
  postponeSend,
  resetRehearsal,
  sentToDomainSince,
  unclaim,
  type Sendable,
} from "../store/emails";
import { acquireLease, logEvent, releaseLease } from "../store/runs";
import { isKilled, saveSettings } from "../store/settings";
import { composeBody, disclosure, footer } from "./compose";
import { readMailboxes, type Mailbox } from "./mailboxes";
import { sendSmtp, type OutgoingMail, type SentMail } from "./smtp";
import { hasSecret, stopContact, unsubscribeUrl } from "./unsubscribe";

export type Transport = (box: Mailbox, mail: OutgoingMail) => Promise<SentMail>;

export interface SendReport {
  sent: number;
  postponed: number;
  cancelled: number;
  failed: number;
  /** Why nothing was attempted. */
  skipped?: string;
}

const DAY = 86_400_000;

/** One email is tried this often; when the next try fails as well, it is given up and a person has to look. */
const MAX_ATTEMPTS = 5;

/** Longer than any function may run (800 seconds, see the tick route), so a slow send is never taken for a dead one. */
const INTERRUPTED_MINUTES = 20;

/** A rehearsal: nothing leaves, everything else happens as it would. */
const dryRun: Transport = async (box) => ({
  messageId: `<dry-run-${randomUUID()}@${box.address.split("@")[1]}>`,
  response: "dry run",
});

const DRY_MAILBOX: Mailbox = {
  address: "rehearsal@outreach.invalid",
  name: "Rehearsal",
  user: "",
  pass: "",
  smtp: { host: "", port: 0 },
  imap: null,
};

/** How many emails one mailbox may send in a day right now: a new mailbox starts low and grows by the week. */
export function dailyCap(settings: Settings, now: Date): number {
  const s = settings.sending;
  if (!s.warmupStartedAt) return Math.min(s.warmupStartCap, s.dailyCapPerMailbox);
  const weeks = Math.max(
    0,
    Math.floor((now.getTime() - new Date(s.warmupStartedAt).getTime()) / (7 * DAY)),
  );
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
  next.setUTCHours(s.windowStartHour, Math.floor(Math.random() * 40), 0, 0);
  return new Date(next.getTime() - offset * 3_600_000);
}

/**
 * A permanent refusal of the address itself at SMTP time: a bounce we learn of at once. Only the answer to RCPT TO
 * speaks of the recipient. A refused sender or message, a "try later" (4xx), a sending limit (5.4.x) and a policy
 * or relay refusal (5.7.x) say nothing against the address, and suppressing a person for them would be for good.
 */
const isRecipientRejection = (err: unknown) => {
  const e = err as { responseCode?: number; command?: string; response?: string };
  const code = e?.responseCode ?? 0;
  return (
    e?.command === "RCPT TO" &&
    code >= 550 &&
    code <= 554 &&
    !/\b5\.[47]\.\d+/.test(e.response ?? "")
  );
};

/**
 * A permanent refusal of the message itself, once its content was offered: the same text would be refused again. A
 * sending limit (5.4.x) can be answered at this point too, and passes.
 */
const isMessageRefusal = (err: unknown) => {
  const e = err as { responseCode?: number; command?: string; response?: string };
  const code = e?.responseCode ?? 0;
  return (
    e?.command === "DATA" && code >= 500 && code <= 599 && !/\b5\.4\.\d+/.test(e.response ?? "")
  );
};

/** Whether the failure is the mailbox's (sign-in, connection, sender refused) and not this one message's. */
const isMailboxFault = (err: unknown) => {
  const command = (err as { command?: string })?.command;
  return command !== "RCPT TO" && command !== "DATA";
};

/** After a touch: the person moves to the next one, due the sequence's gap after `sentAt`. */
async function moveOn(
  email: Pick<Email, "contact_id" | "company_id" | "step">,
  sentAt: Date,
  settings: Settings,
) {
  const days = settings.outreach.sequenceDays;
  const step = email.step ?? 0;
  const gap = step + 1 < days.length ? days[step + 1] - days[step] : null;
  if (email.contact_id !== null) {
    const next = gap === null ? null : new Date(sentAt.getTime() + gap * DAY);
    await advanceSequence(email.contact_id, step, next);
  }
  if (email.company_id !== null) await advanceCompanyStage(email.company_id, "contacted");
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
    // Moved on first: were this cut off as well, the email is still found by the next tick.
    if (email.kind === "sequence") await moveOn(email, email.updated_at, settings);
    const failed = await markInterrupted(
      email.id,
      "The send was interrupted; it is unknown whether the message left; not retried to avoid sending twice",
    );
    if (!failed) continue;
    await logEvent(
      "email.failed",
      `${nameOf(email)} to ${email.to_addr}: the send was interrupted. It is unknown whether it left, so it is not sent again`,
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
    `Sending is live: ${emails} rehearsed email(s) no longer count as sent, and ${contacts} contact(s) went back to where they were before the rehearsal${
      answers
        ? `. ${answers} of the emails answered someone who wrote to us and is still waiting`
        : ""
    }`,
    { data: { ...reset } },
  );
}

/**
 * Sends the approved emails whose time has come, one mailbox-slot at a time. Before each send the recipient is
 * checked again (they may have unsubscribed since approval), then the working-hours window, the per-company and
 * per-mailbox limits and the gap between sends. Anything that cannot go now is put off, not dropped.
 *
 * An answer to someone who wrote to us is not cold email: the window, the limits and the gap do not hold it back.
 */
export async function sendDue(
  settings: Settings,
  o: { now?: Date; transport?: Transport; mailboxes?: Mailbox[]; limit?: number } = {},
): Promise<SendReport> {
  const report: SendReport = { sent: 0, postponed: 0, cancelled: 0, failed: 0 };
  const mode = settings.sending.mode;
  if (settings.killSwitch)
    return { ...report, skipped: "Everything is stopped (the kill switch is on)" };
  await recoverInterrupted(settings);
  if (mode === "off") return { ...report, skipped: "Sending is switched off" };

  const problems = senderProblems(settings);
  if (!hasSecret())
    problems.push("GROWTH_SECRET is not set, so unsubscribe links cannot be signed");
  const config = o.mailboxes ? { mailboxes: o.mailboxes, problem: null } : readMailboxes();
  const configured = config.mailboxes;
  if (mode === "live" && !configured.length)
    problems.push(config.problem ?? "No outreach mailbox is configured");
  if (problems.length) return { ...report, skipped: problems.join("; ") };

  const boxes = configured.length ? configured : [DRY_MAILBOX];
  const transport = mode === "live" ? (o.transport ?? sendSmtp) : dryRun;
  const now = o.now ?? new Date();

  if (!(await acquireLease("send", 240))) return { ...report, skipped: "Another tick is sending" };
  try {
    // First, so that rehearsed emails do not dilute the bounce rate either.
    if (mode === "live") await endRehearsal(settings);
    const bounces = await bounceRate(7);
    if (
      mode === "live" &&
      bounces.sent >= 20 &&
      bounces.rate > settings.sending.pauseAtBounceRate
    ) {
      await saveSettings({ sending: { mode: "off" } as Settings["sending"] });
      const why = `Sending paused itself: ${bounces.bounced} of ${bounces.sent} emails bounced in 7 days (${(bounces.rate * 100).toFixed(1)}%)`;
      await logEvent("sending.paused", why);
      return { ...report, skipped: why };
    }

    const cap = dailyCap(settings, now);
    const since = new Date(now.getTime() - DAY);
    const usage = new Map<string, { sent: number; last: Date | null }>();
    for (const box of boxes) usage.set(box.address, await mailboxUsage(box.address, since));
    // A mailbox that failed is left alone for the rest of the tick, not tried once per waiting email.
    const broken = new Set<string>();
    const works = (box: Mailbox) => !broken.has(box.address);
    const free = (box: Mailbox) => {
      const u = usage.get(box.address)!;
      return (
        works(box) &&
        u.sent < cap &&
        (!u.last || now.getTime() - u.last.getTime() >= settings.sending.minGapSeconds * 1000)
      );
    };

    const due = await dueToSend(o.limit ?? 40);
    let warmupStarted = !!settings.sending.warmupStartedAt;
    for (const item of due) {
      const isReply = item.email.kind === "reply";
      // The answers come first in the list, so with no mailbox free nothing after this one can go either.
      if (!isReply && !boxes.some(free)) break;
      if (await isKilled()) break;
      const available = isReply ? works : free;
      const outcome = await sendOne(item, { settings, now, boxes, available, transport, mode });
      report[outcome.result] += 1;
      if (outcome.result === "failed" && outcome.broken) broken.add(outcome.broken);
      if ("from" in outcome && outcome.from) {
        const u = usage.get(outcome.from)!;
        usage.set(outcome.from, { sent: u.sent + 1, last: now });
      }
      if (outcome.result === "sent" && mode === "live" && !warmupStarted) {
        await saveSettings({
          sending: { warmupStartedAt: now.toISOString() } as Settings["sending"],
        });
        warmupStarted = true;
      }
    }
  } finally {
    await releaseLease("send");
  }
  return report;
}

type Outcome =
  | { result: "postponed" | "cancelled" }
  /** `broken`: the mailbox at fault. `from`: the mailbox a message left through although it did not arrive. */
  | { result: "failed"; broken?: string; from?: string }
  | { result: "sent"; from: string };

async function sendOne(
  { email, contact, company }: Sendable,
  x: {
    settings: Settings;
    now: Date;
    boxes: Mailbox[];
    /** Whether a mailbox may send this email now. */
    available: (b: Mailbox) => boolean;
    transport: Transport;
    mode: string;
  },
): Promise<Outcome> {
  const { settings, now } = x;
  const isReply = email.kind === "reply";
  const to = contact.email;
  if (!to) {
    await markCancelled(email.id, "The contact no longer has an address");
    return { result: "cancelled" };
  }
  // Two drafts of one touch (a race, or a person approving both) must not both go out, and a follow-up written while
  // a rehearsal was being undone must not reach someone who never got the first email.
  if (!isReply && email.step !== null && email.step !== contact.sequence_step) {
    await markCancelled(
      email.id,
      email.step < contact.sequence_step
        ? "This step of the sequence has already been sent"
        : "The email before this one has not been sent",
    );
    return { result: "cancelled" };
  }

  // The approval may be days old: check again that this person may still be written to.
  const verdict = judgeRecipient(
    {
      contact,
      company,
      step: email.step ?? 0,
      suppressed: await isSuppressed(to),
      othersContacted: email.step === 0 ? await contactedAtCompany(company.id, contact.id) : 0,
      isReply,
    },
    settings,
  );
  // A sequence email to someone mid-sequence is expected; only the reasons that stop a person count here.
  const stops = verdict.blocks.filter((b) => !b.startsWith("The fit score"));
  if (stops.length) {
    await markCancelled(email.id, stops.join("; "));
    return { result: "cancelled" };
  }

  if (!isReply) {
    const when = nextSendTime(settings, contact.country ?? company.country, now);
    if (when.getTime() > now.getTime()) {
      await postponeSend(email.id, when);
      return { result: "postponed" };
    }
    const sameDomain = await sentToDomainSince(emailDomain(to), new Date(now.getTime() - DAY));
    if (sameDomain >= settings.sending.maxPerCompanyDomainPerDay) {
      await postponeSend(email.id, new Date(now.getTime() + DAY / 2));
      return { result: "postponed" };
    }
  }

  // Every email to one person comes from the same mailbox; a reply goes out from the mailbox they wrote to.
  const first = await firstSent(contact.id);
  const answered = isReply && email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  const sticky =
    (answered?.direction === "in" ? answered.to_addr : answered?.from_addr) ??
    first?.from_addr ??
    null;
  const box =
    (sticky ? x.boxes.find((b) => b.address === sticky) : undefined) ??
    [...x.boxes].filter(x.available).sort((a, b) => a.address.localeCompare(b.address))[0];
  if (!box || !x.available(box)) {
    await postponeSend(email.id, new Date(now.getTime() + settings.sending.minGapSeconds * 1000));
    return { result: "postponed" };
  }

  const kind = x.mode === "live" ? "smtp" : "dry_run";
  if (!(await claimForSending(email.id, { from: box.address, transport: kind })))
    return { result: "postponed" };

  let sent: SentMail;
  let text: string;
  try {
    // Read again now that it is ours: a person may have edited it since the list was made.
    const current = (await getEmail(email.id)) ?? email;
    const link = unsubscribeUrl(settings.sending.publicBaseUrl, contact.id, to);
    text = composeBody(
      current.body_text,
      footer(settings, contact, company, link),
      disclosure(settings, current.approved_by),
    );
    const threadRoot = isReply ? current.in_reply_to : (first?.message_id ?? null);
    const subject =
      !isReply && first && current.step
        ? `Re: ${first.subject.replace(/^re:\s*/i, "")}`
        : current.subject;
    sent = await x.transport(box, {
      to,
      subject,
      text,
      inReplyTo: threadRoot,
      unsubscribeUrl: link,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isRecipientRejection(err)) {
      await markBouncedAtSend(
        email.id,
        box.address,
        `The recipient's server refused the address: ${message}`,
      );
      await setEmailStatus(contact.id, "bounced");
      await stopContact(contact.id, to, "bounced", "refused at delivery");
      return { result: "failed", from: box.address };
    }
    console.error(`[growth] sending email ${email.id} from ${box.address} failed`, err);
    const broken = isMailboxFault(err) ? box.address : undefined;
    const attempts = email.attempts + 1; // with this one, which claimForSending counted
    const refused = isMessageRefusal(err);
    if (refused || attempts > MAX_ATTEMPTS) {
      await markFailed(email.id, message);
      const why = refused
        ? "was refused by the mail server"
        : `was given up after ${attempts} attempts`;
      await logEvent(
        "email.failed",
        `${nameOf(email)} to ${contact.full_name ?? to} at ${company.name} ${why}: ${message}`,
        {
          agent: "outreach",
          refType: "email",
          refId: email.id,
          data: { attempts, refused, from: box.address },
        },
      );
      return { result: "failed", broken };
    }
    // A mailbox or network problem: the email stays approved and is tried again later.
    await unclaim(email.id, new Date(now.getTime() + 15 * 60_000));
    await logEvent("mailbox.error", `Could not send from ${box.address}: ${message}`.slice(0, 300));
    return { result: "failed", broken };
  }

  // Outside the try: the message has left, so no failure from here on may put it back in the queue.
  await markSent(email.id, {
    from: box.address,
    transport: kind,
    messageId: sent.messageId,
    body: text,
  });
  if (!isReply) await moveOn(email, now, settings);
  await logEvent(
    "email.sent",
    `${nameOf(email)} to ${contact.full_name ?? to} at ${company.name}`,
    {
      agent: "outreach",
      refType: "email",
      refId: email.id,
      data: { mode: x.mode, from: box.address },
    },
  );
  return { result: "sent", from: box.address };
}
