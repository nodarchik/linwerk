import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput } from "./fake-model";
import { resetDatabase } from "./helpers";

/*
 * One test or a few lines of one for each condition in the check of research that only the code itself held: what a
 * page is compared with, where its sentence begins, ends and is cut, which of its dates count, and what is read in
 * another language.
 */

before(resetDatabase);
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q("truncate growth.companies, growth.runs restart identity cascade");
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const sources = () => import("@/lib/server/growth/agents/sources");
const languages = () => import("@/lib/server/growth/agents/languages");

const SAID = "Sample Works opened an office in Leeds.";
const QUOTE = "opened an office in Leeds";
const URL_OF_STORY = "https://news.example/story";

/** Words in small letters, between which a long sentence may be cut. */
const words = (chars: number) => "and it plans routes for hauliers ".repeat(40).slice(0, chars);

// ---------------------------------------------------------------------------------------------------------------------
// What is saved of research

let n = 0;
/** Saves research as a run does that has opened these pages. */
async function saved(
  pages: Record<string, string>,
  o: {
    fact?: string;
    quote?: string;
    onRecord?: string;
    named?: boolean;
    name?: string;
    findings?: Record<string, unknown>[];
  } = {},
) {
  const { saveBrief } = await import("@/lib/server/growth/agents/brief");
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const s = await (await import("@/lib/server/growth/store/settings")).getSettings();
  const named = o.named ?? true;
  const settings = { ...s, outreach: { ...s.outreach, namedContacts: named } };
  const domain = `sample${++n}.example`;
  const { company } = await upsertCompany({
    name: o.name ?? "Sample Works",
    domain,
    country: "US",
  });
  const { contact } = await upsertContact({
    company_id: company.id,
    full_name: named ? "Test Person" : null,
    email: `${named ? "test.person" : "info"}@${domain}`,
    email_kind: named ? "named" : "role",
  });
  if (o.onRecord)
    await upsertContact({
      company_id: company.id,
      full_name: o.onRecord,
      email: `other@${domain}`,
      email_kind: "named",
    });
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
  const web = { fetched: new Map(Object.entries(pages)), found: new Set() };
  const ctx = { runId: run.id, settings, bump: () => {}, web } as unknown as RunCtx;
  const tool = saveBrief(subject, settings);
  const finding = {
    fact: o.fact ?? "They opened an office in Leeds",
    quote: o.quote ?? QUOTE,
    date: null,
    url: URL_OF_STORY,
  };
  await tool.run(
    tool.input.parse(
      briefInput({
        contact_id: contact.id,
        ...(named ? { person_findings: [] } : {}),
        findings: o.findings ?? [finding],
      }),
    ),
    ctx,
  );
  return subject.brief!;
}

test("a LinkedIn address that came back without text is no page that was read", async () => {
  const linkedin = "https://www.linkedin.com/company/sample-works";
  const brief = await saved({ [URL_OF_STORY]: SAID, [linkedin]: "" });
  assert.deepEqual(
    brief.sources.map((s) => s.url),
    [URL_OF_STORY],
  );
});

test("the number of a standard in a quotation is no figure of it", async () => {
  const quote = "Sample Works is certified to ISO 27001";
  await assert.rejects(
    saved({ [URL_OF_STORY]: `${quote}.` }, { quote, fact: "They have 27001 customers" }),
    /the figure "27001" is not in the quote/,
  );
});

test("nor in a second spelling of the same standard", async () => {
  const quote = "Sample Works is certified to ISO 27001 and to ISO/IEC 27001";
  await assert.rejects(
    saved({ [URL_OF_STORY]: `${quote}.` }, { quote, fact: "They have 27001 customers" }),
    /the figure "27001" is not in the quote/,
  );
});

