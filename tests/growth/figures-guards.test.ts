import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { lintEmail, priceProblems, type EmailDraft } from "@/lib/growth/quality";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput, NEWS } from "./fake-model";
import { resetDatabase } from "./helpers";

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
