import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Email } from "@/lib/growth/types";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import type { SettingsPatch } from "@/lib/server/growth/store/settings";
import { briefInput } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

/*
 * What one part of the software stores or says and another part shows or repeats: the mark on a finding, the reasons
 * and warnings of the checks, and why something waits. Each test goes the whole way. No model is ever called.
 */

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/brief")),
  crm: await import("@/lib/server/growth/store/crm"),
  db: await import("@/lib/server/growth/db"),
  emails: await import("@/lib/server/growth/store/emails"),
  holds: await import("@/lib/server/growth/admin/holds"),
  panel: await import("@/lib/server/growth/admin/emails"),
  perform: await import("@/lib/server/growth/admin/perform"),
  prepare: await import("@/lib/server/growth/admin/prepare"),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
});
let m: Awaited<ReturnType<typeof load>>;
const key = process.env.ANTHROPIC_API_KEY;

before(async () => {
  await resetDatabase();
  // Without a key every request would be refused for that alone. Nothing here starts a run.
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.GROWTH_SECRET = "a-test-secret-of-enough-length";
  delete process.env.OUTREACH_MAILBOXES;
  m = await load();
});
beforeEach(() =>
  m.db
    .q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.events, growth.settings, growth.jobs, growth.runs, growth.kv restart identity cascade`),
);
after(async () => {
  if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = key;
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

/** The words of a card or a row as the browser gets it. */
function words(part: "DraftCard" | "EmailRow", props: object): string {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/growth/card-probe.tsx", part, JSON.stringify(props)],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" }, timeout: 60_000 },
  );
  assert.equal(run.status, 0, run.stderr);
  return run.stdout
    .replace(/<\/(?:p|li|h\d|button|summary|div)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}

let n = 0;
/** A made-up company with its general mailbox. */
async function target(summary?: string) {
  const domain = `together${++n}.example`;
  const { company } = await m.crm.upsertCompany({
    name: "Sample Works",
    domain,
    country: "US",
    summary,
    fit_score: 90,
    qualify: true,
  });
  const { contact } = await m.crm.upsertContact({
    company_id: company.id,
    email: `info@${domain}`,
    email_kind: "role",
    email_status: "valid",
  });
  return { company, contact, about: { company_id: company.id, contact_id: contact.id } };
}
type Target = Awaited<ReturnType<typeof target>>;

const LETTER = (sentence: string) =>
  `Hello,\n\nYour careers page lists open roles in the support team. ${sentence}\n\nCould you pass this to the person who looks after hiring? A short trial on last month's questions would show how many of them need nobody at all. Would a short call next week be useful?`;
const draft = (t: Target, sentence: string, over: Partial<Parameters<typeof storeEmail>[0]> = {}) =>
  storeEmail({
    ...t.about,
    step: 0,
    subject: "Open roles",
    body_text: LETTER(sentence),
    to_addr: t.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });
const research = (t: Target, ...quotes: string[]) =>
  briefFor(t.about, {
    findings: quotes.map((quote) => ({
      fact: quote,
      date: null,
      quote,
      url: "https://news.example/about",
      checked: true,
    })),
  });

const describe = async ({ id }: Email) => {
  const settings = await m.settings.getSettings();
  const item = await m.panel.mustBe(id, ["pending_approval", "blocked"]);
  const [described] = await m.panel.describeDrafts([item], settings);
  return { draft: described, text: words("DraftCard", { draft: described, settings }) };
};

test("the mark that research stores on a cut quote reaches the card", async () => {
  const GOES_ON = "The sentence goes on on the page. Read it there before you approve.";
  const url = "https://news.example/story";
  const quote = "opened an office in Leeds";
  for (const [page, marked] of [
    ["Under Jane Keller the firm opened an office in Leeds.", true],
    ["Sample Works opened an office in Leeds.", false],
  ] as const) {
    const t = await target();
    const settings = await m.settings.saveSettings({ outreach: { namedContacts: false } });
    const run = await m.runs.createRun({
      agent: "outreach",
      kind: "draft",
      trigger: "test",
      model: "test",
      title: "Test",
    });
    const web = { fetched: new Map([[url, page]]), found: new Set() };
    const tool = m.saveBrief(
      { ...t, step: 0, ownerNote: null, brief: null, closed: null },
      settings,
    );
    await tool.run(
      tool.input.parse(
        briefInput({
          contact_id: t.contact.id,
          findings: [{ fact: "They opened an office in Leeds", quote, date: null, url }],
        }),
      ),
      { runId: run.id, settings, bump: () => {}, web } as unknown as RunCtx,
    );
    const [stored] = await m.db.q<{ id: number }>(
      "select id from growth.research_briefs where company_id = $1",
      [t.company.id],
    );
    const { text } = await describe(
      await draft(t, "They are busy.", { research_brief_id: stored.id }),
    );
    assert.ok(text.includes(marked ? `“${quote}”` : `“${page}”`), text);
    assert.equal(text.includes(GOES_ON), marked, text);
    assert.ok(!text.includes("Keller"), text);
  }
});

test("while a stop holds a message, the remark under a cut quote does not speak of approving", async () => {
  const GOES_ON = "The sentence goes on on the page. Read it there before you";
  for (const stopped of [false, true]) {
    const t = await target();
    const { id } = await research(t, "opened an office in Leeds");
    await m.db.q(
      "update growth.research_briefs set findings = jsonb_set(findings, '{0,longer}', 'true') where id = $1",
      [id],
    );
    const email = await draft(t, "They are busy.", { research_brief_id: id });
    if (stopped)
      await m.db.q("update growth.contacts set status = 'unsubscribed' where id = $1", [
        t.contact.id,
      ]);
    const { draft: described, text } = await describe(email);
    assert.equal(described.stops.length > 0, stopped, described.stops.join());
    assert.equal(text.includes("This may not be sent"), stopped, text);
    assert.ok(text.includes(`${GOES_ON} ${stopped ? "rely on this" : "approve"}.`), text);
  }
});

test("the card of a blocked draft knows every way in which the checks refuse a figure", async () => {
  const ADVICE = "If this is true of Linwerk, approve it in Settings, under facts.";
  const states = [
    { sentence: "We have 150 engineers ready.", ends: /fact sheet$/, advised: true },
    // The page has it, but the sentence does not say it of them.
    {
      sentence: "We have 40 engineers.",
      ends: /; the research has it, so say what the page says/,
      advised: false,
    },
    // The sentence says it of them, and the next one takes it for us.
    {
      sentence: "You employ 40 engineers. So do we.",
      ends: /; the research has it, but the words behind it take the figure for us as well/,
      advised: false,
    },
    {
      sentence: "Our price is €20 million.",
      ends: /; it reads as our price because of the word "price"$/,
      advised: false,
    },
    {
      sentence: "Our engineers work for €20 million.",
      ends: /; it is on their record, but reads here as an amount of ours$/,
      advised: false,
    },
  ];
  for (const { sentence, ends, advised } of states) {
    const t = await target("Raised €20 million in 2025.");
    const brief = await research(t, "We employ 40 engineers");
    const waiting = await draft(t, sentence, { research_brief_id: brief.id });
    // The reasons as the checks give them now are the ones that an agent's draft is stored with.
    const { fixes } = (await describe(waiting)).draft;
    assert.equal(fixes.length, 1, `${sentence} ${fixes.join(" | ")}`);
    assert.match(fixes[0], ends);
    const guard = { ok: false, blocks: fixes, warnings: [] };
    await m.db.q("update growth.emails set status = 'blocked', guard = $2 where id = $1", [
      waiting.id,
      JSON.stringify(guard),
    ]);
    const { text } = await describe(waiting);
    assert.ok(text.includes("Stopped by a rule"), text);
    assert.equal(text.split(fixes[0]).length, 2, `the reason stands there once: ${text}`);
    assert.ok(!text.includes("What stopped it before"), text);
    assert.equal(text.includes(ADVICE), advised, text);
  }
});

test("a warning that names two figures is in the message after an approval and under Scheduled", async () => {
  const t = await target();
  const brief = await research(t, "We serve 120 customers in 12 countries");
  const waiting = await draft(t, "They are busy.", { research_brief_id: brief.id });
  const said = await m.panel.approveEdited(waiting.id, m.panel.textKey(waiting), {
    subject: waiting.subject!,
    body: LETTER("I read that you serve 120 customers in 12 countries."),
  });
  const email = (await m.emails.getEmail(waiting.id))!;
  assert.equal(email.status, "approved");
  const [warning, ...more] = email.guard!.warnings;
  assert.deepEqual(more, []);
  assert.match(warning, /only the research has "120 customers" and "12 countries"/);
  assert.ok(said.includes(` Check this: ${warning}. Until it is sent`), said);
  const settings = await m.settings.getSettings();
  const row = words("EmailRow", { item: { ...t, email }, settings, held: null });
  assert.ok(row.slice(row.indexOf("Check this")).includes(warning), row);
});

test("They are back, a request and an approval give one reason for the same state", async () => {
  const { holds, prepare, panel } = m;
  const start = await m.settings.saveSettings({ sending: { mode: "live" } });
  /** Somebody who had the first email and is away, so that the next one is held back. */
  const away = async (followUp: boolean) => {
    const t = await target();
    await draft(t, "They are busy.", { status: "sent" });
    await m.db.q(
      "update growth.emails set sent_at = now() - interval '10 days' where contact_id = $1",
      [t.contact.id],
    );
    await m.db.q(
      `update growth.contacts set status = 'in_sequence', sequence_step = 1,
         next_step_at = now() + interval '1 day' where id = $1`,
      [t.contact.id],
    );
    if (followUp)
      await draft(t, "They are still busy.", {
        step: 1,
        subject: "Re: Open roles",
        status: "approved",
      });
    await m.db.q(
      "update growth.contacts set hold_until = now() + interval '20 days' where id = $1",
      [t.contact.id],
    );
    return t;
  };
  const back = async ({ contact }: Target) => {
    const [now] = await m.db.q<typeof contact>("select * from growth.contacts where id = $1", [
      contact.id,
    ]);
    return holds.endHold(contact.id, holds.holdKey(now));
  };
  const refused = async (work: Promise<unknown>) => {
    const err = await work.then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof m.perform.Refusal, String(err));
    return err.message;
  };

  const { outreach } = DEFAULT_SETTINGS.agents;
  const nothingWritten: SettingsPatch[] = [
    { killSwitch: true },
    { agents: { outreach: { ...outreach, enabled: false } } },
  ];
  for (const set of nothingWritten) {
    await m.settings.saveSettings(() => start);
    const t = await away(false);
    await m.settings.saveSettings(set);
    const why = await refused(prepare.prepareMessage(t.company.id, t.contact.id, ""));
    const said = await back(t);
    assert.ok(said.endsWith(`, but nothing is written now: ${why}`), `${why} | ${said}`);
  }

  const nothingLeaves: SettingsPatch[] = [
    { killSwitch: true },
    { sending: { mode: "off" } },
    { sending: { mode: "dry_run" } },
  ];
  for (const set of nothingLeaves) {
    await m.settings.saveSettings(() => start);
    const t = await away(true);
    const other = await draft(await target(), "They are busy.");
    await m.settings.saveSettings(set);
    const approved = await panel.approveDraft(other.id, panel.textKey(other));
    const why = approved.replace(/^Approved\. /, "");
    const said = await back(t);
    assert.ok(said.endsWith(`is no longer held back for them. ${why}`), `${why} | ${said}`);
  }
});
