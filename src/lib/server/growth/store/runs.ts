import "server-only";
import { randomUUID } from "node:crypto";
import { AGENT_LABELS } from "@/lib/growth/settings";
import type { AgentId, Effort, GrowthEvent, Job, Run, RunStatus, Step } from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { clip, redact, redactValue } from "../redact";

const RUN_COLS = `id, job_id, agent, kind, trigger, status, model, effort, title, summary, input, stats, turns,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, web_searches, cost_usd::float8 as cost_usd, error,
  started_at, finished_at`;

const MAX_VALUE_CHARS = 12_000;

/**
 * A value as the trace stores it: without credentials, and small. One that is too long is kept as the start of its
 * text. The credentials go first, so that a cut cannot leave half of one.
 */
function stored(value: unknown): string {
  const clean = redactValue(value ?? null);
  const text = typeof clean === "string" ? clean : JSON.stringify(clean);
  if (text.length <= MAX_VALUE_CHARS) return JSON.stringify(clean);
  return JSON.stringify({ clipped: true, chars: text.length, head: clip(text, MAX_VALUE_CHARS) });
}

/** A message as it is stored: without credentials, and no longer than its place in the panel can use. */
const line = (text: string, max: number) => clip(redact(text), max);

// ---------------------------------------------------------------------------------------------------------------------
// Events: the activity feed, and the record every dashboard number can be traced to.

