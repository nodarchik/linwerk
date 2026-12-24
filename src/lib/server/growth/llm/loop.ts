import "server-only";
import { z } from "zod";
import type { Settings } from "@/lib/growth/settings";
import type { AgentId, Effort, RunStatus } from "@/lib/growth/types";
import {
  addStep,
  createRun,
  finishRun,
  saveRunProgress,
  spendToday,
  type RunTotals,
} from "../store/runs";
import { isKilled } from "../store/settings";
import {
  anthropicModel,
  isAbort,
  isApiError,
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
  ToolError,
  toolParam,
  webFetchTool,
  webSearchTool,
  type RunCtx,
  type ToolDef,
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
  /** Web research on Anthropic's side: at most this many searches and page fetches per model turn. */
  web?: { searches?: number; fetches?: number; maxSearchesPerRun?: number };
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
const MAX_PAUSES = 8;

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
    text: textOf(msg).slice(0, 4000),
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
 * Runs one agent to the end of one task: calls the model, runs the tools it asks for, and repeats until it has
 * nothing more to do or a limit stops it. Every turn and every tool call is written to the trace as it happens, and
 * every tool commits its own work, so a run that is cut off keeps what it did.
 *
 * Limits, checked before each turn: the kill switch, the time left, the turn cap, the web-search cap and the day's
 * budget. A run stopped by a limit ends with status "stopped"; a failure ends with "error". Neither throws.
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
    input: o.input,
  });

  const totals = emptyTotals();
  const charge = (msg: ModelMessage) => {
    const spend = spendOf(msg, settings.prices, settings.webSearchUsdPer1000, model);
    totals.inputTokens += spend.inputTokens;
    totals.outputTokens += spend.outputTokens;
    totals.cacheReadTokens += spend.cacheReadTokens;
    totals.cacheWriteTokens += spend.cacheWriteTokens;
    totals.webSearches += spend.webSearches;
    totals.costUsd += spend.costUsd;
  };

  const stats: Record<string, number> = {};
  const ctx: RunCtx = {
    runId: run.id,
    agent: o.agent,
    settings,
    deadline: o.deadline,
    client,
    model,
    charge,
    bump: (key, by = 1) => {
      stats[key] = (stats[key] ?? 0) + by;
    },
  };

  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const tools = [
    ...o.tools.map(toolParam),
    ...(o.web?.searches ? [webSearchTool(o.web.searches)] : []),
    ...(o.web?.fetches ? [webFetchTool(o.web.fetches)] : []),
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
    try {
      const out = await tool.run(parsed.data, ctx);
      await step({
        type: "tool",
        name: call.name,
        input: parsed.data,
        output: out,
        ms: Date.now() - started,
      });
      return {
        type: "tool_result",
        tool_use_id: call.id,
        content: JSON.stringify(out ?? { ok: true }),
      };
    } catch (err) {
      if (err instanceof ToolError) return fail(err.message);
      console.error(`[growth] tool ${call.name} failed`, err);
      return fail(`The tool failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  try {
    const spentBefore = await spendToday();
    let pauses = 0;
    let transportErrors = 0;
    let schemaFailures = 0;
    let cutOffs = 0;

    for (;;) {
      if (await isKilled()) {
        stop("Stopped by the kill switch");
        break;
      }
      if (Date.now() > o.deadline - RESERVE_MS) {
        stop("Ran out of time; the work done so far is saved");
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
      if (spentBefore + totals.costUsd >= settings.dailyBudgetUsd) {
        stop(`The daily budget of $${settings.dailyBudgetUsd} is used up`);
        break;
      }

      const started = Date.now();
      let msg: ModelMessage;
      try {
        msg = await client.send({
          model,
          system: o.system,
          messages,
          tools,
          maxTokens: o.maxTokens ?? 16_000,
          effort,
          signal: AbortSignal.timeout(Math.max(5_000, o.deadline - RESERVE_MS - Date.now())),
        });
      } catch (err) {
        if (isAbort(err)) {
          stop("Ran out of time; the work done so far is saved");
          break;
        }
        // An error the API returned has been retried by the SDK already. Anything else (a dropped connection, a
        // tool input that arrived as broken JSON) is worth sending the same request again, twice at most.
        if (isApiError(err) || ++transportErrors > 2) throw err;
        await step({ type: "error", name: "retry", output: { error: String(err) }, ok: false });
        continue;
      }
      transportErrors = 0;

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
          throw new Error("The model's output failed schema enforcement twice");
        continue;
      }

      const text = textOf(msg);
      if (text) summary = text;
      messages.push({ role: "assistant", content: msg.content });

      if (msg.stop_reason === "pause_turn") {
        // A server-side search loop paused; sending the conversation back resumes it.
        if (++pauses > MAX_PAUSES) {
          stop("The model paused too many times");
          break;
        }
        continue;
      }

      const calls = msg.content.filter((b): b is ToolUse => b.type === "tool_use");
      if (msg.stop_reason === "tool_use" && calls.length) {
        const results: BlockParam[] = [];
        for (const call of calls) results.push(await runTool(call));
        if (totals.webSearches >= searchCap) {
          results.push({
            type: "text",
            text: "The web search allowance for this run is used up. Finish with what you have and save it.",
          });
        }
        messages.push({ role: "user", content: results });
        continue;
      }

      if (msg.stop_reason === "max_tokens") {
        if (++cutOffs > 2) {
          stop("The model's output was cut off by the length limit three times");
          break;
        }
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

      break; // end_turn: the agent has nothing more to do
    }
  } catch (err) {
    status = "error";
    error = isApiError(err)
      ? `The model API answered ${err.status ?? "an error"}: ${err.message}`
      : String(err);
    console.error(`[growth] run ${run.id} (${o.agent}/${o.kind}) failed`, err);
    await step({ type: "error", output: { error }, ok: false }).catch(() => {});
  }

  await saveRunProgress(run.id, totals).catch(() => {});
  await finishRun(run.id, { status, summary, error, stats });
  return { runId: run.id, status, summary, stats, costUsd: totals.costUsd, error };
}
