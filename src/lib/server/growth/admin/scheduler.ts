import "server-only";
import type { Settings } from "@/lib/growth/settings";
import { one } from "../db";
import { spendToday } from "../store/runs";
import { getSettings } from "../store/settings";

/** It calls every five minutes; after three missed calls something is wrong. */
const TICK_LATE_MS = 15 * 60_000;

/** Whether the scheduler should have called by now and has not, or never has: one rule for every page that says so. */
export const tickIsLate = (
  tick: { finishedAt: string } | null | undefined,
  now = new Date(),
  allowed = TICK_LATE_MS,
) => !tick || now.getTime() - Date.parse(tick.finishedAt) > allowed;

/**
 * When and why sending switched itself off, or null once a person has set the mode again or a real email has left
 * since: the sender turns the mode off, and only the event says that it was not a person.
 */
export async function pausedItself(settings: Settings): Promise<{ at: Date; why: string } | null> {
  if (settings.sending.mode !== "off") return null;
  return one<{ at: Date; why: string }>(
    `select v.created_at as at, v.summary as why from growth.events v
     where v.type = 'sending.paused'
       and not exists (select 1 from growth.events c
         where c.id > v.id and c.type = 'settings.changed' and c.summary like 'Sending mode:%')
       and not exists (select 1 from growth.emails e where e.transport = 'smtp' and e.sent_at > v.created_at)
     order by v.id desc limit 1`,
  );
}

export interface BudgetState {
  /** US dollars of model spend since midnight UTC, and how many may be spent in a day. */
  spent: number;
  limit: number;
  /** No run is started until `resetsAt`, however soon the timetable would have one. */
  usedUp: boolean;
  /** The next midnight UTC, when the count starts again. */
  resetsAt: Date;
}

/**
 * The day's model budget, for the pages that say when an agent runs next. Kept apart from standstill(): that one also
 * stops planning and releases claimed jobs, which a used-up budget must not.
 */
export async function budgetState(): Promise<BudgetState> {
  const [{ dailyBudgetUsd: limit }, spent] = await Promise.all([getSettings(), spendToday()]);
  const resetsAt = new Date();
  resetsAt.setUTCHours(24, 0, 0, 0);
  return { spent, limit, usedUp: spent >= limit, resetsAt };
}
