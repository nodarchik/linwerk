import "server-only";
import { mailFailure } from "@/lib/admin/failure";
import { localDay, shiftDay } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId, type Report, type Run } from "@/lib/growth/types";
import { countUnread } from "../../messages";
import { one } from "../db";
import { mailboxTrouble } from "../mail/sender";
import { clip } from "../redact";
import { lastTick, schedulePreview } from "../orchestrator/api";
import { standstill } from "../orchestrator/runner";
import { publishedStating, type StatedClaims } from "../publish/claims";
import { enquiries, enquiryCount } from "../store/enquiries";
import {
  daily,
  dryRunSent,
  funnel,
  localPeriod,
  totals,
  type DailyPoint,
  type Pending,
  type Totals,
} from "../store/metrics";
import { lastDailyReport } from "../store/reports";
import { lastRuns } from "../store/runs";
import { recentActivity, type Activity } from "./activity";
import { unreadHold } from "./emails";
import { budgetState, pausedItself, tickIsLate, type BudgetState } from "./scheduler";
import { panelPending, TROUBLE_SIDE } from "./shell";

/** One thing on the "Needs you today" list. */
export interface Need {
  key: string;
  count: number;
  label: string;
  hint: string;
  href: string;
  /** A failure, as against ordinary work. */
  problem?: boolean;
  /** Something stands still: there is nothing to count, so the page shows a warning sign instead of a number. */
  state?: boolean;
}

/** How long the scheduler may be silent before the list at the top names it: six calls missed. */
const SILENT_MS = 30 * 60_000;

/** What stands still, as against work that waits. */
export interface Stoppages {
  /** Why sending switched itself off, while nobody has set the mode since. */
  paused?: string | null;
  /** Mailboxes that cannot send or cannot be read; one that can do neither is in the list twice. */
  mailboxes?: { address: string; side: keyof typeof TROUBLE_SIDE; reason: string }[];
  /** Why first emails and follow-ups wait although sending is live: mail has not been read. */
  unread?: string | null;
  /** Published pieces that say something the fact sheet does not carry, and that nobody has accepted. */
  claims?: Pick<StatedClaims, "title" | "claims">[];
  /** "never": the scheduler has not called yet. "silent": not for half an hour. */
  scheduler?: "never" | "silent" | null;
  /** Agent jobs that used up their attempts in the last 24 hours. */
  failedJobs?: number;
}

/** The first mailbox with trouble, with everything that is wrong with it: sending, reading or both. */
function troubleHint(mailboxes: NonNullable<Stoppages["mailboxes"]>): string {
  const [first] = mailboxes;
  if (!first) return "";
  const its = mailboxes.filter((m) => m.address === first.address);
  // Each reason has its own share of the line, so that a long one does not push the other off it.
  const share = its.length > 1 ? 100 : 130;
  const said = its.map(({ side, reason }) => {
    const why = mailFailure(reason).replace(/[.\s]+$/, "");
    return `${TROUBLE_SIDE[side]}: ${why.length > share ? `${clip(why, share)}…` : why}`;
  });
  return `${first.address} ${said.join("; ")}`;
}

/** What stands still and then what waits for a person, the most urgent first. Only what is really there. */
export function needsFrom(
  p: Pending & { failedRuns: number; messages: number } & Stoppages,
): Need[] {
  const stated = p.claims?.[0];
  const all: Need[] = [
    {
      key: "paused",
      count: p.paused ? 1 : 0,
      label: "Sending switched itself off",
      hint: p.paused ?? "",
      href: links.settings,
      problem: true,
      state: true,
    },
    {
      key: "mailboxes",
      count: new Set(p.mailboxes?.map((m) => m.address)).size,
      label: "Mailboxes with trouble",
      hint: troubleHint(p.mailboxes ?? []),
      // The banners there name each failure and when the next try is. Health only says that the setup is complete.
      href: links.outreach,
      problem: true,
    },
    {
      key: "unread",
      count: p.unread ? 1 : 0,
      label: "First emails and follow-ups are on hold",
      hint: clip(p.unread ?? "", 240),
      href: links.settingsSection("health"),
      problem: true,
      state: true,
    },
    {
      key: "scheduler",
      count: p.scheduler ? 1 : 0,
      label:
        p.scheduler === "never"
          ? "The scheduler has never called"
          : "The scheduler has stopped calling",
      hint: "No agent runs on its own, and no mail is read or sent",
      href: links.settingsSection("health"),
      problem: true,
      state: true,
    },
    {
      key: "jobs",
      count: p.failedJobs ?? 0,
      label: "Agent jobs that gave up",
      hint: "Tried as often as allowed, in the last 24 hours",
      href: links.agents,
      problem: true,
    },
    {
      key: "handoffs",
      count: p.handoffs,
      label: "Replies and leads to pick up",
      hint: "A person has to answer these",
      href: links.inbox,
    },
    {
      key: "emails",
      count: p.emails,
      label: "Messages to read",
      hint: "Each comes with its research. Nothing goes out until you decide",
      href: links.outreach,
    },
    {
      key: "content",
      count: p.content,
      label: "Articles and posts to approve",
      hint: "Written by the marketing agent",
      href: links.content,
    },
    {
      key: "claims",
      count: p.claims?.length ?? 0,
      label: "Published pieces to look at again",
      hint: stated ? clip(`“${stated.title}”: ${stated.claims[0]}`, 160) : "",
      href: `${links.settingsSection("facts")}#published`,
      problem: true,
    },
    {
      key: "messages",
      count: p.messages,
      label: "Unread website messages",
      hint: "From the forms on the website",
      href: links.messages,
    },
    {
      key: "learning",
      count: p.lessons + p.playbooks + p.experiments,
      label: "Lessons, playbooks and experiments to decide",
      hint: "What the coach wants to change",
      // The first tab that has something on it.
      href: p.lessons
        ? links.learning
        : links.learningView(p.playbooks ? "playbooks" : "experiments"),
    },
    {
      key: "blocked",
      count: p.blocked,
      label: "Emails blocked by a rule",
      hint: "Each one holds up the follow-ups to that person",
      href: links.outreachView("blocked"),
      problem: true,
    },
    {
      key: "failed",
      count: p.failed,
      label: "Emails that failed to send",
      hint: "The reason is on each email",
      href: links.outreachView("failed"),
      problem: true,
    },
    {
      key: "runs",
      count: p.failedRuns,
      label: "Failed agent runs",
      hint: "In the last 24 hours",
      href: links.agents,
      problem: true,
    },
  ];
  return all.filter((n) => n.count > 0);
}

