import "server-only";
import { AGENT_LABELS, type Settings } from "@/lib/growth/settings";
import type { Job, RunStatus } from "@/lib/growth/types";
import { JOB_KINDS, planFor, type PlanOptions } from "../agents/registry";
import { hasDemoData } from "../demo";
import { runLoop, type LoopResult } from "../llm/loop";
import { hasModelKey, type ModelClient } from "../llm/model";
import { finishJob, logEvent, releaseJob, retryJob } from "../store/runs";
import { getSettings } from "../store/settings";

export interface RunOptions extends PlanOptions {
  /** Epoch milliseconds by which the run must have ended. */
  deadline: number;
  client?: ModelClient;
}

export interface JobOutcome {
  jobId: number;
  agent: Job["agent"];
  kind: string;
  /**
   * done: the agent ran. skipped: there was nothing to do, and no model was asked. retry: it failed and is queued
   * again. failed: it failed for good. cancelled: the agent is switched off. held: nothing may run now, and the job is
   * back in the queue as it was.
   */
  result: "done" | "skipped" | "retry" | "failed" | "cancelled" | "held";
  /** Why, in words, when there is something to say. */
  note?: string;
  runId?: number;
  runStatus?: RunStatus;
  costUsd: number;
  ms: number;
}

/** Longer after each failure: 5, 15, 45 minutes. */
const backoffSeconds = (attempts: number) => 300 * 3 ** (attempts - 1);

/**
 * How long a run of a kind should have. A run that is cut short keeps its saved work and counts as done, so one that
 * can only save at the end, as an article does, must not be begun with a few minutes left.
 */
const minutesNeeded = (kind: string) =>
  kind === "blog" ? 8 : kind === "triage" || kind === "ask" ? 1.5 : 4;

/** The kinds of job that must not be begun with this much time left. */
export const tooLongFor = (ms: number): string[] =>
  Object.values(JOB_KINDS)
    .flat()
    .filter((kind) => minutesNeeded(kind) * 60_000 > ms);

/** What stops the whole system, model or not: the kill switch, or demo data, which live work must not mix with. */
export async function stoppedBy(settings: Settings): Promise<string | null> {
  if (settings.killSwitch) return "The kill switch is on";
  if (await hasDemoData()) return "Demo data is loaded; the agents work again once it is removed";
  return null;
}

/** Why no agent can run, or null. */
export async function standstill(settings: Settings, client?: ModelClient): Promise<string | null> {
  const stopped = await stoppedBy(settings);
  if (stopped || client || hasModelKey()) return stopped;
  return "ANTHROPIC_API_KEY is not set";
}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Runs a claimed job to its end and settles it in the queue. A failure is part of the outcome; it throws only when the
 * database itself cannot be reached, and recoverStuck then puts the job right later.
 */
export async function runJob(job: Job, o: RunOptions): Promise<JobOutcome> {
  const started = Date.now();
  const outcome = (result: JobOutcome["result"], note?: string, run?: LoopResult): JobOutcome => ({
    jobId: job.id,
    agent: job.agent,
    kind: job.kind,
    result,
    note,
    runId: run?.runId,
    runStatus: run?.status,
    costUsd: run?.costUsd ?? 0,
    ms: Date.now() - started,
  });

  const fail = async (error: string, run?: LoopResult): Promise<JobOutcome> => {
    if (job.attempts < job.max_attempts) {
      await retryJob(job, error, backoffSeconds(job.attempts));
      return outcome("retry", error, run);
    }
    await finishJob(job.id, "failed", error);
    const who = job.agent === "system" ? "System" : AGENT_LABELS[job.agent].name;
    // The run list shows failed runs, but a job can also fail before it has one.
    await logEvent("job.failed", `${who}: "${job.kind}" failed ${job.attempts} times. ${error}`, {
      agent: job.agent,
      refType: "job",
      refId: job.id,
    });
    return outcome("failed", error, run);
  };

  let result: LoopResult | undefined;
  try {
    const settings = await getSettings();
    const held = await standstill(settings, o.client);
    if (held) {
      await releaseJob(job.id, held);
      return outcome("held", held);
    }
    if (job.agent !== "system" && !settings.agents[job.agent].enabled) {
      const why = `${AGENT_LABELS[job.agent].name} is switched off`;
      await finishJob(job.id, "cancelled", why);
      return outcome("cancelled", why);
    }

    const plan = await planFor(job, settings, o);
    if ("skip" in plan) {
      await finishJob(job.id, "done", plan.skip);
      await logEvent("job.skipped", `${job.agent}/${job.kind}: ${plan.skip}`, {
        agent: job.agent,
        refType: "job",
        refId: job.id,
      });
      return outcome("skipped", plan.skip);
    }

    const { onDone, ...run } = plan;
    result = await runLoop({
      ...run,
      trigger: job.trigger,
      jobId: job.id,
      deadline: o.deadline,
      client: o.client,
    });
    // Whatever the outcome: this is where a reply that was not read is handed to a person.
    await onDone?.(result);
  } catch (err) {
    console.error(`[growth] job ${job.id} (${job.agent}/${job.kind}) failed`, err);
    return fail(
      result ? `The run ended, but not what follows it: ${words(err)}` : words(err),
      result,
    );
  }

  if (result.status === "error") return fail(result.error ?? "The run failed", result);
  // Asking again would bring the same refusal.
  if (result.status === "refused") {
    await finishJob(job.id, "failed", result.error);
    return outcome("failed", result.error, result);
  }
  await finishJob(job.id, "done", result.error);
  return outcome("done", result.error, result);
}
