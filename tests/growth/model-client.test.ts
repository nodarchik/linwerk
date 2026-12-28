import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { z } from "zod";
import type { Company, Job, Run } from "@/lib/growth/types";
import { apiStub, refusedForm, type StubReply } from "./api-stub";
import { resetDatabase } from "./helpers";

/*
 * The real client, the real SDK and the real loop against a stand-in for the Messages API on this machine. The other
 * tests script the model one layer above and would not see a mistake in how it is asked.
 */

let api: Awaited<ReturnType<typeof apiStub>>;
before(async () => {
  await resetDatabase();
  api = await apiStub();
});
after(async () => {
  await api.close();
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { ensureSchema, q } = await import("@/lib/server/growth/db");
  await ensureSchema();
  await q(
    `truncate growth.companies, growth.contacts, growth.events, growth.runs, growth.steps, growth.jobs, growth.kv,
       growth.settings restart identity cascade`,
  );
});

const load = async () => ({
  ...(await import("@/lib/server/growth/llm/loop")),
  ...(await import("@/lib/server/growth/llm/model")),
  ...(await import("@/lib/server/growth/llm/tools")),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
  db: await import("@/lib/server/growth/db"),
});
type WebSeen = import("@/lib/server/growth/llm/tools").WebSeen;

const text = (t: string) => ({ type: "text", text: t });
const toolUse = (name: string, input: unknown, id: string) => ({
  type: "tool_use",
  id,
  name,
  input,
});
const search = (id: string) => ({
  type: "server_tool_use",
  id,
  name: "web_search",
  input: { query: "logistics software hiring" },
});
const found = (id: string, ...urls: string[]) => ({
  type: "web_search_tool_result",
  tool_use_id: id,
  content: urls.map((url) => ({
    type: "web_search_result",
    url,
    title: "A page",
    encrypted_content: "x",
    page_age: null,
  })),
});
const open = (id: string, url: string) => ({
  type: "server_tool_use",
  id,
  name: "web_fetch",
  input: { url },
});
const page = (id: string, url: string, source: Record<string, unknown>) => ({
  type: "web_fetch_tool_result",
  tool_use_id: id,
  content: {
    type: "web_fetch_result",
    url,
    retrieved_at: null,
    content: { type: "document", title: null, citations: null, source },
  },
});
const plain = (data: string) => ({ type: "text", media_type: "text/plain", data });
const calling = (...content: StubReply["content"]): StubReply => ({ content, stop: "tool_use" });

/** Runs the loop with one tool that notes what it was given and what it could see of the web. */
async function run(o: Record<string, unknown> = {}) {
  const { runLoop, defineTool, settings, runs } = await load();
  const saved: string[] = [];
  const seen: { web?: WebSeen } = {};
  const save = defineTool({
    name: "save_note",
    description: "Saves a note.",
    input: z.object({ text: z.string().max(80), tag: z.string().nullable() }),
    async run(input, ctx) {
      seen.web = structuredClone(ctx.web);
      saved.push(input.text);
      return { id: saved.length };
    },
  });
  const result = await runLoop({
    agent: "scout",
    kind: "test",
    trigger: "test",
    title: "Test run",
    system: "You are a test.",
    task: "Do the thing.",
    tools: [save],
    web: { searches: 3, fetches: 2 },
    deadline: Date.now() + 60_000,
    settings: await settings.getSettings(),
    retryWaitsMs: [1, 1],
    ...o,
  });
  const stored = (await runs.getRun(result.runId))!;
  return { result, saved, web: seen.web, run: stored, steps: await runs.listSteps(result.runId) };
}

const note = (t: string, id: string) => toolUse("save_note", { text: t, tag: null }, id);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

// ---------------------------------------------------------------------------------------------------------------------
// What is asked

