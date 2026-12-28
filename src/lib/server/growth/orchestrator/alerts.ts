import "server-only";
import { AGENT_LABELS } from "@/lib/growth/settings";
import type { Job } from "@/lib/growth/types";
import { sendTeamEmail } from "@/lib/server/mail";
import { one, q } from "../db";
import { mailboxReadAt } from "../mail/inbound";
import { readMailboxes } from "../mail/mailboxes";
import { mailboxTrouble, READ_WITHIN_MS, unreadMail, type MailboxTrouble } from "../mail/sender";
import { logEvent } from "../store/runs";
import { getSettings } from "../store/settings";
import { canMailTeam, teamMail, type TeamSender } from "../team-mail";
import { dayIn } from "./planner";
import { logFailure } from "../redact";

/*
 * Emails to the owners about trouble that cannot wait for the morning report: one a day for each kind. They go to a
 * list of people by ordinary mail, so nothing about a prospect may stand in them, not even in a quoted error.
 *
 * A scheduler that never calls cannot say so itself. The panel shows that; here it is told once it calls again.
 */

const MINUTE = 60_000;
/** A tick comes every five minutes and lasts a quarter of an hour at most. */
const SILENCE_MS = 60 * MINUTE;
/** A server that does not answer once is not worth an email. */
const MAILBOX_PATIENCE_MS = 30 * MINUTE;
/**
 * Trouble with sending ends with the next email that leaves. When none has been due since the mailbox was to be tried
 * again, nobody knows whether it still does not work, and that is not worth an email a day.
 */
const STALE_MS = 60 * MINUTE;
const FAILURES_IN_A_ROW = 3;

interface Alert {
  kind: "scheduler" | "sending" | "mailboxes" | "jobs";
  /** What it is about. The same thing is told once, however many days it stays the latest of its kind. */
  about: string;
  subject: string;
  body: string;
}

/** Since when no tick has come to its end, if that is more than an hour ago. Null also before the first one. */
export function silence(last: { finishedAt: string } | null, now: Date): Date | null {
  const ended = last ? new Date(last.finishedAt) : null;
  return ended && now.getTime() - ended.getTime() > SILENCE_MS ? ended : null;
}

/** An error text without the addresses in it, other than those named. */
const withoutAddresses = (text: string, keep: string) =>
  text.replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, (a) =>
    a.toLowerCase() === keep.toLowerCase() ? a : "[an address]",
  );

/** Whether trouble has lasted long enough to be told, and is not merely one that nothing has put to the test since. */
function worthTelling(b: MailboxTrouble, now: Date) {
  if (now.getTime() - b.since.getTime() < MAILBOX_PATIENCE_MS) return false;
  return !(
    b.side === "send" &&
    b.kind &&
    b.nextTry &&
    now.getTime() - b.nextTry.getTime() > STALE_MS
  );
}

/**
 * Why first emails and follow-ups stand still although no trouble with reading is noted: one mailbox has no way to be
 * read, or reading it never comes to its end. The time is the real one, as in unreadMail.
 */
async function heldUnseen(trouble: MailboxTrouble[]): Promise<string | null> {
  const known = new Set(trouble.filter((b) => b.side === "read").map((b) => b.address));
  const boxes = [];
  for (const box of readMailboxes().mailboxes) {
    if (known.has(box.address)) continue;
    const at = box.imap && (await mailboxReadAt(box.address));
    if (!at || Date.now() - at.getTime() > READ_WITHIN_MS + MAILBOX_PATIENCE_MS) boxes.push(box);
  }
  return boxes.length ? unreadMail(boxes) : null;
}

/** The alert is told by one tick only, once a day, and not again for the same thing. */
const claim = (a: Alert, day: string) =>
  one(
    `insert into growth.kv (key, value) values ($1, jsonb_build_object('day', $2::text, 'about', $3::text))
     on conflict (key) do update set value = excluded.value, updated_at = now()
       where growth.kv.value->>'day' <> $2 and growth.kv.value->>'about' <> $3
     returning key`,
    [`alert:${a.kind}`, day, a.about],
  );

