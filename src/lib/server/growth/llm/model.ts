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
  /** The container of an earlier reply, in which the web tools keep the pages they have filtered. */
  container?: string;
  signal?: AbortSignal;
}

/**
 * The one call the agents make to a model. Tests pass their own; production uses the Anthropic API. When a request
 * fails after the reply has begun, receivedBefore() gives what had arrived, because that much is paid for.
 */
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
  async send(req) {
    sdk ??= new Anthropic({ maxRetries: 2 });
    const stream = sdk.beta.messages.stream(
      {
        model: req.model,
        max_tokens: req.maxTokens,
        system: req.system,
        messages: req.messages,
        ...(req.tools?.length ? { tools: req.tools } : {}),
        ...(req.container ? { container: req.container } : {}),
        output_config: { effort: req.effort, ...(req.format ? { format: req.format } : {}) },
        cache_control: { type: "ephemeral" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal: req.signal },
    );
    // Kept here because the SDK forgets the message when a stream ends without its last event.
    let partial: ModelMessage | undefined;
    // Counted from the events, because the message holds nothing of a tool input that did not arrive whole. Thinking
    // that the API withholds comes without its text, so it is not in the count.
    let characters = 0;
    let counted = false;
    stream.on("streamEvent", (event, snapshot) => {
      partial = snapshot;
      if (event.type === "message_delta") counted = true;
      if (event.type !== "content_block_delta") return;
      const { delta } = event;
      if (delta.type === "text_delta") characters += delta.text.length;
      else if (delta.type === "input_json_delta") characters += delta.partial_json.length;
      else if (delta.type === "thinking_delta") characters += delta.thinking.length;
    });
    try {
      return await stream.finalMessage();
    } catch (err) {
      // After broken tool input the API would go on writing, at our cost, a reply nobody reads.
      stream.abort();
      if (!partial) throw err;
      throw failedAfter(err, counted ? partial : withEstimate(partial, characters));
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Failures

const received = new WeakMap<object, ModelMessage>();

/**
 * A reply that broke off, with its output estimated from what arrived. The API gives the real count only in its last
 * event; before that the usage says a token or so, although all that was written is billed. Three characters to a token
 * is on the high side for English. The list of passes is left out, or spendOf would price that and not the estimate.
 */
const withEstimate = (msg: ModelMessage, characters: number): ModelMessage => ({
  ...msg,
  usage: {
    ...msg.usage,
    output_tokens: Math.max(msg.usage.output_tokens ?? 0, Math.ceil(characters / 3)),
    iterations: null,
  },
});

/** Notes on an error how much of the reply had arrived when it happened. */
export function failedAfter(err: unknown, msg: ModelMessage): Error {
  const error = err instanceof Error ? err : new Error(String(err));
  received.set(error, msg);
  return error;
}

/** The part of the reply that had arrived when a request failed. Good for its usage only. */
export const receivedBefore = (err: unknown): ModelMessage | undefined =>
  err instanceof Error ? received.get(err) : undefined;

/** An answer of the API with an error status. The SDK has already retried the ones worth retrying. */
export const isApiError = (err: unknown): err is InstanceType<typeof Anthropic.APIError<number>> =>
  err instanceof Anthropic.APIError && err.status !== undefined;

export const isAbort = (err: unknown) =>
  err instanceof Anthropic.APIUserAbortError ||
  (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"));

/** The kinds of error the API sends inside a stream that pass by themselves. */
const PASSING = new Set<string>([
  "overloaded_error",
  "api_error",
  "rate_limit_error",
  "timeout_error",
]);

/**
 * Whether a request got no whole answer: the connection broke, the API gave up in the middle of a reply, or a tool
 * input arrived as broken JSON. The SDK does not retry these once a reply has begun. Some belong to the same class as
 * an answer of the API, but they have no status.
 */
export const isInterruption = (err: unknown): boolean =>
  err instanceof Anthropic.AnthropicError &&
  !isAbort(err) &&
  (!(err instanceof Anthropic.APIError) ||
    (err.status === undefined && (err.type == null || PASSING.has(err.type))));

/** What went wrong with a request, in words for the run list. src/lib/admin/failure.ts reads this form. */
export function failureText(err: unknown): string {
  if (!(err instanceof Anthropic.AnthropicError)) return String(err);
  const status = err instanceof Anthropic.APIError ? err.status : undefined;
  return `The model API answered ${status ?? "an error"}: ${err.message}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Replies

/** The text of a reply, without thinking and tool blocks. */
export function textOf(msg: ModelMessage): string {
  return msg.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n")
    .trim();
}

/**
 * A reply as it may be sent back. When the model asked for declines in the middle of a reply, another one goes on in
 * the same message; of what the first one left, the API takes back only text and finished web calls, and its tool
 * calls must not be run. The marks of the change stay where they are, also when there was more than one: the API checks
 * the thinking around them by their place.
 */
export function replayable(content: ModelMessage["content"]): ModelMessage["content"] {
  const taken = content.findLastIndex((b) => b.type === "fallback");
  if (taken <= 0) return content;
  const answered = new Set(content.flatMap((b) => ("tool_use_id" in b ? [b.tool_use_id] : [])));
  return content.filter(
    (b, i) =>
      i >= taken ||
      b.type === "fallback" ||
      b.type === "text" ||
      "tool_use_id" in b ||
      (b.type === "server_tool_use" && answered.has(b.id)),
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Prices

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

/** The dearest price known: what a model without a price of its own is charged at, so that a budget errs on the safe side. */
const dearest = (prices: Record<string, ModelPrice>): ModelPrice | undefined =>
  Object.values(prices).sort((a, b) => b.output - a.output || b.input - a.input)[0];

function priced(u: Counts, price: ModelPrice | undefined): number {
  if (!price) return 0;
  const [input, cacheRead, cacheWrite] = [
    u.input_tokens ?? 0,
    u.cache_read_input_tokens ?? 0,
    u.cache_creation_input_tokens ?? 0,
  ];
  // Some models have a second rate card for long prompts. It goes by the whole prompt, the cached part included.
  const p =
    price.above && input + cacheRead + cacheWrite > price.above.tokens ? price.above : price;
  return (
    (input * p.input +
      (u.output_tokens ?? 0) * p.output +
      cacheRead * p.cacheRead +
      cacheWrite * p.cacheWrite) /
    1_000_000
  );
}

/**
 * What one reply cost, or the part of one that arrived before the request failed. A reply can be several sampling
 * passes (a server-side search loop, or a fallback to another model); each pass is priced at its own model's rate when
 * the API lists them.
 */
export function spendOf(
  msg: ModelMessage,
  prices: Record<string, ModelPrice>,
  searchUsdPer1000: number,
): Spend {
  const u = msg.usage;
  const priceOf = (model: string) => prices[model] ?? dearest(prices);
  const passes = (u.iterations ?? []) as Counts[];
  const tokens = (passes.length ? passes : [u as Counts]).reduce(
    (sum, pass) => sum + priced(pass, priceOf(pass.model ?? msg.model)),
    0,
  );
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