test("a request has the form the API expects of this model", async () => {
  api.answers(calling(text("Saving."), note("one", "t1")), { content: [text("Saved one note.")] });
  const { result, saved, run: stored } = await run({ effort: "high", maxTokens: 9000 });
  assert.equal(result.status, "ok", result.error);
  assert.equal(result.summary, "Saved one note.");
  assert.deepEqual(saved, ["one"]);
  assert.equal(stored.effort, "high");

  const [first, second] = api.requests;
  assert.equal(first.method, "POST");
  assert.equal(first.path.split("?")[0], "/v1/messages");
  assert.equal(first.headers.authorization, "Bearer synthetic-key-for-the-stub");
  assert.equal(first.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  const { tools, ...body } = first.body as unknown as Record<string, unknown> & {
    tools: Record<string, unknown>[];
  };
  // The whole of it: a sampling or thinking field would be a 400.
  assert.deepEqual(body, {
    model: "claude-opus-5-6",
    max_tokens: 9000,
    system: "You are a test.",
    messages: [{ role: "user", content: "Do the thing." }],
    output_config: { effort: "high" },
    cache_control: { type: "ephemeral" },
    fallbacks: "default",
    stream: true,
  });
  assert.deepEqual(
    tools.map((t) => [t.type ?? "client", t.name]),
    [
      ["client", "save_note"],
      ["web_search_20260318", "web_search"],
      ["web_fetch_20260318", "web_fetch"],
    ],
  );
  assert.equal(tools[0].strict, true);
  assert.deepEqual((tools[0].input_schema as { required: string[] }).required, ["text", "tag"]);
  assert.ok(!JSON.stringify(tools[0]).includes("maxLength"));

  assert.deepEqual(second.body.messages.slice(1), [
    { role: "assistant", content: [text("Saving."), note("one", "t1")] },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: '{"id":1}' }],
    },
  ]);
  assert.deepEqual(second.body.tools, first.body.tools, "the cached part stays the same");
});

test("the sites a run must not open are named to both web tools", async () => {
  api.answers({ content: [text("Done.")] });
  await run({ web: { searches: 1, fetches: 1, blocked: ["private.example"] } });
  const { tools } = api.requests[0].body as unknown as { tools: { blocked_domains?: string[] }[] };
  assert.deepEqual(
    tools.map((t) => t.blocked_domains),
    // No agent opens LinkedIn, whatever its run leaves out.
    [undefined, ["private.example"], ["linkedin.com", "lnkd.in", "private.example"]],
  );
});

test("structured output is asked for in output_config", async () => {
  const { anthropicModel, textOf } = await load();
  api.answers({ content: [text('{"ok":true}')] });
  const schema = { type: "object", properties: {}, required: [], additionalProperties: false };
  const msg = await anthropicModel.send({
    model: "claude-opus-5-6",
    system: "s",
    messages: [{ role: "user", content: "x" }],
    maxTokens: 100,
    effort: "low",
    format: { type: "json_schema", schema },
  });
  assert.equal(textOf(msg), '{"ok":true}');
  const { output_config, ...rest } = api.requests[0].body;
  assert.deepEqual(output_config, { effort: "low", format: { type: "json_schema", schema } });
  assert.ok(!("tools" in rest) && !("container" in rest));
});

// ---------------------------------------------------------------------------------------------------------------------
// The ways a reply can end

