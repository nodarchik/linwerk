import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Finding, ResearchBrief } from "@/lib/growth/types";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput } from "./fake-model";
import { resetDatabase } from "./helpers";

/*
 * The sentence of the page that is stored with a finding and shown to the owner: where it begins and ends, how a long
 * one is cut, what is not stored because it may name somebody, and that the finding says so then.
 */

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/brief")),
  crm: await import("@/lib/server/growth/store/crm"),
  briefs: await import("@/lib/server/growth/store/briefs"),
  settings: await import("@/lib/server/growth/store/settings"),
});

before(resetDatabase);
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q("truncate growth.companies, growth.runs restart identity cascade");
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const QUOTE = "opened an office in Leeds";
const SAID = "Sample Works opened an office in Leeds.";
const URL_OF_STORY = "https://news.example/story";

let n = 0;
interface Options {
  quote?: string;
  fact?: string;
  named?: boolean;
  onRecord?: string;
  /** One more person on record. */
  alsoOnRecord?: string;
  company?: string;
  mailbox?: boolean;
  /** What the finding is about. The sentence of one about the person may name somebody, so it is the usual one here. */
  about?: "company" | "person";
}
/** Saves one finding on a page with this text, as a run does that has opened it. */
async function saved(text: string, o: Options = {}) {
  const { saveBrief, crm, settings: store } = await load();
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const s = await store.getSettings();
  const named = o.named ?? true;
  // A general mailbox stands for nobody who may be looked up, whatever the setting is.
  const person = named && !o.mailbox;
  const about = person ? (o.about ?? "person") : "company";
  const settings = { ...s, outreach: { ...s.outreach, namedContacts: named } };
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({
    name: o.company ?? "Sample Works",
    domain,
    country: "US",
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: person ? "Test Person" : null,
    email: `${person ? "test.person" : "info"}@${domain}`,
    email_kind: person ? "named" : "role",
  });
  const other = o.onRecord
    ? (
        await crm.upsertContact({
          company_id: company.id,
          full_name: o.onRecord,
          email: `other@${domain}`,
          email_kind: "named",
        })
      ).contact
    : null;
  if (o.alsoOnRecord)
    await crm.upsertContact({
      company_id: company.id,
      full_name: o.alsoOnRecord,
      email: `also@${domain}`,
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
  const web = { fetched: new Map([[URL_OF_STORY, text]]), found: new Set() };
  const ctx = { runId: run.id, settings, bump: () => {}, web } as unknown as RunCtx;
  const tool = saveBrief(subject, settings);
  const finding = {
    fact: o.fact ?? "They opened an office in Leeds",
    quote: o.quote ?? QUOTE,
    date: null,
    url: URL_OF_STORY,
  };
  const answer = await tool.run(
    tool.input.parse(
      briefInput({
        contact_id: contact.id,
        ...(person ? { person_findings: about === "person" ? [finding] : [] } : {}),
        findings: about === "company" ? [finding] : [],
      }),
    ),
    ctx,
  );
  return { brief: subject.brief!, answer, person: other };
}
const only = ({ findings, person }: ResearchBrief): Finding => [...findings, ...(person ?? [])][0];
const one = async (...args: Parameters<typeof saved>): Promise<Finding> =>
  only((await saved(...args)).brief);
/** What is left of the sentence once the person on record was erased. */
async function erased(text: string, onRecord: string, quote = QUOTE): Promise<Finding> {
  const { erasePerson } = await import("@/lib/server/growth/retention");
  const { brief, person } = await saved(text, { onRecord, quote });
  await erasePerson(person!.id, { suppress: false });
  return only((await (await load()).briefs.getBrief(brief.id))!);
}
/** Only the quotation is stored, and the card sends the owner to the page. */
const isMarked = (f: Finding, why: string) =>
  assert.deepEqual(["sentence" in f, f.longer], [false, true], `${why}: ${f.sentence}`);
/** The sentence is stored, so there is no mark. */
const isStored = (f: Finding, sentence: string) =>
  assert.deepEqual([f.sentence, "longer" in f], [sentence, false]);

// ---------------------------------------------------------------------------------------------------------------------
// Where a sentence begins and ends

test("a full stop inside a sentence does not end it", async () => {
  for (const text of [
    "The rival Mock Ltd. has opened an office in Leeds.",
    "Under Dr. Sample the firm opened an office in Leeds.",
    "As J. Sample said, the firm opened an office in Leeds.",
    "By order No. 5 the firm opened an office in Leeds.",
    "Laut Bericht Nr. 5 opened an office in Leeds z. B. ohne Genehmigung.",
    "With 20 Mio. Euro the firm opened an office in Leeds.",
    "The firm opened an office in Leeds on 3. December and closed it on 12. March 2026.",
    "The firm opened an office in Leeds with Mock Inc. Sample hopes for more.",
    // Dates with a short month, or all in digits.
    "It denied that on Dec. 3 it opened an office in Leeds.",
    "The firm opened an office in Leeds on Dec. 3, 2026, but closed it a week later.",
    "The firm opened an office in Leeds in Sept. 2026 and shut it.",
    "Only on 3. 12. 2026 the firm opened an office in Leeds.",
    "Only on 3.12. 2026 the firm opened an office in Leeds.",
    "Am 3. 12. war es so weit: the firm opened an office in Leeds.",
    "Le 3 févr. 2026 the firm opened an office in Leeds.",
    // More short forms.
    "A rival of the old Mock Jr. Works opened an office in Leeds.",
    "With Mock Pte. Ltd. Sample opened an office in Leeds.",
    "The firm opened an office in Leeds approx. 40 miles away.",
    "The firm opened an office in Leeds (tel. 0151 1234567).",
    "After Sample vs. Mock the firm opened an office in Leeds.",
    "Nach Art. 5 the firm opened an office in Leeds.",
  ])
    isStored(await one(`News.\n${text}\nMore`), text);

  const quote = "hat die Firma ein Büro in Leeds eröffnet";
  const german =
    "Anders als geplant und erst am 3. Dezember 2026 hat die Firma ein Büro in Leeds eröffnet.";
  isStored(await one(`Die Lage war gut. ${german} Es ist neu.`, { quote }), german);
});

test("other full stops, and every other mark or line, still end a sentence", async () => {
  for (const text of [
    `The firm was founded in 2011. ${SAID} It has 40 people.`,
    `Is it open? No. ${SAID} Yes.`,
    `Is it true? ${SAID} Good!`,
    `Rumour denied! ${SAID}`,
    `It has offices in 12. ${SAID}`,
    `It runs on 5G. ${SAID}`,
    `The site was Mock's. ${SAID}`,
    `It was in Dec. ${SAID}`,
    `It sells art. ${SAID}`,
    `News of Mock Ltd.\n\n${SAID}\n\nmore news`,
  ])
    isStored(await one(text), SAID);
  // "May" is a whole word, and no short form of one.
  const people = "40 people opened an office in Leeds.";
  isStored(await one(`It was closed in May. ${people}`), people);
  // In a script without capitals a full stop ends a sentence as well.
  const georgian = "კომპანიამ ოფისი გახსნა.";
  isStored(await one(`ეს ახალია. ${georgian} ეს კარგია.`, { quote: georgian }), georgian);
});

test("a quotation that ends with a full stop inside its sentence is not the whole of it", async () => {
  const early = "Sample Works opened an office in Leeds in Dec.";
  isStored(
    await one(`${early} 2026 and closed it.`, { quote: early }),
    `${early} 2026 and closed it.`,
  );
  const quote = "Sample Works opened an office in Leeds with Mock Ltd.";
  const text = `${quote} but closed it at once.`;
  isStored(await one(text, { quote }), text);
  isStored(await one(`${quote} It is new.`, { quote }), quote);
  // Another mark ends it in every case.
  const loud = SAID.replace(".", "!");
  isStored(await one(`${loud} and that is new.`, { quote: loud }), loud);
});

test("a 'not' in front of a short form is seen", async () => {
  for (const text of [
    "It is not true, wrote Dr. Sample, that the firm opened an office in Leeds.",
    "The firm did not, says Sample Inc. which opened an office in Leeds.",
    "It is not true that on Dec. 3 the firm opened an office in Leeds.",
    "It is not true that on 3. 12. 2026 the firm opened an office in Leeds.",
    "It is not Mock Pvt. It opened an office in Leeds.",
    // The price of it: here the agent is asked for a longer quotation.
    "It does not own Mock Ltd. It opened an office in Leeds.",
  ])
    await assert.rejects(one(text), /leaves out the "not", "no" or "never"/, text);
  assert.ok(await one(`It is not for sale. ${SAID}`));
});

test("a year in the sentence before proves no date and hides none", async () => {
  const { dateOnPage, findQuote } = await import("@/lib/server/growth/agents/sources");
  const company = { name: "Sample Works", domain: "sampleworks.example" };
  const borne = (text: string, quote = QUOTE) =>
    dateOnPage("2026-12-03", findQuote(text, quote), URL_OF_STORY, company);
  assert.equal(borne(`3 December 2026. The company was founded in 2011. ${SAID}`), "2026-12-03");
  assert.equal(
    borne(
      "Am 3. Dezember 2026 hat die Firma ein Büro eröffnet.",
      "hat die Firma ein Büro eröffnet",
    ),
    "2026-12-03",
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// How a long sentence is cut

const words = (chars: number) => "and it plans routes for hauliers ".repeat(40).slice(0, chars);

test("a quotation is never shortened, however long it is and whatever follows it", async () => {
  const end = "will hire 40 engineers in leeds";
  for (const [front, length, behind] of [
    ["", 600, ""],
    ["", 600, words(300)],
    [`Last week ${words(200).trim()} `, 260, ""],
    [`Last week ${words(200).trim()} `, 260, words(300)],
    [`Last week ${words(300).trim()} `, 390, words(300)],
  ] as const) {
    const quote = `they said ${words(length - end.length - 10).trim()} ${end}`;
    const f = await one(`News.\n${front}${quote} ${behind}`.trim() + ".", {
      quote,
      fact: "They will hire 40 engineers",
    });
    assert.ok(f.sentence!.includes(quote), `${front.length} ${length} ${behind.length}`);
    assert.ok(f.sentence!.length <= quote.length + 460, `${f.sentence!.length}`);
    if (behind) assert.match(f.sentence!, /\.\.\.$/);
  }

  // Just under the limit, with capitals behind it: the cut is made further on, or not at all.
  const quote = `Yesterday ${words(360).trim()} opened Leeds`;
  assert.ok(quote.length > 370 && quote.length < 400);
  const capitals = "Harbour Office Building Number Nine";
  const f = await one(`${quote} ${capitals} ${words(300)}.`, { quote });
  assert.ok(f.sentence!.startsWith(`${quote} ${capitals} and`), f.sentence);
  assert.match(f.sentence!, /[a-z]\.\.\.$/);
  isMarked(
    await one(`${quote} ${"Harbour Office ".repeat(30).trim()}.`, { quote }),
    "no place for a cut",
  );
  // The same in front of it: a place further away will do, and without any only the quotation is stored.
  const far = `${words(300).trim()} ${"Harbour Office ".repeat(11).trim()}`;
  assert.match(
    (await one(`Sample ${words(200)}${far} ${QUOTE}.`)).sentence!,
    /^\.\.\.[a-z][^A-Z]* Harbour Office .*Office opened an office in Leeds\.$/,
  );
  isMarked(
    await one(`Sample ${"Harbour Office ".repeat(40)}${QUOTE}.`),
    "no place for a cut in front",
  );
});

test("a cut leaves no part of a name that erasure cannot find", async () => {
  const name = "Jan van der Berg";
  const left = /Jan|van|der|Berg/;
  let seen = 0;
  // The cut moves over every place in the name.
  for (let pad = 0; pad < 60; pad += 3) {
    const filler = `${"x".repeat(pad + 1)} ${words(300).trim()}`;
    const behind = await erased(
      `${SAID.slice(0, -1)} ${filler} and jobs for ${name} there ${words(200)}.`,
      name,
    );
    assert.doesNotMatch(behind.sentence!, left, `behind, ${pad}`);
    if (behind.sentence!.includes("[erased]")) seen++;
    const front = await erased(
      `They said ${words(500).trim()} that ${name} ${"x".repeat(pad + 90)} ${QUOTE}.`,
      name,
    );
    assert.doesNotMatch(front.sentence ?? "", left, `in front, ${pad}`);
    if (front.sentence?.includes("[erased]")) seen++;
  }
  assert.ok(seen > 0 && seen < 40, `the name is on both sides of the cut: ${seen}`);

  // A comma is a place for a cut, but not the one inside a name.
  for (let pad = 0; pad < 40; pad += 2) {
    const text = `${SAID.slice(0, -1)} ${"x".repeat(pad + 1)} ${words(325).trim()} for Mockford, Robin there ${words(200)}.`;
    assert.doesNotMatch((await erased(text, "Robin Mockford")).sentence!, /Mockford|Robin/);
  }

  // Nor the one in front of the small words of a last name, nor the place in front of "'t".
  const { findQuote } = await import("@/lib/server/growth/agents/sources");
  for (const [written, part] of [
    ["Berg, van der, Jan", /van|der|Jan/],
    ["Berg, v. d., Jan", /v\.|d\.|Jan/],
    ["Sophie in 't Veld", /'t|Veld/],
  ] as const)
    for (let pad = 0; pad < 60; pad++) {
      const tail = "x".repeat(pad + 90);
      const found = findQuote(
        `They said ${words(500).trim()} that ${written} ${tail} ${QUOTE}.`,
        QUOTE,
      );
      assert.ok("shown" in found);
      if (!found.shown.includes(written)) assert.doesNotMatch(found.shown, part, written);
    }

  // Nor a place inside "in het Veld", whose first words are no small words of a name by themselves.
  const dutch = "Jan in het Veld";
  let whole = 0;
  for (let pad = 0; pad < 60; pad++)
    for (const text of [
      `They said ${words(500).trim()} that ${dutch} ${"x".repeat(pad + 90)} ${QUOTE}.`,
      `${SAID.slice(0, -1)} ${"x".repeat(pad + 1)} ${words(325).trim()} for ${dutch} there ${words(200)}.`,
    ]) {
      assert.ok(text.length > 400);
      const found = findQuote(text, QUOTE);
      assert.ok("shown" in found);
      if (found.shown.includes(dutch)) whole++;
      else assert.doesNotMatch(found.shown, /Jan|\bin\b(?! Leeds)|het|Veld/, `${pad}`);
    }
  assert.ok(whole > 0 && whole < 120, `the name is on both sides of the cut: ${whole}`);

  // The small words in their short form.
  for (let pad = 0; pad < 30; pad++) {
    const text = `${SAID.slice(0, -1)} ${"x".repeat(pad + 1)} ${words(325).trim()} for Jan v. d. Berg there ${words(200)}.`;
    assert.doesNotMatch((await erased(text, name)).sentence!, /Jan|v\.|Berg/, `short form, ${pad}`);
  }
});

test("a script without capitals is cut at a comma and nowhere else", async () => {
  const name = "محمد السعيد";
  const filler = "وتخطط الشركة لطرق جديدة في الشمال ".repeat(12);
  for (let pad = 0; pad < 45; pad += 3) {
    const f = await erased(
      `${SAID.slice(0, -1)} ${"x".repeat(pad + 1)} ${filler}قال ${name} ذلك أمس ${filler}.`,
      name,
    );
    isMarked(f, `${pad}`);
  }
  const f = await one(`${SAID.slice(0, -1)} ${filler.trim()}، ${filler}.`);
  assert.match(f.sentence!, /،\.\.\.$/);
  // Georgian letters are small ones by their kind, and no more telling.
  isMarked(
    await one(`${SAID.slice(0, -1)} ${"კომპანია გეგმავს ახალ გზებს ".repeat(20)}.`),
    "Georgian",
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// The sentence as the page writes it

test("a capital that is longer in small letters leaves the sentence as it is, and a short name is erased", async () => {
  const text = "Under Ali Kaya Sample Works opened an office in Leeds.";
  const page = `${text}\nSample Works, İstanbul`;
  isStored(await one(page), text);
  isStored(await one(`İstanbul, İzmir\n${text} İyi.`), text);
  for (const name of ["Ali Kaya", "Ann Poll", "Mark Price"])
    assert.equal(
      (await erased(page.replace("Ali Kaya", name), name)).sentence,
      text.replace("Ali Kaya", "[erased]"),
    );
  // Page and quotation are lowered in the same way.
  const quote = "Sample Works İzmir'de ofis açtı";
  isStored(await one(`Dün ${quote}.`, { quote }), `Dün ${quote}.`);
  const greek = "Η ΕΤΑΙΡΕΙΑ ΤΟΥΣ ΑΝΟΙΞΕ ΓΡΑΦΕΙΟ";
  isStored(await one(`Χθες ${greek} στο Λιντς.`, { quote: greek }), `Χθες ${greek} στο Λιντς.`);
});

test("more characters that are not seen are taken out when research is saved", async () => {
  for (const mark of "\u061c\u2060\u180e\u206a\u206b\u206c\u206d\u206e\u206f") {
    const { brief } = await saved(`Sample ${mark}Works opened an ${mark}office in Le${mark}eds.`, {
      fact: `They opened ${mark}an office`,
      quote: `opened an of${mark}fice in Leeds`,
    });
    const code = mark.codePointAt(0)!.toString(16);
    assert.ok(!JSON.stringify(brief).includes(mark), code);
    const { quote, sentence } = only(brief);
    assert.deepEqual([quote, sentence], [QUOTE, SAID], code);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// What is not stored, and the mark that says so

const off = { named: false };

test("while named contacts are off, a sentence that may name somebody is not stored, and the finding is marked", async () => {
  for (const text of [
    '"We grow," said chief executive Jane Keller, 52, who lives in York with her two children, as Sample Works opened an office in Leeds.',
    "Under Jane Keller Sample Works opened an office in Leeds.",
    "Keller, 52, opened an office in Leeds.",
    "Sample Works opened an office in Leeds, says Keller.",
    "Sample Works opened an office in Leeds under Jan, its new head.",
    "Sample Works opened an office in Leeds (jane.keller@sampleworks.example).",
    "Jane opened an office in Leeds.",
    // A name far away from the quotation, where the cut would leave it out.
    `Sample Works opened an office in Leeds ${words(600).trim()} with Jane Keller.`,
    "افتتحت الشركة opened an office in Leeds.",
    "დღეს opened an office in Leeds.",
  ])
    isMarked(await one(`Sample Works.\n${text}`, off), text);
  const quote = "ein Büro in Leeds eröffnet";
  isMarked(
    await one("Die Firma hat gegen den Rat der Stadt ein Büro in Leeds eröffnet.", {
      quote,
      ...off,
    }),
    "German nouns",
  );
});

test("a person on record with an initial is not left in half in front of the quotation", async () => {
  const o = { ...off, onRecord: "Jane M. Keller" };
  isMarked(await one("Under Jane M. Keller Sample Works opened an office in Leeds.", o), "initial");
  // Small letters all through, so only the record tells.
  isMarked(await one("under jane m. keller the firm opened an office in Leeds.", o), "on record");
});

test("a sentence that adds only the company, a date or an ordinary first word is stored", async () => {
  for (const text of [
    SAID,
    "Sample-Works has opened an office in Leeds, the first in years.",
    "In December the firm opened an office in Leeds after a long search.",
    "On Monday, 3 March 2026, Sample Works opened an office in Leeds.",
    "Im Dezember opened an office in Leeds.",
    "After two failed attempts it opened an office in Leeds.",
  ])
    isStored(await one(text, off), text);
  // The opener counts only where a sentence begins.
  isMarked(await one("Sample Works opened an office in Leeds, as After said.", off), "not first");
});

test("while named contacts are on, a finding about the person keeps the sentence with the names in it", async () => {
  const text = "Under Jane Keller Sample Works opened an office in Leeds.";
  isStored(await one(text, { about: "person" }), text);
  isStored(await one(text, { about: "person", onRecord: "Jane Keller" }), text);
});

test("while named contacts are on, a finding about the company does not get a name with its sentence", async () => {
  const named = "Sample Works opened an office in Leeds, said Managing Director Jane Sample.";
  // The same for a person who may be looked up and for a general mailbox, on record or not.
  for (const o of [{ about: "company" }, { mailbox: true }] as const) {
    isMarked(await one(named, o), "a name");
    isMarked(await one(named, { ...o, onRecord: "Jane Sample" }), "on record");
    // Capitals do not tell these, and the record does: a month, the company's own word, and small letters.
    for (const [onRecord, company, text] of [
      ["April Sample", "Sample Works", "Under April Sample the firm opened an office in Leeds."],
      ["April May", "Sample Works", "Under April May the firm opened an office in Leeds."],
      ["May Keller", "Keller Works", "Under May Keller the firm opened an office in Leeds."],
      ["Jane Keller", "Sample Works", "The firm opened an office in Leeds, says jane keller."],
    ])
      isMarked(await one(text, { ...o, onRecord, company }), text);
    for (const text of [SAID, "In December the firm Sample Works opened an office in Leeds."])
      isStored(await one(text, o), text);
    // Nothing is added to a quotation of the whole sentence.
    isStored(await one(SAID, { ...o, quote: SAID }), SAID);
  }
  // A quotation may name somebody here. The sentence then brings nobody new, unless it names one more.
  const o = { about: "company", quote: "April May opened an office in Leeds" } as const;
  const same = "In December April May opened an office in Leeds.";
  isStored(await one(same, { ...o, onRecord: "April May" }), same);
  const more = "April May opened an office in Leeds with june sample.";
  isStored(await one(more, { ...o, onRecord: "April May" }), more);
  isMarked(await one(more, { ...o, onRecord: "June Sample" }), "one more");
  // Nor when the quotation names somebody else on record.
  const both = { ...o, onRecord: "April May", alsoOnRecord: "June Sample" };
  isMarked(await one(more, both), "one more beside one on record");
});

test("a finding is marked for every reason that keeps its sentence out, and never when the quotation is all of it", async () => {
  isMarked(await one("With help from Linwerk the firm opened an office in Leeds."), "our name");
  for (const quote of [SAID, SAID.slice(0, -1)])
    for (const named of [true, false])
      isStored(await one(`News. ${SAID} It is new.`, { quote, named }), SAID);
  // A quotation of a whole sentence may name somebody. Nothing is added to it.
  const text = "Under Jane Keller Sample Works opened an office in Leeds.";
  isStored(await one(text, { quote: text, ...off }), text);
  // A page without text says nothing about its sentences.
  const unread = await one("");
  assert.deepEqual(["sentence" in unread, "longer" in unread], [false, false]);
});

test("the mark is for the owner, and no model is given it", async () => {
  const { briefView } = await load();
  const { brief, answer } = await saved(
    "Under Jane Keller the firm opened an office in Leeds.",
    off,
  );
  assert.equal(brief.findings[0].longer, true);
  assert.doesNotMatch(JSON.stringify([briefView(brief), answer]), /longer/);
});
