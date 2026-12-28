import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Finding, GuardVerdict } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

// What the owner reads: the research on a card, and texts that must be true in every state.

process.env.GROWTH_SECRET = "a-test-secret-of-enough-length";
delete process.env.OUTREACH_MAILBOXES;

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

/** A part of the panel as the browser gets it. */
function drawn(part: "Brief" | "CountryRules" | "GuardNotes", props: object): string {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/growth/admin-texts-probe.ts", part, JSON.stringify(props)],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" }, timeout: 60_000 },
  );
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
}

const FOUND: Finding = {
  fact: "They opened an office in Boston.",
  date: "2026-11",
  quote: "open an office in Boston",
  url: "https://news.example/boston",
  checked: true,
};

/** The list of findings and the pages opened, drawn with these. */
const card = (findings: Partial<Finding>[], sources: { title: string; url: string }[] = []) =>
  drawn("Brief", {
    beside: "message",
    brief: {
      id: 1,
      company_id: 1,
      contact_id: null,
      run_id: null,
      what_they_do: "",
      findings: findings.map((f) => ({ ...FOUND, ...f })),
      person: null,
      why_fit: "",
      angle: "",
      not_found: [],
      sources,
      reason_to_write: null,
      reason_from: null,
      owner_note: null,
      created_at: new Date(),
    },
  });

test("a finding shows the sentence of the page, or the quote where no sentence is stored", () => {
  const sentence = "They failed to open an office in Boston.";
  const whole = card([{ sentence }]);
  assert.ok(whole.includes(`The page says: “<bdi>${sentence}</bdi>”`), whole);
  assert.ok(!whole.includes(`<bdi>${FOUND.quote}</bdi>`), "the cut is not shown beside the whole");
  for (const given of [{}, { sentence: " " }])
    assert.ok(card([given]).includes(`The page says: “<bdi>${FOUND.quote}</bdi>”`));
});

test("a quote that the check could not confirm is said to be the agent's, and an empty one is not shown", () => {
  const unread = card([{ checked: false }]);
  assert.ok(
    unread.includes(`Quote given by the agent, not checked: “<bdi>${FOUND.quote}</bdi>”`),
    unread,
  );
  assert.ok(!unread.includes("The page says"));
  for (const checked of [true, false])
    assert.doesNotMatch(card([{ quote: " ", checked }]), /The page says|Quote given|“/);
});

test("a finding without a date says so in place of the date", () => {
  assert.match(card([{ date: null }]), /No date confirmed · <a /);
  const dated = card([{}]);
  assert.match(dated, /Nov 2026 · <a /);
  assert.ok(!dated.includes("No date confirmed"));
});

test("every text from a page or from the agent in the two lists stands in an element of its own direction", () => {
  const turn = "\u202e";
  const html = card(
    [
      { fact: `Fact${turn}`, quote: `Quote${turn}`, date: `Date${turn}` },
      { fact: "Plain", quote: "", url: `javascript:${turn}` },
    ],
    [
      { title: `Title${turn}`, url: "https://evil.example/a" },
      { title: "", url: `ftp:${turn}` },
    ],
  );
  const inside = [...html.matchAll(/<bdi>([^<]*)<\/bdi>/g)].map((m) => m[1]);
  for (const text of [
    `Fact${turn}`,
    `Quote${turn}`,
    `Date${turn}`,
    `Title${turn}`,
    `javascript:${turn}`,
    `ftp:${turn}`,
    "news.example",
    "evil.example",
  ])
    assert.ok(inside.includes(text), text);
  assert.ok(!html.replace(/<bdi>[^<]*<\/bdi>/g, "").includes(turn), "none stands outside");
});

