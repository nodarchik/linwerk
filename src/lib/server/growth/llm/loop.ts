import "server-only";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Settings } from "@/lib/growth/settings";
import { KILL_SWITCH_STOP, type AgentId, type Effort, type RunStatus } from "@/lib/growth/types";
import {
  addStep,
  createRun,
  finishRun,
  saveRunProgress,
  spendToday,
  type RunTotals,
} from "../store/runs";
import { clip, logFailure } from "../redact";
import { isKilled } from "../store/settings";
import {
  anthropicModel,
  failureText,
  isAbort,
  isApiError,
  isInterruption,
  receivedBefore,
  replayable,
  spendOf,
  textOf,
  type BlockParam,
  type ModelClient,
  type ModelMessage,
  type Msg,
  type ToolResult,
  type ToolUse,
} from "./model";
import {
  LINKEDIN_SITES,
  ToolError,
  toolParam,
  webFetchTool,
  webSearchTool,
  type RunCtx,
  type ToolDef,
  type WebSeen,
} from "./tools";

export interface LoopOptions {
  agent: AgentId;
  kind: string;
  trigger: string;
  jobId?: number | null;
  /** One line shown in the run list. */
  title: string;
  /** Who the agent is and the rules it works by. Identical between runs so the prompt cache holds. */
  system: string;
  /** What to do this time, with today's facts. */
  task: string;
  tools: ToolDef[];
  /**
   * Web research on Anthropic's side: at most this many searches and page fetches per model turn, and none on the
   * `blocked` sites. Pages on LinkedIn are closed to every run, also when `blocked` does not name it.
   */
  web?: { searches?: number; fetches?: number; maxSearchesPerRun?: number; blocked?: string[] };
  maxTurns?: number;
  maxTokens?: number;
  effort?: Effort;
  model?: string;
  /** Epoch milliseconds by which the run must have ended (the function's own time limit). */
  deadline: number;
  settings: Settings;
  /** Kept on the run for the trace. */
  input?: Record<string, unknown>;
  client?: ModelClient;
  /** How long to wait before a request that was interrupted is sent again, once per entry. */
  retryWaitsMs?: number[];
}

export interface LoopResult {
  runId: number;
  status: RunStatus;
  /** The agent's closing words. */
  summary: string;
  stats: Record<string, number>;
  costUsd: number;
  error?: string;
}

/** Time kept back to write the outcome before the function is cut off. */
const RESERVE_MS = 12_000;
/** How often in a row one turn may pause. */
const MAX_PAUSES = 8;
const RETRY_WAITS_MS = [2_000, 8_000];

const OUT_OF_TIME = "Ran out of time; the work done so far is saved";

const emptyTotals = (): RunTotals => ({
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  webSearches: 0,
  costUsd: 0,
});

/** What a model turn looked like, for the trace: its words, the tools it called, and why it stopped. */
function describe(msg: ModelMessage) {
  return {
    stop_reason: msg.stop_reason,
    model: msg.model,
    text: clip(textOf(msg), 4000),
    calls: msg.content.flatMap((b) =>
      b.type === "tool_use" || b.type === "server_tool_use"
        ? [{ tool: b.name, input: b.input }]
        : [],
    ),
    usage: {
      input: msg.usage.input_tokens,
      output: msg.usage.output_tokens,
      cache_read: msg.usage.cache_read_input_tokens,
      cache_write: msg.usage.cache_creation_input_tokens,
    },
  };
}

/**
 * The server-side calls that have no result yet after a reply. A result may come at the start of a later reply, so the
 * ones left open before it count too.
 */
function stillOpen(before: ReadonlySet<string>, content: ModelMessage["content"]): Set<string> {
  const open = new Set(before);
  for (const b of content) {
    if (b.type === "server_tool_use") open.add(b.id);
    else if ("tool_use_id" in b) open.delete(b.tool_use_id);
  }
  return open;
}

