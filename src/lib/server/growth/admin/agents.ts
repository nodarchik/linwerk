import "server-only";
import { plural, shiftDay, sentence } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { View } from "@/lib/admin/view";
import type { AgentSettings, Settings } from "@/lib/growth/settings";
import {
  AGENT_IDS,
  KILL_SWITCH_STOP,
  type AgentId,
  type ContentStatus,
  type EmailStatus,
  type Handoff,
  type Job,
  type Lesson,
  type Playbook,
  type Run,
  type Step,
} from "@/lib/growth/types";
import type { JobKind } from "../agents/registry";
import { enabledSegments } from "../agents/shared";
import { one, q } from "../db";
import { hasModelKey } from "../llm/model";
import {
  lastTick,
  requestRun,
  runQueuedJob,
  schedulePreview,
  whyNot,
  type TickReport,
} from "../orchestrator/api";
import { stoppedBy } from "../orchestrator/runner";
import { MAX_IN_FLIGHT } from "../orchestrator/tick";
import { logFailure, redact as redactText } from "../redact";
import { companiesLeftToEnrich } from "../store/crm";
import { activeLessons, activePlaybook, listPlaybooks } from "../store/learning";
import { agentStats } from "../store/metrics";
import { getRun, lastRuns, spendToday, waitingJob } from "../store/runs";
import { getSettings } from "../store/settings";
import { periods } from "./overview";
import { Refusal, refuseWhileStopped } from "./perform";
import { budgetState, tickIsLate } from "./scheduler";

/* The Agents pages and the trace of a run. */

// ---------------------------------------------------------------------------------------------------------------------
// Words. The stored names are for code; these are for the owners.

const KIND_LABELS: Record<string, string> = {
  "scout/prospect": "Find companies",
  "scout/enrich": "Research imported companies",
  "outreach/draft": "Prepare the next message",
  "outreach/brief": "Research a company",
  "inbox/triage": "Read a reply",
  "inbox/answer": "Write an answer again",
  "marketing/plan": "Plan the week",
  "marketing/blog": "Write an article",
  "marketing/linkedin": "Write LinkedIn posts",
  "coach/nightly": "Review results",
  "chief/daily": "Write the morning report",
  "chief/ask": "Answer a question",
  // The demo data names these three in its own way.
  "inbox/replies": "Read a reply",
  "marketing/write": "Write an article",
  "coach/review": "Review results",
};

/** What a kind of run does, in words. A kind the panel does not know is shown as it is, never hidden. */
export const kindLabel = (agent: string, kind: string) =>
  KIND_LABELS[`${agent}/${kind}`] ?? sentence(kind);

const TRIGGERS: Record<string, string> = {
  schedule: "The timetable",
  manual: "A person",
  reply: "A reply arriving",
  demo: "Demo data",
};

export const triggerLabel = (trigger: string) => TRIGGERS[trigger] ?? sentence(trigger);

/** One sentence on how each agent works, taken from what its module does. */
export const AGENT_WORK: Record<AgentId, string> = {
  scout:
    "Searches the web for companies with a public sign that they need engineers, and records each one with its evidence and a fit score.",
  outreach:
    "Researches one company at a time, saves what it found with the sources, and prepares a message that waits for you.",
  inbox:
    "Reads every reply, stops or resumes the follow-ups, prepares an answer for you to read and hands interested people to you.",
  marketing:
    "Picks the week's topics from the content pillars, gives every outside figure a source and keeps to the approved facts about Linwerk.",
  coach:
    "Reads results, your edits and your rejections each night and turns them into lessons and playbook changes.",
  chief:
    "Reads the system's records and changes nothing: what you read is counted or quoted from them.",
};

