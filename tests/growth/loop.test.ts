import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

async function setup() {
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { defineTool, ToolError, strictSchema } = await import("@/lib/server/growth/llm/tools");
  const { getSettings, saveSettings } = await import("@/lib/server/growth/store/settings");
  const runs = await import("@/lib/server/growth/store/runs");
  const saved: string[] = [];
  const save = defineTool({
    name: "save_note",
    description: "Saves a note.",
    input: z.object({ text: z.string(), tag: z.string().nullable() }),
    async run(input, ctx) {
      if (input.text === "bad") throw new ToolError("That note is not allowed. Send another.");
      if (input.text === "crash") throw new Error("database is down");
      saved.push(input.text);
      ctx.bump("notes");
      return { id: saved.length };
    },
  });
  const base = async () => ({
    agent: "scout" as const,
    kind: "test",
    trigger: "test",
    title: "Test run",
    system: "You are a test.",
    task: "Do the thing.",
    tools: [save],
    deadline: Date.now() + 60_000,
    settings: await getSettings(),
  });
  return { runLoop, base, saved, runs, saveSettings, strictSchema };
}

test("the schema sent to the API is closed, fully required and free of unsupported keywords", async () => {
  const { strictSchema } = await setup();
  const schema = strictSchema(
    z.object({
      name: z.string().min(2).max(80),
      score: z.number().int().min(0).max(100),
      format: z.enum(["a", "b"]),
      url: z.string().nullable(),
      items: z.array(z.object({ detail: z.string(), date: z.string().nullable() })).max(5),
    }),
  ) as {
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: boolean;
  };
  const text = JSON.stringify(schema);
  for (const word of [
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "maxItems",
    "$schema",
    "nullable",
  ]) {
    assert.ok(!text.includes(`"${word}"`), `${word} is not sent`);
  }
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["name", "score", "format", "url", "items"]);
  assert.deepEqual(
    schema.properties.format.enum,
    ["a", "b"],
    "a field named like a keyword is kept",
  );
  const item = (schema.properties.items.items ?? {}) as {
    additionalProperties: boolean;
    required: string[];
  };
  assert.equal(item.additionalProperties, false);
  assert.deepEqual(item.required, ["detail", "date"]);
});

test("runs tools, feeds results back, and ends with the model's summary", async () => {
  const { runLoop, base, saved, runs } = await setup();
  const model = scripted([
    reply([
      { type: "text", text: "Saving two." },
      call("save_note", { text: "one", tag: null }, "t1"),
      call("save_note", { text: "two", tag: "x" }, "t2"),
    ]),
    reply("Saved two notes."),
  ]);
  const result = await runLoop({ ...(await base()), client: model.client });
  assert.equal(result.status, "ok");
  assert.equal(result.summary, "Saved two notes.");
  assert.deepEqual(saved, ["one", "two"]);
  assert.deepEqual(result.stats, { notes: 2 });

  // The second request carries the assistant turn unchanged and one user message with both results, in order.
  const second = model.requests[1].messages;
  assert.equal(second.length, 3);
  assert.equal(second[1].role, "assistant");
  const results = second[2].content as { type: string; tool_use_id: string; content: string }[];
  assert.deepEqual(
    results.map((r) => [r.type, r.tool_use_id]),
    [
      ["tool_result", "t1"],
      ["tool_result", "t2"],
    ],
  );
  assert.deepEqual(JSON.parse(results[0].content), { id: 1 });

  const tool = model.requests[0].tools!.find(
    (t) => "name" in t && t.name === "save_note",
  ) as unknown as Record<string, unknown>;
  assert.equal(tool.strict, true);
  assert.equal(tool.eager_input_streaming, true);

  const run = await runs.getRun(result.runId);
  assert.equal(run?.turns, 2);
  assert.equal(run?.input_tokens, 2000);
  // Two turns of 1,000 input and 200 output tokens at $4 and $20 per million.
  assert.ok(Math.abs((run?.cost_usd ?? 0) - 0.016) < 1e-9);
  const steps = await runs.listSteps(result.runId);
  assert.deepEqual(
    steps.map((s) => s.type),
    ["model", "tool", "tool", "model"],
  );
});

test("a bad input or a failing tool is reported to the model instead of being run or thrown", async () => {
  const { runLoop, base, saved } = await setup();
  const model = scripted([
    reply([
      call("save_note", { text: 42 }, "a"),
      call("save_note", { text: "bad", tag: null }, "b"),
      call("save_note", { text: "crash", tag: null }, "c"),
      call("nope", {}, "d"),
    ]),
    reply("Could not save."),
  ]);
  const result = await runLoop({ ...(await base()), client: model.client });
  assert.equal(result.status, "ok");
  assert.deepEqual(saved, []);
  const results = model.requests[1].messages[2].content as {
    is_error?: boolean;
    content: string;
  }[];
  assert.equal(results.length, 4);
  assert.ok(results.every((r) => r.is_error));
  assert.match(results[0].content, /schema/);
  assert.equal(results[1].content, "That note is not allowed. Send another.");
  assert.match(results[2].content, /database is down/);
  assert.match(results[3].content, /no tool called nope/);
});

