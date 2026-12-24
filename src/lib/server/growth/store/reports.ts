import "server-only";
import type { Report } from "@/lib/growth/types";
import { one, q } from "../db";
import { clip } from "../redact";

const MAX_TITLE = 200;

/** A text of any length, without the few characters Postgres refuses. */
const whole = (text: string) => clip(text, text.length);

export async function addReport(r: {
  run_id?: number | null;
  kind: "daily" | "ask";
  title: string;
  question?: string | null;
  body_md: string;
  metrics?: Record<string, unknown>;
  period_start?: Date | null;
  period_end?: Date | null;
}): Promise<Report> {
  const row = await one<Report>(
    `insert into growth.reports (run_id, kind, title, question, body_md, metrics, period_start, period_end)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8) returning *`,
    [
      r.run_id ?? null,
      r.kind,
      clip(r.title, MAX_TITLE),
      r.question == null ? null : whole(r.question),
      whole(r.body_md),
      JSON.stringify(r.metrics ?? {}),
      r.period_start ?? null,
      r.period_end ?? null,
    ],
  );
  return row!;
}

/** Fills in an answer that was created empty when the question was asked. */
export async function fillReport(id: number, title: string, body: string, runId: number | null) {
  await q(
    `update growth.reports set title = $2, body_md = $3, run_id = coalesce($4, run_id) where id = $1`,
    [id, clip(title, MAX_TITLE), whole(body), runId],
  );
}

export function getReport(id: number) {
  return one<Report>(`select * from growth.reports where id = $1`, [id]);
}

export function listReports(o: { kind?: "daily" | "ask"; limit?: number } = {}) {
  return q<Report>(
    `select * from growth.reports where ($1::text is null or kind = $1) order by created_at desc, id desc limit $2`,
    [o.kind ?? null, o.limit ?? 60],
  );
}

/** The last questions of the 24 hours before a question that have an answer, newest first. */
export function answersBefore(question: Report, limit: number) {
  return q<Report>(
    `select * from growth.reports where kind = 'ask' and id < $1 and btrim(question) <> '' and btrim(body_md) <> ''
       and created_at > $2::timestamptz - interval '24 hours'
     order by created_at desc, id desc limit $3`,
    [question.id, question.created_at, limit],
  );
}

export function lastDailyReport() {
  return one<Report>(
    `select * from growth.reports where kind = 'daily' order by created_at desc, id desc limit 1`,
  );
}

export async function markEmailed(id: number) {
  await q(`update growth.reports set emailed_at = now() where id = $1`, [id]);
}

/** The morning reports already stored for the day that starts at a moment, newest first. */
export function dailyReportsFor(periodStart: Date) {
  return q<Report>(
    `select * from growth.reports where kind = 'daily' and period_start = $1 order by id desc`,
    [periodStart],
  );
}

/** Questions without an answer that no job is going to answer any more. */
export function abandonedQuestions(minutes: number) {
  return q<Report>(
    `select r.* from growth.reports r
     where r.kind = 'ask' and r.body_md = '' and r.created_at < now() - make_interval(mins => $1)
       and not exists (select 1 from growth.jobs j where j.agent = 'chief' and j.kind = 'ask'
         and j.status in ('queued', 'running') and j.payload->>'report_id' = r.id::text)
     order by r.id limit 50`,
    [minutes],
  );
}