/** Notes what the web tools brought back. A search or a fetch that failed carries an error in place of a result. */
function noteWeb(web: WebSeen, asked: Map<string, string>, content: ModelMessage["content"]) {
  const opened = (url: string, text: string) => {
    if (text || !web.fetched.has(url)) web.fetched.set(url, text);
  };
  for (const b of content) {
    if (b.type === "server_tool_use" && b.name === "web_fetch") {
      const url = (b.input as { url?: unknown } | null)?.url;
      if (typeof url === "string") asked.set(b.id, url);
    } else if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const result of b.content) web.found.add(result.url);
    } else if (b.type === "web_fetch_tool_result" && b.content.type === "web_fetch_result") {
      const { url, content: page } = b.content;
      const text = page.source.type === "text" ? page.source.data : "";
      opened(url, text);
      const from = asked.get(b.tool_use_id);
      if (from) opened(from, text);
    }
  }
}

/**
 * Runs one agent to the end of one task: calls the model, runs the tools it asks for, and repeats until it has
 * nothing more to do or a limit stops it. Every turn and every tool call is written to the trace as it happens, and
 * every tool commits its own work, so a run that is cut off keeps what it did.
 *
 * Limits, checked before each turn: the kill switch, the time left, the turn cap, the web-search cap and the day's
 * budget. A run stopped by a limit ends with status "stopped"; a failure ends with "error". Neither throws.
 *
 * The budget is shared by all runs of the day. Each looks at what all of them have spent before every turn, so runs
 * that go on side by side can pass it by the turn each of them is in, and by no more: that much is accepted.
 */
