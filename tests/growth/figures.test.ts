import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import {
  claimProblems,
  connectionNoteProblems,
  lintEmail,
  priceProblems,
  type EmailDraft,
} from "@/lib/growth/quality";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email, Handoff } from "@/lib/growth/types";
import { briefInput, call, page, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

/*
 * Figures that only the research has: what a message may say of them, what the refusal says, and the warning that the
 * owner reads on the card. Every company and every page here is invented.
 */

const sheet = DEFAULT_SETTINGS.facts;
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}x`).join(" ");
const COMPANY = "Sample Works Ltd";
const RESEARCH =
  "Raised €20 million. Revenue rose 35% to £48 million. 40 engineers. 12 countries. 1,200 customers. 8 developers. Hires 30 engineers. Since 2019. Founded in 2019. 60 percent of orders are digital. 25 years of experience. EUR 9,000.";

/** What the check says about one sentence in a first email, with only the research to stand on. */
const lint = (sentence: string, over: Partial<EmailDraft> = {}) =>
  lintEmail(
    {
      subject: "Your open platform roles",
      body: `Hi Test,\n\n${words(40)}\n\n${sentence}`,
      step: 0,
      firstName: "Test",
      senderName: "Nika Sender",
      context: { record: "Sells route planning.", research: RESEARCH },
      companyName: COMPANY,
      ...over,
    },
    sheet,
  );
const nothing = { record: "", research: "" };

test("a currency code right at the number is a price", () => {
  for (const price of [
    "The audit is EUR9,000.",
    "The audit is EUR9k.",
    "A senior engineer is AED5,000 a month.",
    "A senior engineer is USD5,000.",
    "The audit is GBP9,000 in total.",
    "The audit is Dh9,000.",
    "The audit is Dhs 9,000.",
    "The audit is 9,000 Dhs.",
    "The audit is SR9,000.",
    "The audit is 9,000 SR.",
  ]) {
    assert.match(lint(price, { context: nothing }).blocks.join(), /is a price or an amount/, price);
    assert.notDeepEqual(
      connectionNoteProblems(`Hello Test, ${price}`, sheet, nothing),
      [],
      `as a note: ${price}`,
    );
  }
  const record = { record: "It has 2 engineers.", research: "" };
  assert.deepEqual(lint("Your 2 Sr engineers know it.", { context: record }).blocks, []);
});

test("an amount in dirhams or riyals is the same in every way it is written", () => {
  const forms = {
    AED: ["AED 50 million", "AED50 million", "50 million dirhams", "Dh50 million", "Dhs 50m"],
    SAR: ["SAR 50 million", "SAR50m", "50 million riyals", "SR 50 million"],
  };
  for (const same of Object.values(forms))
    for (const read of same)
      for (const said of same)
        assert.deepEqual(
          lint(`You raised ${said}.`, { context: { record: "", research: `Raised ${read}.` } })
            .blocks,
          [],
          `${said}, from ${read}`,
        );
  assert.notDeepEqual(
    lint("You raised 50 million riyals.", {
      context: { record: "", research: "Raised AED 50 million." },
    }).blocks,
    [],
    "another currency",
  );
});

test("a refusal says that the research has the figure, and an example that passes", () => {
  for (const sentence of [
    "A team with 40 engineers has much to do.",
    "Work in 12 countries is hard.",
    "Growth of 35% puts a strain on any team.",
    "The planner has been in use since 2019.",
    "After 25 years of experience, a new planner is a big step.",
    "A €20 million round usually means a longer roadmap.",
  ]) {
    const [refusal, ...more] = lint(sentence).blocks;
    assert.deepEqual(more, [], sentence);
    assert.match(refusal, /; the research has it, so say what the page says, and only of them, /);
    assert.match(refusal, /, or leave it out$/);
    const example = /for example "([^"]+)"/.exec(refusal)![1];
    assert.deepEqual(lint(`I read that ${example}.`).blocks, [], example);
    assert.notDeepEqual(lint(sentence, { context: nothing }).blocks, [], sentence);
    assert.doesNotMatch(lint(sentence, { context: nothing }).blocks.join(), /research/);
  }
});

const PLAIN = [
  "You operate in 12 countries.",
  "You are active in 12 countries.",
  "Sample Works operates in 12 countries.",
  "Sample Works sells in 12 countries.",
  "You serve 1,200 customers in 12 countries.",
  "Your planner serves 1,200 customers.",
  "Your platform now has 1,200 customers.",
  "Your software is used by 1,200 customers.",
  "More than 1,200 customers use your planner.",
  "You plan to hire 30 engineers this year.",
  "You want to hire 30 engineers this year.",
  "You have openings for 8 developers.",
  "Your careers page shows openings for 8 developers.",
  "You are advertising for 8 developers.",
  "Your engineering team has grown to 40 engineers.",
  "Your engineering team is 40 engineers strong.",
  "Sample Works, with 40 engineers, has a second product to cover.",
  "Since 2019 you have run your own fleet.",
  "Since 2019, Sample Works has run its own fleet.",
  "Founded in 2019, Sample Works now runs its own depots.",
  "Your company, founded in 2019, now runs its own depots.",
  "Your revenue grew to £48 million last year.",
  "Your revenue rose 35% to £48 million last year.",
  "Your sales are up 35%.",
  "Your revenue was up 35% in 2025.",
  "60 percent of your orders are digital.",
];

test("plain sentences about the reader pass, and each one is shown to the owner", () => {
  for (const sentence of [...PLAIN, "You raised €20 million in March.", "Your 40 engineers."]) {
    const { blocks, warnings, needsReview } = lint(sentence);
    assert.deepEqual(blocks, [], sentence);
    const about = warnings.filter((w) => w.startsWith(`"${sentence}": only the research has "`));
    assert.equal(about.length, 1, `${sentence}: ${warnings.join("; ")}`);
    assert.match(about[0], /check it there, .*says it of them and not of us$/);
    assert.equal(needsReview, true, "no agent sends it unread");
    assert.notDeepEqual(lint(sentence, { context: nothing }).blocks, [], `no page: ${sentence}`);
  }
  // What stands on the company's own record needs no second look.
  const known = lint("Your 40 engineers.", { context: { record: RESEARCH, research: "" } });
  assert.deepEqual([known.blocks, known.needsReview], [[], undefined]);
  // One figure in two wordings is named once, and a sentence in two lines is shown whole.
  const [warning, ...more] = lint(
    "We have read that your team of 40\nengineers has moved.",
  ).warnings;
  assert.deepEqual(more, []);
  assert.match(warning, /^"We have read that your team of 40 engineers has moved\.": /);
  assert.equal(warning.match(/40/g)!.length, 2);
});

