import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, beforeEach, test } from "node:test";
import { isForTests, resetDatabase } from "./helpers";

/* What the hosting is told to do has to match what the code offers: the schedules, the time limits and the checks. */

// Next's server sets this before it loads a route. The routes are loaded inside the tests, so this comes first.
Object.assign(globalThis, { AsyncLocalStorage });

/** The most seconds a function gets on the Pro plan without the beta for longer runs. */
const PLAN_LIMIT = 800;

const config = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons: { path: string; schedule: string }[];
  schedules: Record<string, { schedule: string; path: string; requestMethod: string }>;
};
// Both lists start work. A cron job always calls with GET.
const jobs = [
  ...config.crons.map(({ path }) => ({ name: "cron", path, requestMethod: "GET" })),
  ...Object.entries(config.schedules).map(([name, s]) => ({ name, ...s })),
];
type Route = { maxDuration?: number } & Record<string, (request: Request) => Promise<Response>>;
const routeOf = (path: string) => import(`@/app${path}/route`) as Promise<Route>;

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(() => {
  delete process.env.CRON_SECRET;
  for (const name of ["ANTHROPIC_API_KEY", "OUTREACH_MAILBOXES", "LINKEDIN_ACCESS_TOKEN"]) {
    delete process.env[name];
  }
});

test("the daily job is a cron job and the tick a schedule, and no path stands in both", () => {
  assert.deepEqual(config.crons, [{ path: "/api/cron", schedule: "17 3 * * *" }]);
  assert.deepEqual(config.schedules, {
    "growth-tick": { schedule: "*/5 * * * *", path: "/api/growth/tick", requestMethod: "GET" },
  });
  // Both lists are honoured side by side: a path in both would have its work started twice.
  assert.equal(new Set(jobs.map((j) => j.path)).size, jobs.length);
});

test("every job calls a route that exists, with a method it answers", async () => {
  for (const { name, path, requestMethod } of jobs) {
    const route = await routeOf(path);
    assert.equal(typeof route[requestMethod], "function", `${name}: ${requestMethod} ${path}`);
  }
});

test("a scheduled route has the time its work takes, within what the plan allows", async () => {
  for (const { name, path } of jobs) {
    const { maxDuration } = await routeOf(path);
    assert.ok(maxDuration && maxDuration <= PLAN_LIMIT, `${name}: ${maxDuration} seconds`);
  }
  // The route hands the tick what is left of its limit after a reserve for starting and for storing the outcome.
  const source = readFileSync("src/app/api/growth/tick/route.ts", "utf8");
  const reserve = Number(/RESERVE_SECONDS = (\d+)/.exec(source)?.[1]);
  assert.ok(reserve >= 30, "time to start, to mail the report and to store the outcome");
  assert.match(source, /budgetMs: \(maxDuration - RESERVE_SECONDS\) \* 1000/);
});

test("a secret that could be guessed opens nothing", async () => {
  const get = async (secret: string) => {
    process.env.CRON_SECRET = secret;
    const { GET } = await routeOf("/api/growth/tick");
    return (
      await GET(
        new Request("https://linwerk.example/api/growth/tick", {
          headers: { authorization: `Bearer ${secret}` },
        }),
      )
    ).status;
  };
  assert.equal(await get(""), 404);
  assert.equal(await get("fifteen-letters"), 404);
});

test("the route answers after the short work, and the agents' work follows within the same limit", async () => {
  const { ensureSchema } = await import("@/lib/server/growth/db");
  const { lastTick } = await import("@/lib/server/growth/orchestrator/tick");
  await ensureSchema();
  process.env.CRON_SECRET = "synthetic-cron-secret";
  const { GET } = await routeOf("/api/growth/tick");

  // Next keeps what after() is given in the store of the request, and runs it when the answer has been sent.
  const load = createRequire(import.meta.url);
  const internals = "next/dist/server/app-render";
  type Storage = { run<T>(store: unknown, fn: () => T): T };
  const { workAsyncStorage } = load(`${internals}/work-async-storage.external`) as {
    workAsyncStorage: Storage;
  };
  const { workUnitAsyncStorage } = load(`${internals}/work-unit-async-storage.external`) as {
    workUnitAsyncStorage: Storage;
  };
  const later: (() => Promise<unknown>)[] = [];
  const store = { afterContext: { after: (fn: () => Promise<unknown>) => later.push(fn) } };
  const request = new Request("https://linwerk.example/api/growth/tick", {
    headers: { authorization: "Bearer synthetic-cron-secret" },
  });
  const res = await workAsyncStorage.run(store, () =>
    workUnitAsyncStorage.run({ type: "request" }, () => GET(request)),
  );

  assert.equal(res.status, 200);
  const { steps } = await res.json();
  assert.ok(steps.publish && steps.retention, "what is due is done before the answer");
  assert.equal(steps.leftovers, undefined, "the rest is not waited for");
  assert.equal(await lastTick(), null);

  assert.equal(later.length, 1);
  await later[0]();
  const last = await lastTick();
  assert.ok(last?.steps.leftovers && last.finishedAt, "the whole turn is on record afterwards");
});

test("the checks run on every change, without a secret and without the hosting", () => {
  const files = readdirSync(".github/workflows");
  const text = files.map((f) => readFileSync(`.github/workflows/${f}`, "utf8")).join("\n");
  // The browser tests are "npm test"; the node tests of the growth system have a script of their own.
  for (const run of ["run types", "run lint", "run test:growth", "test --"]) {
    assert.match(text, new RegExp(`run: npm ${run}(?:\\s|$)`, "m"), run);
  }
  assert.match(text, /pull_request/);
  // The node tests empty their database, so theirs is not the one the browser tests use.
  const browsers = /POSTGRES_DB: (\w+)/.exec(text)?.[1];
  const nodes = /TEST_DATABASE_URL: \S+\/(\w+)$/m.exec(text)?.[1];
  assert.ok(nodes && isForTests(nodes) && nodes !== browsers, `${nodes} and ${browsers}`);
  assert.ok(text.includes(`create database ${nodes}'`), `nothing creates ${nodes}`);
  assert.doesNotMatch(text, /secrets\.|vercel deploy/i);
  // The tests need a database of their own, which a build on the hosting does not have.
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.doesNotMatch(`${scripts.build} ${scripts.prebuild ?? ""}`, /test/);
});