export async function logEvent(
  type: string,
  summary: string,
  o: { agent?: string; refType?: string; refId?: number; data?: Record<string, unknown> } = {},
) {
  await q(
    `insert into growth.events (type, agent, summary, ref_type, ref_id, data) values ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      type,
      o.agent ?? null,
      line(summary, 500),
      o.refType ?? null,
      o.refId ?? null,
      JSON.stringify(redactValue(o.data ?? {})),
    ],
  );
}

/** Whether the feed already says this about a row, in the same words. */
export async function hasEvent(type: string, refType: string, refId: number, summary: string) {
  const row = await one(
    `select 1 from growth.events where type = $1 and ref_type = $2 and ref_id = $3 and summary = $4 limit 1`,
    [type, refType, refId, line(summary, 500)],
  );
  return row !== null;
}

export function listEvents(o: { limit?: number; since?: Date; types?: string[] } = {}) {
  return q<GrowthEvent>(
    `select * from growth.events
     where ($1::timestamptz is null or created_at >= $1) and ($2::text[] is null or type = any($2))
     order by created_at desc, id desc limit $3`,
    [o.since ?? null, o.types ?? null, o.limit ?? 50],
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Jobs: the queue the orchestrator works through.

export interface NewJob {
  agent: AgentId | "system";
  kind: string;
  payload?: Record<string, unknown>;
  trigger?: string;
  priority?: number;
  runAfter?: Date;
  /** A second job with the same key is not added: one job per slot, however many ticks plan it. */
  dedupeKey?: string;
  maxAttempts?: number;
}

const INSERT_JOB = `insert into growth.jobs
    (agent, kind, payload, trigger, priority, run_after, dedupe_key, max_attempts)
  values ($1, $2, $3::jsonb, $4, $5, coalesce($6, now()), $7, $8)
  on conflict (dedupe_key) do nothing returning *`;
const jobValues = (j: NewJob) => [
  j.agent,
  j.kind,
  JSON.stringify(j.payload ?? {}),
  j.trigger ?? "schedule",
  j.priority ?? 0,
  j.runAfter ?? null,
  j.dedupeKey ?? null,
  j.maxAttempts ?? 2,
];

/** Adds a job. Returns null when a job with the same dedupe key already exists. */
export const enqueueJob = (j: NewJob): Promise<Job | null> => one<Job>(INSERT_JOB, jobValues(j));

/**
 * SQL: whether the job `j` still has a message to bring to a person, given as an SQL expression for their id: one that
 * was asked for, or one that a run by the timetable is at work on, whose job does not say whom it is for. The refusal
 * of a second request and what the company's page shows both use it, so that the page offers nothing that is refused.
 */
export const preparesMessageTo = (person: string) => `(
  j.agent = 'outreach' and j.kind = 'draft' and j.status in ('queued', 'running')
    and (j.payload->>'contactId' = (${person})::text or exists (
      select 1 from growth.runs r
      where r.job_id = j.id and r.status = 'running' and r.input->'contacts' @> to_jsonb(${person}))))`;

const BEING_PREPARED = `select 1 from growth.jobs j where ${preparesMessageTo("$1::int")} limit 1`;

export const isBeingPrepared = async (contactId: number): Promise<boolean> =>
  (await one(BEING_PREPARED, [contactId])) !== null;

/**
 * Adds the job for a message to one person, or returns null when one is being prepared already. Requests for the same
 * person wait for each other here, so two clicks at once are one job.
 */
export function enqueueMessage(contactId: number, j: NewJob): Promise<Job | null> {
  return tx(async (client) => {
    await client.query(`select pg_advisory_xact_lock(hashtext('linwerk.growth.message'), $1)`, [
      contactId,
    ]);
    if ((await client.query(BEING_PREPARED, [contactId])).rows.length) return null;
    return (await client.query<Job>(INSERT_JOB, jobValues(j))).rows[0] ?? null;
  });
}

/** How far something is that a person asked for. */
export interface UnderWay {
  /** Being worked on now, as against waiting. */
  running: boolean;
  /** An earlier try did not work, and it waits for the next one. */
  tried?: true;
}

/** SQL: those two about the job `j`. A job that was put back untouched has no try to its name. */
export const UNDER_WAY = `j.status = 'running' as running, j.status = 'queued' and j.attempts > 0 as tried`;

export const underWay = (j: { running: boolean; tried: boolean }): UnderWay => ({
  running: j.running,
  ...(j.tried && { tried: true as const }),
});

/**
 * SQL: whether the job `j` has stored its answer. It brings no other after that, although it runs until the agent has
 * said its closing words, and is tried again when those fail.
 */
const HAS_WRITTEN = `exists (select 1 from growth.runs r join growth.emails e on e.run_id = r.id
  where r.job_id = j.id and e.kind = 'reply')`;

/** Whether an earlier try at this job has stored the answer it was for. */
export const hasWritten = async (jobId: number): Promise<boolean> =>
  (await one(`select 1 from growth.jobs j where j.id = $1 and ${HAS_WRITTEN}`, [jobId])) !== null;

const ANSWERS = `select (j.payload->>'email_id')::int as email_id, ${UNDER_WAY} from growth.jobs j
  where j.agent = 'inbox' and j.kind = 'answer' and j.status in ('queued', 'running')
    and j.payload->>'email_id' = any($1::text[])
    and not ${HAS_WRITTEN}
  order by running, j.id desc`;

/** The messages among these for which another answer is still to come, each with how far it is. */
export async function answersUnderWay(emailIds: number[]): Promise<Map<number, UnderWay>> {
  if (!emailIds.length) return new Map();
  const rows = await q<{ email_id: number; running: boolean; tried: boolean }>(ANSWERS, [
    emailIds.map(String),
  ]);
  // Of two the one that is running comes last, and counts.
  return new Map(rows.map((r) => [r.email_id, underWay(r)]));
}

/**
 * Adds the job for another answer to one message, or returns null when one is still to come already. Requests for the
 * same message wait for each other here, so two clicks at once are one job.
 */
export function enqueueAnswer(emailId: number, j: NewJob): Promise<Job | null> {
  return tx(async (client) => {
    await client.query(`select pg_advisory_xact_lock(hashtext('linwerk.growth.answer'), $1)`, [
      emailId,
    ]);
    if ((await client.query(ANSWERS, [[String(emailId)]])).rows.length) return null;
    return (await client.query<Job>(INSERT_JOB, jobValues(j))).rows[0] ?? null;
  });
}

/** Takes the next due job, so that two ticks running at once never take the same one. */
export function claimJob(o: { id?: number; systemOnly?: boolean } = {}): Promise<Job | null> {
  return one<Job>(
    `update growth.jobs set status = 'running', locked_at = now(), attempts = attempts + 1
     where id = (
       select id from growth.jobs
       where status = 'queued' and run_after <= now()
         and ($1::int is null or id = $1) and (not $2::boolean or agent = 'system')
       order by priority desc, run_after, id
       for update skip locked limit 1)
     returning *`,
    [o.id ?? null, o.systemOnly ?? false],
  );
}

export async function finishJob(
  id: number,
  status: "done" | "failed" | "cancelled",
  error?: string,
) {
  await q(
    `update growth.jobs set status = $2, last_error = $3, locked_at = null, finished_at = now() where id = $1`,
    [id, status, error === undefined ? null : line(error, 2000)],
  );
}

/** Puts a failed job back for another try after a delay, or fails it when its tries are used up. */
export async function retryJob(job: Job, error: string, delaySeconds: number) {
  if (job.attempts >= job.max_attempts) return finishJob(job.id, "failed", error);
  await q(
    `update growth.jobs set status = 'queued', last_error = $2, locked_at = null,
       run_after = now() + make_interval(secs => $3) where id = $1`,
    [job.id, line(error, 2000), delaySeconds],
  );
}

/** Records that a job has failed for good. The run list shows failed runs, but a job can also fail without one. */
export async function logJobFailed(
  job: Pick<Job, "id" | "agent" | "kind" | "attempts">,
  error: string,
) {
  const who = job.agent === "system" ? "System" : AGENT_LABELS[job.agent].name;
  const times = job.attempts === 1 ? "once" : `${job.attempts} times`;
  await logEvent("job.failed", `${who}: "${job.kind}" failed ${times}. ${error}`, {
    agent: job.agent,
    refType: "job",
    refId: job.id,
  });
}

/** A function that was cut off leaves its job and run marked running; this puts them right. */
export async function recoverStuck(minutes = 20) {
  const why = "The function ended before the job finished";
  const jobs = await q<Job>(
    `update growth.jobs set
       status = case when attempts >= max_attempts then 'failed' else 'queued' end,
       finished_at = case when attempts >= max_attempts then now() else null end,
       last_error = $2, locked_at = null
     where status = 'running' and locked_at < now() - make_interval(mins => $1) returning *`,
    [minutes, why],
  );
  await q(
    `update growth.runs set status = 'error', error = 'The function ended before the run finished', finished_at = now()
     where status = 'running' and started_at < now() - make_interval(mins => $1)`,
    [minutes],
  );
  for (const job of jobs) if (job.status === "failed") await logJobFailed(job, why);
  return jobs.length;
}

/** A job a person asked for that is over, with what its runs left behind. */
export type EndedRequest = Job & { emails: number; handoffs: number; briefs: number };

/**
 * The jobs a person asked for that are over and that nobody has looked at yet: a message to one person, research on one
 * company, an answer written again. Each is given out once: the mark is set in the same statement, so two ticks cannot
 * both take one. A job that is still to be tried again is "queued" and is not among them.
 */
export function takeEndedRequests(): Promise<EndedRequest[]> {
  const left = (table: string) => `(select count(*)::int from growth.${table} x
       join growth.runs r on r.id = x.run_id where r.job_id = j.id)`;
  return q<EndedRequest>(
    `update growth.jobs j set settled_at = now()
     where j.settled_at is null and j.status in ('done', 'failed', 'cancelled')
       and j.finished_at > now() - interval '7 days'
       and ((j.agent = 'outreach' and j.kind = 'draft' and j.payload->>'contactId' is not null)
         or (j.agent = 'outreach' and j.kind = 'brief')
         or (j.agent = 'inbox' and j.kind = 'answer'))
     returning j.*, ${left("emails")} as emails, ${left("handoffs")} as handoffs, ${left("research_briefs")} as briefs`,
  );
}

export function listJobs(o: { status?: string; limit?: number } = {}) {
  return q<Job>(
    `select * from growth.jobs where ($1::text is null or status = $1)
     order by case status when 'running' then 0 when 'queued' then 1 else 2 end, run_after desc, id desc limit $2`,
    [o.status ?? null, o.limit ?? 50],
  );
}

export async function cancelJob(id: number) {
  await q(
    `update growth.jobs set status = 'cancelled', finished_at = now() where id = $1 and status = 'queued'`,
    [id],
  );
}

/** How many jobs of a kind are waiting or running: the planner does not pile a second one on top. */
export async function activeJobs(agent: string, kind?: string): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.jobs
     where agent = $1 and ($2::text is null or kind = $2) and status in ('queued', 'running')`,
    [agent, kind ?? null],
  );
  return row?.n ?? 0;
}