test("the new forms do not open the door for a figure of ours", () => {
  for (const sentence of [
    "We operate in 12 countries.",
    "You sell planners, and we work in 12 countries.",
    "Your supplier has 40 engineers.",
    "Your dedicated team is 40 engineers strong.",
    "If you want to hire 30 engineers, the bench is here.",
    "Founded in 2019, you can rely on the bench.",
    "Since 2019 you would have had fewer gaps.",
    "30 engineers work with your team.",
    "60 percent of your work would move to the bench.",
    "Your sales would be up 35%.",
    "Your costs with us are up to 35% lower.",
    "Your price rose to £48 million.",
  ])
    assert.notDeepEqual(lint(sentence).blocks, [], sentence);
});

test("a figure of theirs that is said of us in the same breath is refused", () => {
  for (const sentence of [
    "You employ 40 engineers and so do we.",
    "You employ 40 engineers. So do we.",
    "You employ 40 engineers, just like us.",
    "You run 40 engineers and we have the same number.",
    "You won 1,200 customers, as did we.",
    "You raised €20 million, and so did we.",
    "You raised €20 million. So did we.",
    "Your 40 engineers are in Tbilisi.",
    "Your partner in Tbilisi since 2019.",
  ]) {
    assert.notDeepEqual(lint(sentence).blocks, [], sentence);
    assert.notDeepEqual(lint(sentence, { byPerson: true }).blocks, [], `edited: ${sentence}`);
  }
  assert.notDeepEqual(lint("Plain.", { subject: "Your 40 engineers in Tbilisi" }).blocks, []);
  // Honest neighbours of these.
  for (const sentence of [
    "You employ 40 engineers, and I write from Tbilisi.",
    "You employ 40 engineers and the same number of drivers.",
    "Your 40 engineers in Georgia have a second product.",
    "You employ 40 engineers. So hiring is slow.",
  ])
    assert.deepEqual(lint(sentence).blocks, [], sentence);
  const there = { record: "", research: `${RESEARCH} The office is in Tbilisi.` };
  assert.deepEqual(lint("Your 40 engineers are in Tbilisi.", { context: there }).blocks, []);
});

test("in a person's own words a figure from the research is a warning, and money is not", () => {
  for (const sentence of [
    "A team with 40 engineers has much to do.",
    "You will add 30 engineers this year.",
    "Growth of 35% puts a strain on any team.",
    "The planner has been in use since 2019.",
  ]) {
    assert.notDeepEqual(lint(sentence).blocks, [], sentence);
    const { blocks, warnings } = lint(sentence, { byPerson: true });
    assert.deepEqual(blocks, [], sentence);
    assert.ok(
      warnings.some((w) => w.startsWith(`"${sentence}": only the research has`)),
      sentence,
    );
  }
  for (const sentence of [
    "The audit is EUR 9,000.",
    "A €20 million round usually means a longer roadmap.",
    "We have 40 engineers.",
    "There is a bench of 40 engineers.",
    "A team with 50 engineers has much to do.",
  ])
    assert.notDeepEqual(lint(sentence, { byPerson: true }).blocks, [], sentence);
});