test("an answer with research of its own shows that, also when there is newer research on the company", async () => {
  const { describeDrafts, EMAIL_FILTERS, findEmails } =
    await import("@/lib/server/growth/admin/emails");
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const { company } = await upsertCompany({
    name: "Sample Harbour Maps",
    domain: "sample-harbour.example",
    country: "US",
  });
  const { contact } = await upsertContact({
    company_id: company.id,
    email: "info@sample-harbour.example",
    email_kind: "role",
    email_status: "valid",
  });
  const about = { company_id: company.id, contact_id: contact.id };
  const own = await briefFor(about, { why_fit: "The older research" });
  const newer = await briefFor(about, { why_fit: "The newer research" });
  const answer = (research_brief_id: number | null) =>
    storeEmail({
      ...about,
      kind: "reply",
      step: null,
      subject: "Re: Maps",
      body_text: "Thank you for your question.",
      to_addr: contact.email!,
      guard: { ok: true, blocks: [], warnings: [] },
      research_brief_id,
    });
  const [withOwn, without] = [await answer(own.id), await answer(null)];
  const view = parseView({}, { filters: EMAIL_FILTERS, perPage: 10 });
  const cards = await describeDrafts((await findEmails(view)).rows, DEFAULT_SETTINGS);
  const shown = (id: number) => cards.find((c) => c.email.id === id)!.brief!.id;
  assert.equal(shown(withOwn.id), own.id);
  assert.equal(shown(without.id), newer.id);
});

test("the country rules say once that a person approves every message, and not for some countries only", () => {
  const html = drawn("CountryRules", { namedContacts: true });
  assert.equal(html.split("A person approves every message in every country.").length, 2);
  assert.ok(!html.includes("· a person approves each email"));
});

test("the note about a country's rule has one title, whatever the country", () => {
  const guard: GuardVerdict = {
    ok: true,
    blocks: [],
    warnings: [],
    policy: "IE: allow (S.I. 336/2011)",
  };
  for (const needsReview of [true, false]) {
    const html = drawn("GuardNotes", { guard: { ...guard, needsReview } });
    assert.ok(html.includes("Recipient rule"), html);
    assert.ok(!html.includes("Always needs a person"));
  }
  // Without a country, as for an article that nobody could check, it is still the reason why a person decides.
  const article = drawn("GuardNotes", {
    guard: { ok: true, blocks: [], warnings: [], needsReview: true },
  });
  assert.ok(article.includes("Always needs a person"));
});

test("the Overview promises no research with the messages, because an answer may have none", async () => {
  const { needsFrom } = await import("@/lib/server/growth/admin/overview");
  const { pending } = await import("@/lib/server/growth/store/metrics");
  const needs = needsFrom({ ...(await pending()), emails: 1, failedRuns: 0, messages: 0 });
  assert.equal(needs.find((n) => n.key === "emails")!.hint, "Nothing goes out until you decide");
});

test("the entry about the limits names every number of the form", async () => {
  const { limits, versionOf } = await import("@/lib/server/growth/admin/settings");
  const { performAction } = await import("@/lib/server/growth/admin/perform");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { q } = await import("@/lib/server/growth/db");
  const save = async (over: Record<string, number>) => {
    const form = new FormData();
    const fields = {
      seen: versionOf("limits", await getSettings()),
      minFitScore: 71,
      maxContactsPerCompany: 2,
      preparedPerDay: 5,
      runsPerDay: 3,
      companiesPerRun: 9,
      gaps: "4, 8",
      ...over,
    };
    for (const [name, value] of Object.entries(fields)) form.append(name, String(value));
    assert.equal((await performAction(limits, form)).status, "ok");
    const [event] = await q<{ summary: string }>(
      "select summary from growth.events where summary like 'Limits:%' order by id desc limit 1",
    );
    return event.summary;
  };
  assert.equal(
    await save({}),
    "Limits: fit score 71, 2 people per company, 5 messages prepared a day, 3 scout runs a day, 9 companies per scout run, emails on days 0, 4, 12",
  );
  assert.match(
    await save({ preparedPerDay: 1, runsPerDay: 1, companiesPerRun: 1 }),
    /, 1 message prepared a day, 1 scout run a day, 1 company per scout run, /,
  );
});
