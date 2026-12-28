import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { parseView } from "@/lib/admin/view";
import { briefInput, call, page, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

// The way of a finding from the page to the owner: what the check stores is what the card shows.

process.env.GROWTH_SECRET = "a-test-secret-of-enough-length";
delete process.env.OUTREACH_MAILBOXES;

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("the card shows the whole sentence that the research stored with a finding", async () => {
  const { describeDrafts, EMAIL_FILTERS, findEmails } =
    await import("@/lib/server/growth/admin/emails");
  const { outreachRun } = await import("@/lib/server/growth/agents/outreach");
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { company } = await upsertCompany({
    name: "Sample Works",
    domain: "sampleworks.example",
    country: "GB",
    size: "51-200",
    legal_form: "Ltd",
    legal_form_source: "https://sampleworks.example/legal",
    summary: "Sells route planning software to hauliers.",
    segment: "scaleup-hiring",
    signals: [
      {
        type: "hiring",
        detail: "Four backend roles are open",
        url: "https://sampleworks.example/jobs",
        date: "2026-12-01",
      },
    ],
    fit_score: 80,
    fit_reason: "Hiring ahead of a platform move",
    qualify: true,
  });
  const { contact } = await upsertContact({
    company_id: company.id,
    email: "info@sampleworks.example",
    email_kind: "role",
    email_status: "valid",
  });
  const settings = await getSettings();
  const plan = await outreachRun({
    ...settings,
    sender: { ...settings.sender, name: "Test Sender", postalAddress: "1 Test Street, Testville" },
    outreach: { ...settings.outreach, llmReview: false },
  });
  assert.ok(plan && !("skip" in plan), "there is somebody to write to");

  // The quotation leaves out what matters. Only the whole sentence lets the owner see it.
  const url = "https://sampleworks.example/news";
  const quote = "open an office in Boston";
  const sentence =
    "After two failed attempts, Sample Works still hopes to open an office in Boston.";
  const { onDone, ...options } = plan;
  const model = scripted([
    reply([
      ...page(url, `Company news. ${sentence} Nobody else does.`),
      call(
        "save_brief",
        briefInput({
          contact_id: contact.id,
          findings: [{ fact: "Hopes to open an office in Boston", date: null, quote, url }],
        }),
      ),
    ]),
    reply([
      call("save_draft", {
        contact_id: contact.id,
        step: 0,
        subject: "The Boston office",
        body: `Hello,

You hope to open an office in Boston. I suppose that puts the planner and the everyday work on the same few people.

We place senior engineers in a client's team, under its own management. Each one starts with a trial period, and there is no recruitment fee.

Could you pass this to whoever leads engineering?`,
        variant: "Fact first",
        why: "A new office and one planner.",
      }),
    ]),
    reply("Done."),
  ]);
  const result = await runLoop({
    ...options,
    trigger: "test",
    deadline: Date.now() + 60_000,
    client: model.client,
  });
  assert.equal(result.status, "ok", result.error);
  await onDone?.(result);

  const view = parseView({}, { filters: EMAIL_FILTERS, perPage: 10 });
  const [draft] = await describeDrafts((await findEmails(view)).rows, await getSettings());
  assert.equal(draft.brief?.findings[0].sentence, sentence);
  const props = { beside: "message", brief: draft.brief };
  const drawn = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/growth/admin-texts-probe.ts", "Brief", JSON.stringify(props)],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" }, timeout: 60_000 },
  );
  assert.equal(drawn.status, 0, drawn.stderr);
  assert.ok(drawn.stdout.includes(`The page says: “<bdi>${sentence}</bdi>”`), drawn.stdout);
});