test("the reader's name counts with and without its legal form", () => {
  for (const [record, ...said] of [
    ["Sample Works GmbH & Co. KG", "Sample Works", "Sample Works GmbH & Co. KG"],
    ["Sample Works W.L.L.", "Sample Works", "Sample Works W.L.L."],
    ["Sample Works Sp. z o.o.", "Sample Works", "Sample Works Sp. z o.o."],
    ["Sample Works (UK) Ltd", "Sample Works", "Sample Works (UK) Ltd"],
    ["Sample Works OÜ", "Sample Works"],
    ["Sample Works Kft.", "Sample Works"],
    ["Sample Works Group", "Sample Works", "Sample Works Group"],
    ["Sample Works Group plc", "Sample Works", "Sample Works Group"],
    ["SAMPLE WORKS", "Sample Works"],
    ["sample works", "Sample Works"],
  ])
    for (const name of said) {
      const sentence = `${name} raised €20 million in March.`;
      const { blocks, warnings } = lint(sentence, { companyName: record });
      assert.deepEqual(blocks, [], `${name}, on record as ${record}`);
      assert.ok(
        warnings.some((w) => w.startsWith(`"${sentence}": `)),
        `the whole sentence is shown: ${warnings.join("; ")}`,
      );
      assert.deepEqual(lint(`${name} employs 40 engineers.`, { companyName: record }).blocks, []);
    }
  // A name of one word may be a word like any other.
  assert.notDeepEqual(lint("The bench has 40 engineers.", { companyName: "Bench" }).blocks, []);
  assert.notDeepEqual(lint("Others raised €20 million.", { companyName: "Other GmbH" }).blocks, []);
});

test("a page names a company by the same list of legal forms", async () => {
  const { namesCompany } = await import("@/lib/server/growth/agents/sources");
  for (const form of ["GmbH & Co. KG", "W.L.L.", "Sp. z o.o.", "OÜ", "Kft.", "(UK) Ltd", "SARL"])
    assert.ok(
      namesCompany("Sample Works opened a depot.", {
        name: `Sample Works ${form}`,
        domain: "sample.example",
      }),
      form,
    );
  assert.ok(!namesCompany("Sample opened.", { name: "Sample Works Ltd", domain: "s.example" }));
});

test("more ways to make a claim about us are known", () => {
  for (const claim of [
    "We are TISAX certified.",
    "We're now TISAX accredited.",
    "We started in 2018.",
    "We have begun work in 2018.",
    "There are 40 people on the bench in Tbilisi.",
    "The bench is 40 strong.",
    "A 40-strong bench stands behind this.",
    "The audit is 9k.",
    "A senior engineer comes at 5k monthly.",
  ])
    assert.notDeepEqual(lint(claim, { context: nothing }).blocks, [], claim);
  for (const fine of [
    "We are not TISAX certified.",
    "You are TISAX certified.",
    "We are often certified by customers.",
    "We started to read about you in 2026.",
    "Two people in Tbilisi read every answer.",
    "Your site has 9k readers.",
    "The first audit takes two weeks.",
  ])
    assert.deepEqual(lint(fine, { context: nothing }).blocks, [], fine);
  assert.equal(claimProblems("We are SOC 2 certified.", sheet).length, 1, "said once");
});

test("riyals and currency codes are told from titles, roads and names by the size of the number", () => {
  for (const text of [
    "You are hiring 3 Sr. Data Scientists.",
    "You are hiring 2 Sr product managers.",
    "You are hiring two Sr product managers.",
    "You are hiring 3 Sr. backend engineers.",
    "You are hiring 2 Sr. Backend Platform Engineers.",
    "You are hiring 1,500 Sr engineers.",
    "You list 4 Sr roles.",
    "Your depot off SR 520 opened in May.",
    "Your depot on SR 99 opened in May.",
    "Your SR22 aircraft is in the air.",
    "Your site for UEFA EUR2028 is live.",
    "Your CAD2026 plugin is out.",
    "Your GEL4 series is out.",
    "Your USD3 pipeline is long.",
    "The depot is at SE1 9SR.",
    "Your engineers are 10k steps ahead.",
    "The developer is 10k miles away.",
  ]) {
    assert.deepEqual(lint(text, { context: nothing }).blocks, [], text);
    assert.deepEqual(connectionNoteProblems(`Hello Test, ${text}`, sheet, nothing), [], text);
  }
  for (const price of [
    "SR 9,000",
    "SR9000",
    "SR 12000",
    "9,000 SR",
    "12000 SR",
    "nine thousand SR",
    "SR 50 million",
    "SR 500 a day",
    "EUR9k",
    "EUR2000",
    "AED500",
    "EUR80",
    "9k",
    "9k flat",
    "9k plus VAT",
    "9k per system",
    "9k, all in",
  ])
    assert.match(
      lint(`The audit is ${price}.`, { context: nothing }).blocks.join(),
      /is a price or an amount/,
      price,
    );
});