test("a paused server-tool turn is resumed; a refusal ends the run without running anything", async () => {
  const { runLoop, base, saved } = await setup();
  const paused = scripted([
    reply([{ type: "server_tool_use", id: "s1", name: "web_search", input: { query: "x" } }], {
      stop: "pause_turn",
      searches: 2,
    }),
    reply("Found it."),
  ]);
  const a = await runLoop({ ...(await base()), client: paused.client, web: { searches: 3 } });
  assert.equal(a.status, "ok");
  assert.equal(
    paused.requests[1].messages.length,
    2,
    "the paused turn is sent back with no new user message",
  );
  assert.ok(paused.requests[0].tools!.some((t) => "type" in t && t.type === "web_search_20260318"));

  const refused = scripted([
    reply([call("save_note", { text: "x", tag: null })], { stop: "refusal" }),
  ]);
  const b = await runLoop({ ...(await base()), client: refused.client });
  assert.equal(b.status, "refused");
  assert.deepEqual(saved, []);
});

test("output that failed schema enforcement is discarded and asked for again", async () => {
  const { runLoop, base, saved } = await setup();
  const model = scripted([
    reply([call("save_note", { text: "half", tag: null })], { stop: "schema_enforcement_failed" }),
    reply([call("save_note", { text: "whole", tag: null })]),
    reply("Done."),
  ]);
  const result = await runLoop({ ...(await base()), client: model.client });
  assert.equal(result.status, "ok");
  assert.deepEqual(saved, ["whole"]);
  assert.equal(
    model.requests[1].messages.length,
    1,
    "the failed reply is not kept in the conversation",
  );
});

test("a tool call cut off by the length limit is not run", async () => {
  const { runLoop, base, saved } = await setup();
  const model = scripted([
    reply([call("save_note", { text: "trunc", tag: null }, "cut")], { stop: "max_tokens" }),
    reply("Giving up."),
  ]);
  const result = await runLoop({ ...(await base()), client: model.client });
  assert.equal(result.status, "ok");
  assert.deepEqual(saved, []);
  const answer = model.requests[1].messages[2].content as {
    tool_use_id: string;
    is_error: boolean;
  }[];
  assert.equal(answer[0].tool_use_id, "cut");
  assert.equal(answer[0].is_error, true);
});

test("limits stop a run: turns, time, budget and the kill switch", async () => {
  const { runLoop, base, saved, saveSettings } = await setup();
  const forever = () =>
    scripted(
      Array.from({ length: 20 }, (_, i) =>
        reply([call("save_note", { text: `n${i}`, tag: null })]),
      ),
    );

  const turns = await runLoop({ ...(await base()), client: forever().client, maxTurns: 3 });
  assert.equal(turns.status, "stopped");
  assert.match(turns.error ?? "", /3 turns/);
  assert.equal(saved.length, 3, "work done before the limit is kept");

  const late = scripted([reply("never asked")]);
  const time = await runLoop({
    ...(await base()),
    client: late.client,
    deadline: Date.now() + 1000,
  });
  assert.equal(time.status, "stopped");
  assert.equal(late.requests.length, 0);

  const cheap = await saveSettings({ dailyBudgetUsd: 0.0001 });
  const budget = await runLoop({ ...(await base()), settings: cheap, client: forever().client });
  assert.equal(budget.status, "stopped");
  assert.match(budget.error ?? "", /budget/);
  await saveSettings({ dailyBudgetUsd: 25 });

  const model = scripted([
    async () => {
      await saveSettings({ killSwitch: true });
      return reply([call("save_note", { text: "last", tag: null })]);
    },
    reply("should not be asked"),
  ]);
  const killed = await runLoop({ ...(await base()), client: model.client });
  assert.equal(killed.status, "stopped");
  assert.match(killed.error ?? "", /kill switch/);
  assert.equal(model.left(), 1, "no model call is made once the switch is on");
  await saveSettings({ killSwitch: false });
});

test("an API failure ends the run as an error and is recorded, not thrown", async () => {
  const { runLoop, base, runs } = await setup();
  let tries = 0;
  const failing = async (err: Error) => {
    tries = 0;
    const send = async () => {
      tries += 1;
      throw err;
    };
    return runLoop({ ...(await base()), client: { send }, retryWaitsMs: [0, 0] });
  };
  const result = await failing(new Anthropic.APIConnectionError({ message: "socket hang up" }));
  assert.equal(result.status, "error");
  assert.match(result.error!, /^The model API answered an error: socket hang up/);
  assert.equal(tries, 3, "a connection error is no answer of the API: it is retried twice");
  assert.equal((await runs.getRun(result.runId))?.status, "error");

  assert.equal((await failing(new Error("a fault of our own"))).status, "error");
  assert.equal(tries, 1);
});

test("a trace that cannot be written does not tell the model that its tool failed", async () => {
  const { runLoop, base, saved } = await setup();
  const { q } = await import("@/lib/server/growth/db");
  await q("alter table growth.steps add constraint no_tools check (type <> 'tool') not valid");
  const model = scripted([
    reply([call("save_note", { text: "kept", tag: null })]),
    reply("Saved it."),
  ]);
  const result = await runLoop({ ...(await base()), client: model.client });
  await q("alter table growth.steps drop constraint no_tools");
  assert.equal(result.status, "ok", result.error);
  assert.deepEqual(saved, ["kept"]);
  const [answer] = model.requests[1].messages[2].content as { is_error?: boolean }[];
  assert.ok(!answer.is_error, "or it would save the note a second time");
});