export async function runLoop(o: LoopOptions): Promise<LoopResult> {
  const { settings } = o;
  const client = o.client ?? anthropicModel;
  const agentSettings = settings.agents[o.agent];
  const model = o.model ?? agentSettings.model ?? settings.model;
  const effort = o.effort ?? agentSettings.effort ?? settings.effort;
  const maxTurns = o.maxTurns ?? 24;
  const searchCap = o.web?.maxSearchesPerRun ?? 30;

  const run = await createRun({
    jobId: o.jobId,
    agent: o.agent,
    kind: o.kind,
    trigger: o.trigger,
    model,
    title: o.title,
    effort,
    input: o.input,
  });

  const totals = emptyTotals();
  const charge = (msg: ModelMessage) => {
    const spend = spendOf(msg, settings.prices, settings.webSearchUsdPer1000);
    totals.inputTokens += spend.inputTokens;
    totals.outputTokens += spend.outputTokens;
    totals.cacheReadTokens += spend.cacheReadTokens;
    totals.cacheWriteTokens += spend.cacheWriteTokens;
    totals.webSearches += spend.webSearches;
    totals.costUsd += spend.costUsd;
  };
  /** The model for the loop and its tools alike: a request that fails half way is charged for what had arrived. */
  const metered: ModelClient = {
    async send(req) {
      try {
        return await client.send(req);
      } catch (err) {
        const got = receivedBefore(err);
        if (got) {
          charge(got);
          await saveRunProgress(run.id, totals).catch(() => {}); // the first error is the one to report
        }
        throw err;
      }
    },
  };

  const stats: Record<string, number> = {};
  const ctx: RunCtx = {
    runId: run.id,
    agent: o.agent,
    settings,
    deadline: o.deadline,
    client: metered,
    model,
    charge,
    web: { fetched: new Map(), found: new Set() },
    bump: (key, by = 1) => {
      stats[key] = (stats[key] ?? 0) + by;
    },
  };

  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const tools = [
    ...o.tools.map(toolParam),
    ...(o.web?.searches ? [webSearchTool(o.web.searches, o.web.blocked)] : []),
    ...(o.web?.fetches
      ? [webFetchTool(o.web.fetches, [...new Set([...LINKEDIN_SITES, ...(o.web.blocked ?? [])])])]
      : []),
  ];

  const messages: Msg[] = [{ role: "user", content: o.task }];
  let seq = 0;
  const step = (s: Parameters<typeof addStep>[2]) => addStep(run.id, ++seq, s);

  let status: RunStatus = "ok";
  let summary = "";
  let error: string | undefined;
  const stop = (why: string) => {
    status = "stopped";
    error = why;
  };

  async function runTool(call: ToolUse): Promise<ToolResult> {
    const started = Date.now();
    const fail = async (message: string): Promise<ToolResult> => {
      await step({
        type: "tool",
        name: call.name,
        input: call.input,
        output: { error: message },
        ok: false,
        ms: Date.now() - started,
      });
      return { type: "tool_result", tool_use_id: call.id, content: message, is_error: true };
    };
    const tool = byName.get(call.name);
    if (!tool) return fail(`There is no tool called ${call.name}.`);
    // Inputs are streamed without server-side buffering, so the schema is checked here before anything runs.
    const parsed = tool.input.safeParse(call.input);
    if (!parsed.success)
      return fail(`The input does not match the tool's schema:\n${z.prettifyError(parsed.error)}`);
    let out: unknown;
    try {
      out = await tool.run(parsed.data, ctx);
    } catch (err) {
      if (err instanceof ToolError) return fail(err.message);
      logFailure(`[growth] tool ${call.name} failed`, err);
      return fail(`The tool failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // The tool has done its work. If only the trace cannot be written, the model must not hear that the tool failed,
    // or it would do the same thing twice.
    await step({
      type: "tool",
      name: call.name,
      input: parsed.data,
      output: out,
      ms: Date.now() - started,
    }).catch((err) => logFailure(`[growth] the trace of ${call.name} was not stored`, err));
    return {
      type: "tool_result",
      tool_use_id: call.id,
      content: JSON.stringify(out ?? { ok: true }),
    };
  }

  try {
    const retryWaits = o.retryWaitsMs ?? RETRY_WAITS_MS;
    const lastMoment = o.deadline - RESERVE_MS;
    let pauses = 0;
    let retries = 0;
    let schemaFailures = 0;
    let cutOffs = 0;
    /** The wait before a retry reached to the last moment. A timer may fire just before the clock gets there. */
    let timeUp = false;
    /** Where the web tools keep the pages they have filtered. Without it they would open them again after a pause. */
    let container: string | undefined;
    /** Server-side calls without a result: while there are any, a user message may hold nothing but tool results. */
    let open = new Set<string>();
    const askedFor = new Map<string, string>();

    for (;;) {
      if (await isKilled()) {
        stop(KILL_SWITCH_STOP);
        break;
      }
      if (timeUp || Date.now() >= lastMoment) {
        stop(OUT_OF_TIME);
        break;
      }
      if (totals.turns >= maxTurns) {
        stop(`Reached the limit of ${maxTurns} turns`);
        break;
      }
      if (totals.webSearches >= searchCap * 2) {
        stop(`Reached the limit of ${searchCap * 2} web searches`);
        break;
      }
      // This run is among them: what it has spent is written after every turn.
      if ((await spendToday()) >= settings.dailyBudgetUsd) {
        stop(`The daily budget of $${settings.dailyBudgetUsd} is used up`);
        break;
      }

      const started = Date.now();
      // The checks above ask the database, and the last moment may have come while they waited for it.
      if (started >= lastMoment) {
        stop(OUT_OF_TIME);
        break;
      }
      let msg: ModelMessage;
      try {
        msg = await metered.send({
          model,
          system: o.system,
          messages,
          tools,
          maxTokens: o.maxTokens ?? 16_000,
          effort,
          container,
          signal: AbortSignal.timeout(Math.max(5_000, lastMoment - Date.now())),
        });
      } catch (err) {
        if (isAbort(err)) {
          stop(OUT_OF_TIME);
          break;
        }
        const again = () =>
          step({ type: "error", name: "retry", output: { error: failureText(err) }, ok: false });
        if (container && isApiError(err) && err.status < 500 && /container/i.test(err.message)) {
          // The container has expired. The conversation is complete without it.
          container = undefined;
          await again();
          continue;
        }
        // An error status has been retried by the SDK already, or would come back the same. A reply that broke off, or
        // a tool input that arrived as broken JSON, is worth the same request again: no tool has run for it. The
        // checks above come first, so there is no further try once the time or the budget is used up.
        if (retries >= retryWaits.length || !isInterruption(err)) throw err;
        await again();
        const wait = retryWaits[retries];
        retries += 1;
        const left = lastMoment - Date.now();
        timeUp = wait >= left;
        await sleep(Math.max(0, Math.min(wait, left)));
        continue;
      }
      retries = 0;
      // These limits are for a run that does not get on, not for a long one that recovered from each fault: they count
      // in a row. A run in which the faults take turns still has the limits above.
      if (msg.stop_reason !== "pause_turn") pauses = 0;
      if (msg.stop_reason !== "max_tokens") cutOffs = 0;
      if (msg.stop_reason !== "schema_enforcement_failed") schemaFailures = 0;
      container = msg.container?.id ?? container;

      totals.turns += 1;
      charge(msg);
      await step({
        type: "model",
        name: msg.model,
        output: describe(msg),
        ms: Date.now() - started,
      });
      await saveRunProgress(run.id, totals, msg.model);

      if (msg.stop_reason === "refusal") {
        status = "refused";
        error = "The model declined this request";
        break;
      }
      if (msg.stop_reason === "schema_enforcement_failed") {
        // The output could not be held to a tool's schema: it is discarded, never run, and asked for again once.
        if (++schemaFailures > 1)
          throw new Error("The model's output failed schema enforcement twice in a row");
        continue;
      }

      const text = textOf(msg);
      if (text) summary = text;
      const content = replayable(msg.content);
      const openNow = stillOpen(open, content);

      if (msg.stop_reason === "max_tokens") {
        if (++cutOffs > 2) {
          stop("The model's output was cut off by the length limit three times in a row");
          break;
        }
        if (openNow.size) {
          // A web call of this reply never got its result, and the API takes no word from us before it has: the reply
          // is left out, and the same request is sent again, with a word on length where one is allowed.
          const last = messages[messages.length - 1];
          if (!open.size && last.role === "user") {
            const said: BlockParam[] =
              typeof last.content === "string"
                ? [{ type: "text", text: last.content }]
                : last.content;
            const note = "Your last reply was too long and was cut off. Keep this one short.";
            last.content = [...said, { type: "text", text: note }];
          }
          continue;
        }
      }

      if (content.length) messages.push({ role: "assistant", content });
      open = openNow;
      noteWeb(ctx.web, askedFor, content);

      if (msg.stop_reason === "pause_turn") {
        // A server-side search loop paused; sending the conversation back resumes it.
        if (++pauses > MAX_PAUSES) {
          stop("The model paused too many times");
          break;
        }
        continue;
      }

      const calls = content.filter((b): b is ToolUse => b.type === "tool_use");
      if (msg.stop_reason === "tool_use" && calls.length) {
        const costBefore = totals.costUsd;
        const results: ToolResult[] = [];
        for (const call of calls) results.push(await runTool(call));
        // A tool may have asked the model itself; the other runs of the day must see that before their next turn.
        if (totals.costUsd !== costBefore) await saveRunProgress(run.id, totals);
        if (totals.webSearches >= searchCap) {
          // Inside the last result: beside the results the API takes no text while a web call is still open.
          const last = results[results.length - 1];
          last.content = `${last.content}\n\n[From the system that runs you: the web search allowance for this run is used up. Finish with what you have and save it.]`;
        }
        messages.push({ role: "user", content: results });
        continue;
      }

      if (msg.stop_reason === "max_tokens") {
        // A tool call that was cut off is incomplete and is not run; every call still needs an answer.
        messages.push({
          role: "user",
          content: calls.length
            ? calls.map((call) => ({
                type: "tool_result" as const,
                tool_use_id: call.id,
                content:
                  "Your output was cut off before this call was complete, so it did not run. Make the call again with a shorter input.",
                is_error: true,
              }))
            : "Your reply was cut off by the length limit. Continue from where you stopped and be brief.",
        });
        continue;
      }

      // The agent has nothing more to do. Anything else was not its own decision, and what it left is unfinished. The
      // API may add reasons, so an unknown one ends the run and is named.
      if (msg.stop_reason === "model_context_window_exceeded")
        stop("The conversation reached the length the model can take in");
      else if (msg.stop_reason !== "end_turn" && msg.stop_reason !== "stop_sequence")
        stop(`The model stopped unexpectedly (${msg.stop_reason ?? "no reason given"})`);
      break;
    }
  } catch (err) {
    status = "error";
    error = failureText(err);
    logFailure(`[growth] run ${run.id} (${o.agent}/${o.kind}) failed`, err);
    await step({ type: "error", output: { error }, ok: false }).catch(() => {});
  }

  await saveRunProgress(run.id, totals).catch(() => {});
  await finishRun(run.id, { status, summary, error, stats });
  return { runId: run.id, status, summary, stats, costUsd: totals.costUsd, error };
}