test("a small amount is one of money where a rate or a word for a price stands beside it", () => {
  for (const text of [
    "Engineers cost 500 SR per day.",
    "The audit is 500 SR a day.",
    "The audit is 500SR per day.",
    "The audit is 150 SR/hour.",
    "The audit is 95 SR hourly.",
    "The audit is 500 SR a week.",
    "The audit is 500 SR a working day.",
    "The audit is SR500 a day.",
    "The audit is SR150/hour.",
    "The audit is SR500 per week.",
    "The audit is SR500 per person per day.",
    "The audit is 2020 SR a month.",
    "The audit is EUR9 an hour.",
    "The audit is USD5/h.",
    "The audit is EUR9.50 an hour.",
    "The audit is EUR2020 a month.",
    "The audit is EUR9 per user.",
    "The daily rate is SR 500.",
    "The daily rate starts at SR500.",
    "The day rate would be SR 500.",
    "The weekly rate is SR 500.",
    "The daily rate is EUR9.",
    "The audit costs SR 500.",
    "The audit costs 500 SR.",
    "The audit is 9 000 SR.",
    "The audit is 12 500 SR.",
    "The audit is SR 9 000.",
    "The audit is 9,000.50 SR.",
    "It is 500 SR each.",
    "It is 500 SR apiece.",
    "It is 500 SR by the hour.",
    "It is 500 SR for a day.",
    "It is 500 SR for two days.",
    "It is 500 SR for the audit.",
    "It is 500 SR per ticket.",
    "It is SR500 per release.",
    "It is SR 500 per consultant.",
    "It is SR 500 a sprint.",
    "It is 500 SR a head.",
    "It is 500 SR/engineer.",
    "It is 500 SR p.h.",
    "It is EUR9/user.",
    "It is EUR9 each.",
    "It is 5 SR an hour.",
    "It is 5 SR/h.",
    "It is 500 SR plus VAT.",
    "It is SR 500, VAT included.",
    "It is 500 SR in total.",
    "It is 500 SR all in.",
    "SR 500 is our daily rate.",
    "500 SR is what we charge.",
    "We charge you SR 500.",
    "We quote SR 500.",
    "You pay SR 500.",
    "A day at SR 500.",
    "The audit costs you SR 500.",
    "The fee comes to SR 500.",
    "Price: SR 500.",
    "Our rate: EUR9.",
    "The cost is currently SR 500.",
    "Rates begin at SR 500.",
    "Rates vary from SR 500.",
    "The price of one audit is SR 500.",
    "The cost per system is EUR9.",
    "The audit is SR 500.",
    "The audit is 500 SR whatever its size.",
    "A senior engineer comes at SR 500.",
    "The audit is 9,000 SR for engineers.",
    "The audit costs exactly SR 500.",
    "The audit costs no more than 500 SR.",
    "The audit would be SR 500.",
    "The audit (SR 500) takes a week.",
    "Our price is a flat SR 500.",
    "Our offer is SR 500.",
    "We charge a flat SR 500.",
    "We invoice SR 500.",
    "Each hour is SR 95.",
    "SR 500 is what it costs.",
    "SR 500 is what you pay.",
    "SR 500 before VAT.",
    "500 SR (a day).",
    "500 SR gets you an audit.",
    "It is EUR9.50.",
    "EUR9.50 covers it.",
    // A year, a range, a single digit, and a full stop that ends no sentence.
    "Our price is a flat SR 500-700.",
    "Our price is approx. SR 500.",
    "Our price incl. travel is SR 500.",
    "SR 500.50 before VAT.",
    "The audit costs no more than 500 SR in all.",
    "Our price is a flat SR 2025.",
    "The audit costs exactly 2025 SR.",
    "The audit costs exactly USD1999.",
    "We do it for USD1999.",
    "We invoice EUR5.",
    "Our price is a flat SR 50-75.",
    "Our price is a flat SR 2025-2100.",
    // One or two digits in front of the code, where no job title follows.
    "Our price is a flat 95 SR.",
    "We invoice 95 SR. Shall we talk?",
    "You pay 95 SR.",
    "95 SR is what it costs.",
    "95 SR before VAT.",
    "The fee is exactly 9 SR.",
  ]) {
    for (const byPerson of [false, true])
      assert.match(
        lint(text, { context: nothing, byPerson }).blocks.join(),
        /is a price or an amount/,
        text,
      );
    assert.notDeepEqual(connectionNoteProblems(`Hello Test, ${text}`, sheet, nothing), [], text);
  }
  for (const text of [
    "I saw your SR22 a few days ago.",
    "I saw your CAD2026 a month ago.",
    "You released CAD2026 a day early.",
    "You released CAD2026 a few months before the merger.",
    "You hire 3 Sr a month.",
    "You hire 3 Sr. engineers a month.",
    "You list 3 Sr per project.",
    "You hired in 2019 300 Sr. Data Scientists.",
    "A late release costs 3 Sr. Data Scientists their weekend.",
    "You pay 12 Sr. Data Scientists well.",
    "You pay SR22 pilots well.",
    "The cost of hiring 12 Sr. Data Scientists is high.",
    "The engineers are 12 Sr. Data Scientists.",
    "Two of your engineers are at SR 520 now.",
    "Your audit is SR 11-7.",
    "You built EUR2028 in total secrecy.",
    "You hired 12 Sr each of the last years.",
    "You keep costs low with 12 Sr. Data Scientists.",
    "You pay 12 Sr. and 4 Jr. engineers well.",
    "You pay 12 Sr and 4 Jr engineers well.",
    "You pay well for 12 Sr, 4 Jr and 2 lead engineers.",
    "Your flat team is 12 Sr. Site Reliability Engineers.",
  ])
    assert.deepEqual(lint(text, { context: nothing }).blocks, [], text);
});

