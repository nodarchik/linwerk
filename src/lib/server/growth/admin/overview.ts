import "server-only";
import { localDay, shiftDay } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId, type Report, type Run } from "@/lib/growth/types";
import { one } from "../db";
import { lastTick, schedulePreview } from "../orchestrator/api";
import { standstill } from "../orchestrator/runner";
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
import { lastRuns, spendToday } from "../store/runs";
import { recentActivity, type Activity } from "./activity";
import { tickIsLate } from "./scheduler";
import { panelPending } from "./shell";
import { countUnread } from "./messages";

/** One thing on the "Needs you today" list. */
export interface Need {
  key: string;
  count: number;
  label: string;
  hint: string;
  href: string;
  /** A failure, as against ordinary work. */
  problem?: boolean;
}

/** What waits for a person, the most urgent first. Only what is really there. */
export function needsFrom(p: Pending & { failedRuns: number; messages: number }): Need[] {
  const all: Need[] = [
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
      label: "Emails to approve",
      hint: "Nothing goes out until you do",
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
      key: "messages",
      count: p.messages,
      label: "Unread website messages",
      hint: "From the forms on the website",
      href: links.messages,
    },
    {
      key: "learning",
      count: p.lessons + p.playbooks,
      label: "Lessons and playbooks to accept",
      hint: "What the coach wants to change",
      href: p.lessons ? links.learning : links.learningView("playbooks"),
    },
    {
      key: "blocked",
      count: p.blocked,
      label: "Emails blocked by a rule",
      hint: "Each one holds up that person's sequence",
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
  /** How many of the emails counted as sent were a rehearsal. */
  rehearsed: number;
  daily: DailyPoint[];
  stages: Record<string, number>;
  spentToday: number;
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
    spentToday,
    runs,
    stopped,
    tick,
    report,
    activity,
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
    spendToday(),
    lastRuns(),
    standstill(settings),
    lastTick(),
    lastDailyReport(),
    recentActivity(8),
  ]);
  const next = schedulePreview(settings);
  return {
    needs: needsFrom({ ...waiting, messages, failedRuns: failedRuns?.n ?? 0 }),
    now,
    before,
    rehearsed,
    daily: points,
    stages: Object.fromEntries(stages.map((s) => [s.stage, s.n])),
    spentToday,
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
