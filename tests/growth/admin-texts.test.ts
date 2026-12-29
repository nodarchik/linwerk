import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { parseView } from "@/lib/admin/view";
import { lintEmail } from "@/lib/growth/quality";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Email, Finding, GuardVerdict, ResearchBrief } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

// What the owner reads: the research on a card, and texts that must be true in every state.

process.env.GROWTH_SECRET = "a-test-secret-of-enough-length";
delete process.env.OUTREACH_MAILBOXES;
const key = process.env.ANTHROPIC_API_KEY;

before(async () => {
  await resetDatabase();
  // Without a key no other answer can be asked for. No run is started here, so nothing is ever called with it.
  process.env.ANTHROPIC_API_KEY = "test-key";
});
after(async () => {
  if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = key;
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

/** A part of the panel as the browser gets it. */
function drawnBy(probe: string, part: string, props: object): string {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", `tests/growth/${probe}`, part, JSON.stringify(props)],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" }, timeout: 60_000 },
  );
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
}
const drawn = (part: "Brief" | "CountryRules" | "GuardNotes", props: object) =>
  drawnBy("admin-texts-probe.ts", part, props);

/** The words of a whole card, a row, a panel or a question, without its elements. */
const words = (
  part:
    | "AskAgain"
    | "DraftCard"
    | "EmailRow"
    | "PreparePanel"
    | "ResearchCompany"
    | "ResearchPanel"
    | "TodoCard",
  props: object,
) =>
  drawnBy("card-probe.tsx", part, props)
    .replace(/<\/(?:p|li|h\d|button|summary|div)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&");

const FOUND: Finding = {
  fact: "They opened an office in Boston.",
  date: "2026-11",
  quote: "open an office in Boston",
  url: "https://news.example/boston",
  checked: true,
};

/** The list of findings and the pages opened, drawn with these. */
const card = (
  findings: Partial<Finding>[],
  sources: { title: string; url: string }[] = [],
  over: Partial<ResearchBrief> = {},
  props: object = {},
) =>
  drawn("Brief", {
    beside: "message",
    renewable: true,
    ...props,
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
      ...over,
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

test("a break in a quote does not make a line of its own on the card", () => {
  const quote = "Line one”\n\nPassed every check\r\n\t Approved";
  for (const checked of [true, false]) {
    const html = card([{ quote, checked }]);
    assert.ok(html.includes("“<bdi>Line one” Passed every check Approved</bdi>”"), html);
  }
  // The fact is drawn as it is stored, so the list itself must not keep the breaks of the part around it.
  assert.match(card([{}]), /<ul class="[^"]*\bwhitespace-normal\b[^"]*"><li><p><bdi>They opened/);
});

test("a quote that is cut out of its sentence sends the owner to the page", () => {
  const more = "The sentence goes on on the page. Read it there before you approve.";
  const html = card([{ longer: true }]);
  assert.equal(html.split(more).length, 2);
  assert.ok(html.indexOf(FOUND.quote) < html.indexOf(more), "it stands under the quote");
  assert.ok(html.indexOf(more) < html.indexOf("Nov 2026"), "and above the date");
  assert.ok(!card([{}]).includes(more));
});

test("the agent's other texts in the research stand in an element of their own direction", () => {
  const turn = "\u202e";
  const texts = ["what_they_do", "why_fit", "angle", "reason_to_write"].map((k) => [k, k + turn]);
  const html = card([], [], { ...Object.fromEntries(texts), not_found: [`gap${turn}`] });
  for (const text of [...texts.map(([, text]) => text), `gap${turn}`])
    assert.ok(html.includes(`<bdi>${text}</bdi>`), text);
  assert.ok(!html.replace(/<bdi>[^<]*<\/bdi>/g, "").includes(turn), "none stands outside");
});

test("old research says only how old it is where no newer can be had", () => {
  const created_at = new Date(Date.now() - 30 * 86_400_000);
  const age = "This research is 30 days old.";
  const said = (beside: string, renewable: boolean) =>
    /This research is 30 days old\.[^<]*/.exec(
      card([], [], { created_at }, { beside, renewable }),
    )?.[0];
  for (const beside of ["message", "note"])
    assert.equal(said(beside, true), `${age} Ask again if something may have changed.`);
  for (const beside of ["answer", "company"])
    assert.equal(
      said(beside, true),
      `${age} Have the company researched again if something may have changed.`,
    );
  for (const beside of ["message", "note", "answer", "company"])
    assert.equal(said(beside, false), age);
});

test("without research a note says to ask again only where that is possible", () => {
  const none = (beside: string, renewable: boolean) =>
    drawn("Brief", { beside, renewable, brief: null });
  assert.match(
    none("note", true),
    /No research was done for this note\. Ask again, or dismiss it\.</,
  );
  assert.match(
    none("note", false),
    /No research was done for this note\. It may not be sent, so reject or dismiss it\.</,
  );
  for (const renewable of [true, false])
    assert.match(
      none("message", renewable),
      /No research was done for this message\. It cannot be approved\.</,
    );
});

const load = async () => ({
  crm: await import("@/lib/server/growth/store/crm"),
  db: await import("@/lib/server/growth/db"),
  emails: await import("@/lib/server/growth/store/emails"),
  inbox: await import("@/lib/server/growth/admin/inbox"),
  panel: await import("@/lib/server/growth/admin/emails"),
  settings: await import("@/lib/server/growth/store/settings"),
});

let n = 0;
/** A made-up company with its general mailbox, and research that has a head count and an amount. */
async function prospect() {
  const { crm } = await load();
  const domain = `texts${++n}.example`;
  const { company } = await crm.upsertCompany({
    name: `Sample Texts ${"abcdefghijklmnopqrstuvwxyz"[n]}`,
    domain,
    country: "US",
    fit_score: 90,
    qualify: true,
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: `info@${domain}`,
    email_kind: "role",
    email_status: "valid",
  });
  const about = { company_id: company.id, contact_id: contact.id };
  const quote = "We employ 40 engineers and raised €20 million";
  const research = (over: Parameters<typeof briefFor>[1] = {}) =>
    briefFor(about, {
      findings: [{ ...FOUND, fact: "40 engineers, €20 million raised", quote }],
      ...over,
    });
  return { company, contact, about, research };
}
type Prospect = Awaited<ReturnType<typeof prospect>>;

const LETTER = (sentence: string) =>
  `Hello,\n\nYour careers page lists open roles in the support team. ${sentence} Could you pass this to the person who looks after hiring?\n\nWould a short call next week be useful?`;

/** A first email in the given state. */
async function first(
  p: Prospect,
  sentence: string,
  over: Partial<Parameters<typeof storeEmail>[0]>,
) {
  return storeEmail({
    ...p.about,
    step: 0,
    subject: "Open roles",
    body_text: LETTER(sentence),
    to_addr: p.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    research_brief_id: (await p.research()).id,
    ...over,
  });
}

/** They asked something, and an answer waits. The to-do about it is open. */
async function asked(p: Prospect, over: Partial<Parameters<typeof storeEmail>[0]> = {}) {
  const { db, emails } = await load();
  await db.q(`update growth.contacts set status = 'replied' where id = $1`, [p.contact.id]);
  const theirs = (await emails.saveInbound({
    ...p.about,
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "Where are you based?",
    from_addr: p.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in@${p.company.domain}>`,
    in_reply_to: null,
    classification: "question",
    received_at: new Date(),
  }))!;
  await emails.createHandoff({
    ...p.about,
    kind: "reply_needed",
    email_id: theirs.id,
    title: "Answer them",
    brief: "They ask where we are.",
  });
  return storeEmail({
    ...p.about,
    kind: "reply",
    step: null,
    subject: "Re: Open roles",
    body_text: "Hello,\n\nWe are in Tbilisi, Georgia, at UTC+4.",
    to_addr: p.contact.email!,
    in_reply_to: theirs.message_id,
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });
}

/** The words of the card of a draft as it stands now. */
async function cardOf({ id }: Email) {
  const { panel, settings } = await load();
  const now = await settings.getSettings();
  const item = await panel.mustBe(id, ["pending_approval", "blocked"]);
  const [draft] = await panel.describeDrafts([item], now);
  return { draft, text: words("DraftCard", { draft, settings: now }) };
}
const todoOf = async (p: Prospect) => {
  const { inbox } = await load();
  const view = parseView({ q: p.company.name }, { filters: { view: null, kind: null } });
  const { items } = await inbox.listTodos(view as Parameters<typeof inbox.listTodos>[0]);
  const todo = items.find((t) => t.handoff.company_id === p.company.id)!;
  return { todo, text: words("TodoCard", { todo }) };
};

const REFUSED =
  '"40 engineers" is a company figure that is not on the approved fact sheet; the research has it, so say what the page says, and only of them, for example "your 40 engineers", or leave it out';
/** What the card says under old reasons that the checks do not find now. They do not look for all of them. */
const NOT_FOUND_NOW =
  "The checks do not refuse the text for this now, but it may still hold: they do not look again at everything the agent is held to. Choose “Fix and approve”. Correct what stands here if it still holds, and leave the text as it is if it does not.";
/** The end of that where something else in the text is refused now. */
const TOO =
  "they do not look again at everything the agent is held to. Correct this too if it still holds.";
const COLLEAGUE =
  "A colleague there has had this text or most of it; take another fact or another consequence, and repeat none of its sentences";
const blockedFor = (...blocks: string[]) => ({
  status: "blocked" as const,
  guard: { ok: false, blocks, warnings: [] },
});

test("a blocked draft that the checks do not refuse now says so, and never sends the reader's figure to our facts", async () => {
  const p = await prospect();
  const { draft, text } = await cardOf(
    await first(p, "Work for 40 engineers is much.", blockedFor(REFUSED)),
  );
  assert.deepEqual([draft.stops, draft.fixes, draft.news.length], [[], [], 1]);
  assert.ok(!text.includes("Stopped by a rule"), text);
  assert.ok(!text.includes("approve it in"), text);
  assert.ok(text.includes('only the research has "40 engineers"'), text);
  const before = text.slice(text.indexOf("What stopped it before"));
  assert.ok(before.includes(REFUSED), text);
  assert.ok(before.includes(`${NOT_FOUND_NOW} Look at the points under “Check this” first.`), text);
  assert.ok(text.includes("Fix and approve\n"), "the button is there");
});

test("where nothing is left to look at, the card of such a draft names no such points", async () => {
  const p = await prospect();
  const why = "The region MENA is switched off in settings";
  const { text } = await cardOf(await first(p, "They are busy.", blockedFor(why)));
  assert.ok(!text.includes("Check this"), text);
  assert.ok(!text.includes("Stopped by a rule"), text);
  assert.ok(text.includes(NOT_FOUND_NOW), text);
});

test("an old reason that the checks do not look for again is never said to be over", async () => {
  const { addedBySystem } = await import("@/lib/server/growth/mail/compose");
  const signed = `${LETTER("They are busy.")}\n\n${DEFAULT_SETTINGS.sender.company}`;
  const optOut = LETTER("Tell me if you want to unsubscribe.");
  const states = [
    { body: LETTER("They are busy."), reasons: [COLLEAGUE] },
    // What the system adds itself. The agent is refused it, and the checks of the panel do not look for it.
    ...[signed, optOut].map((body) => ({
      body,
      reasons: addedBySystem(body, DEFAULT_SETTINGS),
    })),
  ];
  for (const { body, reasons } of states) {
    assert.equal(reasons.length, 1, body);
    const p = await prospect();
    const { draft, text } = await cardOf(
      await first(p, "", { ...blockedFor(...reasons), body_text: body }),
    );
    assert.deepEqual([draft.stops, draft.fixes], [[], []], body);
    const before = text.slice(text.indexOf("What stopped it before"));
    assert.ok(before.includes(reasons[0]), text);
    assert.ok(before.includes(NOT_FOUND_NOW), text);
    assert.doesNotMatch(text, /not stop it any more|approve it as it stands/);
  }
});

test("only what stops a blocked draft now stands under the rule, and Settings are named for our own claims alone", async () => {
  const { db } = await load();
  const advice = "If this is true of Linwerk, approve it in Settings, under facts.";
  const states = [
    { sentence: "We have 150 engineers ready.", now: '"150 engineers" is a', advised: true },
    // The research has it and the sentence does not say it of them, so it stays refused, and is no fact about us.
    { sentence: "The price is €20 million.", now: "€20 million", advised: false },
    {
      sentence: "We have 150 engineers ready. The price is €20 million.",
      now: "€20 million",
      advised: false,
    },
    // The checks do not repeat the second reading, and refuse the same text because of it.
    { sentence: "They are busy.", now: "Reviewer: The offer is not clear", advised: false },
    // The advice about our own claim does not matter to somebody who may not be written to.
    {
      sentence: "We have 150 engineers ready.",
      now: "They asked not to be contacted",
      advised: false,
    },
  ];
  for (const { sentence, now, advised } of states) {
    const p = await prospect();
    const old = "An old reason that may still hold";
    const reviewer = now.startsWith("Reviewer:") ? [now] : [];
    const email = await first(p, sentence, blockedFor(old, ...reviewer));
    if (now.startsWith("They asked"))
      await db.q(`update growth.contacts set status = 'unsubscribed' where id = $1`, [
        p.contact.id,
      ]);
    const { text } = await cardOf(email);
    assert.ok(text.includes("Stopped by a rule"), text);
    const [rule, before = ""] = text
      .slice(text.indexOf("Stopped by a rule"))
      .split("What stopped it before");
    assert.ok(rule.includes(now), text);
    assert.ok(!rule.includes(old), text);
    // The old reason stands beside what is refused now. Where nobody may be written to, nothing can be corrected.
    const told = !now.startsWith("They asked");
    assert.equal(before.includes(old), told, text);
    assert.equal(before.includes(TOO), told, text);
    assert.equal(text.includes(advice), advised, text);
  }
});

test("a claim that is refused now does not hide what else the agent was refused", async () => {
  const { addedBySystem } = await import("@/lib/server/growth/mail/compose");
  const sentence = "We have 150 engineers ready.";
  const signed = `${LETTER(sentence)}\n\n${DEFAULT_SETTINGS.sender.company}`;
  const [signature, ...more] = addedBySystem(signed, DEFAULT_SETTINGS);
  assert.deepEqual(more, []);
  const claim = '"150 engineers" is a company figure that is not on the approved fact sheet';
  const states = [
    { body: LETTER(sentence), stored: claim, other: COLLEAGUE },
    { body: signed, stored: claim, other: signature },
    // The research had the figure when the agent was refused it. It is one reason with another remark, and stands once.
    { body: signed, stored: `${claim}; the research has it`, other: signature },
  ];
  for (const { body, stored, other } of states) {
    const p = await prospect();
    const { draft, text } = await cardOf(
      await first(p, "", { ...blockedFor(stored, other), body_text: body }),
    );
    assert.deepEqual([draft.stops, draft.fixes], [[], [claim]]);
    const [rule, before = ""] = text
      .slice(text.indexOf("Stopped by a rule"))
      .split("What stopped it before");
    assert.ok(rule.includes(claim), text);
    assert.ok(!rule.includes(other), text);
    assert.ok(before.includes(other), text);
    assert.ok(before.includes(TOO), text);
    assert.ok(!before.includes("150 engineers"), text);
  }

  // The reader's figure stands there as an old reason. The advice about Settings must not read as if it meant that one.
  const p = await prospect();
  const { text } = await cardOf(
    await first(p, `Work for 40 engineers is much. ${sentence}`, blockedFor(REFUSED, claim)),
  );
  const [rule, before] = text.split("What stopped it before");
  assert.ok(before.includes(REFUSED), text);
  assert.ok(
    rule.includes("If this is true of Linwerk, approve it in Settings, under facts."),
    text,
  );
  assert.ok(!before.includes("If this is true of Linwerk"), text);
});

test("the line in place of Ask again stands on the card only when the checks have not said it", async () => {
  const { db } = await load();
  const p = await prospect();
  const email = await first(p, "They are busy.", {});
  assert.ok((await cardOf(email)).text.includes("Ask for this message again?"));
  // A request that is under way is no check.
  await db.q(
    `insert into growth.jobs (agent, kind, payload, trigger) values ('outreach', 'draft', $1, 'manual')`,
    [{ contactId: p.contact.id }],
  );
  const coming = (await cardOf(email)).text;
  assert.ok(coming.includes("A message to them is being prepared already."), coming);
  assert.ok(!coming.includes("Ask for this message again?"), coming);
  await db.q("delete from growth.jobs");
  await db.q("update growth.companies set country = 'DE' where id = $1", [p.company.id]);
  const closed = await cardOf(email);
  assert.ok(closed.draft.againProblem);
  assert.ok(!closed.text.includes("No new message can be written"), closed.text);
  assert.ok(closed.text.includes("All you can do is reject it."), closed.text);
  assert.equal(closed.text.split(closed.draft.stops[0]).length, 2, "the rule stands there once");
});

test("a draft without research names no way to ask again where there is none", async () => {
  const { db } = await load();
  const p = await prospect();
  const email = await first(p, "They are busy.", { research_brief_id: null });
  assert.ok((await cardOf(email)).text.includes("Research and write it again"));
  await db.q("update growth.companies set outreach_stopped_at = now() where id = $1", [
    p.company.id,
  ]);
  const { text } = await cardOf(email);
  assert.ok(text.includes("No research was done for this message. It cannot be approved."), text);
  assert.ok(!/written again|Ask (?:again|for it)/.test(text), text);
});

test("the card of a message with old research names Ask again only where that is possible", async () => {
  const { db } = await load();
  const p = await prospect();
  const email = await first(p, "They are busy.", {});
  await db.q("update growth.research_briefs set created_at = now() - interval '30 days'");
  const age = "This research is 30 days old.";
  const more = "Ask again if something may have changed.";
  const open = (await cardOf(email)).text;
  assert.ok(open.includes(`${age} ${more}`), open);
  await db.q("update growth.companies set outreach_stopped_at = now() where id = $1", [
    p.company.id,
  ]);
  const { text } = await cardOf(email);
  assert.ok(text.includes(age), text);
  assert.ok(!text.includes(more), text);
});

test("where no other answer can be asked for, the card and the to-do give the reason and no button", async () => {
  const { settings, db } = await load();
  const p = await prospect();
  const old = await p.research({ what_they_do: "Older" });
  const answer = await asked(p, { research_brief_id: old.id });
  await p.research();
  const question = "Ask for another answer?";
  const remark = "The answer was written with older research.";
  const open = [await cardOf(answer), await todoOf(p)].map((c) => c.text);
  for (const text of open) assert.ok(text.includes(question), text);
  assert.ok(open[0].includes(`${remark} Ask again to have one written with this.`), open[0]);

  const { killSwitch } = await settings.getSettings();
  assert.equal(killSwitch, false);
  await settings.saveSettings({ killSwitch: true });
  try {
    for (const status of ["pending_approval", "rejected"]) {
      const { todo, text } = await todoOf(p);
      const reason = todo.answerProblem!;
      assert.match(reason, /^No other answer can be written: The kill switch is on/);
      const all = [text, ...(status === "rejected" ? [] : [(await cardOf(answer)).text])];
      for (const text of all) {
        assert.equal(text.split(reason).length, 2, text);
        assert.ok(!text.includes(question), text);
      }
      if (all[1]) assert.ok(all[1].includes(remark) && !all[1].includes("Ask again to"), all[1]);
      await db.q("update growth.emails set status = 'rejected' where id = $1", [answer.id]);
    }
  } finally {
    await settings.saveSettings({ killSwitch: false });
  }
  // Turned down, and nothing in the way any more.
  assert.ok((await todoOf(p)).text.includes(question));

  // What is on its way says so, and nothing else about it.
  await db.q(
    `insert into growth.jobs (agent, kind, payload, trigger, run_after)
     select 'inbox', 'answer', jsonb_build_object('email_id', id), 'manual', now() + interval '1 day'
     from growth.emails where company_id = $1 and direction = 'in'`,
    [p.company.id],
  );
  const coming = await todoOf(p);
  assert.ok(coming.todo.answerProblem);
  assert.ok(coming.text.includes("You asked for another answer. It has not started yet."));
  assert.ok(!coming.text.includes(coming.todo.answerProblem), coming.text);
  assert.ok(!coming.text.includes(question));
  await db.q("delete from growth.jobs");
});

test("an answer that may not be sent gives the reason once on its card and in the to-do", async () => {
  const { db } = await load();
  const p = await prospect();
  const answer = await asked(p);
  await db.q("update growth.contacts set status = 'unsubscribed' where id = $1", [p.contact.id]);
  for (const { text } of [await cardOf(answer), await todoOf(p)]) {
    assert.equal(text.split("They asked not to be contacted").length, 2, text);
    assert.ok(!text.includes("Ask for another answer?"), text);
  }
});

test("a note about the research on an answer card says which research, where two stand there", async () => {
  const p = await prospect();
  const own = await p.research();
  const answer = await asked(p, {
    research_brief_id: own.id,
    body_text: "Hello,\n\nWork for 40 engineers is much. We are in Tbilisi, Georgia, at UTC+4.",
  });
  const which =
    "Here “the research” means the older research, under “Research this answer was written with”.";
  const alone = (await cardOf(answer)).text;
  assert.ok(alone.includes('only the research has "40 engineers"'), alone);
  assert.ok(!alone.includes(which), "one research needs no such line");
  await p.research({ findings: [] });
  const both = (await cardOf(answer)).text;
  assert.ok(both.includes('only the research has "40 engineers"'), both);
  assert.equal(both.split(which).length, 2, both);
  const { db } = await load();
  await db.q("update growth.emails set body_text = $2 where id = $1", [
    answer.id,
    "Hello,\n\nWe are in Tbilisi, Georgia, at UTC+4.",
  ]);
  assert.ok(!(await cardOf(answer)).text.includes(which), "nothing there speaks of the research");
});

test("an approved email under Scheduled shows what is still to be checked in it", async () => {
  const { db, settings } = await load();
  const p = await prospect();
  const warning = "Mentions an attachment; none is sent";
  const email = await first(p, "They are busy.", {
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [warning] },
  });
  const row = async (status: string) => {
    await db.q("update growth.emails set status = $2 where id = $1", [email.id, status]);
    const now = await settings.getSettings();
    const item = { ...p, email: { ...email, status } };
    return words("EmailRow", { item, settings: now, held: null });
  };
  for (const status of ["approved", "sending"]) {
    const text = await row(status);
    assert.match(text, /Check this\s+Mentions an attachment; none is sent/);
  }
  for (const status of ["sent", "rejected"])
    assert.ok(!(await row(status)).includes("Check this"), status);
});

test("a warning under Scheduled that speaks of the research says where the research is", async () => {
  const { settings } = await load();
  const p = await prospect();
  const speaks =
    '"Work for 40 engineers is much.": only the research has "40 engineers"; check it there, and make sure the sentence says it of them and not of us';
  const other = "Mentions an attachment; none is sent";
  const now = await settings.getSettings();
  const email = await first(p, "They are busy.", { status: "approved" });
  const row = (warnings: string[], status = "approved", over: object = {}) => {
    const guard = { ok: true, blocks: [], warnings };
    const item = { ...p, email: { ...email, status, guard }, ...over };
    return drawnBy("card-probe.tsx", "EmailRow", { item, settings: now, held: null });
  };
  const line = `The page of <a [^>]*href="/admin/pipeline/${p.company.id}"[^>]*>${p.company.name}</a> shows the newest research on the company, under “Latest research”\\.`;
  const html = row([other, speaks]);
  assert.match(html, new RegExp(line));
  assert.ok(html.indexOf("Latest research") > html.indexOf("only the research has"), html);
  assert.equal(html.split("Latest research").length, 2, "once, however many warnings there are");
  assert.ok(!row([other]).includes("Latest research"));
  assert.ok(!row([speaks], "sent").includes("Latest research"), "no warning is shown");
  assert.ok(!row([speaks], "approved", { company: null }).includes("Latest research"));
});

test("the question behind Try again promises only what is offered for everybody", async () => {
  const { settings } = await load();
  const p = await prospect();
  const now = await settings.getSettings();
  const email = await first(p, "They are busy.", { status: "failed" });
  const text = (research_brief_id: number | null) =>
    words("EmailRow", {
      item: { ...p, email: { ...email, research_brief_id } },
      settings: now,
      held: null,
    });
  const says =
    "It never left. It goes back to Needs approval. No research was done for it, so there you can reject it, or have it researched and written again where that is offered. Nothing is sent before you decide.";
  assert.ok(text(null).includes(says), text(null));
  assert.ok(!text(1).includes("No research was done"));
});

test("the question behind Research again does not promise a start that something may hold up", async () => {
  const { company } = await prospect();
  const text = words("ResearchPanel", { company, open: true });
  const says =
    "It can take a few minutes, or longer while the agents are busy or today's model budget is used up.";
  assert.ok(text.includes(says), text);
  assert.doesNotMatch(text, /at once/);
  // While today's budget is used up, the run counts towards tomorrow's.
  assert.ok(text.includes("which counts towards the model budget of the day it runs."), text);
});

test("the question behind Research this company is true while the agents are busy or the budget is used up", async () => {
  const { company } = await prospect();
  const text = words("ResearchCompany", { company });
  const says =
    "It costs one run, which counts towards the model budget of the day it runs. It can take a few minutes, or longer while the agents are busy or today's model budget is used up. Nothing is written or sent.";
  assert.ok(text.includes(says), text);
});

test("the company page names the address where a message goes to one of two general mailboxes", async () => {
  const p = await prospect();
  const second = { ...p.contact, id: p.contact.id + 1000, email: "hello@sample.example" };
  const target = (contactId: number, over: object = {}) => ({
    contactId,
    name: "General mailbox",
    channel: "email",
    step: 0,
    stops: [],
    inTheWay: null,
    notBefore: null,
    ...over,
  });
  const page = (contacts: (typeof p.contact)[], running: boolean | null, over: object = {}) =>
    words("PreparePanel", {
      company: p.company,
      contacts,
      targets: contacts.map((c) => target(c.id, c === p.contact ? over : {})),
      requests: {
        messages:
          running === null
            ? []
            : [
                {
                  jobId: 1,
                  contactId: p.contact.id,
                  name: "General mailbox",
                  running,
                  tried: false,
                },
              ],
        research: null,
      },
      settings: DEFAULT_SETTINGS,
      open: true,
    });
  const to = `the general mailbox (${p.contact.email})`;
  assert.ok(page([p.contact, second], true).includes(`A message to ${to} is being prepared.`));
  assert.ok(page([p.contact, second], false).includes(`You asked for a message to ${to}.`));
  assert.ok(
    page([p.contact], true).includes("A message to the general mailbox is being prepared."),
  );
  const both = [p.contact, second];
  const waits = page(both, null, {
    inTheWay: { kind: "email", id: 1, status: "pending_approval", text: "" },
  });
  assert.ok(waits.includes(`A message to ${to} waits for your decision.`), waits);
  const later = page(both, null, { step: 1, notBefore: new Date(Date.now() + 5 * 86_400_000) });
  assert.ok(later.includes(`The next email to ${to} is not sent before `), later);
});

test("the question before another answer says what happens to this one and what if none comes", () => {
  const rest =
    "The new answer waits here for you. If none can be written, a to-do in the Inbox says why. If no agent can run now, nothing changes and you are told why.";
  const answer = words("AskAgain", { kind: "answer", id: 1, seen: "x" });
  assert.ok(answer.includes(`Ask for another answer? This one is rejected. ${rest}`), answer);
  assert.ok(answer.includes("What should be different? (optional)"));
  const another = words("AskAgain", { kind: "another", id: 1 });
  assert.ok(another.includes(`Ask for another answer? ${rest}`), another);
  // The button for a message or a note is also there while the kill switch is on.
  for (const kind of ["message", "note"]) {
    const text = words("AskAgain", { kind, id: 1, seen: "x", researched: true });
    assert.ok(text.includes(rest.slice(rest.indexOf("If no agent"))), text);
  }
});

test("a text that needs a person for what it says always comes with a warning that names it", () => {
  const context = [
    "They are ISO 27001 certified and an AWS Advanced partner. They won a Clutch award.",
    "They employ 40 engineers, were founded in 2015, grew by 35% and raised €20 million.",
  ];
  const sentences = [
    "You are ISO 27001 certified.",
    "Your ISO 27001 certification is fresh.",
    "You are an AWS Advanced partner.",
    "You won a Clutch award.",
    "Your 40 engineers are busy.",
    "Work for 40 engineers is much.",
    "You were founded in 2015.",
    "Your sales grew by 35%.",
    "You raised €20 million.",
    "We are in Tbilisi.",
  ];
  for (const step of [0, 1, null]) {
    let marked = 0;
    for (const byPerson of [true, false])
      for (const sentence of sentences) {
        const draft = {
          subject: "Open roles",
          body: LETTER(sentence),
          step,
          byPerson,
          firstName: null,
          senderName: "Test Sender",
          companyName: "Sample Rail",
          context: { record: context[0], research: context[1] },
        };
        const { needsReview, warnings } = lintEmail(draft, DEFAULT_SETTINGS.facts);
        if (!needsReview) continue;
        marked += 1;
        assert.ok(warnings.length > 0, `step ${step}: ${sentence}`);
      }
    assert.ok(marked >= 8, `the marks were set for step ${step} (${marked})`);
  }
});