test("a price in thousands without its currency is one whatever goes on behind it, unless that is counted", () => {
  for (const rest of [
    "one-off",
    "one off",
    "one-time",
    "this year",
    "minimum",
    "tops",
    "VAT included",
    "inclusive",
    "then",
    "right now",
    "we think",
    "I think",
    "they said",
    "usually",
    "the first time",
    "regardless of size",
    "any size",
    "paid upfront",
    "due in May",
    "instead of 12k",
    "not 12k",
    "start to finish",
    "since May",
    "overall",
    "exactly",
    "anyway",
    "within a month",
    "starting in May",
    "pre-tax",
    "US dollars",
    "it seems",
    "down from 12k",
    "provided you agree",
    "lump sum",
    "give or take",
    "would be fair",
    "includes travel",
    "covers everything",
    "tests included",
    "qwertz",
  ]) {
    const text = `The audit is 9k ${rest}.`;
    for (const byPerson of [false, true])
      assert.match(
        lint(text, { context: nothing, byPerson }).blocks.join(),
        /is a price or an amount/,
        text,
      );
    assert.notDeepEqual(connectionNoteProblems(`Hello Test, ${text}`, sheet, nothing), [], text);
  }
  for (const text of [
    "Your engineers are 4k video experts.",
    "Your engineers are 5k away.",
    "Your engineers are 2k km from here.",
    "Your audit is 9k lines long.",
    "Your engineers are 10k steps ahead.",
    "The audit is 9k files strong.",
  ])
    assert.deepEqual(lint(text, { context: nothing }).blocks, [], text);
});

test("what somebody of theirs says of us is no figure of theirs", () => {
  for (const text of [
    "Your partner says Linwerk is up 35%.",
    "Your buyers think we are up 35%.",
    "Your partner says Linwerk grew 35%.",
    "Your Linwerk platform serves 1,200 customers.",
  ])
    for (const byPerson of [false, true])
      assert.notDeepEqual(lint(text, { byPerson }).blocks, [], text);
  for (const text of [
    "Your partner says ours is up 35%.",
    "1,200 customers use your Linwerk platform.",
  ])
    assert.notDeepEqual(lint(text).blocks, [], text);
  for (const text of [
    "Your online sales are up 35%.",
    "You are up 35%.",
    "Your sales team is up 35%.",
  ])
    assert.deepEqual(lint(text).blocks, [], text);
});

/** The sentence of the warnings that name a figure of the research, and the figures each of them names. */
const toCheck = (warnings: string[]) =>
  warnings.flatMap((w) => {
    const [, sentence, list] = /^"(.*)": only the research has (.*?); check it there/.exec(w) ?? [];
    return sentence ? [{ sentence, named: [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]) }] : [];
  });
const PAGES = `${RESEARCH} 300 customers. 120 customers. 40 countries.`;
const read = { context: { record: "", research: PAGES } };

test("an ordinary next sentence behind a figure of theirs is no claim of ours", () => {
  for (const text of [
    "You have 40 engineers now. That makes release planning harder.",
    "You raised €20 million in March. That makes hiring the next question.",
    "Your 40 engineers release every week. Would you like us to send the list?",
    "You operate in 12 countries. Would you like us to look at the invoicing part?",
    "You have 40 engineers now. So do you plan to hire more?",
    "You raised €20 million in March. So is hiring next?",
    "Your revenue grew 35% last year. That is something a small platform team feels first.",
    "You were founded in 2019. Same for your planner, I suppose.",
    "You employ 40 engineers. Ours would join your stand-ups.",
    "You employ 40 engineers. That is something we have seen before.",
    "You employ 40 engineers. That makes us equally curious.",
    "You employ 40 engineers. That is a lot of code to look after.",
    "You employ 40 engineers. That usually means a queue in front of the platform team.",
    "You have 40 engineers, and that makes the release train long.",
    "Sample Works has 40 engineers. So does the work of one platform team still suffice?",
    "You grew by 35% with the same size of team.",
    "You serve 300 customers with the same number as in 2019.",
  ])
    for (const byPerson of [false, true]) {
      const { blocks, warnings } = lint(text, { ...read, byPerson });
      assert.deepEqual(blocks, [], text);
      assert.equal(toCheck(warnings).length, 1, text);
    }
});

