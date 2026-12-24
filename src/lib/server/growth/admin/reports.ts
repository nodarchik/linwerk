import "server-only";
import type { View } from "@/lib/admin/view";
import { localDay, shiftDay } from "@/lib/admin/format";
import type { Settings } from "@/lib/growth/settings";
import type { Job, JobStatus, Report } from "@/lib/growth/types";
import { emailReport } from "../agents/chief";
import { one, q } from "../db";
import { askChief, requestRun, whyNot } from "../orchestrator/api";
import { health } from "../orchestrator/health";
import { localPeriod } from "../store/metrics";
import { dailyReportsFor, getReport, lastDailyReport } from "../store/reports";
import { getSettings } from "../store/settings";
import { Refusal, refuseWhileStopped } from "./perform";

/* The chief of staff's reports and answers, for the panel. */

export const REPORT_KINDS = ["daily", "ask"] as const;
export const REPORT_FILTERS = { kind: REPORT_KINDS } as const;

export interface ReportLine {
  id: number;
  kind: Report["kind"];
  title: string;
  question: string | null;
  /** False while a question is waiting for its answer. */
  answered: boolean;
  emailed_at: Date | null;
  created_at: Date;
}

const WHERE = `where ($1 = '' or title ilike $2 or question ilike $2 or body_md ilike $2)
  and ($3::text is null or kind = $3) and ($4::int is null or id <> $4)`;

/** One page of reports and questions, newest first. `without` leaves out the one shown in full above the list. */
export async function findReports(
  view: View<"kind">,
  without: number | null = null,
): Promise<{ rows: ReportLine[]; total: number }> {
  const params = [
    view.q,
    `%${view.q.replace(/[\\%_]/g, "\\$&")}%`,
    view.filters.kind ?? null,
    without,
  ];
  const [rows, total] = await Promise.all([
    q<ReportLine>(
      `select id, kind, title, question, body_md <> '' as answered, emailed_at, created_at
       from growth.reports ${WHERE} order by created_at desc, id desc limit $5 offset $6`,
      [...params, view.perPage, view.offset],
    ),
    one<{ n: number }>(`select count(*)::int as n from growth.reports ${WHERE}`, params),
  ]);
  return { rows, total: total!.n };
}

export const latestMorningReport = lastDailyReport;

/** Why the chief cannot be asked for anything now, or null. */
export const whyNoChief = () => whyNot("chief");

/**
 * Stores a question and queues its answer. The caller runs the job after the response. askChief refuses a chief that
 * is switched off or has no API key, and leaves nothing behind when it does.
 */
export async function askQuestion(question: string): Promise<{ reportId: number; jobId: number }> {
  await refuseWhileStopped();
  return askChief(question);
}

export interface WaitingAnswer {
  status: JobStatus | null;
  /** Why it is not being worked on, when that is so. */
  held: string | null;
}

/** Where an unanswered question stands. */
export async function answerProgress(reportId: number): Promise<WaitingAnswer> {
  const [job, why] = await Promise.all([
    one<Pick<Job, "status">>(
      `select status from growth.jobs where agent = 'chief' and kind = 'ask' and payload->>'report_id' = $1
       order by id desc limit 1`,
      [String(reportId)],
    ),
    whyNot("chief"),
  ]);
  const status = job?.status ?? null;
  return { status, held: status === "running" ? null : why };
}

export interface TodaysReport {
  /** The written report on yesterday, if there is one. A plain one built from the numbers does not count. */
  written: Report | null;
  /** The job that is to write it, while there is one. */
  job: "queued" | "running" | null;
}

/** Whether this morning's report is there, on its way, or missing. The same test as the chief's own run makes. */
export async function todaysReport(settings: Settings, now = new Date()): Promise<TodaysReport> {
  const day = shiftDay(localDay(now, settings.timezone), -1);
  const { from } = await localPeriod(day, day, settings.timezone);
  const [reports, job] = await Promise.all([
    dailyReportsFor(from),
    one<{ status: "queued" | "running" }>(
      `select status from growth.jobs where agent = 'chief' and kind = 'daily' and status in ('queued', 'running')
       order by (status = 'running') desc limit 1`,
    ),
  ]);
  return { written: reports.find((r) => !r.metrics.fallback) ?? null, job: job?.status ?? null };
}

/** Queues today's report. A queued one is returned, so that it can be run at once instead of at the next tick. */
export async function requestTodaysReport(now = new Date()): Promise<Job> {
  await refuseWhileStopped();
  const today = await todaysReport(await getSettings(), now);
  if (today.written) throw new Refusal("Today's report is written already.");
  if (today.job === "running") throw new Refusal("Today's report is being written now.");
  return requestRun("chief", "daily");
}

/** Why reports cannot be emailed, or null. Names the setting, never its value. */
export async function whyNoTeamEmail(settings: Settings): Promise<string | null> {
  if (!settings.report.email) return "Emailing the report is switched off in Settings";
  const check = (await health()).checks.find((c) => c.part === "team_email");
  return check?.ok ? null : "Email to the team is not set up: RESEND_API_KEY is not set";
}

export async function emailToTeam(
  reportId: number,
  send?: Parameters<typeof emailReport>[2],
): Promise<string> {
  await refuseWhileStopped();
  const settings = await getSettings();
  const report = await getReport(reportId);
  if (!report) throw new Refusal("This report has been deleted.");
  if (!report.body_md.trim()) throw new Refusal("There is no text to send yet.");
  if (report.emailed_at) throw new Refusal("This report has been emailed already.");
  const why = await whyNoTeamEmail(settings);
  if (why) throw new Refusal(`${why}.`);
  if (!(await emailReport(reportId, settings, send)))
    throw new Refusal("The email did not go out. Recent activity on the overview says why.");
  return "Emailed to the team";
}