test("a paused turn is sent back as it is, in the same container, and what the web gave is noted", async () => {
  const fetched = "https://one.example/jobs";
  api.answers(
    { content: [text("Looking."), search("s1")], stop: "pause_turn", container: "container_1" },
    calling(
      found("s1", fetched, "https://one.example/about"),
      open("s2", "https://one.example/old-jobs"),
      page("s2", fetched, plain("Four backend roles are open.")),
      open("s3", "https://one.example/deck.pdf"),
      page("s3", "https://one.example/deck.pdf", {
        type: "base64",
        media_type: "application/pdf",
        data: "",
      }),
      open("s4", "https://gone.example/"),
      {
        type: "web_fetch_tool_result",
        tool_use_id: "s4",
        content: { type: "web_fetch_tool_result_error", error_code: "url_not_accessible" },
      },
      search("s5"),
      {
        type: "web_search_tool_result",
        tool_use_id: "s5",
        content: { type: "web_search_tool_result_error", error_code: "unavailable" },
      },
      note("four roles", "t1"),
    ),
    { content: [text("Done.")] },
  );
  const { result, web } = await run();
  assert.equal(result.status, "ok", result.error);
  const [first, second, third] = api.requests.map((r) => r.body);
  assert.equal(first.container, undefined);
  assert.equal(second.container, "container_1");
  assert.equal(third.container, "container_1", "kept when a later reply names none");
  assert.deepEqual(
    second.messages.map((m) => m.role),
    ["user", "assistant"],
    "a pause is answered with nothing of ours",
  );
  assert.deepEqual([...web!.found], [fetched, "https://one.example/about"]);
  assert.deepEqual(
    [...web!.fetched],
    [
      [fetched, "Four backend roles are open."],
      ["https://one.example/old-jobs", "Four backend roles are open."],
      ["https://one.example/deck.pdf", ""],
    ],
    "both addresses of a redirect, an empty text for a PDF, nothing for a failure",
  );
});

test("many pauses are fine as long as they do not follow one another", async () => {
  const pause = (i: number): StubReply => ({ content: [text(`Look ${i}.`)], stop: "pause_turn" });
  const script: StubReply[] = [];
  for (let i = 0; i < 10; i++) script.push(pause(i), calling(note(`n${i}`, `t${i}`)));
  api.answers(...script, { content: [text("Done.")] });
  assert.equal((await run()).result.status, "ok");

  api.answers(...Array.from({ length: 12 }, (_, i) => pause(i)));
  const endless = (await run()).result;
  assert.equal(endless.status, "stopped");
  assert.match(endless.error!, /paused too many times/);
  assert.equal(api.requests.length, 9);
});

