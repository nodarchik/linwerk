import "server-only";
import { plainReason } from "@/lib/admin/failure";
import type { Settings } from "@/lib/growth/settings";
import type { AgentId } from "@/lib/growth/types";
import { ANSWER_AGAIN, hasAnswer } from "../agents/inbox";
import { tellNoAnswer } from "../agents/no-answer";
import { MESSAGE_AGAIN, unanswered } from "../agents/outreach";
import { ensureSeedPlaybooks, PARALLEL_KINDS } from "../agents/registry";
import { ensureSchema, kvGet, kvSet, one, q } from "../db";
import { pollInboxes, type InboundReport } from "../mail/inbound";
import { sendDue, type SendReport } from "../mail/sender";
import { masked } from "../mail/unsubscribe";
import { publishDue, type PublishReport } from "../publish";
import { comeBacksDaily, purgeDaily, type ComeBackReport, type PurgeReport } from "../retention";
import { getCompany, getContact } from "../store/crm";
import { createHandoff, getEmail, unreadReplies } from "../store/emails";
import { abandonedQuestions, fillReport } from "../store/reports";
import {
  answersUnderWay,
  claimRunnable,
  dropStaleJobs,
  jobCounts,
  recoverStuck,
  spendToday,
  takeEndedRequests,
  type EndedRequest,
} from "../store/runs";
import { getSettings } from "../store/settings";
import { raiseAlerts, silence } from "./alerts";
import { settleReport, type ReportSettled } from "./morning";
import { GRACE_HOURS, planJobs } from "./planner";
import {
  runJob,
  standstill,
  stoppedBy,
  tooLongFor,
  type JobOutcome,
  type RunOptions,
} from "./runner";
import { logFailure } from "../redact";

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
  alerts: { sent: string[] };
  plan: { queued: string[] };
  run: { jobs: number };
  report: ReportSettled;
  leftovers: { repliesHandedOver: number; questionsClosed: number; requestsHandedBack: number };
}

export interface TickReport {
  startedAt: string;
  finishedAt: string;
  ms: number;
  /** Why the tick did nothing after the setup (the kill switch, demo data, no database), or null. */
  stopped: string | null;
  steps: { [K in keyof Steps]?: { ms: number; result?: Steps[K]; error?: string } };
  /** The slugs of the articles that went online in this tick. Their pages need a refresh. */
  published: string[];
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

/** A tick whose first part is done. `finish` does the rest, once, and gives the whole report. */
export interface StartedTick {
  report: TickReport;
  finish(): Promise<TickReport>;
}

/** One turn of the whole system, called every few minutes: both parts of startTick. */
export async function tick(o: TickOptions = {}): Promise<TickReport> {
  return (await startTick(o)).finish();
}

/**
 * Does the short part of a turn at once: reads the mail, sends and publishes what is due, and the upkeep. What is left
 * for finish() takes minutes: queueing what the timetable asks for, and running queued jobs while time remains. The
 * caller can answer in between, which is when Next refreshes the pages of an article that was published.
 *
 * A step that fails is reported and the next one still runs. Ticks may overlap: every step holds its own lease or lock.
 */
export async function startTick(o: TickOptions = {}): Promise<StartedTick> {
  const started = Date.now();
  const deadline = started + (o.budgetMs ?? DEFAULT_BUDGET_MS);
  const report: TickReport = {
    startedAt: new Date(started).toISOString(),
    finishedAt: "",
    ms: 0,
    stopped: null,
    steps: {},
    published: [],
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
      logFailure(`[growth] tick: the step "${name}" failed`, err);
    }
    done.ms = Date.now() - from;
    Object.assign(report.steps, { [name]: done });
  };

  const store = async () => {
    const finished = Date.now();
    report.finishedAt = new Date(finished).toISOString();
    report.ms = finished - started;
    await kvSet(LAST_TICK, report).catch((err) =>
      logFailure("[growth] tick: its report could not be stored", err),
    );
    return report;
  };

  const ready: { settings?: Settings; silentSince?: Date | null } = {};
  await step("setup", async () => {
    await ensureSchema();
    const seededPlaybooks = await ensureSeedPlaybooks();
    const settings = await getSettings();
    report.stopped = await stoppedBy(settings);
    ready.silentSince = silence(await lastTick(), new Date(started));
    ready.settings = settings;
    return { seededPlaybooks };
  });
  const { settings } = ready;
  if (!settings) report.stopped = `The tick could not start: ${report.steps.setup?.error}`;
  if (!settings || report.stopped) {
    await store();
    return { report, finish: async () => report };
  }