test("the whole sentence decides whether it is stored, not the part that is shown", async () => {
  const far = `${SAID.slice(0, -1)} ${words(600).trim()}`;
  for (const [end, o] of [
    ["with help from Linwerk.", {}],
    ["says jane keller.", { named: false, onRecord: "Jane Keller" }],
  ] as const) {
    const [finding] = (await saved({ [URL_OF_STORY]: `${far} ${end}` }, o)).findings;
    assert.deepEqual(["sentence" in finding, finding.longer], [false, true], end);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Where a quotation stands, and what is shown of its sentence

async function found(page: string, quote = QUOTE) {
  const out = (await sources()).findQuote(page, quote);
  assert.ok(!("problem" in out), `${quote} is on the page`);
  return out;
}

test("a number is not cut off the word for its size behind a hyphen", async () => {
  const { findQuote } = await sources();
  assert.deepEqual(findQuote("Sample Works raised a 5-million round.", "Sample Works raised a 5"), {
    problem: "cut",
  });
});

test("a quotation over two lines is shown as one line", async () => {
  const out = await found("Sample Works opened an office\n\nin Leeds.");
  // Two line breaks leave two spaces, which the card shows as one. No mark of a line is left.
  for (const sentence of [out.sentence, out.shown])
    assert.match(sentence, /^Sample Works opened an office +in Leeds\.$/);
});

test("the space behind a line break does not move the place of a quotation", async () => {
  // The quotation ends with the 400th character of its sentence, so the sentence is shown from its start.
  const front = `they say ${"x".repeat(400 - "they say ".length - 1 - QUOTE.length)} `;
  const sentence = `${front}${QUOTE} ${words(300).trim()}.`;
  assert.equal(front.length + QUOTE.length, 400);
  const out = await found(`News\n\n${sentence}`);
  assert.ok(out.shown.startsWith("they say x"), out.shown.slice(0, 40));
});

test("a long sentence is shown from its start when the quotation ends early enough", async () => {
  const out = await found(`they failed to say that ${words(300).trim()} ${QUOTE} ${words(300)}.`);
  assert.ok(out.shown.startsWith("they failed to say"), out.shown.slice(0, 40));
});

test("the cut in front never moves into the quotation", async () => {
  const quote = `${QUOTE} and it plans routes for hauliers`;
  const names = "Harbour Office ".repeat(12);
  const out = await found(`${words(200).trim()} ${names}${quote} ${words(300)}.`, quote);
  assert.ok(out.shown.includes(quote), out.shown.slice(0, 80));
});

// ---------------------------------------------------------------------------------------------------------------------
// Which date a page bears out

const COMPANY = { name: "Sample Works", domain: "sampleworks.example" };
const TODAY = "2026-12-28";
const DAY = "2026-03-12";
const HEAD = "28 December 2026\nMenu News Contact\n";
/** More than lies between a sentence and a date that is near it. */
const FILLER = "Routes are planned for hauliers every day. ".repeat(20);

async function borne(text: string, date = TODAY, o: { company?: typeof COMPANY } = {}) {
  const { dateOnPage } = await sources();
  return dateOnPage(date, await found(text), URL_OF_STORY, o.company ?? COMPANY);
}

test("an Arabic line on when a page was changed proves no date, and an old one speaks against it", async () => {
  assert.equal(await borne(`تحديث: 28 December 2026\n${SAID}`), null);
  assert.equal(await borne(`${HEAD}تحديث: 12 March 2019\n${SAID}`), null);
});

test("a word that only ends or begins like one for a change hides no date", async () => {
  // "checked" at the end of a word, and "änderung" at the start of one.
  assert.equal(await borne(`Unchecked growth: 12 March 2026\n${SAID}`, DAY), DAY);
  assert.equal(await borne(`Änderungsantrag vom 12. März 2026\n${SAID}`, DAY), DAY);
});

test("a whole date behind 'since' is a date like any other", async () => {
  assert.equal(
    await borne(`${SAID} Sample Works has offered it there since 12 March 2026.`, DAY),
    DAY,
  );
});

test("far down a page, a year of the story's own sentence is still its own", async () => {
  const text = `${FILLER}\nSample Works, here since 2026, has ${QUOTE}.`;
  assert.equal(await borne(text, DAY), "2026");
});

test("a year of two digits that would lie ahead is one of the last century", async () => {
  assert.equal(await borne(`${HEAD}${SAID} Seen 12.03.98.`), null);
});

test("a day without a year, far in front of the sentence, casts no doubt with a borrowed one", async () => {
  assert.equal(await borne(`${HEAD}${FILLER}\nWe met on 3 March.\n${FILLER}\n${SAID}`), TODAY);
});

test("a bare year far in front does not hide the old day before it", async () => {
  const text = `${HEAD}${FILLER}\n12 March 2019. We meet in 2026.\n${FILLER}\n${SAID}`;
  assert.equal(await borne(text), null);
});

// ---------------------------------------------------------------------------------------------------------------------
// Words for so many thousands and billions, one line of each list

test("a number is not cut off its word for thousands or billions, in any of the languages", async () => {
  const { findQuote } = await sources();
  for (const [word, sentence] of [
    ["tausend", "Die Firma hat 35 tausend Kunden."],
    ["mille", "La société compte 35 mille clients."],
    ["duizend", "Het bedrijf heeft 35 duizend klanten."],
    ["tusen", "Företaget har 35 tusen kunder."],
    ["tuhatta", "Yrityksellä on 35 tuhatta asiakasta."],
    ["tysięcy", "Firma ma 35 tysięcy klientów."],
    ["ألف", "لدى الشركة 35 ألف عميل."],
    ["miljard", "Het bedrijf haalde 35 miljard op."],
    ["miliardi", "La società ha raccolto 35 miliardi."],
    ["bilhões", "A empresa captou 35 bilhões."],
    ["Mrd.", "Die Firma setzt 35 Mrd. Euro um."],
    ["مليار", "جمعت الشركة 35 مليار دولار."],
  ]) {
    const quote = sentence.slice(0, sentence.indexOf("35") + 2);
    assert.deepEqual(findQuote(sentence, quote), { problem: "cut" }, word);
  }
});

test("a longer word that begins like one for millions is none", async () => {
  const sentence = "It has made 5 millionaires in Leeds.";
  assert.equal((await found(sentence, "It has made 5")).sentence, sentence);
});

// ---------------------------------------------------------------------------------------------------------------------
// The figures of a page in the form English gives them

test("figures of other languages are read no further than they go", async () => {
  const { figuresInEnglish: read } = await languages();
  for (const [why, text, out] of [
    ["an English comma is no decimal comma", "1,500 million users", "1,500 million users"],
    ["a decimal point stays one", "1.5 Millionen", "1.5 million"],
    ["a Moroccan dirham", "20 درهم مغربي", "20 درهم مغربي"],
    ["k with no money behind it", "a 5 k run", "a 5 k run"],
    ["M with no money behind it", "3 M units", "3 M units"],
    ["a model name that ends like a currency", "the ASR9 router", "the ASR9 router"],
    ["four digits behind a space", "12 3456", "12 3456"],
    ["mil behind a sign of money", "por $ 20 mil", "por $ 20 mil"],
  ])
    assert.equal(read(text), out, why);
});

test("only a whole number of the European kind is turned round", async () => {
  const { figuresInEnglish: read } = await languages();
  // A list of numbers, and a number that goes on in front.
  for (const text of ["sections 1.200,1.300", "row 2024.100,5"]) assert.equal(read(text), text);
});

test("a long row of digits is read once, and not again from each of them", async () => {
  const { figuresInEnglish: read } = await languages();
  const row = "1".repeat(100_000);
  const start = performance.now();
  assert.equal(read(row), row);
  // It takes some milliseconds, and most of a minute when every digit is a new start.
  assert.ok(performance.now() - start < 5000);
});

test("the country of a currency is taken out behind a sum only", async () => {
  const { withoutCountryOfMoney } = await languages();
  assert.equal(withoutCountryOfMoney("It is paid in US dollars."), "It is paid in US dollars.");
  assert.equal(withoutCountryOfMoney("20 million US dollars"), "20 million dollars");
});

test("an average, and a word that only holds a law's name, are not GDPR", async () => {
  const { lawsInEnglish } = await languages();
  for (const text of ["avg response time", "AVGO shares", "the XRODO list"])
    assert.equal(lawsInEnglish(text), text);
});

// ---------------------------------------------------------------------------------------------------------------------
// What a quotation has to say for a statement in a fact

test("a named certificate stands for 'certified' and for nothing else", async () => {
  const { unsupportedStatements } = await languages();
  assert.deepEqual(unsupportedStatements("A certified partner", "It meets ISO 27001", true), [
    "partner",
  ]);
});

test("a word of another meaning supports no statement", async () => {
  const { unsupportedStatements } = await languages();
  for (const [word, fact, quote] of [
    ["certified", "They are certified", "They left after a disagreement"],
    ["partner", "They are a partner", "Ask one of our associates"],
    ["award", "They won an award", "We build enterprise software"],
    ["award", "They won an award", "La société a ouvert son premier bureau"],
    ["award", "They won an award", "The twin towers are ready"],
    ["client", "They have a client", "Die Seite lädt in einer Sekunde"],
  ])
    assert.deepEqual(unsupportedStatements(fact, quote, false), [word], quote);
});

// ---------------------------------------------------------------------------------------------------------------------
// Where a sentence ends

test("a word that only ends like a short form, a month or a day ends its sentence", async () => {
  const people = "40 people opened an office in Leeds.";
  const march = "March was when Sample Works opened an office in Leeds.";
  const marketing = "Marketing staff opened an office in Leeds.";
  for (const [front, sentence] of [
    ["They met at the Hotel.", people],
    ["It works with Trojan.", people],
    // A count behind a short month is no day or year of it.
    ["It was in Dec.", "1,000 people opened an office in Leeds."],
    // The end of a year is no day of a month.
    ["The plan is from 2025.", march],
    ["It has offices in 12.", marketing],
  ])
    assert.equal((await found(`${front} ${sentence}`)).sentence, sentence, front);
});

test("only a full stop asks whether the sentence goes on", async () => {
  assert.equal((await found(`They chose plan B! ${SAID}`)).sentence, SAID);
  assert.equal((await found(`Questions for Dr\n\n${SAID}`)).sentence, SAID);
});

test("text glued to the full stop of a quotation is not taken into its sentence", async () => {
  const out = await found(`${SAID}Read more. It is new.`, SAID);
  assert.equal(out.sentence, SAID);
});

test("a word that only looks like a short form or a title does not join an old year to the company", async () => {
  for (const beside of [
    // "Co" at the start of a longer word, and the end of a longer word that reads "sp", "no" or "Ms".
    "It is with Sample Works Ltd. Costs have fallen since 2019.",
    "It is with Sample Works in Wisp. costs have fallen since 2019.",
    "It is with Sample Works in Reno. 40 jobs were added since 2019.",
    "Sample Works hires PMs. Work there began in 2019.",
    // A title stands in front of a name with a capital, and of nothing else.
    "Sample Works is at 5 Mock Square, Dr. العمل there began in 2019.",
  ])
    assert.equal(await borne(`${HEAD}${SAID} ${beside}`), null, beside);
});

test("'Dr.' behind a comma stands in front of a name", async () => {
  const beside = "Sample Works, Dr. Mock said, has grown since 2011.";
  assert.equal(await borne(`${HEAD}${SAID} ${beside}`), TODAY);
});

// ---------------------------------------------------------------------------------------------------------------------
// Where a long sentence may be cut

/** Names in capitals, between which nothing may be cut. */
const names = (times: number) => "Harbour Office ".repeat(times);
/** What is shown of a long sentence that begins with its quotation and has one place to try, in `middle`. */
const shownWith = async (middle: string) =>
  (await found(`${QUOTE} ${names(28)}${middle} ${names(30)}.`)).shown;

test("a sentence is cut behind a comma or a similar mark, also with a quotation mark behind it", async () => {
  for (const mark of [',"', ";", ":", "؛"]) {
    const shown = await shownWith(`Yard${mark} 40`);
    assert.ok(shown.endsWith(`Yard${mark}...`), `${mark} ${shown.slice(-30)}`);
  }
});

test("a quotation mark around a word in small letters does not forbid a cut beside it", async () => {
  const shown = await shownWith('"yard there"');
  assert.ok(shown.endsWith('"yard...'), shown.slice(-30));
});

test("a sentence is not cut beside a word with a capital inside it", async () => {
  assert.equal(await shownWith("Yard al-Mock there"), "");
});

test("English and German words that begin a sentence are no names", async () => {
  for (const [sentence, quote] of [
    ["Yesterday the firm opened an office in Leeds.", QUOTE],
    ["Wir haben ein Büro in Leeds eröffnet.", "ein Büro in Leeds eröffnet"],
  ]) {
    const [finding] = (await saved({ [URL_OF_STORY]: sentence }, { quote, named: false })).findings;
    assert.equal(finding.sentence, sentence);
  }
});

test("French, Spanish and Dutch words that begin a sentence are no names", async () => {
  for (const [sentence, quote] of [
    ["Depuis lors la société a ouvert un bureau à Leeds.", "ouvert un bureau à Leeds"],
    ["Desde entonces la empresa tiene una oficina en Leeds.", "una oficina en Leeds"],
    ["Sinds kort heeft de firma een kantoor in Leeds.", "een kantoor in Leeds"],
  ]) {
    const [finding] = (await saved({ [URL_OF_STORY]: sentence }, { quote, named: false })).findings;
    assert.equal(finding.sentence, sentence);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// What may be added to a quotation while named contacts are off

test("an address of an email is not stored, however its sign is written", async () => {
  for (const address of [
    "jane.keller [at] sampleworks.example",
    "jane.keller (at) sampleworks.example",
  ]) {
    const page = `write to ${address}, as the firm opened an office in Leeds.`;
    const [finding] = (await saved({ [URL_OF_STORY]: page }, { named: false })).findings;
    assert.deepEqual(["sentence" in finding, finding.longer], [false, true], address);
  }
});

test("a name with a sign below a letter is not read as an ordinary first word", async () => {
  // "A" with a line below it has no form as one character, and "a" alone begins many sentences.
  const page = "A\u0329bi opened an office in Leeds.";
  const [finding] = (await saved({ [URL_OF_STORY]: page }, { named: false })).findings;
  assert.deepEqual(["sentence" in finding, finding.longer], [false, true]);
});

test("a number in front of the first word does not make it a name", async () => {
  const page = "24/7: Our firm opened an office in Leeds.";
  const [finding] = (await saved({ [URL_OF_STORY]: page }, { named: false })).findings;
  assert.equal(finding.sentence, page);
});

// ---------------------------------------------------------------------------------------------------------------------
// The day on which a page was changed

test("a day of change without a year borrows none", async () => {
  // With the year of the day above it, "2 May" would be one of 2025.
  assert.equal(await borne(`12 March 2026\nUpdated 2 May\n${SAID}`, DAY), DAY);
});

test("an old line of change at the top speaks against a date that stands beside the sentence", async () => {
  for (const line of ["Last updated: 1 May 2019", "Letzte Änderung: 01.05.19"])
    assert.equal(await borne(`${line}\n${FILLER}\n12 March 2026\n${SAID}`, DAY), null, line);
});

test("an old line of change far down the page speaks against the date in front of the sentence", async () => {
  // Behind the sentence, and in front of its date.
  const behind = `${FILLER}\n12 March 2026\n${SAID}\nUpdated 1 May 2019`;
  assert.equal(await borne(behind, DAY), null);
  for (const line of ["Updated 1 May 2019", "Stand: 01.05.19"])
    assert.equal(await borne(`${FILLER}\n${line}\n12 March 2026\n${SAID}`, DAY), null, line);
});

test("a date that only just no longer stands at the top of a page speaks for none", async () => {
  const text = `${"x".repeat(305)} 12 March 2026 ${FILLER}\n${SAID}`;
  assert.equal(await borne(text, DAY), null);
});

test("'britischen Pfund' are pounds of money", async () => {
  const { figuresInEnglish } = await languages();
  assert.equal(figuresInEnglish("mit 500 britischen Pfund"), "mit 500 pounds");
});

test("a quotation with nothing but signs beside it is not marked as a part of its sentence", async () => {
  // The sign of an email address keeps the sentence out. There is no word the owner would miss.
  const [finding] = (await saved({ [URL_OF_STORY]: `@ ${SAID}` }, { quote: SAID, named: false }))
    .findings;
  assert.deepEqual(["sentence" in finding, "longer" in finding], [false, false]);
});

test("'ø' counts as 'o', and 'æ' as 'ae', where a word of a statement is looked for", async () => {
  // No listed word is written with these letters. A page that does write one so is read as the plain word.
  const { unsupportedStatements } = await languages();
  assert.deepEqual(unsupportedStatements("They won an award", "Firmaet fik en trøfe", false), []);
  assert.deepEqual(unsupportedStatements("They are certified", "Firmaet er godkænt", false), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Whether an old year beside the story is the company's age

test("a word that only holds 'the company' or 'founded' does not make an old year the company's", async () => {
  for (const beside of [
    // "the firm" at the start of a longer word, and "a empresa" at the end of one.
    "The firmware there has run since 2019.",
    "Una empresa vecina está abierta desde 2019.",
    // "founded" at the end of a longer word, and "fondée" at the start of one.
    "Analysts are confounded, as it has run since 2019.",
    "Selon des sources bien fondées, le bureau est ouvert depuis 2019.",
  ])
    assert.equal(await borne(`${HEAD}${SAID} ${beside}`), null, beside);
});

test("'that the company' is the company, though 'at' stands inside 'that'", async () => {
  const beside = "It is known that the company has grown since 2011.";
  assert.equal(await borne(`${HEAD}${SAID} ${beside}`), TODAY);
});

// ---------------------------------------------------------------------------------------------------------------------

test("a sentence is not cut behind a short word with an apostrophe", async () => {
  assert.equal(await shownWith("Yard 't there"), "");
});

test("a sign of an email address in capitals is one, also where the company's name is written so", async () => {
  const page = "write to jane.keller (AT) atworks.example, as the firm opened an office in Leeds.";
  const o = { named: false, name: "AT Works" };
  const [finding] = (await saved({ [URL_OF_STORY]: page }, o)).findings;
  assert.deepEqual(["sentence" in finding, finding.longer], [false, true]);
});
