import "server-only";
import { emailReport, storePlainReport, type TeamSender } from "../agents/chief";
import { kvGet, one } from "../db";
import type { ModelClient } from "../llm/model";
import { localPeriod } from "../store/metrics";
import { dailyReportsFor } from "../store/reports";
import { acquireLease, releaseLease, spendToday } from "../store/runs";
import { getSettings } from "../store/settings";
import { canMailTeam } from "../team-mail";
import { addDays, dayIn, momentAt } from "./planner";
import { standstill } from "./runner";

/*
 * The morning report has to come, because a morning without one looks the same as a quiet night. The chief writes it. When
 * the chief cannot, the owners get the key numbers without a written summary, and an email that did not leave is sent
 * again.
 */

export interface ReportSettled {
  /** The report was built without the model. */
  plain: boolean;
  /** A report that was waiting to be emailed has left. */
  emailed: boolean;
}

/** How long after its hour the chief may take, queue and second try included. */
const PATIENCE_MS = 60 * 60_000;

export async function settleReport(o: {
  now?: Date;
  client?: ModelClient;
  sendTeam?: TeamSender;
}): Promise<ReportSettled> {
  const settled: ReportSettled = { plain: false, emailed: false };
  const settings = await getSettings();
  if (settings.killSwitch || !settings.agents.chief.enabled) return settled;
  const now = o.now ?? new Date();
  const tz = settings.timezone;
  const today = dayIn(tz, now);
  const late = now.getTime() - momentAt(today, settings.report.hour * 60, tz).getTime();
  if (late < 0) return settled;
  // The chief is at it: what it has stored may still change, and it sends the email itself.
  const writing = await one(
    `select 1 from growth.jobs where agent = 'chief' and kind = 'daily' and status = 'running' limit 1`,
  );
  if (writing) return settled;

  const day = addDays(today, -1);
  const { from, to } = await localPeriod(day, day, tz);
  let reports = await dailyReportsFor(from);
  if (!reports.length) {
    const why =
      (await standstill(settings, o.client)) ??
      ((await spendToday()) >= settings.dailyBudgetUsd
        ? `The daily budget of $${settings.dailyBudgetUsd} is used up`
        : null);
    if (!why && late < PATIENCE_MS) return settled;
    // On its first day the system has no yesterday to report on.
    const existed = await one("select 1 from growth.events where created_at < $1 limit 1", [to]);
    if (!existed) return settled;
    const lease = await acquireLease("daily-report", 120);
    if (!lease) return settled;
    try {
      reports = await dailyReportsFor(from);
      if (!reports.length) {
        const reason = why ?? "The chief of staff did not finish it in time";
        reports = [await storePlainReport(settings, now, `${reason}.`)];
        settled.plain = true;
      }
    } finally {
      await releaseLease("daily-report", lease);
    }
  }

  // The written report when there is one. The plain one is of no use to someone who has the other.
  const report = reports.find((r) => !r.metrics.fallback) ?? reports[0];
  if (report.emailed_at || !settings.report.email || !canMailTeam(o.sendTeam)) return settled;
  const tried = await kvGet<{ next: string }>(`report:${report.id}:email`);
  if (tried && now < new Date(tried.next)) return settled;
  settled.emailed = await emailReport(report.id, settings, o.sendTeam, now);
  return settled;
}
