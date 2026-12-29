import "server-only";
import { AGENT_LABELS } from "@/lib/growth/settings";
import type { AgentId, Job } from "@/lib/growth/types";
import { ensureSeedPlaybooks, PARALLEL_KINDS, type JobKind } from "../agents/registry";
import { addReport } from "../store/reports";
import {
  claimRunnable,
  enqueueAnswer,
  enqueueJob,
  enqueueMessage,
  waitingJob,
} from "../store/runs";
import { getSettings } from "../store/settings";
import { MANUAL_PRIORITY, rememberSegment, upcomingSegment } from "./planner";
import { runJob, standstill, tooLongFor, type JobOutcome, type RunOptions } from "./runner";
import { MAX_IN_FLIGHT } from "./tick";

/* What the admin panel calls. */

/** A run must end before recoverStuck, after 20 minutes, takes it for a dead one and starts it again. */
const MAX_RUN_MS = 15 * 60_000;

export { schedulePreview } from "./planner";
export { lastTick, type TickReport } from "./tick";
export type { JobOutcome } from "./runner";

/**
 * Whether the scheduler can prove itself. A short secret counts as none: the route that it opens is public, spends money
 * and sends mail, so it must not be opened by guessing.
 */
export const hasCronSecret = () => (process.env.CRON_SECRET ?? "").length >= 16;

/** The request cannot be taken now. The message says why, in words for the person who asked. */
export class NotNow extends Error {}

/** Why an agent cannot be asked for anything at the moment, or null. For the panel to say so before a click. */
export async function whyNot(agent: AgentId): Promise<string | null> {
  const settings = await getSettings();
  if (!settings.agents[agent].enabled) return `${AGENT_LABELS[agent].name} is switched off`;
  return standstill(settings);
}

async function queue(agent: AgentId, kind: string, payload: Record<string, unknown>): Promise<Job> {
  const why = await whyNot(agent);
  if (why) throw new NotNow(why);
  // A second click, or a slot that is waiting anyway: the same work is not done twice.
  const waiting = await waitingJob(agent, kind, payload);
  if (waiting) return waiting;
  const job = await enqueueJob({
    agent,
    kind,
    payload,
    trigger: "manual",
    priority: MANUAL_PRIORITY,
  });
  return job!;
}

/**
 * Queues a job a person asked for and returns it. Without a segment, scout/prospect takes the next one in the rotation.
 * Throws NotNow when nothing may run. The next tick runs the job, or runQueuedJob does so at once.
 */
export async function requestRun<A extends AgentId>(
  agent: A,
  kind: JobKind<A>,
  payload: Record<string, unknown> = {},
): Promise<Job> {
  if (agent !== "scout" || kind !== "prospect" || payload.segment)
    return queue(agent, kind, payload);
  const waiting = await waitingJob(agent, kind);
  if (waiting) return waiting;
  const segment = await upcomingSegment(await getSettings());
  if (!segment) throw new NotNow("No segment is switched on");
  const job = await queue(agent, kind, { ...payload, segment: segment.key });
  await rememberSegment(segment.key);
  return job;
}

/**
 * Runs one queued job now, within `budgetMs`. Null when it was not started: it is running or finished already, another
 * run of the same agent is under way, or the time is too short for it. A job still in the queue is taken by the next
 * tick. The server action's page needs a maxDuration somewhat above the budget.
 */
export async function runQueuedJob(
  jobId: number,
  budgetMs: number,
  o: Omit<RunOptions, "deadline"> = {},
): Promise<JobOutcome | null> {
  const budget = Math.min(budgetMs, MAX_RUN_MS);
  const deadline = Date.now() + budget;
  await ensureSeedPlaybooks();
  const job = await claimRunnable({
    id: jobId,
    // A person is waiting for this one, so it may go beside a full set of scheduled runs.
    maxRunning: MAX_IN_FLIGHT * 2,
    parallel: PARALLEL_KINDS,
    except: tooLongFor(budget),
  });
  return job && runJob(job, { ...o, deadline });
}

/**
 * Queues a message to one person, which somebody asked for. Null when one to them is being prepared already. Throws
 * NotNow when nothing may run.
 */
export async function requestMessage(
  payload: { contactId: number } & Record<string, unknown>,
): Promise<Job | null> {
  const why = await whyNot("outreach");
  if (why) throw new NotNow(why);
  return enqueueMessage(payload.contactId, {
    agent: "outreach",
    kind: "draft" satisfies JobKind<"outreach">,
    payload,
    trigger: "manual",
    priority: MANUAL_PRIORITY,
  });
}

/**
 * Queues another answer to one message, whose last one was turned down. Null when one is still to come already: that
 * one does not know what this person wants. Throws NotNow when nothing may run.
 */
export async function requestAnswer(
  payload: { email_id: number } & Record<string, unknown>,
): Promise<Job | null> {
  const why = await whyNot("inbox");
  if (why) throw new NotNow(why);
  return enqueueAnswer(payload.email_id, {
    agent: "inbox",
    kind: "answer" satisfies JobKind<"inbox">,
    payload,
    trigger: "manual",
    priority: MANUAL_PRIORITY,
  });
}

/** Stores a question for the chief and queues its answer, which appears in the report when the run has ended. */
export async function askChief(question: string): Promise<{ reportId: number; jobId: number }> {
  const text = question.trim();
  if (!text) throw new NotNow("Write a question first");
  // Checked before the report is stored, so that a refused question leaves nothing behind.
  const why = await whyNot("chief");
  if (why) throw new NotNow(why);
  const report = await addReport({
    kind: "ask",
    title: text.replace(/\s+/g, " "),
    question: text,
    body_md: "",
  });
  const job = await queue("chief", "ask", { report_id: report.id });
  return { reportId: report.id, jobId: job.id };
}