export interface AgentLine {
  agent: AgentId;
  enabled: boolean;
  last: Run | null;
  next: Date | null;
}

export interface Overview {
  needs: Need[];
  now: Totals;
  before: Totals;
  /** Enquiries through the website's forms, without job applications, in both periods. */
  enquiries: { now: number; before: number };
  /** How many of the emails counted as sent were a rehearsal. */
  rehearsed: number;
  daily: DailyPoint[];
  stages: Record<string, number>;
  /** Today's model spend, and whether it holds the agents back. */
  budget: BudgetState;
  agents: AgentLine[];
  /** Why no agent runs at the moment, or null. */
  standstill: string | null;
  /** When the scheduler last called, or null before the first time. */
  lastTick: Date | null;
  /** The scheduler should have called by now and has not. */
  tickLate: boolean;
  report: Report | null;
  activity: Activity[];
}

export const DAY_CHOICES = [7, 30] as const;

/**
 * The period of the last `days` local days, today included, and the one before it up to the same time of day, so that
 * a half-finished today is compared with a half-finished day.
 */
export async function periods(days: number, tz: string, now = new Date()) {
  const today = localDay(now, tz);
  const { from } = await localPeriod(shiftDay(today, 1 - days), today, tz);
  const span = days * 86_400_000;
  return {
    from,
    to: now,
    beforeFrom: new Date(from.getTime() - span),
    beforeTo: new Date(now.getTime() - span),
  };
}

export async function overview(settings: Settings, days: number): Promise<Overview> {
  const p = await periods(days, settings.timezone);
  const [
    waiting,
    messages,
    failedRuns,
    now,
    before,
    rehearsed,
    points,
    stages,
    budget,
    runs,
    stopped,
    tick,
    report,
    activity,
    paused,
    failedJobs,
    mailboxes,
    claims,
    web,
    webBefore,
  ] = await Promise.all([
    panelPending(),
    countUnread(),
    one<{ n: number }>(
      `select count(*)::int as n from growth.runs
       where status in ('error', 'refused') and started_at > now() - interval '24 hours'`,
    ),
    totals(p.from, p.to),
    totals(p.beforeFrom, p.beforeTo),
    dryRunSent(p.from, p.to),
    daily(days, settings.timezone),
    funnel(),
    budgetState(),
    lastRuns(),
    standstill(settings),
    lastTick(),
    lastDailyReport(),
    recentActivity(8),
    pausedItself(settings),
    one<{ n: number }>(
      `select count(*)::int as n from growth.jobs
       where status = 'failed' and finished_at > now() - interval '24 hours'`,
    ),
    mailboxTrouble(),
    publishedStating(settings.facts),
    enquiries(p.from, p.to, settings.timezone),
    enquiries(p.beforeFrom, p.beforeTo, settings.timezone),
  ]);
  const next = schedulePreview(settings);
  return {
    needs: needsFrom({
      ...waiting,
      messages,
      failedRuns: failedRuns?.n ?? 0,
      failedJobs: failedJobs?.n ?? 0,
      paused: paused?.why ?? null,
      mailboxes,
      claims,
      unread: await unreadHold(settings, mailboxes),
      scheduler: tickIsLate(tick, new Date(), SILENT_MS) ? (tick ? "silent" : "never") : null,
    }),
    now,
    before,
    enquiries: { now: enquiryCount(web), before: enquiryCount(webBefore) },
    rehearsed,
    daily: points,
    stages: Object.fromEntries(stages.map((s) => [s.stage, s.n])),
    budget,
    agents: AGENT_IDS.map((agent) => ({
      agent,
      enabled: settings.agents[agent].enabled,
      last: runs.find((r) => r.agent === agent) ?? null,
      next: next[agent]?.at ?? null,
    })),
    standstill: stopped,
    lastTick: tick ? new Date(tick.finishedAt) : null,
    tickLate: tickIsLate(tick),
    report,
    activity,
  };
}