test("a notice about the search allowance never stands beside an open web call", async () => {
  const usage = { server_tool_use: { web_search_requests: 5, web_fetch_requests: 0 } };
  api.answers(
    { content: [search("s1"), note("one", "t1")], stop: "tool_use", usage },
    calling(found("s1", "https://one.example/"), note("two", "t2")),
    { content: [text("Done.")] },
  );
  const { result, saved } = await run({ web: { searches: 3, maxSearchesPerRun: 4 } });
  assert.equal(result.status, "ok", result.error);
  assert.deepEqual(saved, ["one", "two"]);
  const answer = api.requests[1].body.messages.at(-1)!.content as {
    type: string;
    content: string;
  }[];
  assert.deepEqual(
    answer.map((b) => b.type),
    ["tool_result"],
  );
  assert.match(answer[0].content, /^\{"id":1\}\n\n\[.*allowance for this run is used up/);

  // The stub refuses what the harness used to send.
  const bad = structuredClone(api.requests[1].body);
  (bad.messages.at(-1)!.content as object[]).push(text("The allowance is used up."));
  assert.match(refusedForm(bad)!, /only tool_result blocks/);
});

test("a reply cut off in the middle of a web call is left out and asked for again", async () => {
  api.answers(
    { content: [text("Looking."), search("s1")], stop: "max_tokens" },
    calling(note("short", "t1")),
    { content: [text("Half an ans")], stop: "max_tokens" },
    { content: [text("wer.")] },
  );
  const { result, saved } = await run();
  assert.equal(result.status, "ok", result.error);
  assert.deepEqual(saved, ["short"]);
  const [, second, , fourth] = api.requests.map((r) => r.body.messages);
  assert.equal(second.length, 1);
  assert.match(JSON.stringify(second[0].content), /too long and was cut off/);
  assert.match(fourth.at(-1)!.content as string, /Continue from where you stopped/);
});

test("a refusal ends the run, and its tool calls are not run", async () => {
  api.answers({ content: [note("no", "t1")], stop: "refusal" });
  const { result, saved, run: stored } = await run();
  assert.equal(result.status, "refused");
  assert.deepEqual(saved, []);
  near(stored.cost_usd, 0.008);
});

test("output that failed schema enforcement is asked for once more", async () => {
  api.answers(
    { content: [note("half", "t1")], stop: "schema_enforcement_failed" },
    calling(note("whole", "t2")),
    { content: [text("Done.")] },
  );
  const { result, saved } = await run();
  assert.equal(result.status, "ok");
  assert.deepEqual(saved, ["whole"]);
  assert.equal(api.requests[1].body.messages.length, 1);
});

test("a long run may be cut off or miss a schema now and then, but not over and over", async () => {
  const cut = { content: [text("On and on")], stop: "max_tokens" };
  const missed = { content: [text("{")], stop: "schema_enforcement_failed" };
  const good = (i: number) => calling(note(`n${i}`, `t${i}`));
  const done = { content: [text("Done.")] };
  for (const fault of [cut, missed]) {
    api.answers(fault, good(1), fault, good(2), good(3), fault, good(4), fault, good(5), done);
    const { result, saved } = await run();
    assert.equal(result.status, "ok", `${fault.stop}: ${result.error}`);
    assert.equal(saved.length, 5);
  }
  api.answers(good(1), missed, missed, done);
  const lost = (await run()).result;
  assert.equal(lost.status, "error");
  assert.match(lost.error!, /schema enforcement twice in a row/);
  // Faults that take turns are never three in a row; the cap on the turns ends such a run.
  api.answers(...Array.from({ length: 12 }, (_, i) => (i % 2 ? cut : missed)));
  assert.match((await run({ maxTurns: 6 })).result.error!, /limit of 6 turns/);
});

test("a run the model did not end itself is not a success", async () => {
  const cut = { content: [text("On and on")], stop: "max_tokens" };
  api.answers(cut, cut, cut);
  const long = (await run()).result;
  assert.equal(long.status, "stopped");
  assert.match(long.error!, /length limit three times in a row/);

  api.answers({ content: [text("Full.")], stop: "model_context_window_exceeded" });
  const full = (await run()).result;
  assert.equal(full.status, "stopped");
  assert.match(full.error!, /length the model can take in/);

  api.answers({ content: [text("Hm.")], stop: "a_reason_of_next_year" });
  const strange = (await run()).result;
  assert.equal(strange.status, "stopped");
  assert.match(strange.error!, /a_reason_of_next_year/);
});

test("when another model takes over, what the first one left is not sent back or run", async () => {
  api.answers(
    {
      ...calling(
        text("Begun."),
        note("from the first model", "t1"),
        { type: "fallback", from: { model: "claude-opus-5-6" }, to: { model: "claude-opus-5" } },
        note("from the second", "t2"),
      ),
      model: "claude-opus-5",
    },
    { content: [text("Done.")] },
  );
  const { result, saved } = await run();
  assert.equal(result.status, "ok", result.error);
  assert.deepEqual(saved, ["from the second"]);
  assert.deepEqual(
    (api.requests[1].body.messages[1].content as { type: string }[]).map((b) => b.type),
    ["text", "fallback", "tool_use"],
  );
});

test("when two models give up one after the other, both marks go back in their places", async () => {
  const change = (from: string, to: string) => ({
    type: "fallback",
    from: { model: from },
    to: { model: to },
  });
  api.answers(
    calling(
      text("Begun."),
      note("from the first model", "t1"),
      change("claude-opus-5-6", "claude-opus-5"),
      text("Taken over."),
      note("from the second", "t2"),
      change("claude-opus-5", "claude-opus-4-8"),
      note("from the third", "t3"),
    ),
    { content: [text("Done.")] },
  );
  const { result, saved } = await run();
  assert.equal(result.status, "ok", result.error);
  assert.deepEqual(saved, ["from the third"]);
  assert.deepEqual(
    (api.requests[1].body.messages[1].content as { type: string }[]).map((b) => b.type),
    ["text", "fallback", "text", "fallback", "tool_use"],
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// Failures

test("a stream that breaks off is asked for again, and what had arrived is paid for", async () => {
  const usage = { input_tokens: 2000 };
  for (const cut of ["drop", "end", { type: "overloaded_error", message: "Overloaded" }] as const) {
    api.answers(
      { content: [text("Half a sen"), note("half", "t0")], cut, usage },
      calling(note("whole", "t1")),
      { content: [text("Done.")] },
    );
    const { result, saved, run: stored, steps } = await run();
    const name = JSON.stringify(cut);
    assert.equal(result.status, "ok", `${name}: ${result.error}`);
    assert.deepEqual(saved, ["whole"], name);
    assert.deepEqual(api.requests[1].body.messages, api.requests[0].body.messages, name);
    assert.deepEqual(
      steps.map((s) => s.type),
      ["error", "model", "tool", "model"],
    );
    // Twice 1,000 and 200 tokens, and of the reply that broke off 2,000 and the 36 characters that came, as 12.
    near(stored.cost_usd, 0.016 + 0.00824);
    assert.equal(stored.input_tokens, 4000);
  }
});

test("a reply that broke off is charged for the output that came, though the API has not counted it yet", async () => {
  const { anthropicModel, receivedBefore, spendOf, settings } = await load();
  const { prices } = await settings.getSettings();
  const tokensOf = async (reply: StubReply) => {
    api.answers(reply);
    const err = await anthropicModel
      .send({
        model: "claude-opus-5-6",
        system: "s",
        messages: [{ role: "user", content: "x" }],
        maxTokens: 16_000,
        effort: "low",
      })
      .then(
        () => assert.fail("the reply is not whole"),
        (e: unknown) => e,
      );
    const spend = spendOf(receivedBefore(err)!, prices, 10);
    const price = prices["claude-opus-5-6"];
    near(spend.costUsd, (1000 * price.input + spend.outputTokens * price.output) / 1e6);
    return spend.outputTokens;
  };
  const long = text("word ".repeat(6000));
  assert.equal(await tokensOf({ content: [long], cut: "end" }), 10_000);
  const thought = { type: "thinking", thinking: "x".repeat(300), signature: "s" };
  assert.equal(await tokensOf({ content: [thought, long], cut: "end" }), 10_100);
  // The SDK gives up at the end of the block and keeps nothing of the input.
  const brokenJson = `{"text": "${"x".repeat(3000)}", "tag": nul}`;
  assert.equal(
    await tokensOf({ content: [note("", "t1")], stop: "tool_use", brokenJson }),
    Math.ceil(brokenJson.length / 3),
  );
  // A list of passes, which is priced in place of the total, does not hide the estimate.
  const iterations = [
    { type: "message", model: "claude-opus-5-6", input_tokens: 1000, output_tokens: 1 },
  ];
  assert.equal(await tokensOf({ content: [long], cut: "end", usage: { iterations } }), 10_000);
  // Nothing but the start came: no more than the API says. And once it has counted, its count stands.
  assert.equal(await tokensOf({ content: [], cut: "end" }), 1);
  assert.equal(await tokensOf({ content: [long], cut: "last" }), 200);
});

test("broken tool input is asked for again", async () => {
  api.answers(
    { content: [note("x", "t0")], stop: "tool_use", brokenJson: '{"text": "x", "tag": nul}' },
    calling(note("whole", "t1")),
    { content: [text("Done.")] },
  );
  const { result, saved } = await run();
  assert.equal(result.status, "ok", result.error);
  assert.deepEqual(saved, ["whole"]);
});

test("a stream that breaks off three times ends the run", async () => {
  const half: StubReply = { content: [text("Half")], cut: "drop" };
  api.answers(half, half, half, half);
  const { result, run: stored } = await run();
  assert.equal(result.status, "error");
  assert.match(result.error!, /^The model API answered an error: /);
  assert.equal(api.requests.length, 3);
  near(stored.cost_usd, 3 * 0.00404);
});

test("no request is repeated once the time or the money is used up", async (t) => {
  const { settings } = await load();
  const half: StubReply = { content: [text("Half")], cut: "drop" };
  // The clock stands still while the timers run, so the wait always ends before the clock shows the last moment. With
  // a real clock that happens now and then, by a millisecond.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  api.answers(half, half);
  const late = (await run({ deadline: Date.now() + 12_300, retryWaitsMs: [60_000, 60_000] }))
    .result;
  assert.equal(late.status, "stopped");
  assert.match(late.error!, /out of time/);
  assert.equal(api.requests.length, 1);
  t.mock.timers.reset();

  const poor = await settings.saveSettings({ dailyBudgetUsd: 0.01 });
  api.answers(half, half, half);
  const broke = (await run({ settings: poor })).result;
  assert.equal(broke.status, "stopped");
  assert.match(broke.error!, /budget/);
  assert.equal(api.requests.length, 2, "the half reply of the first run counts too");
});

test("a wait that ends before the last moment is followed by the retry, one that reaches it is not", async (t) => {
  const half: StubReply = { content: [text("Half")], cut: "drop" };
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const deadline = Date.now() + 12_300;
  api.answers(half, { content: [text("Done.")] });
  const fits = (await run({ deadline, retryWaitsMs: [299] })).result;
  assert.equal(fits.status, "ok", fits.error);
  assert.equal(api.requests.length, 2);

  api.answers(half, { content: [text("never asked")] });
  const { result, steps } = await run({ deadline, retryWaitsMs: [300] });
  assert.equal(result.status, "stopped");
  assert.match(result.error!, /out of time/);
  assert.equal(api.requests.length, 1);
  assert.equal(steps.filter((s) => s.name === "retry").length, 1);
});

test("no request starts at the last moment, also when it comes during the checks", async (t) => {
  const { getPool } = await import("@/lib/server/db");
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  api.answers({ content: [text("never asked")] });
  const { result } = await run({ deadline: now + 12_000 });
  assert.equal(result.status, "stopped");
  assert.match(result.error!, /out of time/);
  assert.equal(api.requests.length, 0);

  // The clock moves on to the last moment while the loop asks what the day has cost, the last of its checks.
  const pool = getPool();
  const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  let asked = 0;
  t.mock.method(pool, "query", (...args: unknown[]) => {
    if (/sum\(cost_usd\)/.test((args[0] as { text: string }).text)) {
      asked += 1;
      t.mock.timers.setTime(now + 300);
    }
    return query(...args);
  });
  const during = (await run({ deadline: now + 12_300 })).result;
  assert.equal(asked, 1);
  assert.equal(during.status, "stopped");
  assert.match(during.error!, /out of time/);
  assert.equal(api.requests.length, 0);
});

test("the SDK repeats a request the API was too busy for; the loop adds no tries to those", async () => {
  const busy = { status: 429, type: "rate_limit_error", message: "Slow down" };
  const over = { status: 529, type: "overloaded_error", message: "Overloaded" };
  api.answers(busy, over, { content: [text("Done.")] });
  assert.equal((await run()).result.status, "ok");
  assert.equal(api.requests.length, 3);

  api.answers(over, over, over, over);
  const { result, run: stored } = await run();
  assert.equal(result.status, "error");
  assert.match(result.error!, /^The model API answered 529: /);
  assert.equal(api.requests.length, 3);
  assert.equal(stored.cost_usd, 0);
});

test("a refused key or a bad request is not repeated", async () => {
  for (const [status, type] of [
    [401, "authentication_error"],
    [400, "invalid_request_error"],
  ] as const) {
    api.answers({ status, type, message: "No." }, { content: [text("never asked")] });
    const { result } = await run();
    assert.equal(result.status, "error");
    assert.match(result.error!, new RegExp(`^The model API answered ${status}: `));
    assert.equal(api.requests.length, 1);
  }
  api.answers(
    { content: [text("Half")], cut: { type: "invalid_request_error", message: "No." } },
    { content: [text("never asked")] },
  );
  assert.equal((await run()).result.status, "error");
  assert.equal(api.requests.length, 1);
});

test("an expired container is given up and the request sent again without it", async () => {
  api.answers(
    { ...calling(note("one", "t1")), container: "container_1" },
    { status: 400, type: "invalid_request_error", message: "The container has expired." },
    { content: [text("Done.")] },
  );
  assert.equal((await run()).result.status, "ok");
  assert.deepEqual(
    api.requests.map((r) => r.body.container),
    [undefined, "container_1", undefined],
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// Money

test("spend is counted from the usage, pass by pass, at each model's own price", async () => {
  const { settings } = await load();
  api.answers({
    content: [text("Done.")],
    model: "claude-opus-5",
    usage: { input_tokens: 100, output_tokens: 1 },
    finalUsage: {
      input_tokens: 100,
      output_tokens: 1000,
      cache_read_input_tokens: 3000,
      cache_creation_input_tokens: 2000,
      server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 },
      iterations: [
        {
          type: "message",
          model: "claude-opus-5-6",
          input_tokens: 1000,
          output_tokens: 100,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
        {
          type: "fallback_message",
          model: "claude-opus-5",
          input_tokens: 100,
          output_tokens: 1000,
          cache_read_input_tokens: 3000,
          cache_creation_input_tokens: 2000,
        },
      ],
    },
  });
  const { run: stored } = await run();
  const p = (await settings.getSettings()).prices;
  const [a, b] = [p["claude-opus-5-6"], p["claude-opus-5"]];
  near(
    stored.cost_usd,
    (1000 * a.input +
      100 * a.output +
      100 * b.input +
      1000 * b.output +
      3000 * b.cacheRead +
      2000 * b.cacheWrite) /
      1e6 +
      0.02,
  );
  assert.equal(stored.web_searches, 2);
});

test("a long prompt is charged at the dearer rate card, and an unknown model at the dearest price", async () => {
  const { spendOf, settings } = await load();
  const { prices } = await settings.getSettings();
  const cost = (model: string, usage: Record<string, number>) =>
    spendOf(
      { model, content: [], usage: { input_tokens: 0, output_tokens: 0, ...usage } } as never,
      prices,
      10,
    ).costUsd;
  const haiku = prices["claude-haiku-5-5"];
  const short = { input_tokens: 40_000, cache_read_input_tokens: 60_000, output_tokens: 1000 };
  near(
    cost("claude-haiku-5-5", short),
    (40_000 * haiku.input + 60_000 * haiku.cacheRead + 1000 * haiku.output) / 1e6,
  );
  // One token more in the cached part: the size of the whole prompt decides, not only what is new in it.
  const long = { ...short, cache_read_input_tokens: 60_001 };
  const above = haiku.above!;
  near(
    cost("claude-haiku-5-5", long),
    (40_000 * above.input + 60_001 * above.cacheRead + 1000 * above.output) / 1e6,
  );
  const dearest = Math.max(...Object.values(prices).map((p) => p.output));
  near(cost("claude-of-next-year", { output_tokens: 1000 }), (1000 * dearest) / 1e6);
});

test("what other runs spend meanwhile counts, and a tool's own calls to the model do too", async () => {
  const { runLoop, defineTool, settings, runs } = await load();
  const s = await settings.saveSettings({ dailyBudgetUsd: 1 });
  const other = await runs.createRun({
    agent: "outreach",
    kind: "draft",
    trigger: "test",
    model: "m",
    title: "Another run, still going on",
  });
  const none = {
    turns: 1,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    webSearches: 0,
  };
  let askedAt = 0;
  const review = defineTool({
    name: "review",
    description: "Asks the model itself.",
    input: z.object({}),
    async run(_input, ctx) {
      const messages = [{ role: "user" as const, content: "x" }];
      await ctx.client
        .send({ model: ctx.model, system: "s", messages, maxTokens: 100, effort: "low" })
        .catch(() => null);
      askedAt = (await runs.getRun(ctx.runId))!.cost_usd;
      await runs.saveRunProgress(other.id, { ...none, costUsd: 0.99 });
      return { ok: true };
    },
  });
  api.answers(
    calling(toolUse("review", {}, "t1")),
    { content: [text("Half")], cut: "drop" },
    { content: [text("never asked")] },
  );
  const result = await runLoop({
    agent: "scout",
    kind: "test",
    trigger: "test",
    title: "t",
    system: "s",
    task: "t",
    tools: [review],
    deadline: Date.now() + 60_000,
    settings: s,
  });
  near(askedAt, 0.01204);
  near(result.costUsd, 0.01204);
  assert.equal(result.status, "stopped");
  assert.match(result.error!, /budget of \$1/);
  assert.equal(api.requests.length, 2);
});

// ---------------------------------------------------------------------------------------------------------------------
// The whole way

test("a scout job goes through the real client, the loop and the tools to a stored company", async () => {
  const { db, runs } = await load();
  const { runJob } = await import("@/lib/server/growth/orchestrator/runner");
  const jobsPage = "https://one.example/jobs";
  const home = "https://one.example/";
  const job = await runs.enqueueJob({
    agent: "scout",
    kind: "prospect",
    payload: { segment: "scaleup-hiring" },
  });
  const claimed = await runs.claimJob();
  assert.equal(claimed?.id, job!.id);
  api.answers(
    {
      content: [
        search("s1"),
        found("s1", home, jobsPage),
        open("s2", jobsPage),
        page("s2", jobsPage, plain("Sample One, London. Published 2026-12-01. Four roles open.")),
        open("s3", home),
        page("s3", home, plain("Sample One sells route planning software. London, UK.")),
      ],
      stop: "pause_turn",
      container: "container_1",
    },
    calling(toolUse("known_companies", { domains: ["one.example"] }, "t1")),
    calling(
      toolUse(
        "save_company",
        {
          name: "Sample One",
          domain: "one.example",
          country: "GB",
          city: "London",
          industry: "Logistics software",
          size: "51-200",
          legal_form: null,
          legal_form_source: null,
          segment: "scaleup-hiring",
          summary: "Sells route planning software. It is moving to a new platform.",
          signals: [
            { type: "hiring", detail: "Four roles open", url: jobsPage, date: "2026-12-01" },
          ],
          fit_score: 80,
          fit_reason: "Hiring ahead of a platform move",
          source_url: home,
        },
        "t2",
      ),
    ),
    { content: [text("Saved one company.")] },
  );
  const outcome = await runJob(claimed as Job, { deadline: Date.now() + 60_000 });
  assert.deepEqual([outcome.result, outcome.runStatus], ["done", "ok"], outcome.note);
  const companies = await db.q<Company>("select * from growth.companies");
  const stored = (await runs.getRun(outcome.runId!)) as Run;
  assert.deepEqual(
    companies.map((c) => [c.name, c.domain, c.country, c.source]),
    [["Sample One", "one.example", "GB", `scout run ${stored.id}`]],
    JSON.stringify(api.requests.at(-1)!.body.messages.at(-1)),
  );
  assert.equal(stored.summary, "Saved one company.");
  assert.equal(stored.turns, 4);
  near(stored.cost_usd, 0.032);
  assert.deepEqual(stored.stats, { companies_added: 1 });
  assert.equal((await db.one<Job>("select * from growth.jobs"))?.status, "done");
});