/** What the autonomy setting means for this agent; the same two words mean different things for each. */
export function autonomyText(agent: AgentId, autonomy: AgentSettings["autonomy"]): string {
  if (agent === "chief") return "Only reads and reports";
  const auto = autonomy === "auto";
  switch (agent) {
    case "scout":
      return auto ? "Qualifies good fits itself" : "Leaves new companies for you to qualify";
    case "outreach":
      return "Every message waits for you";
    case "inbox":
      return "Every answer waits for you";
    case "marketing":
      return auto ? "Publishes articles itself; posts wait for you" : "Everything waits for you";
    case "coach":
      return auto ? "Lessons apply at once" : "Lessons wait for you";
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Secrets. Errors and tool results are stored as they came, and a mail server or an API may quote a credential back.

/**
 * Takes credentials out of the strings of a value, however deep they are. New texts are cleaned when they are stored;
 * this is for those from before that. Unlike redactValue it keeps the dates in a row as dates.
 */
export function redact<T>(value: T): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return redactText(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object" && !(v instanceof Date))
      return Object.fromEntries(Object.entries(v).map(([k, inner]) => [k, walk(inner)]));
    return v;
  };
  return walk(value) as T;
}

// ---------------------------------------------------------------------------------------------------------------------
// Run now

/** What a person can ask each agent for. The inbox agent has nothing: its work comes from replies. */
export const MANUAL_RUNS: Record<AgentId, string[]> = {
  scout: ["prospect", "enrich"],
  outreach: ["draft"],
  inbox: [],
  marketing: ["plan", "blog", "linkedin"],
  coach: ["nightly"],
  chief: ["daily"],
};

/**
 * When work planned for `at` really starts: not before the budget is there again. Null when the budget does not hold it.
 */
export const waitsForBudget = (at: Date | null, heldUntil: Date | null): Date | null =>
  heldUntil && (!at || at < heldUntil) ? heldUntil : null;

/** The segment field's value for "whichever is next in the rotation". */
export const NEXT_SEGMENT = "next";

/** The pages that start runs export maxDuration = 800, as the tick route does. A minute is kept back. */
export const RUN_BUDGET_MS = (800 - 60) * 1000;

export interface Started {
  jobId: number;
  /** Whether to run it after the response. False when it could only wait, so there is no point in trying. */
  runNow: boolean;
  message: string;
}

/**
 * Queues what a person asked for. It refuses, with the reason, while nothing may run; otherwise there is exactly one
 * waiting job for the request afterwards, however often it is made. It does not run the job: see runNow.
 */
export async function startRun(input: {
  agent: AgentId;
  kind: string;
  segment?: string;
}): Promise<Started> {
  const { agent, kind } = input;
  if (!MANUAL_RUNS[agent].includes(kind)) throw new Refusal("This agent cannot be asked for that.");
  await refuseWhileStopped();
  // Asked here as well: requestRun hands back a waiting prospecting job without looking.
  const why = await whyNot(agent);
  if (why) throw new Refusal(`${why}.`);

  const settings = await getSettings();
  const payload: Record<string, unknown> = {};
  if (kind === "prospect" && input.segment && input.segment !== NEXT_SEGMENT) {
    if (!enabledSegments(settings).some((s) => s.key === input.segment))
      throw new Refusal("That segment is switched off or no longer exists.");
    payload.segment = input.segment;
  }
  const already = await waitingJob(
    agent,
    kind,
    kind === "prospect" && !payload.segment ? undefined : payload,
  );
  const job = await requestRun(agent, kind as JobKind<typeof agent>, payload);

  if ((await spendToday()) >= settings.dailyBudgetUsd)
    return {
      jobId: job.id,
      runNow: false,
      message: "Queued. Today's model budget is used up, so it waits until 00:00 UTC.",
    };
  const running = await one<{ same: number; all: number }>(
    `select count(*) filter (where agent = $1)::int as same, count(*)::int as "all"
     from growth.jobs where status = 'running'`,
    [agent],
  );
  if (running!.same > 0 || running!.all >= MAX_IN_FLIGHT * 2)
    return {
      jobId: job.id,
      runNow: false,
      message: "Queued. Other work is under way; the scheduler starts this one after it.",
    };
  return {
    jobId: job.id,
    runNow: true,
    message: already
      ? "It was queued already. Starting it now."
      : "Starting now. It shows under the agent while it runs.",
  };
}

/**
 * Runs a queued job after the response has gone out. A failure is part of the trace, so nothing is thrown. While the
 * day's budget is used up the job stays in the queue, for the first tick after midnight: a run would stop before its
 * first turn and count as done, and the request would be lost.
 */
export async function runNow(jobId: number): Promise<void> {
  try {
    if ((await spendToday()) >= (await getSettings()).dailyBudgetUsd) return;
    await runQueuedJob(jobId, RUN_BUDGET_MS);
  } catch (err) {
    // The job stays in the queue or is recovered by the scheduler; there is nobody left to tell here.
    logFailure(`[admin] job ${jobId} could not be run`, err);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The queue

/** A job that is waiting or running. */
export interface Work {
  id: number;
  agent: AgentId;
  kind: string;
  status: "queued" | "running";
  trigger: string;
  run_after: Date;
  created_at: Date;
  locked_at: Date | null;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  payload: Record<string, unknown>;
  /** The run of a running job, once there is one. */
  run_id: number | null;
  /** Queued for later, for example a retry. */
  delayed: boolean;
}

export async function activeWork(agent?: AgentId): Promise<Work[]> {
  const rows = await q<Work>(
    `select j.id, j.agent, j.kind, j.status, j.trigger, j.run_after, j.created_at, j.locked_at, j.attempts,
       j.max_attempts, j.last_error, j.payload, j.run_after > now() as delayed,
       (select r.id from growth.runs r where r.job_id = j.id and r.status = 'running'
          order by r.id desc limit 1) as run_id
     from growth.jobs j
     where j.status in ('queued', 'running') and j.agent <> 'system' and ($1::text is null or j.agent = $1)
     order by case j.status when 'running' then 0 else 1 end, j.priority desc, j.run_after, j.id
     limit 100`,
    [agent ?? null],
  );
  return redact(rows);
}

/** A job of the last day that ended without ever becoming a run: skipped, cancelled, or failed before it began. */
export interface Note {
  id: number;
  agent: AgentId;
  kind: string;
  status: Job["status"];
  note: string;
  finished_at: Date;
}

export async function recentNotes(agent?: AgentId): Promise<Note[]> {
  const rows = await q<Note>(
    // Only the latest of each kind: once a kind has run again, the earlier note says nothing any more.
    `select id, agent, kind, status, last_error as note, finished_at from (
       select distinct on (j.agent, j.kind) j.id, j.agent, j.kind, j.status, j.last_error, j.finished_at,
         exists (select 1 from growth.runs r where r.job_id = j.id) as ran
       from growth.jobs j
       where j.finished_at > now() - interval '24 hours' and j.agent <> 'system'
         and ($1::text is null or j.agent = $1)
       order by j.agent, j.kind, j.finished_at desc, j.id desc) latest
     where not ran and last_error is not null
     order by finished_at desc`,
    [agent ?? null],
  );
  return redact(rows);
}

// ---------------------------------------------------------------------------------------------------------------------
// The scheduler's last call

/** The steps of a tick, in the order it takes them. */
const STEP_LABELS: Record<string, string> = {
  setup: "Start",
  recover: "Clean up",
  inbox: "Read mail",
  send: "Send email",
  publish: "Publish",
  retention: "Erase old personal data",
  comeBacks: "Due follow-backs",
  plan: "Plan work",
  run: "Run agents",
  leftovers: "Catch what was missed",
};

const n = (value: unknown): number => (typeof value === "number" ? value : 0);

/** What a step of the tick did, in words. The report is stored JSON, so nothing in it is taken for granted. */
export function describeStep(name: string, result: unknown): string {
  const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  if (typeof r.skipped === "string") return r.skipped;
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
  const some = (parts: (string | false)[], none: string) =>
    parts.filter(Boolean).join(", ") || none;
  const counted = (key: string, one: string, more: string) =>
    n(r[key]) > 0 && plural(n(r[key]), one, more);
  const errors = list(r.errors);

  switch (name) {
    case "setup": {
      const seeded = list(r.seededPlaybooks);
      return seeded.length ? `Wrote a first playbook for ${seeded.join(", ")}` : "Ready";
    }
    case "recover":
      return some(
        [
          counted("cutOffJobs", "cut-off run put back", "cut-off runs put back"),
          counted("droppedJobs", "outdated one dropped", "outdated ones dropped"),
        ],
        "Nothing was stuck",
      );
    case "inbox":
      return some(
        [
          counted("read", "message read", "messages read"),
          counted("replies", "reply", "replies"),
          counted("bounces", "bounce", "bounces"),
          counted("autoReplies", "automatic reply", "automatic replies"),
          counted("unsubscribes", "unsubscribe", "unsubscribes"),
          errors.length > 0 && errors.join("; "),
        ],
        "No new mail",
      );
    case "send":
      return some(
        [
          counted("sent", "email sent", "emails sent"),
          counted("postponed", "postponed", "postponed"),
          counted("cancelled", "cancelled", "cancelled"),
          counted("failed", "failed", "failed"),
        ],
        "Nothing was due",
      );
    case "publish":
      return some(
        [
          counted("blog", "article published", "articles published"),
          counted("linkedin", "LinkedIn post published", "LinkedIn posts published"),
          counted("waiting", "post waits to be posted by hand", "posts wait to be posted by hand"),
          errors.length > 0 && errors.join("; "),
        ],
        "Nothing was due",
      );
    case "retention": {
      const erased = n(r.neverContacted) + n(r.noResponse) + n(r.answered);
      return erased ? `Erased ${plural(erased, "person", "people")}` : "Nothing to erase";
    }
    case "comeBacks":
      return some(
        [counted("handoffs", "person handed to you", "people handed to you")],
        "None due",
      );
    case "plan": {
      const queued = list(r.queued).map((job) => {
        const [agent, kind] = job.split("/");
        return kindLabel(agent, kind ?? "").toLowerCase();
      });
      return queued.length ? `Queued: ${queued.join(", ")}` : "Nothing new was due";
    }
    case "run":
      return n(r.jobs) ? plural(n(r.jobs), "piece of work", "pieces of work") : "Nothing to run";
    case "leftovers":
      return some(
        [
          counted("repliesHandedOver", "reply handed to you", "replies handed to you"),
          counted("questionsClosed", "question closed", "questions closed"),
          counted(
            "requestsHandedBack",
            "request handed back to you",
            "requests handed back to you",
          ),
        ],
        "Nothing was missed",
      );
    default:
      return "Done";
  }
}

const JOB_RESULTS: Record<string, string> = {
  done: "Done",
  skipped: "Nothing to do",
  retry: "Failed, will try again",
  failed: "Failed",
  cancelled: "Cancelled",
  held: "Held back",
};

export interface TickView {
  at: Date;
  ms: number;
  stopped: string | null;
  held: string | null;
  steps: { key: string; label: string; text: string; failed: boolean }[];
  jobs: {
    id: number;
    agent: string;
    label: string;
    result: string;
    note: string | null;
    runId: number | null;
    failed: boolean;
  }[];
}

export function tickView(report: TickReport | null): TickView | null {
  if (!report) return null;
  // The report is stored as jsonb, which does not keep the order of an object's keys.
  const order = Object.keys(STEP_LABELS);
  const steps = Object.entries(report.steps ?? {}).sort(
    ([a], [b]) => order.indexOf(a) - order.indexOf(b),
  );
  return redact({
    at: new Date(report.finishedAt),
    ms: report.ms,
    stopped: report.stopped,
    held: report.held,
    steps: steps.map(([key, step]) => ({
      key,
      label: STEP_LABELS[key] ?? sentence(key),
      text: step?.error ?? describeStep(key, step?.result),
      failed: Boolean(step?.error),
    })),
    jobs: (report.jobs ?? []).map((job) => ({
      id: job.jobId,
      agent: job.agent,
      label: kindLabel(job.agent, job.kind),
      result: JOB_RESULTS[job.result] ?? sentence(job.result),
      note: job.note ?? null,
      runId: job.runId ?? null,
      failed: job.result === "failed" || job.result === "retry",
    })),
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The six agents

export interface AgentCard {
  agent: AgentId;
  settings: AgentSettings;
  /** Why nothing can be asked of it now, or null. */
  blocked: string | null;
  last: Run | null;
  /** The last seven days. */
  week: { runs: number; failed: number; spend: number };
  next: { kind: string; at: Date } | null;
  work: Work[];
  notes: Note[];
}

export interface AgentsOverview {
  cards: AgentCard[];
  segments: { key: string; name: string }[];
  /** Imported companies that wait for research. */
  toEnrich: number;
  modelKey: boolean;
  /** The kill switch or demo data: nothing runs, whatever the timetable says. */
  stopped: string | null;
  /** Today's model budget is used up: no run starts before this moment. Null while there is money left. */
  heldUntil: Date | null;
  tick: TickView | null;
  /** The system is meant to be live and the scheduler has not called for a while. */
  tickLate: boolean;
}

/** Imported companies beyond this are not counted one by one. */
export const ENRICH_COUNT_LIMIT = 200;

/** The next slot of each, what it is doing and what it did: everything the list of agents shows. */
export async function agentsOverview(
  settings: Settings,
  now = new Date(),
): Promise<AgentsOverview> {
  const { from } = await periods(7, settings.timezone, now);
  const [blocked, runs, stats, work, notes, toEnrich, stopped, tick, budget] = await Promise.all([
    Promise.all(AGENT_IDS.map((agent) => whyNot(agent))),
    lastRuns(),
    agentStats(from),
    activeWork(),
    recentNotes(),
    companiesLeftToEnrich(ENRICH_COUNT_LIMIT),
    stoppedBy(settings),
    lastTick(),
    budgetState(),
  ]);
  const next = schedulePreview(settings, now);
  return {
    cards: AGENT_IDS.map((agent, i) => {
      const week = stats.find((s) => s.agent === agent);
      return {
        agent,
        settings: settings.agents[agent],
        blocked: blocked[i],
        last: redact(runs.find((r) => r.agent === agent) ?? null),
        week: { runs: week?.runs ?? 0, failed: week?.failed ?? 0, spend: week?.spend ?? 0 },
        next: next[agent],
        work: work.filter((w) => w.agent === agent),
        notes: notes.filter((note) => note.agent === agent),
      };
    }),
    segments: enabledSegments(settings).map(({ key, name }) => ({ key, name })),
    toEnrich: toEnrich.length,
    modelKey: hasModelKey(),
    stopped,
    heldUntil: budget.usedUp ? budget.resetsAt : null,
    tick: tickView(tick),
    tickLate: !stopped && tickIsLate(tick, now),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// One agent

export const RUN_SORTS = ["started", "duration", "cost"] as const;

const ORDER: Record<(typeof RUN_SORTS)[number], string> = {
  started: "started_at",
  duration: "(coalesce(finished_at, now()) - started_at)",
  cost: "cost_usd",
};

export type RunRow = Pick<
  Run,
  | "id"
  | "kind"
  | "trigger"
  | "status"
  | "error"
  | "title"
  | "started_at"
  | "finished_at"
  | "cost_usd"
>;

/** One page of an agent's runs and how many match in all. */
export async function findRuns(
  agent: AgentId,
  view: View<"status" | "kind">,
): Promise<{ rows: RunRow[]; total: number }> {
  const where = `where agent = $1 and ($2::text is null or $2 =
    case when status = 'stopped' and error = $4 then 'killed' else status end) and ($3::text is null or kind = $3)`;
  const params = [agent, view.filters.status ?? null, view.filters.kind ?? null, KILL_SWITCH_STOP];
  const column = ORDER[view.sort as keyof typeof ORDER] ?? ORDER.started;
  const direction = view.desc ? "desc" : "asc";
  const [rows, total] = await Promise.all([
    q<RunRow>(
      `select id, kind, trigger, status, error, title, started_at, finished_at, cost_usd::float8 as cost_usd
       from growth.runs ${where} order by ${column} ${direction}, id ${direction} limit $5 offset $6`,
      [...params, view.perPage, view.offset],
    ),
    one<{ n: number }>(`select count(*)::int as n from growth.runs ${where}`, params),
  ]);
  return { rows: redact(rows), total: total?.n ?? 0 };
}

/** The kinds this agent has run, plus those it knows: what the kind filter offers. */
export async function runKinds(agent: AgentId): Promise<string[]> {
  const rows = await q<{ kind: string }>(`select distinct kind from growth.runs where agent = $1`, [
    agent,
  ]);
  const known = Object.keys(KIND_LABELS)
    .filter((key) => key.startsWith(`${agent}/`))
    .map((key) => key.split("/")[1]);
  return [...new Set([...known, ...rows.map((r) => r.kind)])];
}

export interface AgentDay {
  /** YYYY-MM-DD in the report time zone. */
  day: string;
  runs: number;
  spend: number;
}

export const CHART_DAYS = 30;

/** Runs and spend of one agent on each of the last 30 local days, empty days as zeros. */
export async function agentDays(agent: AgentId, tz: string, now = new Date()): Promise<AgentDay[]> {
  const { from } = await periods(CHART_DAYS, tz, now);
  const rows = await q<AgentDay>(
    `select to_char(started_at at time zone $2, 'YYYY-MM-DD') as day, count(*)::int as runs,
       coalesce(sum(cost_usd), 0)::float8 as spend
     from growth.runs where agent = $1 and started_at >= $3 group by 1`,
    [agent, tz, from],
  );
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const first = await one<{ day: string }>(
    `select to_char($1::timestamptz at time zone $2, 'YYYY-MM-DD') as day`,
    [from, tz],
  );
  return Array.from({ length: CHART_DAYS }, (_, i) => {
    const day = shiftDay(first!.day, i);
    return byDay.get(day) ?? { day, runs: 0, spend: 0 };
  });
}

export interface AgentDetail {
  blocked: string | null;
  next: { kind: string; at: Date } | null;
  stopped: string | null;
  work: Work[];
  notes: Note[];
  days: AgentDay[];
  runs: RunRow[];
  total: number;
  kinds: string[];
  /** Today's model budget is used up: no run starts before this moment. Null while there is money left. */
  heldUntil: Date | null;
  playbook: Playbook | null;
  /** A newer version that waits for a person, if any. */
  proposed: number | null;
  lessons: Lesson[];
  segments: { key: string; name: string }[];
  toEnrich: number;
}

export async function agentDetail(
  agent: AgentId,
  settings: Settings,
  view: View<"status" | "kind">,
  now = new Date(),
): Promise<AgentDetail> {
  const [
    blocked,
    stopped,
    work,
    notes,
    days,
    page,
    kinds,
    playbook,
    versions,
    lessons,
    toEnrich,
    budget,
  ] = await Promise.all([
    whyNot(agent),
    stoppedBy(settings),
    activeWork(agent),
    recentNotes(agent),
    agentDays(agent, settings.timezone, now),
    findRuns(agent, view),
    runKinds(agent),
    activePlaybook(agent),
    listPlaybooks(agent),
    activeLessons(agent, 50),
    agent === "scout" ? companiesLeftToEnrich(ENRICH_COUNT_LIMIT) : [],
    budgetState(),
  ]);
  return {
    blocked,
    next: schedulePreview(settings, now)[agent],
    stopped,
    heldUntil: budget.usedUp ? budget.resetsAt : null,
    work,
    notes,
    days,
    runs: page.rows,
    total: page.total,
    kinds,
    playbook,
    proposed: versions.find((v) => v.status === "proposed")?.version ?? null,
    lessons,
    segments: enabledSegments(settings).map(({ key, name }) => ({ key, name })),
    toEnrich: toEnrich.length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The trace of one run

/** Something a run made or a step touched, with the page that shows it. */
export interface Product {
  key: string;
  /** "Company", "Draft email". */
  what: string;
  title: string;
  href: string;
  status?:
    | { kind: "email"; value: EmailStatus }
    | { kind: "content"; value: ContentStatus }
    | { kind: "handoff"; value: Handoff["status"] }
    | { kind: "lesson"; value: Lesson["status"] };
}

type Ref =
  "company" | "contact" | "email" | "content" | "handoff" | "lesson" | "experiment" | "report";

/**
 * Which field of a tool's answer names what the tool made or changed. Tools that only read are left out on purpose:
 * they answer with ids too, but the run did not produce those.
 */
const PRODUCES: Record<string, { field: string; ref: Ref }> = {
  save_company: { field: "company_id", ref: "company" },
  save_contact: { field: "contact_id", ref: "contact" },
  save_draft: { field: "email_id", ref: "email" },
  draft_reply: { field: "email_id", ref: "email" },
  save_linkedin_note: { field: "handoff_id", ref: "handoff" },
  handoff: { field: "handoff_id", ref: "handoff" },
  save_idea: { field: "idea_id", ref: "content" },
  save_article: { field: "content_id", ref: "content" },
  save_post: { field: "content_id", ref: "content" },
  add_lesson: { field: "lesson_id", ref: "lesson" },
  retire_lesson: { field: "lesson_id", ref: "lesson" },
  start_experiment: { field: "experiment_id", ref: "experiment" },
  conclude_experiment: { field: "experiment_id", ref: "experiment" },
};

const rowId = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value < 2 ** 31
    ? value
    : null;

const field = (value: unknown, name: string): unknown =>
  value && typeof value === "object" ? (value as Record<string, unknown>)[name] : undefined;

interface Found {
  companies?: number[];
  contacts?: number[];
  emails?: number[];
  content?: number[];
  handoffs?: number[];
  lessons?: number[];
  experiments?: number[];
  reports?: number[];
}

/** Reads the rows and turns each into a line with a link. A row that has been deleted since gives no line. */
async function products(ids: Found): Promise<Map<string, Product>> {
  const out = new Map<string, Product>();
  const add = (ref: Ref, id: number, p: Omit<Product, "key">) =>
    out.set(`${ref}/${id}`, { key: `${ref}/${id}`, ...p, title: redact(p.title) });
  const read = async <T extends { id: number }>(
    list: number[] | undefined,
    sql: string,
    use: (row: T) => void,
  ) => {
    if (list?.length) (await q<T>(sql, [list])).forEach(use);
  };

  await Promise.all([
    read<{ id: number; name: string }>(
      ids.companies,
      `select id, name from growth.companies where id = any($1) order by id`,
      (r) => add("company", r.id, { what: "Company", title: r.name, href: links.company(r.id) }),
    ),
    read<{ id: number; company_id: number; name: string; company: string }>(
      ids.contacts,
      `select k.id, k.company_id, coalesce(k.full_name, k.email, 'No name') as name, c.name as company
       from growth.contacts k join growth.companies c on c.id = k.company_id
       where k.id = any($1) order by k.id`,
      (r) =>
        add("contact", r.id, {
          what: "Contact",
          title: `${r.name} at ${r.company}`,
          href: links.company(r.company_id),
        }),
    ),
    read<{
      id: number;
      company_id: number | null;
      direction: "in" | "out";
      kind: string;
      status: EmailStatus;
      subject: string;
      company: string | null;
    }>(
      ids.emails,
      `select e.id, e.company_id, e.direction, e.kind, e.status, e.subject, c.name as company
       from growth.emails e left join growth.companies c on c.id = e.company_id
       where e.id = any($1) order by e.id`,
      (r) =>
        add("email", r.id, {
          what: r.direction === "in" ? "Reply read" : r.kind === "reply" ? "Draft answer" : "Email",
          title: [r.subject || "No subject", r.company].filter(Boolean).join(", "),
          // An email has no page of its own; the company's page has the conversation.
          href: r.company_id ? links.company(r.company_id) : links.outreach,
          status: { kind: "email", value: r.status },
        }),
    ),
    read<{ id: number; channel: string; status: ContentStatus; title: string }>(
      ids.content,
      `select id, channel, status, title from growth.content where id = any($1) order by id`,
      (r) =>
        add("content", r.id, {
          what:
            r.status === "idea" ? "Idea" : r.channel === "linkedin" ? "LinkedIn post" : "Article",
          title: r.title,
          href: links.contentItem(r.id),
          status: { kind: "content", value: r.status },
        }),
    ),
    read<{ id: number; title: string; status: Handoff["status"] }>(
      ids.handoffs,
      `select id, title, status from growth.handoffs where id = any($1) order by id`,
      (r) =>
        add("handoff", r.id, {
          what: "For you",
          title: r.title,
          href: r.status === "open" ? links.inbox : links.inboxView("done"),
          status: { kind: "handoff", value: r.status },
        }),
    ),
    read<{ id: number; lesson: string; status: Lesson["status"] }>(
      ids.lessons,
      `select id, lesson, status from growth.lessons where id = any($1) order by id`,
      (r) =>
        add("lesson", r.id, {
          what: "Lesson",
          title: r.lesson,
          href: links.learning,
          status: { kind: "lesson", value: r.status },
        }),
    ),
    read<{ id: number; name: string }>(
      ids.experiments,
      `select id, name from growth.experiments where id = any($1) order by id`,
      (r) =>
        add("experiment", r.id, {
          what: "Experiment",
          title: r.name,
          href: links.learningView("experiments"),
        }),
    ),
    read<{ id: number; title: string }>(
      ids.reports,
      `select id, title from growth.reports where id = any($1) order by id`,
      (r) => add("report", r.id, { what: "Report", title: r.title, href: links.report(r.id) }),
    ),
  ]);
  return out;
}

export interface TraceStep extends Step {
  made: Product[];
}

export interface Trace {
  run: Run;
  steps: TraceStep[];
  /** Everything the database says this run made, whether or not a step names it. */
  made: Product[];
  /** The queue entry behind the run, while it is still there. */
  job: { status: Job["status"]; attempts: number; max_attempts: number } | null;
  /** The segment a prospecting run was for. */
  segment: string | null;
}

/** The effort the model was asked for. Older runs did not store it, and today's setting may not be what they had. */
export const effortOf = (run: Pick<Run, "effort">) =>
  run.effort ? sentence(run.effort) : "Not recorded";

export async function runTrace(id: number): Promise<Trace | null> {
  if (id >= 2 ** 31) return null; // no such row, and Postgres would refuse the number
  const run = await getRun(id);
  if (!run) return null;
  const ids = (sql: string, params: unknown[] = [run.id]) =>
    q<{ id: number }>(sql, params).then((rows) => rows.map((r) => r.id));
  const [rows, job, companies, emails, content, handoffs, lessons, reports, playbooks] =
    await Promise.all([
      // In the order they were written. `seq` would not do: a second reading is stored with a number of 10,000 or
      // more (agents/review.ts), which would put every guard check after the whole run.
      q<Step>(`select * from growth.steps where run_id = $1 order by id`, [run.id]),
      run.job_id
        ? one<Pick<Job, "status" | "attempts" | "max_attempts" | "payload">>(
            `select status, attempts, max_attempts, payload from growth.jobs where id = $1`,
            [run.job_id],
          )
        : null,
      ids(`select id from growth.companies where source = $1`, [`scout run ${run.id}`]),
      ids(`select id from growth.emails where run_id = $1 and direction = 'out'`),
      ids(`select id from growth.content where run_id = $1`),
      ids(`select id from growth.handoffs where run_id = $1`),
      ids(`select id from growth.lessons where run_id = $1`),
      ids(`select id from growth.reports where run_id = $1`),
      // Playbooks do not record their run; the step that proposed one does.
      q<{ agent: string; version: number }>(
        `select output->>'agent' as agent, (output->>'version')::int as version from growth.steps
         where run_id = $1 and name = 'propose_playbook' and ok and output->>'version' ~ '^[0-9]{1,6}$'`,
        [run.id],
      ),
    ]);

  const made: Found = { companies, emails, content, handoffs, lessons, reports };
  const input = run.input ?? {};
  const reply = rowId(input.email_id);
  const want: Required<Found> = {
    companies: [...companies],
    contacts: [],
    emails: [...emails, ...(reply ? [reply] : [])],
    content: [...content],
    handoffs: [...handoffs],
    lessons: [...lessons],
    experiments: [],
    reports: [...reports],
  };
  const listOf: Record<Ref, number[]> = {
    company: want.companies,
    contact: want.contacts,
    email: want.emails,
    content: want.content,
    handoff: want.handoffs,
    lesson: want.lessons,
    experiment: want.experiments,
    report: want.reports,
  };
  const named = rows.map((step) => {
    const rule = step.type === "tool" && step.ok && step.name ? PRODUCES[step.name] : undefined;
    const target = rule ? rowId(field(step.output, rule.field)) : null;
    if (rule && target) listOf[rule.ref].push(target);
    return rule && target ? `${rule.ref}/${target}` : null;
  });
  const found = await products(want);
  const take = (ref: Ref, list: number[] | undefined) =>
    (list ?? []).flatMap((n) => found.get(`${ref}/${n}`) ?? []);

  const steps = rows.map((step, i): TraceStep => {
    const own = named[i] ? found.get(named[i]!) : undefined;
    const lines = own ? [own] : [];
    // The report tools answer without an id; the report knows which run wrote it.
    if (step.ok && (step.name === "submit_report" || step.name === "submit_answer"))
      lines.push(...take("report", reports));
    if (step.ok && step.name === "propose_playbook")
      lines.push({
        key: `playbook/${step.id}`,
        what: "Playbook",
        title: "The proposed version",
        href: links.learningView("playbooks"),
      });
    return { ...step, input: redact(step.input), output: redact(step.output), made: lines };
  });

  const segment = field(job?.payload, "segment") ?? input.segment;
  return {
    run: redact(run),
    steps,
    made: [
      ...(reply ? take("email", [reply]) : []),
      ...take("company", made.companies),
      ...take("email", made.emails),
      ...take("content", made.content),
      ...take("handoff", made.handoffs),
      ...take("lesson", made.lessons),
      ...take("report", made.reports),
      ...playbooks.map((p) => ({
        key: `playbook/${p.agent}/${p.version}`,
        what: "Playbook",
        title: `Version ${p.version} for ${p.agent}`,
        href: links.learningView("playbooks"),
      })),
    ],
    job: job && { status: job.status, attempts: job.attempts, max_attempts: job.max_attempts },
    segment: typeof segment === "string" ? segment : null,
  };
}
