import type { ModelClient, ModelMessage, ModelRequest } from "@/lib/server/growth/llm/model";

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "server_tool_use"; id: string; name: string; input: unknown };

let n = 0;

/** A model reply as the API would return it, with only the fields the harness reads filled in. */
export function reply(
  content: Block[] | string,
  o: {
    stop?: ModelMessage["stop_reason"];
    input?: number;
    output?: number;
    searches?: number;
    model?: string;
  } = {},
): ModelMessage {
  const blocks = typeof content === "string" ? [{ type: "text" as const, text: content }] : content;
  return {
    id: `msg_${++n}`,
    type: "message",
    role: "assistant",
    model: o.model ?? "claude-opus-5-6",
    content: blocks,
    stop_reason: o.stop ?? (blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
    stop_sequence: null,
    usage: {
      input_tokens: o.input ?? 1000,
      output_tokens: o.output ?? 200,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
      iterations: null,
      server_tool_use: o.searches
        ? { web_search_requests: o.searches, web_fetch_requests: 0 }
        : null,
    },
  } as unknown as ModelMessage;
}

export const call = (name: string, input: unknown, id = `toolu_${++n}`): Block => ({
  type: "tool_use",
  id,
  name,
  input,
});

/**
 * A model that answers from a script: each entry is a reply, or a function of the request that returns one (so a
 * test can look at what the harness sent). Every request is kept for assertions.
 */
export function scripted(
  script: (ModelMessage | ((req: ModelRequest) => ModelMessage | Promise<ModelMessage>))[],
) {
  const requests: ModelRequest[] = [];
  const client: ModelClient = {
    async send(req) {
      // The harness appends to one array for the whole run; keep what this request looked like when it was sent.
      requests.push({ ...req, messages: structuredClone(req.messages) });
      const next = script.shift();
      if (!next) throw new Error("The scripted model has no reply left");
      return typeof next === "function" ? next(req) : next;
    },
  };
  return { client, requests, left: () => script.length };
}
