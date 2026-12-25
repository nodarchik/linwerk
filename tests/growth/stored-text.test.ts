import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { clip, logFailure, redact, redactValue } from "@/lib/server/growth/redact";
import { resetDatabase } from "./helpers";

/** What goes through redact.ts before it is stored: errors, summaries, steps and events. */

const KEY = "synthetic-resend-value-1";
const MAILBOX_PASSWORD = "synthetic app password";
// An address that lets whoever holds it post to a chat: the whole of it is the credential.
const WEBHOOK = "https://chat.example/hooks/synthetic-hook-value";

before(async () => {
  await resetDatabase();
  process.env.RESEND_API_KEY = KEY;
  process.env.ALERT_WEBHOOK_URL = WEBHOOK;
  process.env.OUTREACH_MAILBOXES = JSON.stringify([
    {
      address: "team@outreach.example",
      pass: MAILBOX_PASSWORD,
      smtp: { host: "smtp.example", port: 465 },
    },
  ]);
});
after(async () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.ALERT_WEBHOOK_URL;
  delete process.env.OUTREACH_MAILBOXES;
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("credentials are taken out by value and by form, and ordinary text stays", () => {
  const cases: [string, string][] = [
    [`535 rejected ${MAILBOX_PASSWORD} for team`, "535 rejected [hidden] for team"],
    [`Resend answered 401 to ${KEY}`, "Resend answered 401 to [hidden]"],
    [`POST ${WEBHOOK} answered 404`, "POST [hidden] answered 404"],
    ["postgres://user:pa55word-x@db.example/x", "postgres://[hidden]@db.example/x"],
    [
      "GET https://api.example/v2?domain=a&api_key=abc123",
      "GET https://api.example/v2?domain=a&api_key=[hidden]",
    ],
    ["authorization: Bearer abcdef", "authorization: Bearer [hidden]"],
    ["sent Bearer AQX0123456789abcdef", "sent Bearer [hidden]"],
    ["key sk-ant-api03-0123456789abcdef", "key [hidden]"],
    ["key sk-0123456789abcdefghijABCDEFGHIJ", "key [hidden]"],
    ["re_AbCd1234_EfGh5678IjKl90, sk_live_0123456789abcdef", "[hidden], [hidden]"],
    ["ghp_0123456789abcdefghij and xoxb-123456789012-abcdef", "[hidden] and [hidden]"],
  ];
  for (const [text, wanted] of cases) assert.equal(redact(text), wanted);
  for (const text of [
    "The bearer responsibilities of the team lead",
    "The key point: they re-hire in spring, see https://a.example/jobs?page=2",
    // Addresses in which a part begins like a key.
    "/blog/what-you-re-paying-for-in-2026 and /blog/re-platforming-your-erp-in-2026",
    "https://a.example/sk-novinky-2026-prehlad",
  ])
    assert.equal(redact(text), text);
  assert.deepEqual(redactValue({ a: [KEY, 1, null], b: { c: `x ${KEY}` } }), {
    a: ["[hidden]", 1, null],
    b: { c: "x [hidden]" },
  });
});

test("the server log gets a failure in full, but without the credentials in it", (t) => {
  const lines: unknown[][] = [];
  t.mock.method(console, "error", (...said: unknown[]) => lines.push(said));
  const inner = new Error(`the key ${KEY} is not valid`);
  const err = Object.assign(new Error(`AUTH failed for ${MAILBOX_PASSWORD}`, { cause: inner }), {
    code: "EAUTH",
    responseText: `bad password: ${MAILBOX_PASSWORD}`,
  });
  logFailure("[growth] reading failed", err);
  logFailure("[growth] no error at all", { said: KEY });
  logFailure("[growth] every address", new AggregateError([inner]));
  const said = lines.flat().join("\n");
  assert.ok(!said.includes(KEY) && !said.includes(MAILBOX_PASSWORD), said);
  for (const part of [
    /AUTH failed for \[hidden\]\n\s+at .*stored-text/,
    /code: EAUTH/,
    /responseText: bad password: \[hidden\]/,
    /caused by Error: the key \[hidden\] is not valid/,
    /said: '\[hidden\]'/,
  ])
    assert.match(said, part);
  assert.equal(said.match(/the key \[hidden\] is not valid/g)?.length, 2);
});

test("a cut never leaves half a character, and what Postgres refuses is gone", () => {
  assert.equal(clip("ab\u{1F600}cd", 3), "ab");
  assert.equal(clip("ab\u{1F600}cd", 4), "ab\u{1F600}");
  assert.equal(clip("a\0b", 5), "ab");
  assert.equal(clip("a\uDE00b", 5), "a\uFFFDb");
});

test("no store writes a credential, and none fails over a broken character", async () => {
  const runs = await import("@/lib/server/growth/store/runs");
  const { q } = await import("@/lib/server/growth/db");
  const { addReport } = await import("@/lib/server/growth/store/reports");
  // The emoji straddles every limit in the stores that is an even number of units after the leading letter.
  const long = "x" + "\u{1F600}".repeat(20_000);
  const bad = `\0 failed with ${KEY} and ${MAILBOX_PASSWORD}`;
  const job = (await runs.enqueueJob({ agent: "scout", kind: "prospect" }))!;
  await runs.claimJob();
  const run = await runs.createRun({
    jobId: job.id,
    agent: "scout",
    kind: "prospect",
    trigger: "test",
    model: "m",
    title: `t ${bad}`,
  });
  await runs.addStep(run.id, 1, {
    type: "tool",
    name: "save_company",
    input: { note: `${bad}${long}` },
    output: { text: `${bad}\uD83D` },
    ok: false,
  });
  await runs.finishRun(run.id, {
    status: "error",
    summary: `${bad}${long}`,
    error: `${bad}${long}`,
  });
  await runs.logEvent("test", `${bad}${long}`, { data: { why: bad } });
  await runs.finishJob(job.id, "failed", `${bad}${long}`);
  await addReport({ kind: "ask", title: long, question: "q", body_md: "a\0b" });
  for (const table of ["jobs", "runs", "steps", "events", "reports"]) {
    const rows = JSON.stringify(await q(`select * from growth.${table}`));
    assert.ok(rows.length > 2, table);
    assert.ok(!rows.includes(KEY) && !rows.includes(MAILBOX_PASSWORD), table);
  }
});
