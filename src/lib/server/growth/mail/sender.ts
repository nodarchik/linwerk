import "server-only";
import { randomUUID } from "node:crypto";
import { judgeRecipient, senderProblems } from "@/lib/growth/compliance";
import { UTC_OFFSET } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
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
  mailboxUsage,
  markBouncedAtSend,
  markCancelled,
  markSent,
  postponeSend,
  sentToDomainSince,
  unclaim,
  type Sendable,
} from "../store/emails";
import { acquireLease, logEvent, releaseLease } from "../store/runs";
import { isKilled, saveSettings } from "../store/settings";
import { composeBody, footer } from "./compose";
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

/** Whether the failure is the mailbox's (sign-in, connection, sender refused) and not this one message's. */
const isMailboxFault = (err: unknown) => {
  const command = (err as { command?: string })?.command;
  return command !== "RCPT TO" && command !== "DATA";
};

/**
 * Sends the approved emails whose time has come, one mailbox-slot at a time. Before each send the recipient is
 * checked again (they may have unsubscribed since approval), then the working-hours window, the per-company and
 * per-mailbox limits and the gap between sends. Anything that cannot go now is put off, not dropped.
 */
export async function sendDue(
  settings: Settings,
  o: { now?: Date; transport?: Transport; mailboxes?: Mailbox[]; limit?: number } = {},
): Promise<SendReport> {
  const report: SendReport = { sent: 0, postponed: 0, cancelled: 0, failed: 0 };
  const mode = settings.sending.mode;
  if (settings.killSwitch)
    return { ...report, skipped: "Everything is stopped (the kill switch is on)" };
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
    const free = (box: Mailbox) => {
      const u = usage.get(box.address)!;
      return (
        !broken.has(box.address) &&
        u.sent < cap &&
        (!u.last || now.getTime() - u.last.getTime() >= settings.sending.minGapSeconds * 1000)
      );
    };

    const due = await dueToSend(o.limit ?? 40);
    let warmupStarted = !!settings.sending.warmupStartedAt;
    for (const item of due) {
      if (!boxes.some(free) || (await isKilled())) break;
      const outcome = await sendOne(item, { settings, now, boxes, free, transport, mode });
      report[outcome.result] += 1;
      if (outcome.result === "failed" && outcome.broken) broken.add(outcome.broken);
      if (outcome.result === "sent") {
        const u = usage.get(outcome.from)!;
        usage.set(outcome.from, { sent: u.sent + 1, last: now });
        if (mode === "live" && !warmupStarted) {
          await saveSettings({
            sending: { warmupStartedAt: now.toISOString() } as Settings["sending"],
          });
          warmupStarted = true;
        }
      }
    }
  } finally {
    await releaseLease("send");
  }
  return report;
}

type Outcome =
  | { result: "postponed" | "cancelled" }
  | { result: "failed"; broken?: string }
  | { result: "sent"; from: string };

async function sendOne(
  { email, contact, company }: Sendable,
  x: {
    settings: Settings;
    now: Date;
    boxes: Mailbox[];
    free: (b: Mailbox) => boolean;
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
  // Two drafts of one touch (a race, or a person approving both) must not both go out.
  if (!isReply && email.step !== null && email.step < contact.sequence_step) {
    await markCancelled(email.id, "This step of the sequence has already been sent");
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
  const earliest = await firstSent(contact.id);
  // A rehearsal's message never reached anyone: nothing real may be threaded under it or called a reply to it.
  const first = x.mode === "live" && earliest?.transport === "dry_run" ? null : earliest;
  const answered = isReply && email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  const sticky =
    (answered?.direction === "in" ? answered.to_addr : answered?.from_addr) ??
    first?.from_addr ??
    null;
  const box =
    (sticky ? x.boxes.find((b) => b.address === sticky) : undefined) ??
    [...x.boxes].filter(x.free).sort((a, b) => a.address.localeCompare(b.address))[0];
  if (!box || !x.free(box)) {
    await postponeSend(email.id, new Date(now.getTime() + settings.sending.minGapSeconds * 1000));
    return { result: "postponed" };
  }

  if (!(await claimForSending(email.id))) return { result: "postponed" };

  let sent: SentMail;
  let text: string;
  try {
    // Read again now that it is ours: a person may have edited it since the list was made.
    const current = (await getEmail(email.id)) ?? email;
    const link = unsubscribeUrl(settings.sending.publicBaseUrl, contact.id, to);
    text = composeBody(current.body_text, footer(settings, contact, company, link));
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
      return { result: "failed" };
    }
    // A mailbox or network problem: the email stays approved and is tried again later.
    console.error(`[growth] sending email ${email.id} from ${box.address} failed`, err);
    await unclaim(email.id, new Date(now.getTime() + 15 * 60_000));
    await logEvent("mailbox.error", `Could not send from ${box.address}: ${message}`.slice(0, 300));
    return { result: "failed", broken: isMailboxFault(err) ? box.address : undefined };
  }

  // Outside the try: the message has left, so no failure from here on may put it back in the queue.
  await markSent(email.id, {
    from: box.address,
    transport: x.mode === "live" ? "smtp" : "dry_run",
    messageId: sent.messageId,
    body: text,
  });
  if (!isReply) {
    const days = settings.outreach.sequenceDays;
    const step = email.step ?? 0;
    const gap = step + 1 < days.length ? days[step + 1] - days[step] : null;
    await advanceSequence(
      contact.id,
      step,
      gap === null ? null : new Date(now.getTime() + gap * DAY),
    );
    await advanceCompanyStage(company.id, "contacted");
  }
  await logEvent(
    "email.sent",
    `${isReply ? "Reply" : `Email ${(email.step ?? 0) + 1}`} to ${contact.full_name ?? to} at ${company.name}`,
    {
      agent: "outreach",
      refType: "email",
      refId: email.id,
      data: { mode: x.mode, from: box.address },
    },
  );
  return { result: "sent", from: box.address };
}
