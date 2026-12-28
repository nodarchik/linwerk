import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { linkTarget } from "@/lib/admin/link-target";
import { links } from "@/lib/admin/links";
import { refusalWatch } from "@/lib/admin/refusal";
import { STATUSES, statusOf, statusOptions, type StatusKind } from "@/lib/admin/status";
import { headings, parseInline } from "@/lib/growth/markdown";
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
  // Shown as a link, these would be prefetched, and the log would say that somebody downloaded a file.
  for (const href of [
    links.export,
    links.cv(5),
    "/admin/export?x=1",
    "/admin/cv/5#top",
    "/admin/x/../cv/5",
    "/admin/c%76/5",
    "/admin/export.rsc",
    "/admin/cv/5.rsc",
    "/admin/export;a",
    "/admin/export%3Ba",
    "/admin/%2Fexport",
    "/admin/%2565xport",
    "/admin/inbox;a",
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

test("the guide in the panel is the document itself, and every link in it leads to a heading", async () => {
  const { readGuide } = await import("@/lib/server/growth/admin/guide");
  const guide = await readGuide();
  assert.ok(guide);
  assert.doesNotMatch(guide, /^# /, "the page has its own title");
  assert.ok(guide.includes("## 2. The first morning"));

  const ids = headings(guide).map((h) => h.id);
  assert.equal(
    new Set(ids).size,
    ids.length,
    "two headings of one name could not both be linked to",
  );
  const inGuide = [...guide.matchAll(/\]\(([^)]*#[^)]*)\)/g)]
    .map((m) => m[1])
    .filter((href) => href.startsWith("/admin/guide#"));
  assert.ok(inGuide.length > 10);
  for (const href of inGuide) assert.ok(ids.includes(href.split("#")[1]), href);

  assert.equal(await readGuide(() => readFile("docs/growth/no-such-guide.md", "utf8")), null);
  // The build puts a file that is read into the deployment only when its path is written out where it is read.
  assert.match(
    readFileSync("src/lib/server/growth/admin/guide.ts", "utf8"),
    /readFile\(path\.join\(process\.cwd\(\), "docs\/growth\/admin-guide\.md"\)/,
  );
});

test("the guide speaks of no cold email, campaign or sequence", async () => {
  const { readGuide } = await import("@/lib/server/growth/admin/guide");
  const guide = (await readGuide())!;
  // A word may stand at the end of one line and the next at the start of another.
  for (const word of [/cold\s+e-?mail/i, /campaign/i, /sequence/i])
    assert.doesNotMatch(guide, word);
});

test("no heading of the guide shares its name with a part of the frame around it", async () => {
  const { readGuide } = await import("@/lib/server/growth/admin/guide");
  const ids = headings((await readGuide())!).map((h) => h.id);
  const frame = readFileSync("src/app/(admin)/admin/(panel)/layout.tsx", "utf8");
  const [, main] = /<main\s+id="([^"]+)"/.exec(frame)!;
  assert.ok(!ids.includes(main), main);
  assert.ok(frame.includes(`href="#${main}"`), "the link that skips the menu leads there");
});

test("each table in a text is announced by its columns", () => {
  const source = readFileSync("src/components/admin/markdown.tsx", "utf8");
  assert.match(source, /aria-label=\{`Table: \$\{b\.head\.map\(plainText\)\.join\(", "\)\}`\}/);
});

test("the breadcrumb of a page that does not exist says so", () => {
  const source = readFileSync("src/app/(admin)/admin/(panel)/not-found.tsx", "utf8");
  assert.match(source, /<CrumbLabel>Not found<\/CrumbLabel>/);
});

test("a heading is named as GitHub names it", () => {
  assert.deepEqual(headings("# A `CRON_SECRET`: what now?\n\nText\n\n### 5. Über *uns* - (all)"), [
    { level: 1, id: "a-cron_secret-what-now", text: "A CRON_SECRET: what now?" },
    { level: 3, id: "5-über-uns---all", text: "5. Über uns - (all)" },
  ]);
});

test("the last question before going live says that nobody has checked the law", () => {
  const source = readFileSync("src/components/admin/settings/operations.tsx", "utf8");
  const dialog = source.split("function WhatStarts")[1].split("\nfunction ")[0];
  assert.match(dialog.replace(/\s+/g, " "), /only if a lawyer has answered in writing/);
});

test("the last question before going live says that every email waits for a person, whatever is on auto", () => {
  const source = readFileSync("src/components/admin/settings/operations.tsx", "utf8");
  const dialog = source.split("function WhatStarts")[1].split("\nfunction ")[0];
  const always = dialog.split("{auto.length")[0].replace(/\s+/g, " ");
  assert.match(
    always,
    /<li> Every email to a potential client waits until a person has read and approved it\./,
  );
});

test("the statuses say follow-ups, and none speaks of a sequence, a campaign or cold email", () => {
  assert.deepEqual(statusOf("contact", "in_sequence"), {
    label: "Follow-ups running",
    tone: "info",
  });
  assert.deepEqual(statusOf("contact", "finished"), { label: "Follow-ups over", tone: "neutral" });
  for (const kind of Object.keys(STATUSES) as StatusKind[])
    for (const { label } of statusOptions(kind))
      assert.doesNotMatch(label, /sequence|campaign|cold/i, `${kind}: ${label}`);
});

test("the booking link's note says who is offered the link", () => {
  const source = readFileSync("src/components/admin/settings/facts.tsx", "utf8");
  assert.match(source, /answer someone who showed interest, not in a first email or a follow-up\./);
});

test("the suggested question about a country names one that is emailed", () => {
  const source = readFileSync("src/components/admin/reports/ask-box.tsx", "utf8");
  assert.match(source, /"How did our emails to the United States do this month\?"/);
});
