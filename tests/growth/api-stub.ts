import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/*
 * Stands in for the Messages API on this machine, so that the real client can be tested without the real service: it
 * streams replies as the API does, and refuses the conversations the API refuses.
 */

type Json = Record<string, unknown>;
type Block = Json & { type: string };

export interface StubReply {
  content: Block[];
  stop?: string;
  /** The usage of the reply. As with the API, its output count comes only with the last event. */
  usage?: Json;
  /** The usage of the last event, when it says more than the first one did. */
  finalUsage?: Json;
  model?: string;
  container?: string;
  /**
   * Breaks off after the content: the connection drops, the stream just ends, or the API sends an error. "last" ends it
   * one event later, with the usage of the whole reply sent and only the closing word missing.
   */
  cut?: "drop" | "end" | "last" | { type: string; message: string };
  /** Sends this in place of the JSON of the last tool call. */
  brokenJson?: string;
}
export interface StubError {
  status: number;
  type: string;
  message: string;
}
export interface StubRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Json & { messages: { role: string; content: string | Block[] }[] };
}

const USAGE = {
  input_tokens: 1000,
  output_tokens: 200,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
};

/** What the API answers 400 to in the messages of a conversation, or null. */
export function refusedForm(body: StubRequest["body"]): string | null {
  for (const field of ["temperature", "top_p", "top_k", "thinking"])
    if (field in body) return `${field} is not accepted`;
  const open = new Set<string>();
  let calls: string[] = [];
  for (const [i, m] of body.messages.entries()) {
    const blocks = typeof m.content === "string" ? [{ type: "text" } as Block] : m.content;
    if (!blocks.length) return `messages.${i}: content is empty`;
    if (m.role === "assistant") {
      if (calls.length) return `messages.${i}: a tool_use has no tool_result`;
      for (const b of blocks) {
        if (b.type === "server_tool_use") open.add(b.id as string);
        if (b.tool_use_id) open.delete(b.tool_use_id as string);
        if (b.type === "tool_use") calls.push(b.id as string);
      }
      continue;
    }
    const results = blocks.filter((b) => b.type === "tool_result");
    if (open.size && results.length < blocks.length)
      return `messages.${i}: only tool_result blocks may be sent while a server tool call has no result`;
    if (blocks.slice(0, results.length).some((b) => b.type !== "tool_result"))
      return `messages.${i}: tool_result blocks must come first`;
    if (calls.some((id) => !results.some((r) => r.tool_use_id === id)))
      return `messages.${i}: a tool_use has no tool_result`;
    calls = [];
  }
  return null;
}

let n = 0;

function stream(res: ServerResponse, r: StubReply, asked: string) {
  const send = (type: string, data: Json) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_${++n}` });
  send("message_start", {
    message: {
      id: `msg_stub_${n}`,
      type: "message",
      role: "assistant",
      model: r.model ?? asked,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      container: null,
      usage: { ...USAGE, ...r.usage, output_tokens: 1 },
    },
  });
  r.content.forEach((block, index) => {
    const last = index === r.content.length - 1;
    if (block.type === "text") {
      send("content_block_start", { index, content_block: { ...block, text: "" } });
      for (const part of (block.text as string).match(/[\s\S]{1,20}/g) ?? [])
        send("content_block_delta", { index, delta: { type: "text_delta", text: part } });
    } else if (block.type === "tool_use" || block.type === "server_tool_use") {
      send("content_block_start", { index, content_block: { ...block, input: {} } });
      const json = last && r.brokenJson ? r.brokenJson : JSON.stringify(block.input);
      for (const part of json.match(/[\s\S]{1,40}/g) ?? [])
        send("content_block_delta", {
          index,
          delta: { type: "input_json_delta", partial_json: part },
        });
    } else if (block.type === "thinking") {
      send("content_block_start", { index, content_block: { ...block, thinking: "" } });
      if (block.thinking)
        send("content_block_delta", {
          index,
          delta: { type: "thinking_delta", thinking: block.thinking },
        });
    } else {
      send("content_block_start", { index, content_block: block });
    }
    if (!(last && r.cut && r.cut !== "last")) send("content_block_stop", { index });
  });
  if (r.cut === "drop") return setTimeout(() => res.destroy(), 20);
  if (r.cut === "end") return res.end();
  if (r.cut && r.cut !== "last") {
    send("error", { error: r.cut });
    return res.end();
  }
  send("message_delta", {
    delta: {
      stop_reason: r.stop ?? "end_turn",
      stop_sequence: null,
      container: r.container
        ? { id: r.container, expires_at: "2026-12-22T12:00:00Z", skills: null }
        : null,
    },
    usage: { ...USAGE, ...r.usage, ...r.finalUsage },
  });
  if (r.cut !== "last") send("message_stop", {});
  res.end();
}

/** Starts the stub and points the SDK at it. Every request is kept; each takes the next answer of the script. */
export async function apiStub() {
  const requests: StubRequest[] = [];
  let script: (StubReply | StubError)[] = [];
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
      requests.push({ method: req.method!, path: req.url!, headers: req.headers, body });
      const fail = (e: StubError) => {
        // The SDK waits as long as this header says before it tries again.
        res.writeHead(e.status, { "content-type": "application/json", "retry-after-ms": "1" });
        res.end(JSON.stringify({ type: "error", error: { type: e.type, message: e.message } }));
      };
      const bad = refusedForm(body);
      if (bad) return fail({ status: 400, type: "invalid_request_error", message: bad });
      const next = script.shift();
      if (!next)
        return fail({ status: 400, type: "invalid_request_error", message: "The script is over" });
      return "status" in next ? fail(next) : void stream(res, next, body.model);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The shell the tests run in may hold a real key for the real address. None of it may be used here.
  for (const name of Object.keys(process.env))
    if (name.startsWith("ANTHROPIC_")) delete process.env[name];
  Object.assign(process.env, {
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_API_KEY: "synthetic-key-for-the-stub",
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  });

  return {
    url,
    requests,
    /** Sets the answers to come and forgets the requests so far. */
    answers(...next: (StubReply | StubError)[]) {
      if (new URL(process.env.ANTHROPIC_BASE_URL ?? "https://api").hostname !== "127.0.0.1")
        throw new Error("The model address is not the stub's: this test would call the real API");
      script = next;
      requests.length = 0;
    },
    left: () => script.length,
    async close() {
      delete process.env.ANTHROPIC_BASE_URL;
      delete process.env.ANTHROPIC_API_KEY;
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
