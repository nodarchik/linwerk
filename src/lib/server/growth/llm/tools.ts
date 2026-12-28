import "server-only";
import { z } from "zod";
import type { Settings } from "@/lib/growth/settings";
import type { AgentId } from "@/lib/growth/types";
import type { ModelClient, ModelMessage, ToolParam } from "./model";

export interface WebSeen {
  /**
   * The pages that were opened, by address, with their text: empty when the page gave none, as a PDF does, and only its
   * beginning when it is long. A page that was redirected is listed under both addresses.
   */
  fetched: Map<string, string>;
  /** The addresses that web searches returned, opened or not. */
  found: Set<string>;
}

/** What a tool can see of the run it is called in. */
export interface RunCtx {
  runId: number;
  agent: AgentId;
  settings: Settings;
  /** Adds to a counter shown on the run (companies saved, drafts written ...). */
  bump(key: string, by?: number): void;
  /** Epoch milliseconds after which the run must have stopped. */
  deadline: number;
  /** The model the run talks to, for a tool that needs a second opinion on what the agent wrote. */
  client: ModelClient;
  model: string;
  /** Adds a model call a tool made to the run's spend. One that fails through `client` is charged by itself. */
  charge(msg: ModelMessage): void;
  /** What the web tools have brought back in this run so far. Kept in memory only. */
  web: WebSeen;
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  /** Returns what the model is told. Throw ToolError to tell it what went wrong so it can put it right. */
  run(input: z.infer<S>, ctx: RunCtx): Promise<unknown>;
}

export const defineTool = <S extends z.ZodType>(t: ToolDef<S>): ToolDef => t as unknown as ToolDef;

/** A problem the model can act on: bad input, a rule it broke, a record that does not exist. */
export class ToolError extends Error {}

/** Keywords the API's schema compiler refuses or ignores; the same limits are enforced in code when the tool runs. */
const DROP = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "pattern",
  "format",
  "minItems",
  "maxItems",
  "uniqueItems",
  "default",
]);

function strict(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strict);
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (DROP.has(k)) continue;
    // "properties" maps field names to schemas, so a field called "format" or "default" is kept.
    out[k] =
      k === "properties" && typeof v === "object" && v !== null
        ? Object.fromEntries(Object.entries(v).map(([name, schema]) => [name, strict(schema)]))
        : strict(v);
  }
  if (out.type === "object") {
    out.additionalProperties = false;
    out.required = Object.keys((out.properties as Record<string, unknown>) ?? {});
  }
  return out;
}

/**
 * The JSON Schema the API is given for a zod schema: every object closed, every field required (a field that may be
 * absent is declared nullable instead), and no keyword the strict compiler rejects.
 */
export function strictSchema(schema: z.ZodType): Record<string, unknown> {
  return strict(z.toJSONSchema(schema)) as Record<string, unknown>;
}

export function toolParam(t: ToolDef): ToolParam {
  return {
    name: t.name,
    description: t.description,
    input_schema: strictSchema(t.input) as { type: "object" },
    strict: true,
    // Inputs stream as they are written; the loop validates every input against the zod schema before running it.
    eager_input_streaming: true,
  };
}

/**
 * LinkedIn and its short links. Its terms forbid automated reading, so no agent opens a page there, whatever it is told.
 * A search may still show the address of a profile.
 */
export const LINKEDIN_SITES = ["linkedin.com", "lnkd.in"];

/** `blocked` are sites, with everything below them, that the tool leaves out. */
export const webSearchTool = (maxUses: number, blocked?: string[]): ToolParam => ({
  type: "web_search_20260318",
  name: "web_search",
  max_uses: maxUses,
  ...(blocked ? { blocked_domains: blocked } : {}),
});

export const webFetchTool = (maxUses: number, blocked?: string[]): ToolParam => ({
  type: "web_fetch_20260318",
  name: "web_fetch",
  max_uses: maxUses,
  max_content_tokens: 12_000,
  ...(blocked ? { blocked_domains: blocked } : {}),
});