test("words behind a figure that take it for us are refused, and the refusal says so", () => {
  for (const text of [
    "You employ 40 engineers. So did we.",
    "You employ 40 engineers. So do we.",
    "You raised €20 million. So did we.",
    "You employ 40 engineers. That makes two of us.",
    "You employ 40 engineers. That is something we share.",
    "You employ 40 engineers. That's something we share.",
    "You employ 40 engineers. That makes us the same size.",
    "You employ 40 engineers. That makes us equally large.",
    "You employ 40 engineers. That makes our teams equally large.",
    "You employ 40 engineers. That makes us peers.",
    "You employ 40 engineers. That makes us no smaller.",
    "You employ 40 engineers. That is something we have.",
    "You employ 40 engineers. That's something we have here.",
    "You employ 40 engineers. That is something Linwerk has.",
    "You employ 40 engineers. So does the team here.",
    "You employ 40 engineers. Same here.",
    "You employ 40 engineers. Same for the team here.",
    "You employ 40 engineers. Ours is the same.",
    "You employ 40 engineers. Ours would be as many.",
    "You employ 40 engineers. Ours could say the same.",
    "You employ 40 engineers. Ours would be 40.",
    "You employ 40 engineers. That makes your team as large as ours.",
    "Your 40 engineers are like us.",
    "You employ 40 engineers, the same number as we do.",
    "You employ 40 engineers, the same number as the team in Georgia.",
  ])
    for (const byPerson of [false, true]) {
      const [refusal, ...more] = lint(text, { ...read, byPerson }).blocks;
      assert.deepEqual(more, [], text);
      assert.match(
        refusal ?? "passes",
        /fact sheet; the research has it, but the words behind it take the figure for us as well, so change those or leave it out$/,
        text,
      );
    }
  // Where the figure itself is not said of them, that comes first.
  assert.match(
    lint("The 40 engineers wait. So do we.", read).blocks.join(),
    /so say what the page/,
  );
});

test("in a person's own words a figure that is plainly said of us is refused", () => {
  for (const text of [
    "With us, you have 40 engineers.",
    "With Linwerk behind you, you have 40 engineers.",
    "35% is what our clients save.",
    "My company has 40 engineers.",
    "About us: founded in 2019.",
    "You wrote that we have 40 engineers.",
    "You report that Linwerk employs 40 engineers.",
    "You wrote that we are 40 engineers.",
    "You wrote that we're 40 engineers.",
    "At Linwerk, you have 40 engineers.",
    "So at Linwerk, you have 40 engineers.",
    "Through us, you have 40 engineers.",
    "With our help, you have 40 engineers.",
    "On our side, you have 40 engineers.",
    "Under our roof, you have 40 engineers.",
    "As a client of ours, you have 40 engineers.",
  ])
    for (const byPerson of [false, true])
      assert.notDeepEqual(lint(text, { byPerson }).blocks, [], text);
  // Too loose to tell: the owner is shown them.
  for (const text of [
    "Your bench of 40 engineers waits.",
    "About Linwerk. 40 engineers.",
    "At first glance 40 engineers wait for one team.",
    "From what I read, 40 engineers wait for one team.",
  ]) {
    const { blocks, warnings } = lint(text, { byPerson: true });
    assert.deepEqual(blocks, [], text);
    assert.equal(toCheck(warnings).length, 1, text);
  }
});

test("a figure on their record stays theirs where the sentence only mentions us in passing", () => {
  const context = { record: RESEARCH, research: "" };
  for (const text of [
    "You run the team we have admired, 40 engineers strong.",
    "You run a platform that we write about, with 40 engineers.",
    "You serve customers we do not know yet, 1,200 customers in all.",
    "You raised the money we write about, €20 million.",
    "You list customers we do not know yet, 1,200 customers in all.",
    "You mention a team that we have admired, 40 engineers.",
    "You mention our note in your post, 1,200 customers in all.",
    "You mentioned in our call 1,200 customers.",
    "You wrote to our team about 1,200 customers.",
    "You wrote that we are welcome, and that you have 40 engineers.",
    "You wrote that we are welcome to meet your 40 engineers.",
  ])
    for (const byPerson of [false, true])
      assert.deepEqual(lint(text, { context, byPerson }).blocks, [], text);
  for (const text of [
    "You wrote that we have 40 engineers.",
    "You wrote last week that we have 40 engineers.",
    "You wrote that we have, in Georgia, 40 engineers.",
    "You report that Linwerk employs 40 engineers.",
    "You wrote that we are 40 engineers.",
    "You mention our 40 engineers.",
    "You wrote that our team has 40 engineers.",
    "You wrote that our team, all told, has 40 engineers.",
    "You wrote that Linwerk is 40 engineers strong.",
  ])
    for (const byPerson of [false, true])
      assert.notDeepEqual(lint(text, { context, byPerson }).blocks, [], text);
});

