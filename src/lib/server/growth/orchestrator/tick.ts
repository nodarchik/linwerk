import "server-only";
import type { Settings } from "@/lib/growth/settings";
import type { AgentId } from "@/lib/growth/types";
import { ensureSeedPlaybooks, PARALLEL_KINDS } from "../agents/registry";
import { ensureSchema, kvGet, kvSet } from "../db";
import { pollInboxes, type InboundReport } from "../mail/inbound";
import { sendDue, type SendReport } from "../mail/sender";
import { publishDue, type PublishReport } from "../publish";
import { comeBacksDaily, purgeDaily, type ComeBackReport, type PurgeReport } from "../retention";
import { createHandoff, unreadReplies } from "../store/emails";
import { abandonedQuestions, fillReport } from "../store/reports";
import { claimRunnable, dropStaleJobs, jobCounts, recoverStuck, spendToday } from "../store/runs";
import { getSettings } from "../store/settings";
import { GRACE_HOURS, planJobs } from "./planner";
import {
  runJob,
  standstill,
  stoppedBy,
  tooLongFor,
  type JobOutcome,
  type RunOptions,
} from "./runner";

/** Model runs under way at once, over all ticks. Ticks overlap, since each lasts as long as the runs it started. */
export const MAX_IN_FLIGHT = 2;

/** No run is started with less than this left. */
const MIN_RUN_MS = 90_000;

const DEFAULT_BUDGET_MS = 600_000;

/** How long a reply may wait for the inbox agent before a person is asked to read it. */
const REPLY_WAIT_MINUTES = 60;

const LAST_TICK = "tick:last";

/** What each step reports, in the order the steps run. */
interface Steps {
  setup: { seededPlaybooks: AgentId[] };
  recover: { cutOffJobs: number; droppedJobs: number };
  inbox: InboundReport;
  send: SendReport;
  publish: PublishReport;
  retention: PurgeReport;
  comeBacks: ComeBackReport;
  plan: { queued: string[] };
  run: { jobs: number };
  leftovers: { repliesHandedOver: number; questionsClosed: number };
}

export interface TickReport {
  startedAt: string;
  finishedAt: string;
  ms: number;
  /** Why the tick did nothing after the setup (the kill switch, demo data, no database), or null. */
  stopped: string | null;
  steps: { [K in keyof Steps]?: { ms: number; result?: Steps[K]; error?: string } };
  jobs: JobOutcome[];
  /** Why no run was started although jobs may be waiting, or null when none was left behind. */
  held: string | null;
}

export interface TickOptions extends Omit<RunOptions, "deadline"> {
  /** How long the tick may take in all. */
  budgetMs?: number;
  inbox?: Parameters<typeof pollInboxes>[0];
  send?: Parameters<typeof sendDue>[1];
  publish?: Parameters<typeof publishDue>[1];
}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

/**
 * One turn of the whole system, called every few minutes: read the mail, send and publish what is due, queue what the
 * timetable asks for, and run queued jobs while time remains. A step that fails is reported and the next one still
 * runs. Ticks may overlap: every step holds its own lease or lock.
 */