export async function raiseAlerts(o: {
  now?: Date;
  sendTeam?: TeamSender;
  silentSince: Date | null;
}): Promise<{ sent: string[] }> {
  // Read again: sending may have switched itself off a moment ago, or a person may have stopped everything.
  const settings = await getSettings();
  if (settings.killSwitch || !settings.report.email || !canMailTeam(o.sendTeam))
    return { sent: [] };
  const now = o.now ?? new Date();
  const day = dayIn(settings.timezone, now);
  const clock = (d: Date) =>
    `${new Intl.DateTimeFormat("sv-SE", { timeZone: settings.timezone, dateStyle: "short", timeStyle: "short" }).format(d)} (${settings.timezone})`;

  const alerts: Alert[] = [];
  if (o.silentSince) {
    alerts.push({
      kind: "scheduler",
      about: o.silentSince.toISOString(),
      subject: "no round of work was completed for more than an hour",
      body: `No round of work came to its end after ${clock(o.silentSince)}. Until now mail may not have been read or sent, and an opt-out that came in may not have been seen. The scheduler is calling again now.

If this happens again, look at the schedule growth-tick in Vercel and at its log.`,
    });
  }

  const paused = await one<{ id: number; created_at: Date; summary: string }>(
    `select id, created_at, summary from growth.events
     where type = 'sending.paused' and created_at > now() - interval '24 hours' order by id desc limit 1`,
  );
  if (paused && settings.sending.mode === "off") {
    alerts.push({
      kind: "sending",
      about: String(paused.id),
      subject: "sending has switched itself off",
      body: `${paused.summary}. This happened at ${clock(paused.created_at)}. Approved emails wait until a person switches sending on again.

Find out first why the addresses do not exist: [the bounced emails](/admin/outreach). Then switch it on in [the settings](/admin/settings).`,
    });
  }

  const trouble = await mailboxTrouble();
  const boxes = new Map<string, MailboxTrouble[]>();
  for (const b of trouble)
    if (worthTelling(b, now)) boxes.set(b.address, [...(boxes.get(b.address) ?? []), b]);
  // First emails and follow-ups are held for these as well, but no mailbox has failed, so nothing else would say it.
  const held = settings.sending.mode === "live" ? await heldUnseen(trouble) : null;
  if (boxes.size || held) {
    const lines = [...boxes].map(([address, sides]) => {
      const reasons = new Set(
        sides.map((b) => withoutAddresses(b.reason, address).replace(/\s+/g, " ").slice(0, 200)),
      );
      const since = new Date(Math.min(...sides.map((b) => b.since.getTime())));
      return `- ${address}, since ${clock(since)}: ${[...reasons].join("; ")}`;
    });
    const parts = [
      boxes.size && `These mailboxes cannot send or cannot be read:\n\n${lines.join("\n")}`,
      held && `${held}. Answers to people who wrote to us still go out.`,
      "While a mailbox cannot be read, replies and opt-outs in it are not seen: read it by hand until it works. Its details are in OUTREACH_MAILBOXES; [the settings](/admin/settings) show the state.",
    ];
    alerts.push({
      kind: "mailboxes",
      about: day,
      subject:
        boxes.size > 1
          ? `${boxes.size} mailboxes do not work`
          : boxes.size
            ? "a mailbox does not work"
            : "first emails and follow-ups are held back",
      body: parts.filter(Boolean).join("\n\n"),
    });
  }

  // A job that found nothing to do says nothing about whether the agents work.
  const ended = await q<Pick<Job, "id" | "agent" | "kind" | "status">>(
    `select id, agent, kind, status from growth.jobs j
     where status = 'failed' or (status = 'done' and exists (select 1 from growth.runs r where r.job_id = j.id))
     order by finished_at desc nulls last, id desc limit $1`,
    [FAILURES_IN_A_ROW],
  );
  if (ended.length === FAILURES_IN_A_ROW && ended.every((j) => j.status === "failed")) {
    const lines = ended.map(
      (j) => `- ${j.agent === "system" ? "System" : AGENT_LABELS[j.agent].name}: ${j.kind}`,
    );
    alerts.push({
      kind: "jobs",
      about: String(ended[0].id),
      subject: "the last three jobs of the agents failed",
      body: `Each was tried until its tries were used up:

${lines.join("\n")}

The errors are in [the agents' runs](/admin/agents). If all of them name the model service, look at the key and the credit of the Anthropic account.`,
    });
  }

  const send = o.sendTeam ?? sendTeamEmail;
  const sent: string[] = [];
  for (const a of alerts) {
    if (!(await claim(a, day))) continue;
    try {
      await send(teamMail(settings, { ...a, key: `alert-${a.kind}-${day}` }));
      sent.push(a.kind);
      await logEvent("alert.sent", `The owners were told by email: ${a.subject}`);
    } catch (err) {
      logFailure(`[growth] the alert "${a.kind}" could not be sent`, err);
      // The next tick tries again.
      await q("delete from growth.kv where key = $1", [`alert:${a.kind}`]);
    }
  }
  return { sent };
}