test("the warning names every figure of a sentence, and one in two wordings once", () => {
  for (const [text, ...figures] of [
    ["You serve 120 customers in 12 countries.", "120 customers", "12 countries"],
    ["You serve 1,200 customers in 12 countries.", "1,200 customers", "12 countries"],
    ["You employ 40 engineers in 40 countries.", "40 engineers", "40 countries"],
    ["You employ a team of 40 engineers.", "40 engineers"],
  ])
    assert.deepEqual(
      toCheck(lint(text, { ...read, byPerson: true }).warnings),
      [{ sentence: text, named: figures }],
      text,
    );
});

test("the warning quotes a sentence in the line of the greeting from its first word", () => {
  const sentence = "I saw that you plan to hire 30 engineers in 2027.";
  const quotedIn = (body: string, over: Partial<EmailDraft> = {}) =>
    toCheck(lint("", { body, firstName: "Casey", ...over }).warnings).map((w) => w.sentence);
  const note = { subject: "LinkedIn note", step: null, byPerson: true };
  for (const greeting of [
    "Hi Casey, ",
    "Hello Casey! ",
    "Dear Casey: ",
    "Hi Casey - ",
    "Hi Casey Sample, ",
  ])
    for (const over of [note, {}])
      assert.deepEqual(
        quotedIn(`${greeting}${sentence} ${words(40)}.`, over),
        [sentence],
        greeting,
      );
  // Broken into lines by a mail program.
  const broken = "Hi Casey, I saw that you plan to hire 30 engineers\nin 2027.";
  assert.deepEqual(quotedIn(`${broken} ${words(40)}.`), [sentence]);
  // A name at the start of a sentence stays where it is.
  const named = "Sample Works, with 40 engineers, has a second product.";
  for (const gap of [", ", ",\n\n", "\n\n"])
    assert.deepEqual(quotedIn(`Hi Casey${gap}${named} ${words(40)}.`), [named], gap);
});

// ---------------------------------------------------------------------------------------------------------------------
// The way from the check to the card

const emails = () => import("@/lib/server/growth/admin/emails");
const inbox = () => import("@/lib/server/growth/admin/inbox");
const crm = () => import("@/lib/server/growth/store/crm");
const db = () => import("@/lib/server/growth/db");

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await db();
  await q(
    `truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.events, growth.campaigns,
       growth.runs, growth.steps, growth.kv, growth.settings restart identity cascade`,
  );
});

async function prospect(over: { person?: boolean } = {}) {
  const { upsertCompany, upsertContact } = await crm();
  const { company } = await upsertCompany({
    name: "Sample Works GmbH & Co. KG",
    domain: "sampleworks.example",
    country: "GB",
    industry: "Logistics software",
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
    ...(over.person
      ? { full_name: "Sample Person", linkedin_url: "https://www.linkedin.com/in/sample" }
      : { email: "info@sampleworks.example", email_kind: "role", email_status: "valid" }),
  });
  return { company, contact };
}

const FACT = "Employs 40 engineers and has run its own fleet since 2019. An audit cost EUR 9,000";
const research = (who: { company: Company; contact: Contact }) =>
  briefFor(
    { company_id: who.company.id, contact_id: who.contact.id },
    {
      findings: [
        {
          fact: FACT,
          date: null,
          quote: FACT,
          url: "https://sampleworks.example/about",
          checked: true,
        },
      ],
    },
  );

const text = (sentence: string) => `Hello,

${sentence} I suppose that puts the planner and the everyday work on the same few people.

We place senior engineers in a client's team, under its own management. Each one starts with a trial period, and there is no recruitment fee.

Could you pass this to whoever leads engineering?`;

/** The notes under "Check this" on the card of a message, as draft-card.tsx puts them together. */
async function onCard() {
  const { describeDrafts, EMAIL_FILTERS, findEmails } = await emails();
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { parseView } = await import("@/lib/admin/view");
  const { rows } = await findEmails(parseView({}, { filters: EMAIL_FILTERS, perPage: 10 }));
  const [card] = await describeDrafts(rows, await getSettings());
  return { card, notes: [...(card.email.guard?.warnings ?? []), ...card.news] };
}