export async function tick(o: TickOptions = {}): Promise<TickReport> {
  const started = Date.now();
  const deadline = started + (o.budgetMs ?? DEFAULT_BUDGET_MS);
  const report: TickReport = {
    startedAt: new Date(started).toISOString(),
    finishedAt: "",
    ms: 0,
    stopped: null,
    steps: {},
    jobs: [],
    held: null,
  };

  const step = async <K extends keyof Steps>(name: K, run: () => Promise<Steps[K]>) => {
    const from = Date.now();
    const done: { ms: number; result?: Steps[K]; error?: string } = { ms: 0 };
    try {
      done.result = await run();
    } catch (err) {
      done.error = words(err);
      console.error(`[growth] tick: the step "${name}" failed`, err);
    }
    done.ms = Date.now() - from;
    Object.assign(report.steps, { [name]: done });
  };

  const finish = async () => {
    const finished = Date.now();
    report.finishedAt = new Date(finished).toISOString();
    report.ms = finished - started;
    await kvSet(LAST_TICK, report).catch((err) =>
      console.error("[growth] tick: its report could not be stored", err),
    );
    return report;
  };

  const ready: { settings?: Settings } = {};
  await step("setup", async () => {
    await ensureSchema();
    const seededPlaybooks = await ensureSeedPlaybooks();
    const settings = await getSettings();
    report.stopped = await stoppedBy(settings);
    ready.settings = settings;
    return { seededPlaybooks };
  });
  const { settings } = ready;
  if (!settings) report.stopped = `The tick could not start: ${report.steps.setup?.error}`;
  if (!settings || report.stopped) return finish();

  await step("recover", async () => ({
    cutOffJobs: await recoverStuck(),
    droppedJobs: await dropStaleJobs(GRACE_HOURS),
  }));
  // The mail is read before anything is sent: a reply or an opt-out that came in must stop the next message.
  await step("inbox", () => pollInboxes(o.inbox));
  await step("send", () => sendDue(settings, { now: o.now, ...o.send }));
  await step("publish", () => publishDue(settings, { now: o.now, ...o.publish }));
  // Once a day each. After the mail is read, so that a reply that has just come in keeps its writer's details.
  await step("retention", () => purgeDaily(settings, o.now));
  await step("comeBacks", () => comeBacksDaily(settings, o.now));

  // Without a model nothing is planned either, or the slots would pile up until there is one.
  report.held = await standstill(settings, o.client).catch(words);
  if (!report.held) {
    await step("plan", async () => ({
      queued: (await planJobs(settings, o.now)).map((j) => `${j.agent}/${j.kind}`),
    }));
    await step("run", async () => {
      await runQueue(report, { ...o, deadline });
      return { jobs: report.jobs.length };
    });
  }
  await step("leftovers", () => settleLeftovers(settings));
  return finish();
}

/** Runs queued jobs one after another until the queue, the time, the money or the free places run out. */
async function runQueue(report: TickReport, o: RunOptions) {
  let why: string | null = null;
  for (;;) {
    const left = o.deadline - Date.now();
    if (left < MIN_RUN_MS) {
      why = "Too little time was left to start another run";
      break;
    }
    const { dailyBudgetUsd } = await getSettings();
    if ((await spendToday()) >= dailyBudgetUsd) {
      why = `The daily budget of $${dailyBudgetUsd} is used up`;
      break;
    }
    const job = await claimRunnable({
      maxRunning: MAX_IN_FLIGHT,
      parallel: PARALLEL_KINDS,
      except: tooLongFor(left),
    });
    if (!job) break;
    const outcome = await runJob(job, o);
    report.jobs.push(outcome);
    if (outcome.result === "held") {
      why = outcome.note ?? null;
      break;
    }
  }
  const { ready, running } = await jobCounts();
  if (!ready) return;
  report.held =
    why ??
    (running >= MAX_IN_FLIGHT
      ? `${running} runs are under way in other ticks`
      : "The jobs left wait for another run of the same agent, or need more time than this tick had");
}

/**
 * Two things must not be lost, whatever happened to the job they depended on (the agent is switched off, the budget is
 * used up, the function was cut off twice): a prospect's reply goes to a person, and an owner's question gets an end.
 */
async function settleLeftovers(settings: Settings): Promise<Steps["leftovers"]> {
  const replies = await unreadReplies(REPLY_WAIT_MINUTES);
  const why = settings.agents.inbox.enabled
    ? "The inbox agent has not been able to read this reply."
    : "The inbox agent is switched off.";
  for (const reply of replies) {
    await createHandoff({
      kind: "review",
      contact_id: reply.contact_id,
      company_id: reply.company_id,
      email_id: reply.id,
      title: `Read the reply from ${reply.from_addr ?? "a contact"}`,
      brief: `${why} Their sequence is stopped; nothing has been sent.`,
    });
  }
  const questions = await abandonedQuestions(5);
  for (const q of questions) {
    await fillReport(
      q.id,
      q.title,
      "This question could not be answered. You can ask it again.",
      null,
    );
  }
  return { repliesHandedOver: replies.length, questionsClosed: questions.length };
}

/** The report of the tick that finished last, or null before the first. */
export const lastTick = () => kvGet<TickReport>(LAST_TICK);