  await step("recover", async () => ({
    cutOffJobs: await recoverStuck(),
    droppedJobs: await dropStaleJobs(GRACE_HOURS),
  }));
  // The mail is read before anything is sent: a reply or an opt-out that came in must stop the next message.
  await step("inbox", () => pollInboxes(o.inbox));
  await step("send", () => sendDue(settings, { now: o.now, current: getSettings, ...o.send }));
  await step("publish", async () => {
    const from = await one<{ at: Date }>("select now() as at");
    const done = await publishDue(settings, { now: o.now, ...o.publish });
    const articles = await q<{ slug: string }>(
      `select slug from growth.content
       where channel = 'blog' and status = 'published' and slug is not null and published_at >= $1 order by id`,
      [from!.at],
    );
    report.published = articles.map((a) => a.slug);
    return done;
  });
  // Once a day each. After the mail is read, so that a reply that has just come in keeps its writer's details.
  await step("retention", () => purgeDaily(settings, o.now));
  await step("comeBacks", () => comeBacksDaily(settings, o.now));
  // After the mail, so that trouble with it is told in the same tick. A failed job is told by the next one.
  await step("alerts", () =>
    raiseAlerts({ now: o.now, sendTeam: o.sendTeam, silentSince: ready.silentSince ?? null }),
  );

  const rest = async () => {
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
    // Last, so that the chief has had its chance to write the report itself.
    await step("report", () => settleReport(o));
    await step("leftovers", () => settleLeftovers(settings));
    return store();
  };
  let finished: Promise<TickReport> | undefined;
  return { report, finish: () => (finished ??= rest()) };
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
 * Three things must not be lost, whatever happened to the job they depended on (the agent is switched off, the budget is
 * used up, the function was cut off twice): a prospect's reply goes to a person, an owner's question gets an end, and
 * whoever asked for a message, for research or for another answer hears why there is none.
 */
async function settleLeftovers(settings: Settings): Promise<Steps["leftovers"]> {
  const replies = await unreadReplies(REPLY_WAIT_MINUTES);
  const why = settings.agents.inbox.enabled
    ? "The inbox agent has not been able to read this reply."
    : "The inbox agent is switched off.";
  for (const reply of replies) {
    const contact = reply.contact_id ? await getContact(reply.contact_id) : null;
    const company = reply.company_id ? await getCompany(reply.company_id) : null;
    // Never the address: whoever wrote from it may be on record nowhere, and a title is kept.
    const at = company?.name ?? (reply.from_addr ? masked(reply.from_addr) : "a company");
    await createHandoff({
      kind: "review",
      contact_id: reply.contact_id,
      company_id: reply.company_id,
      email_id: reply.id,
      title: `Read the reply from ${contact?.full_name ?? "Someone"} at ${at}`,
      brief: `${why} Their follow-ups are stopped; nothing has been sent.`,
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
  return {
    repliesHandedOver: replies.length,
    questionsClosed: questions.length,
    requestsHandedBack: await handBackRequests(),
  };
}

/**
 * What a person asked for never ends in silence. A run that ends without a result tells them itself; this covers the
 * jobs that never got that far: cancelled because the agent is off, skipped, cut off, or failed on every try.
 */
async function handBackRequests(): Promise<number> {
  let handedBack = 0;
  for (const job of await takeEndedRequests()) {
    try {
      if (await handBack(job)) handedBack += 1;
    } catch (err) {
      logFailure(`[growth] tick: the end of job ${job.id} could not be handed to a person`, err);
      // Looked at again by the next tick.
      await q(`update growth.jobs set settled_at = null where id = $1`, [job.id]);
    }
  }
  return handedBack;
}

/**
 * Tells the person about a request that left nothing behind. False when it did, or when it is about somebody erased.
 * What went wrong is said in plain words: the error itself stays with the job and its runs.
 */
async function handBack(job: EndedRequest): Promise<boolean> {
  if (job.handoffs) return false;
  const reason = (again: string) =>
    plainReason(job.last_error ?? "The run ended without a result", again, job.status === "failed");
  if (job.kind === "brief") {
    if (job.briefs) return false;
    const company = await getCompany(Number(job.payload.companyId) || 0);
    await createHandoff({
      kind: "review",
      company_id: company?.id,
      title: `The research on ${company?.name ?? "a company"} did not finish`,
      brief: `You asked for it. ${reason("ask for the research again on the company's page")}`,
    });
    return true;
  }
  if (job.emails) return false;
  if (job.kind === "draft") {
    const contact = await getContact(Number(job.payload.contactId) || 0);
    const company = contact && (await getCompany(contact.company_id));
    if (!contact || !company || contact.purged_at) return false;
    const { note } = job.payload;
    await createHandoff(
      unanswered(
        { contact, company },
        reason(MESSAGE_AGAIN),
        typeof note === "string" ? note : undefined,
      ),
    );
    return true;
  }
  const theirs = await getEmail(Number(job.payload.email_id) || 0);
  // An answer that is there by now is what was asked for, and another request for one tells its own end.
  if (!theirs || (await hasAnswer(theirs)) || (await answersUnderWay([theirs.id])).size)
    return false;
  const contact = theirs.contact_id ? await getContact(theirs.contact_id) : null;
  if (!contact || contact.purged_at) return false;
  const company = await getCompany(contact.company_id);
  await tellNoAnswer({ email: theirs, contact, company, reason: reason(ANSWER_AGAIN) });
  return true;
}

/** The report of the tick that finished last, or null before the first. */
export const lastTick = () => kvGet<TickReport>(LAST_TICK);