test("the owner may approve their own words with a figure from the research, and the sender's check agrees", async () => {
  const { approveEdited, describeDrafts, textKey, mustBe } = await emails();
  const { judgeStoredCopy } = await import("@/lib/server/growth/guards");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { getEmail } = await import("@/lib/server/growth/store/emails");
  const who = await prospect();
  const refused = "Work for 40 engineers is much.";
  const email = await storeEmail({
    contact_id: who.contact.id,
    company_id: who.company.id,
    step: 0,
    subject: "The planner",
    body_text: text(refused),
    to_addr: who.contact.email!,
    status: "blocked",
    guard: { ok: false, blocks: ["40 engineers"], warnings: [] },
    research_brief_id: (await research(who)).id,
  });
  const settings = await getSettings();
  const [card] = await describeDrafts([await mustBe(email.id, ["blocked"])], settings);
  assert.deepEqual(card.fixes, []);
  assert.match(card.news.join(), /^"Work for 40 engineers is much\.": only the research has/);

  const edit = (sentence: string) =>
    approveEdited(email.id, textKey(email), { subject: email.subject, body: text(sentence) });
  await assert.rejects(edit("An audit is EUR 9,000."), /price or an amount/);
  await assert.rejects(edit("We have 40 engineers."), /company figure/);
  await edit("Teams of 40 engineers that go back to a fleet since 2019 have much to do.");
  const stored = (await getEmail(email.id)) as Email;
  assert.equal(stored.status, "approved");
  assert.match(stored.guard!.warnings.join(), /only the research has "/);
  // What the sender asks before the email leaves.
  const again = await judgeStoredCopy(stored, who, settings);
  assert.deepEqual([again.ok, again.blocks], [true, []]);
  assert.match(again.warnings.join(), /only the research has "/);
});

test("a figure that the agent took from the research is on the card as a warning", async () => {
  const { outreachRun } = await import("@/lib/server/growth/agents/outreach");
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const who = await prospect();
  const settings = await getSettings();
  const plan = await outreachRun({
    ...settings,
    sender: { ...settings.sender, name: "Test Sender", postalAddress: "1 Test Street, Testville" },
    outreach: { ...settings.outreach, llmReview: false },
  });
  assert.ok(plan && !("skip" in plan), "there is somebody to write to");
  const url = "https://sampleworks.example/about";
  const quote = "Sample Works operates in 12 countries.";
  const draft = (sentence: string) =>
    reply([
      call("save_draft", {
        contact_id: who.contact.id,
        step: 0,
        subject: "The planner move",
        body: text(sentence),
        variant: "Fact first",
        why: "Many countries and one planner.",
      }),
    ]);
  const { onDone, ...options } = plan;
  const model = scripted([
    reply([
      ...page(url, quote),
      call(
        "save_brief",
        briefInput({
          contact_id: who.contact.id,
          findings: [{ fact: "Operates in 12 countries", date: null, quote, url }],
        }),
      ),
    ]),
    draft("Work in 12 countries is hard."),
    (request) => {
      const said = JSON.stringify(request.messages.at(-1)!.content);
      assert.match(said, /the research has it, so say what the page says, and only of them/);
      assert.match(said, /you operate in 12 countries/);
      return draft("You operate in 12 countries.");
    },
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
  const { card, notes } = await onCard();
  assert.equal(card.email.status, "pending_approval");
  assert.equal(card.email.guard?.needsReview, true);
  assert.deepEqual(
    notes.filter((w) => w.includes("12 countries")),
    [
      '"You operate in 12 countries.": only the research has "12 countries"; check it there, and make sure the sentence says it of them and not of us',
    ],
    "once, whether stored or found now",
  );
});

test("a LinkedIn note shows the same warning on its to-do, and a person may word the figure", async () => {
  const { editNote, listTodos, markNoteSent, noteKey } = await inbox();
  const { parseView } = await import("@/lib/admin/view");
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  const { one, q } = await db();
  await saveSettings({ outreach: { namedContacts: true } });
  const who = await prospect({ person: true });
  const brief = await research(who);
  const [note] = await q<Handoff>(
    `insert into growth.handoffs (kind, title, brief, draft, contact_id, company_id, research_brief_id)
     values ('linkedin_touch', 'LinkedIn note', 'A note', $1, $2, $3, $4) returning *`,
    [
      "Hello Sample, I read about your 40 engineers and would like to connect.",
      who.contact.id,
      who.company.id,
      brief.id,
    ],
  );
  const shown = async () => {
    const view = parseView({}, { filters: { view: null, kind: null }, sorts: ["from"] });
    const [todo] = (await listTodos(view)).items;
    return { fixes: todo.noteFixes, warnings: todo.noteWarnings };
  };
  const first = await shown();
  assert.deepEqual(first.fixes, []);
  assert.equal(first.warnings.length, 1);
  assert.match(first.warnings[0], /your 40 engineers and would like to connect\.": only the resea/);

  const edit = (words: string) => editNote(note.id, noteKey(note), words);
  await assert.rejects(edit("Hello Sample, an audit is EUR 9,000."), /amount of money/);
  await edit("Hello Sample, work for 40 engineers is much. I would like to connect.");
  assert.deepEqual((await shown()).fixes, []);
  assert.match((await shown()).warnings.join(), /only the research has "40 engineers"/);
  const now = await one<Handoff>("select * from growth.handoffs where id = $1", [note.id]);
  assert.equal(await markNoteSent(note.id, noteKey(now!)), "Marked as sent");
});

test("a long text full of amounts is read quickly", () => {
  for (const piece of [
    "SR 500 ",
    "500 SR, ",
    "SR500 ",
    "(SR 500)",
    "USD1999 ",
    "95 SR, ",
    "95 SR. ",
  ]) {
    const body = `Hi Test,\n\n${piece.repeat(Math.ceil(20_000 / piece.length))}`;
    const from = performance.now();
    priceProblems(body, DEFAULT_SETTINGS.facts);
    const took = performance.now() - from;
    assert.ok(took < 3000, `${piece}: ${Math.round(took)} ms`);
  }
});
