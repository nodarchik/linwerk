import type { ModelClient, ModelMessage, ModelRequest } from "@/lib/server/growth/llm/model";

type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "server_tool_use"; id: string; name: string; input: unknown }
  | { type: "web_fetch_tool_result"; tool_use_id: string; content: unknown };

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

/** A page opened with web_fetch, as it stands in the model's own message. Null for one without text, as a PDF is. */
export function page(url: string, text: string | null): Block[] {
  const id = `srvtoolu_page_${++n}`;
  const source =
    text === null
      ? { type: "base64", media_type: "application/pdf", data: "" }
      : { type: "text", media_type: "text/plain", data: text };
  return [
    { type: "server_tool_use", id, name: "web_fetch", input: { url } },
    {
      type: "web_fetch_tool_result",
      tool_use_id: id,
      content: {
        type: "web_fetch_result",
        url,
        retrieved_at: null,
        content: { type: "document", title: null, citations: null, source },
      },
    },
  ];
}

/** The invented page that research in these tests rests on. */
export const NEWS = {
  url: "https://news.example/depot",
  text: "Company news, December 2026. The new depot in Leeds opened on 3 December with 12 loading bays. Read more.",
  quote: "The new depot in Leeds opened on 3 December with 12 loading bays.",
};

/** What save_brief takes, about a page that `page(NEWS.url, NEWS.text)` opens. */
export const briefInput = (over: Record<string, unknown> = {}) => ({
  what_they_do: "Sells route planning software to hauliers.",
  findings: [
    {
      fact: "A new depot opened in Leeds with 12 loading bays",
      date: "2026-12-03",
      quote: NEWS.quote,
      url: NEWS.url,
    },
  ],
  why_fit: "They grow while they change their planner.",
  angle: "The new depot.",
  not_found: [],
  source_titles: [{ url: NEWS.url, title: "Company news" }],
  ...over,
});

/**
 * Opens a page and saves the research for one person, as every message needs it. The page names the `company` when one
 * is given: a follow-up can rest on nothing else.
 */
export const researchFor = (
  contactId: number,
  step = 0,
  over: Record<string, unknown> = {},
  company = "",
) => [
  ...page(NEWS.url, `${company} ${NEWS.text}`.trim()),
  call(
    "save_brief",
    briefInput({
      contact_id: contactId,
      ...(step > 0
        ? { reason_to_write: "A depot opened since the last email.", reason_from: "research" }
        : {}),
      ...over,
    }),
  ),
];
