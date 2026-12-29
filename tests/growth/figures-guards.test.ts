import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { withoutLegalForm } from "@/lib/growth/legal-forms";
import {
  isToCompare,
  lintEmail,
  lintLinkedIn,
  priceProblems,
  type EmailDraft,
} from "@/lib/growth/quality";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput, NEWS } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor } from "./stored-email";

/*
 * Single conditions in the claim check and in the checks on research, each with a text that only that condition holds
 * back, or lets through. Every company and every page here is invented.
 */

const sheet = DEFAULT_SETTINGS.facts;
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}x`).join(" ");
const RESEARCH =
  "Raised $20 million. The audit costs EUR 9,000. nine thousand euros. 40 engineers. 30% fall. 20 years. since 2018. five thousand euros.";

const draft = (sentence: string, research: string, over: Partial<EmailDraft> = {}) =>
  lintEmail(
    {
      subject: "Your open platform roles",
      body: `Hi Test,\n\n${words(40)}\n\n${sentence}`,
      step: 0,
      firstName: "Test",
      senderName: "Nika Sender",
      context: { record: "Sells route planning.", research },
      companyName: "Sample Works Ltd",
      ...over,
    },
    sheet,
  );
const blocks = (sentence: string, research = RESEARCH) => draft(sentence, research).blocks;

test("a figure from the research is not passed on as theirs when the sentence turns it into something else", () => {
  for (const sentence of [
    // These people come from us.
    "Your 40 engineers from us know hauliers.",
    // A sum behind "your" or behind news of it has to be named as money of theirs, such as a round.
    "Your EUR 9,000 audit starts in May.",
    "You may have heard of the EUR 9,000 audit.",
    // What changed with us, what a drop would be, and what our engineers have done since a year.
    "Your run times with us fell by 30%.",
    "Expect a 30% drop in empty runs.",
    "Your new engineers have worked together since 2018.",
    // A rate in words.
    "You spent five thousand euros a month.",
  ])
    assert.notDeepEqual(blocks(sentence), [], sentence);
});

test("words about an offer in the next clause do not speak against a head count of theirs", () => {
  assert.deepEqual(blocks("You employ 40 engineers, and I can join a call."), []);
  assert.notDeepEqual(blocks("You have 40 engineers on call."), []);
});

test("years in business are not theirs in a sentence that begins with us", () => {
  assert.notDeepEqual(blocks("With us, you have 20 years of experience."), []);
  assert.deepEqual(blocks("You have 20 years of experience."), []);
});

test("a sum from the research in a sentence about what something costs reads as our price", () => {
  const [refusal, ...more] = blocks("You spent EUR 9,000 on licence fees.");
  assert.deepEqual(more, []);
  assert.match(refusal, /it reads as our price because of the word "fees"/);
});

test("a sum from the research is refused also where lines are not joined", () => {
  const read = { record: "", research: "The audit costs EUR 9,000." };
  assert.equal(priceProblems("The audit is EUR 9,000.", sheet, read).length, 1);
});

test("a sum from the research that is refused comes with how to say it", () => {
  assert.match(
    blocks("The audit is EUR 9,000.").join(),
    /not on the approved fact sheet; the research has it, so say what the page says, and only of them, for example "you raised eur 9,000", or leave it out/,
  );
});

test("a word of advertising in the subject is theirs when only the research has it", () => {
  const subject = { subject: "Your urgent care clinics" };
  const read = draft("Plain.", "Sample Works runs urgent care clinics.", subject);
  assert.doesNotMatch(read.blocks.join(), /spam/);
  assert.match(draft("Plain.", "", subject).blocks.join(), /spam/);
});

test("a certificate that only the research has may be told to them, and nobody sends it unread", () => {
  const sentence = "You are SOC 2 certified.";
  const { blocks, warnings, needsReview } = draft(sentence, "Sample Works is SOC 2 certified.");
  assert.deepEqual(blocks, []);
  assert.equal(needsReview, true);
  assert.ok(
    warnings.some((w) => w.startsWith(`"${sentence}": their record mentions it`)),
    warnings.join("; "),
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// Which date a page bears out

/** More than lies between a date and the sentence it belongs to, or the top of a page. */
const FILLER = "The yard is open to hauliers and their drivers on every working day. ".repeat(10);
const QUOTE = "Sample Works opened a depot in Leeds";

async function borne(page: string) {
  const { dateOnPage, findQuote } = await import("@/lib/server/growth/agents/sources");
  const found = findQuote(page, QUOTE);
  assert.ok(!("problem" in found), "the sentence is on the page");
  return dateOnPage("2026-12-03", found, "https://news.example/2026/12/03/depot", {
    name: "Sample Works",
    domain: "sampleworks.example",
  });
}

test("a date of another story behind the sentence says nothing about this one", async () => {
  const front = `Posted 3 December 2026. ${QUOTE}.`;
  assert.equal(await borne(`${front} Read also: 1 May 2020, a van was bought.`), "2026-12-03");
  // Without the words that begin another story, the older date is a doubt.
  assert.equal(await borne(`${front} First reported 1 May 2020.`), null);
});

test("an older date at the top speaks against a date behind the sentence", async () => {
  const story = `${FILLER}${QUOTE}. Posted 3 December 2026.`;
  assert.equal(await borne(story), "2026-12-03");
  assert.equal(await borne(`1 May 2020. ${story}`), null);
});

test("an older date behind the sentence speaks against the first one behind it", async () => {
  const story = `${FILLER}${QUOTE}. Posted 3 December 2026.`;
  assert.equal(await borne(`${story} First reported 1 May 2020.`), null);
});

test("where only the top of a page has dates, an earlier one among them speaks against the date", async () => {
  // The year alone counts as the oldest of them, and the last whole date in front is the one that was given.
  const top = (first: string) => `${first} 3 December 2026. Our 2026 report. ${FILLER}${QUOTE}.`;
  assert.equal(await borne(top("4 December 2026.")), "2026-12-03");
  assert.equal(await borne(top("1 March 2026.")), "2026");
});

test("an amount that looks like a year is no date", async () => {
  const front = `Posted 3 December 2026. ${QUOTE}.`;
  for (const amount of ["£2020 a year", "2,020 vans", "2020% more freight"])
    assert.equal(await borne(`${front} Each lease covers ${amount}.`), "2026-12-03", amount);
});

// ---------------------------------------------------------------------------------------------------------------------
// Which number is an amount of money

const PRICE_REFUSAL = /is a price or an amount that is not on the approved fact sheet/;
const nothing = { context: { record: "", research: "" } };

for (const [why, sentence] of [
  ["a number with a comma for the thousands", "You opened SR 9,000 lately."],
  ["a number with a space for the thousands", "You opened SR 9 000 lately."],
  ["four digits", "You opened SR 9000 lately."],
  ["a code at a number with thousands", "You opened EUR9,000 lately."],
  ["a code at two digits", "You opened EUR99 lately."],
  ["a number longer than a year", "You opened SR 19600 lately."],
  ["a rate behind words for whom", "It is 500 SR per senior engineer day."],
  ["a rate by the day, with a word between", "It is 500 SR a working day."],
  ["a rate behind a stroke", "It is SR150/hr."],
  ["a rate in one word", "It is 500 SR hourly."],
  ["riyals behind thousands and decimals", "You opened 9,000.50 SR lately."],
  ["riyals behind thousands", "You opened 9,000 SR lately."],
  ["riyals behind four digits", "You opened 9000 SR lately."],
  ["riyals behind millions", "You opened 5m SR lately."],
])
  test(`an amount without a word for a price is seen by ${why}`, () => {
    assert.match(blocks(sentence, "").join(), PRICE_REFUSAL, sentence);
  });

for (const [why, sentence] of [
  ["a year behind SR", "Your 2024 SR release is out."],
  ["a road number in front of a year", "Your depot off SR 520 2024 was new."],
])
  test(`${why} is no amount of money`, () => {
    assert.doesNotMatch(draft(sentence, "", nothing).blocks.join(), PRICE_REFUSAL, sentence);
  });

test("a price in thousands is quoted with its currency", () => {
  assert.match(draft("The audit is 9k EUR.", "", nothing).blocks.join(), /"9k eur" is a price/i);
});

// ---------------------------------------------------------------------------------------------------------------------
// A figure that only the research has, turned into a claim of ours

const FIGURES_READ =
  "40 engineers. 12 countries. 60 percent of orders are digital. Since 2019. 1,200 engineers.";

for (const [why, sentence] of [
  [
    "the next sentence says that we have the same number",
    "You employ 40 engineers. We have the same number.",
  ],
  ["it is what we build that they sell there", "You sell what we build in 12 countries."],
  ["a share of their work is what we are sure of", "60% of your work we are sure is manual."],
  ["their company is served by us since a year", "Your company, served by our planner since 2019."],
  ["a year of ours ends with what they know", "We have built planners since 2019, you know that."],
])
  test(`a figure from the research is refused when ${why}`, () => {
    assert.notDeepEqual(blocks(sentence, FIGURES_READ), [], sentence);
  });

for (const [why, sentence] of [
  ["the next sentence asks whether we do too", "You employ 40 engineers. So do we?"],
  ["the next sentence is only us too", "You employ 40 engineers. Us too."],
  ["the next sentence is only likewise", "You employ 40 engineers. Likewise."],
  ["the sentence begins with a likeness to us", "Like us, your sales are up 35%."],
])
  test(`a figure from the research is refused when ${why}`, () => {
    assert.notDeepEqual(blocks(sentence, "40 engineers. Sales rose 35%."), [], sentence);
  });

for (const when of ["last year", "a year ago", "before"])
  test(`"the same number as ${when}" behind a figure of theirs is no claim of ours`, () => {
    const sentence = `You employ 40 engineers. The same number as ${when}.`;
    assert.deepEqual(blocks(sentence, FIGURES_READ), [], sentence);
  });

test("a note from us in the middle of a person's sentence makes no figure ours", () => {
  const read = draft("A note from us: 40 engineers wait.", FIGURES_READ, { byPerson: true });
  assert.deepEqual(read.blocks, []);
  assert.match(read.warnings.join(), /only the research has "40 engineers"/);
});

test("a post may not say when we first started", () => {
  assert.match(lintLinkedIn("We first started in 2019.", sheet).blocks.join(), /a founding date/);
});

test("a name that is a piece of ours does not hide that a sentence speaks of us", () => {
  const read = draft("With Linwerk, you have 40 engineers.", FIGURES_READ, {
    companyName: "Lin Ltd",
    byPerson: true,
  });
  assert.match(read.blocks.join(), /"40 engineers" is a company figure/);
});

test("a number without digits in front of its point is no head count of a bench", () => {
  assert.deepEqual(draft("Version .40 people bench.", "", nothing).blocks, []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Certificates of theirs, and what the owner is asked to compare

const CERTIFIED = { context: { record: "Sample Works is SOC 2 certified.", research: "" } };

test("a certificate is not theirs in a sentence that says they are the same size", () => {
  const read = draft("You are the same size, and you are SOC 2 certified.", "", CERTIFIED);
  assert.notDeepEqual(read.blocks, []);
});

test("the warning about a certificate of theirs is one that asks the owner to compare", () => {
  const { warnings } = draft("You are SOC 2 certified.", "", CERTIFIED);
  assert.equal(warnings.filter(isToCompare).length, 1, warnings.join("; "));
});

test("the warning keeps the word that a sentence behind the greeting begins with", () => {
  const read = draft("Also, you employ 40 engineers.", FIGURES_READ);
  assert.match(read.warnings.join(), /"Also, you employ 40 engineers\.": only the research has/);
});

test("the warning quotes from the first word also behind a greeting with a space before its comma", () => {
  const read = draft("Plain.", FIGURES_READ, {
    body: `Hi Test , I saw that you employ 40 engineers. ${words(40)}`,
  });
  assert.match(read.warnings.join(), /"I saw that you employ 40 engineers\.": only the research/);
});

test("a figure that a wrapped sentence has twice is named once in its warning", () => {
  const read = draft(
    "You employ 40 engineers, says your site,\nwhere you list 40 engineers.",
    FIGURES_READ,
  );
  const warning = read.warnings.find((w) => w.includes("only the research has"))!;
  assert.equal(warning.match(/"40 engineers"/g)?.length, 1, warning);
});

test("two wordings of one figure are one, beside another number that begins with the same digit", () => {
  const read = draft("You employ a team of 1,200 engineers in 1 office.", FIGURES_READ);
  const warning = read.warnings.find((w) => w.includes("only the research has"))!;
  assert.equal(warning.match(/1,200/g)?.length, 2, warning);
});

// ---------------------------------------------------------------------------------------------------------------------
// The name of a company without its legal form

test("letters at the end of a name are no legal form", () => {
  assert.equal(withoutLegalForm("Sampleco"), "Sampleco");
  assert.equal(withoutLegalForm("Sample Co"), "Sample");
});

test("a name that would leave nothing but an article stays whole", () => {
  for (const name of ["The Co", "The Company Ltd"]) assert.equal(withoutLegalForm(name), name);
});

// ---------------------------------------------------------------------------------------------------------------------
// What the agent is told when its research is saved

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("findings that may be about another company are named, and a message may not repeat their figures", async () => {
  const { saveBrief } = await import("@/lib/server/growth/agents/brief");
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const domain = "sampleworks.example";
  const { company } = await upsertCompany({ name: "Sample Works", domain, country: "GB" });
  const { contact } = await upsertContact({
    company_id: company.id,
    email: `info@${domain}`,
    email_kind: "role",
  });
  const settings = await getSettings();
  const subject: Subject = {
    company,
    contact,
    step: 0,
    ownerNote: null,
    brief: null,
    closed: null,
  };
  const run = await createRun({
    agent: "outreach",
    kind: "draft",
    trigger: "test",
    model: "test",
    title: "Test",
  });
  // The page of the news does not name the company.
  const web = { fetched: new Map([[NEWS.url, NEWS.text]]), found: new Set() };
  const ctx = { runId: run.id, settings, bump: () => {}, web } as unknown as RunCtx;
  const tool = saveBrief(subject, settings);
  const input = tool.input.parse(briefInput({ contact_id: contact.id }));
  const answer = (await tool.run(input, ctx)) as { may_be_another_company?: string };
  assert.match(
    answer.may_be_another_company!,
    /do not name Sample Works\. .* A message may not repeat their figures: "/,
  );
});

test("the words of a note without research are not judged", async () => {
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  const { listTodos } = await import("@/lib/server/growth/admin/inbox");
  const { parseView } = await import("@/lib/admin/view");
  const { q } = await import("@/lib/server/growth/db");
  await saveSettings({ outreach: { namedContacts: true } });
  const domain = "notes.sample.example";
  const { company } = await upsertCompany({ name: "Sample Notes", domain, country: "GB" });
  const { contact } = await upsertContact({
    company_id: company.id,
    email: `casey.sample@${domain}`,
    email_kind: "named",
    full_name: "Casey Sample",
  });
  const brief = await briefFor({ company_id: company.id, contact_id: contact.id });
  const fixesOf = async (research: number | null) => {
    const [note] = await q<{ id: number }>(
      `insert into growth.handoffs (kind, title, brief, draft, contact_id, company_id, research_brief_id)
       values ('linkedin_touch', 'LinkedIn note', 'A note', $1, $2, $3, $4) returning *`,
      ["Hi Casey, see https://news.example/a for more.", contact.id, company.id, research],
    );
    const view = parseView({}, { filters: { view: null, kind: null }, sorts: ["from"] });
    const todo = (await listTodos(view)).items.find((t) => t.handoff.id === note.id)!;
    await q(`delete from growth.handoffs where id = $1`, [note.id]);
    assert.equal(todo.noteProblem, null);
    return todo.noteFixes;
  };
  assert.deepEqual(await fixesOf(null), []);
  // The same words with research have something to correct.
  assert.notDeepEqual(await fixesOf(brief.id), []);
});
