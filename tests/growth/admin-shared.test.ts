import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { linkTarget } from "@/lib/admin/link-target";
import { refusalWatch } from "@/lib/admin/refusal";
import { parseInline } from "@/lib/growth/markdown";
import { resetDatabase } from "./helpers";

// What the pages of the panel share, apart from what admin-foundation.test.ts covers.

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("a link in a model's text shows where it leads, and nothing else becomes one", () => {
  const target = (md: string) => {
    const [link] = parseInline(md);
    return link.t === "a" ? linkTarget(link.href, link.v) : null;
  };
  const web = (href: string, host: string) => ({ kind: "web", href, host });
  assert.deepEqual(
    target("[your bank](https://evil.example/login)"),
    web("https://evil.example/login", "evil.example"),
  );
  assert.deepEqual(
    target("[bank.example](https://evil.example)"),
    web("https://evil.example", "evil.example"),
  );
  assert.deepEqual(
    target("[**evil.example/a**](https://www.evil.example/a)"),
    web("https://www.evil.example/a", ""),
  );
  assert.deepEqual(target("[Run 12](/admin/runs/12#steps)"), {
    kind: "panel",
    href: "/admin/runs/12#steps",
  });
  assert.deepEqual(target("[Failed](/admin/outreach?view=failed)"), {
    kind: "panel",
    href: "/admin/outreach?view=failed",
  });
  for (const href of [
    "/admin/..//evil.example",
    "/admin/../unsubscribe",
    "/administrator",
    "/unsubscribe",
    "mailto:a@b.example",
    "//evil.example",
    "https://",
  ])
    assert.equal(target(`[here](${href})`), null, href);
});

test("a refusal is said apart from its form when the form leaves the page before it was read", async () => {
  const said: string[] = [];
  const watch = (ms = 1000) => refusalWatch((text) => said.push(text), ms);
  const take = () => said.splice(0);

  const settled = watch();
  settled.shown();
  settled.refused("It was approved already");
  settled.gone();
  assert.deepEqual(take(), ["It was approved already"], "the refreshed page has no such row");

  const early = watch();
  early.shown();
  early.gone();
  early.refused("It was rejected already");
  assert.deepEqual(take(), ["It was rejected already"], "the page was faster than the answer");

  const again = watch();
  again.refused("Try later");
  again.started();
  again.gone();
  assert.deepEqual(take(), [], "the second attempt went through");

  const field = watch();
  field.refused("Write a reason", true);
  field.gone();
  assert.deepEqual(take(), [], "it stood under its field");

  const read = watch(5);
  read.refused("Read in peace");
  await new Promise((r) => setTimeout(r, 30));
  read.gone();
  assert.deepEqual(take(), []);

  // React runs an effect twice in development: gone and back at once.
  const strict = watch();
  strict.shown();
  strict.gone();
  strict.shown();
  strict.refused("Shown in the form");
  assert.deepEqual(take(), []);
  strict.gone();
  assert.equal(take().length, 1);
});

test("a credential in an older record or in an error does not reach the page", async () => {
  process.env.TEST_VENDOR_PASS = "correct-horse-battery";
  try {
    const { logEvent } = await import("@/lib/server/growth/store/runs");
    const { q } = await import("@/lib/server/growth/db");
    await logEvent("note", "placeholder");
    // As an older version stored it.
    await q(`update growth.events set summary = 'refused correct-horse-battery'`);
    const { recentActivity } = await import("@/lib/server/growth/admin/activity");
    assert.deepEqual(
      (await recentActivity(5)).map((a) => a.summary),
      ["refused [hidden]"],
    );

    const { explain, Refusal } = await import("@/lib/server/growth/admin/perform");
    assert.equal(
      explain(new Refusal("Not accepted: correct-horse-battery, Bearer abc123def456ghi")),
      "Not accepted: [hidden], Bearer [hidden]",
    );
  } finally {
    delete process.env.TEST_VENDOR_PASS;
  }
});

test("an editor holds the version its text is based on until its own answer brings another", () => {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/growth/held-version-probe.ts"],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" }, timeout: 60_000 },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [
    "4",
    "4", // the page was read again; the text was not
    "5", // after the refusal, saving again replaces what is newer
    "6", // its own save
    "6", // refused for its words, which moves no version
    "6", // what a colleague activated meanwhile, read on coming back to the tab, is not this form's answer
  ]);
  for (const [file, field] of [
    ["learning/playbooks.tsx", 'name="base"'],
    ["content/editor.tsx", 'name="version"'],
  ]) {
    const source = readFileSync(`src/components/admin/${file}`, "utf8");
    assert.ok(source.includes(`<VersionField ${field}`), `${file} holds its version with its text`);
  }
});
