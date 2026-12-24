import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { ModelPrice } from "@/lib/growth/settings";
import type { Effort } from "@/lib/growth/types";

export type Msg = Anthropic.Beta.BetaMessageParam;
export type ModelMessage = Anthropic.Beta.BetaMessage;
export type ToolParam = Anthropic.Beta.BetaToolUnion;
export type ToolUse = Anthropic.Beta.BetaToolUseBlock;
export type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;
export type BlockParam = Anthropic.Beta.BetaContentBlockParam;

export interface ModelRequest {
  model: string;
  system: string;
  messages: Msg[];
  tools?: ToolParam[];
  maxTokens: number;
  effort: Effort;
  /** Holds the reply to a JSON schema (structured output). */
  format?: { type: "json_schema"; schema: Record<string, unknown> };
  signal?: AbortSignal;
}

/** The one call the agents make to a model. Tests pass their own; production uses the Anthropic API. */
export interface ModelClient {
  send(req: ModelRequest): Promise<ModelMessage>;
}

export const hasModelKey = () => Boolean(process.env.ANTHROPIC_API_KEY);

let sdk: Anthropic | undefined;

/**
 * Claude through the Messages API. Requests are streamed (long outputs would otherwise hit HTTP timeouts) and the
 * SDK assembles the final message. The prompt prefix is cached, and a request the model declines is retried on
 * Anthropic's side with the fallback model it picks for that kind of refusal.
 */
export const anthropicModel: ModelClient = {
  send(req) {
    sdk ??= new Anthropic({ maxRetries: 2 });
    return sdk.beta.messages
      .stream(
        {
          model: req.model,
          max_tokens: req.maxTokens,
          system: req.system,
          messages: req.messages,
          ...(req.tools?.length ? { tools: req.tools } : {}),
          output_config: { effort: req.effort, ...(req.format ? { format: req.format } : {}) },
          cache_control: { type: "ephemeral" },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { signal: req.signal },
      )
      .finalMessage();
  },
};

/** Errors the API itself returned. The SDK has already retried the ones worth retrying. */
export const isApiError = (err: unknown): err is InstanceType<typeof Anthropic.APIError> =>
  err instanceof Anthropic.APIError;

export const isAbort = (err: unknown) =>
  err instanceof Anthropic.APIUserAbortError ||
  (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"));

/** The text of a reply, without thinking and tool blocks. */
export function textOf(msg: ModelMessage): string {
  return msg.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n")
    .trim();
}

export interface Spend {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches: number;
  costUsd: number;
}

interface Counts {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  model?: string | null;
}

const priced = (u: Counts, p: ModelPrice | undefined) =>
  p
    ? ((u.input_tokens ?? 0) * p.input +
        (u.output_tokens ?? 0) * p.output +
        (u.cache_read_input_tokens ?? 0) * p.cacheRead +
        (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) /
      1_000_000
    : 0;

/**
 * What one reply cost. A reply can be several sampling passes (a server-side search loop, or a fallback to another
 * model); each pass is priced at its own model's rate when the API lists them.
 */
export function spendOf(
  msg: ModelMessage,
  prices: Record<string, ModelPrice>,
  searchUsdPer1000: number,
  requestedModel: string,
): Spend {
  const u = msg.usage;
  const fallbackPrice = prices[msg.model] ?? prices[requestedModel];
  const passes = (u.iterations ?? []) as Counts[];
  const tokens = passes.length
    ? passes.reduce(
        (sum, it) => sum + priced(it, (it.model && prices[it.model]) || fallbackPrice),
        0,
      )
    : priced(u, fallbackPrice);
  const webSearches = u.server_tool_use?.web_search_requests ?? 0;
  return {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    webSearches,
    costUsd: tokens + (webSearches * searchUsdPer1000) / 1000,
  };
}