/** The jobs that are waiting or running, as "agent/kind". */
export async function busyJobs(): Promise<string[]> {
  const rows = await q<{ job: string }>(
    `select distinct agent || '/' || kind as job from growth.jobs where status in ('queued', 'running')`,
  );
  return rows.map((r) => r.job);
}

/** How many jobs are running, and how many could start now. */
export async function jobCounts(): Promise<{ running: number; ready: number }> {
  const row = await one<{ running: number; ready: number }>(
    `select count(*) filter (where status = 'running')::int as running,
       count(*) filter (where status = 'queued' and run_after <= now())::int as ready
     from growth.jobs where status in ('queued', 'running')`,
  );
  return row!;
}

/**
 * Takes the next due job, or the one named by `id` (due or not), unless `maxRunning` jobs run already. A job also
 * waits while another of the same agent runs, because both would work on the same people or the same week; kinds in
 * `parallel` concern one item each and are exempt. Callers queue on a lock, so two ticks cannot both take the last
 * free place.
 */
export function claimRunnable(o: {
  maxRunning: number;
  parallel: string[];
  id?: number;
  /** Kinds that must not start now. */
  except?: string[];
}): Promise<Job | null> {
  return tx(async (client) => {
    await client.query(`select pg_advisory_xact_lock(hashtext('linwerk.growth.claim'))`);
    // Its end is still to come, so whatever was said about an earlier try does not settle it.
    const { rows } = await client.query<Job>(
      `update growth.jobs set status = 'running', locked_at = now(), attempts = attempts + 1, settled_at = null
       where id = (
         select j.id from growth.jobs j
         where j.status = 'queued' and (j.id = $1 or ($1::int is null and j.run_after <= now()))
           and j.kind <> all($2::text[])
           and (j.kind = any($3::text[]) or not exists (
             select 1 from growth.jobs r
             where r.status = 'running' and r.agent = j.agent and r.kind <> all($3::text[])))
           and (select count(*) from growth.jobs r where r.status = 'running') < $4
         order by j.priority desc, j.run_after, j.id limit 1)
         -- Looked at again under the row lock: a person may cancel the job in this very moment.
         and status = 'queued'
       returning *`,
      [o.id ?? null, o.except ?? [], o.parallel, o.maxRunning],
    );
    return rows[0] ?? null;
  });
}

/** Puts a claimed job back untouched, because nothing may run at the moment. It does not count as a try. */
export async function releaseJob(id: number, reason: string) {
  await q(
    `update growth.jobs set status = 'queued', attempts = greatest(attempts - 1, 0), locked_at = null, last_error = $2
     where id = $1 and status = 'running'`,
    [id, line(reason, 2000)],
  );
}

/** Cancels scheduled jobs that could not start for hours, so that a standstill is not followed by all of them at once. */
export async function dropStaleJobs(hours: number): Promise<number> {
  const rows = await q(
    `update growth.jobs set status = 'cancelled', finished_at = now(),
       last_error = 'Its time had passed before it could run'
     where status = 'queued' and trigger = 'schedule' and run_after < now() - make_interval(hours => $1) returning id`,
    [hours],
  );
  return rows.length;
}

/** A job that is still waiting to do this (with any payload when none is given), so it is not queued twice. */
export function waitingJob(agent: string, kind: string, payload?: Record<string, unknown>) {
  return one<Job>(
    `select * from growth.jobs where agent = $1 and kind = $2 and status = 'queued'
       and ($3::jsonb is null or payload = $3::jsonb)
     order by id limit 1`,
    [agent, kind, payload ? JSON.stringify(payload) : null],
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Leases: a named lock with an expiry, for work that must not run twice at once (sending, reading the mailbox).

/** Takes a lease and returns the token that frees it, or null while someone else holds it. */
export async function acquireLease(name: string, seconds: number): Promise<string | null> {
  const token = randomUUID();
  const row = await one(
    `insert into growth.kv (key, value)
       values ($1, jsonb_build_object('until', now() + make_interval(secs => $2), 'token', $3::text))
     on conflict (key) do update set value = excluded.value, updated_at = now()
       where (growth.kv.value->>'until')::timestamptz < now()
     returning key`,
    [`lease:${name}`, seconds, token],
  );
  return row ? token : null;
}

/**
 * Ends a lease. With the token from acquireLease only the holder's own: work that took longer than its lease must not
 * free the lease of whoever took over from it. Without a token it ends whoever holds it.
 */
export async function releaseLease(name: string, token?: string): Promise<void> {
  await q(
    `update growth.kv set value = jsonb_build_object('until', now() - interval '1 second')
     where key = $1 and ($2::text is null or value->>'token' = $2)`,
    [`lease:${name}`, token ?? null],
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Runs and their steps: the trace of everything an agent did.

export async function createRun(r: {
  jobId?: number | null;
  agent: AgentId;
  kind: string;
  trigger: string;
  model: string;
  title: string;
  /** The effort the model is asked for, for the trace. */
  effort?: Effort;
  input?: Record<string, unknown>;
}): Promise<Run> {
  const row = await one<Run>(
    `insert into growth.runs (job_id, agent, kind, trigger, model, title, input, effort)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) returning ${RUN_COLS}`,
    [
      r.jobId ?? null,
      r.agent,
      r.kind,
      r.trigger,
      r.model,
      line(r.title, 500),
      stored(r.input ?? {}),
      r.effort ?? null,
    ],
  );
  return row!;
}

export async function addStep(
  runId: number,
  seq: number,
  s: {
    type: Step["type"];
    name?: string;
    input?: unknown;
    output?: unknown;
    ok?: boolean;
    ms?: number;
  },
) {
  await q(
    `insert into growth.steps (run_id, seq, type, name, input, output, ok, ms)
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`,
    [
      runId,
      seq,
      s.type,
      s.name ?? null,
      stored(s.input),
      stored(s.output),
      s.ok ?? true,
      s.ms === undefined ? null : Math.round(s.ms),
    ],
  );
}

export interface RunTotals {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches: number;
  costUsd: number;
}

/** Writes the totals so far; called after every model turn so a run that is cut off still shows what it spent. */
export async function saveRunProgress(runId: number, t: RunTotals, model?: string) {
  await q(
    `update growth.runs set turns = $2, input_tokens = $3, output_tokens = $4, cache_read_tokens = $5,
       cache_write_tokens = $6, web_searches = $7, cost_usd = $8, model = coalesce($9, model) where id = $1`,
    [
      runId,
      t.turns,
      t.inputTokens,
      t.outputTokens,
      t.cacheReadTokens,
      t.cacheWriteTokens,
      t.webSearches,
      t.costUsd,
      model ?? null,
    ],
  );
}

export async function finishRun(
  runId: number,
  r: { status: RunStatus; summary?: string; error?: string; stats?: Record<string, number> },
) {
  await q(
    `update growth.runs set status = $2, summary = $3, error = $4, stats = $5::jsonb, finished_at = now() where id = $1`,
    [
      runId,
      r.status,
      r.summary === undefined ? null : line(r.summary, 8000),
      r.error === undefined ? null : line(r.error, 4000),
      JSON.stringify(r.stats ?? {}),
    ],
  );
}

export function listRuns(
  o: { agent?: string; limit?: number; since?: Date; offset?: number } = {},
) {
  return q<Run>(
    `select ${RUN_COLS} from growth.runs
     where ($1::text is null or agent = $1) and ($2::timestamptz is null or started_at >= $2)
     order by started_at desc, id desc limit $3 offset $4`,
    [o.agent ?? null, o.since ?? null, o.limit ?? 50, o.offset ?? 0],
  );
}

export function getRun(id: number) {
  return one<Run>(`select ${RUN_COLS} from growth.runs where id = $1`, [id]);
}

export function listSteps(runId: number) {
  return q<Step>(`select * from growth.steps where run_id = $1 order by seq, id`, [runId]);
}

/**
 * Model spend since the start of the current UTC day, by the runs that are still going on as well. One of those that
 * began before midnight counts in full, so that no run escapes the day's budget by starting late.
 */
export async function spendToday(): Promise<number> {
  const row = await one<{ usd: number }>(
    `select coalesce(sum(cost_usd), 0)::float8 as usd from growth.runs
     where status = 'running' or started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
  );
  return row?.usd ?? 0;
}

/** The last run of each agent, for the status cards. */
export function lastRuns() {
  return q<Run>(
    `select distinct on (agent) ${RUN_COLS} from growth.runs order by agent, started_at desc, id desc`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Closed periods, for the reports.

export interface PeriodFilter {
  from: Date;
  to: Date;
  agent?: string;
  limit?: number;
}

export function runsBetween(o: PeriodFilter) {
  return q<Run>(
    `select ${RUN_COLS} from growth.runs
     where started_at >= $1 and started_at < $2 and ($3::text is null or agent = $3)
     order by started_at desc, id desc limit $4`,
    [o.from, o.to, o.agent ?? null, o.limit ?? 50],
  );
}

/** Events of a period; `except` leaves out routine types that would crowd out the notable ones. */
export function eventsBetween(o: PeriodFilter & { except?: string[] }) {
  return q<GrowthEvent>(
    `select * from growth.events
     where created_at >= $1 and created_at < $2 and ($3::text is null or agent = $3) and type <> all($4::text[])
     order by created_at desc, id desc limit $5`,
    [o.from, o.to, o.agent ?? null, o.except ?? [], o.limit ?? 50],
  );
}

/** An event, with how often the same one happened in the period. */
export interface EventGroup extends GrowthEvent {
  times: number;
  first_at: Date;
}

/** Lines of one type in a grouped list, so that many different ones cannot fill it either. */
const MAX_PER_TYPE = 8;

/**
 * The events of a period, newest first, where the same thing happening again counts as one: the last of them stands for
 * all. Numbers do not make a difference, because an error often carries a time or an id.
 */
export function eventsGrouped(o: PeriodFilter & { except?: string[] }) {
  return q<EventGroup>(
    `with numbered as (
       select e.*, row_number() over same as nth,
         count(*) over (partition by type, agent, regexp_replace(summary, '\\d+', '#', 'g'))::int as times,
         min(created_at) over (partition by type, agent, regexp_replace(summary, '\\d+', '#', 'g')) as first_at
       from growth.events e
       where created_at >= $1 and created_at < $2 and ($3::text is null or agent = $3) and type <> all($4::text[])
       window same as (partition by type, agent, regexp_replace(summary, '\\d+', '#', 'g')
         order by created_at desc, id desc)
     ), ranked as (
       select *, row_number() over (partition by type order by created_at desc, id desc) as in_type
       from numbered where nth = 1
     )
     select * from ranked where in_type <= $6 order by created_at desc, id desc limit $5`,
    [o.from, o.to, o.agent ?? null, o.except ?? [], o.limit ?? 50, MAX_PER_TYPE],
  );
}

/** How many events of each type a period had. */
export async function eventCounts(from: Date, to: Date): Promise<Record<string, number>> {
  const rows = await q<{ type: string; n: number }>(
    `select type, count(*)::int as n from growth.events where created_at >= $1 and created_at < $2
     group by type order by type`,
    [from, to],
  );
  return Object.fromEntries(rows.map((r) => [r.type, r.n]));
}
