import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput } from "./fake-model";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

/*
 * Which date a page bears out for a sentence on it. The dangerous mistake is an old story under the date of today: it
 * looks like news, and is a reason to write again. A right date that is dropped costs less.
 */

const COMPANY = { name: "Sample Works", domain: "sampleworks.example" };
const SAID = "Sample Works opened an office in Boston.";
const QUOTE = "opened an office in Boston";
const TODAY = "2026-12-28";
const DAY = "2026-03-12";
/** The top of a page that shows today's date to everybody, whatever stands below it. */
const HEAD = "28 December 2026\nMenu News Contact\n";
/** More than lies between a sentence and a date that is near it. */
const FILLER = "Routes are planned for hauliers every day. ".repeat(20);

async function borne(
  text: string,
  date = TODAY,
  o: { url?: string; company?: typeof COMPANY; quote?: string } = {},
) {
  const { dateOnPage, findQuote } = await import("@/lib/server/growth/agents/sources");
  const found = findQuote(text, o.quote ?? QUOTE);
  assert.ok(!("problem" in found), "the sentence is on the page");
  return dateOnPage(date, found, o.url ?? "https://news.example/story", o.company ?? COMPANY);
}

test("an old year behind since, began or established speaks against today's date, unless the company is meant", async () => {
  for (const beside of [
    "Work there began in 2019.",
    "Operations started in 2019.",
    "It has been open to customers since 2019.",
    "The office was established in 2019.",
    "Der Standort ist seit 2019 in Betrieb.",
    "Le bureau est ouvert depuis 2019.",
    "Le bureau a été créé en 2019.",
    "Het kantoor is open sinds 2019.",
    "La oficina está abierta desde 2019.",
    "L'ufficio è aperto dal 2019.",
    "Kontoret har varit öppet sedan 2019.",
    "Kontoret har været åbent siden 2019.",
    // Something of the company's is not the company.
    "The company's office there has been open since 2019.",
    "Sample Works' office there has been open since 2019.",
    "The office of the company has been open since 2019.",
    "Das Büro des Unternehmens besteht seit 2019.",
    "Le bureau de la société est ouvert depuis 2019.",
    // The company is named in the sentence before, and not in this one.
    "Sample Works is glad. It has been open since 2019.",
  ]) {
    assert.equal(await borne(`${HEAD}${SAID} ${beside}`), null, beside);
    assert.equal(await borne(`${HEAD}${beside} ${SAID}`), null, `in front: ${beside}`);
  }
  assert.equal(await borne(`${HEAD}Since 2019 we are in America, too. ${SAID}`), null);
});

test("a year that is said of the company itself is its age, and no date of its news", async () => {
  for (const beside of [
    "Sample Works has grown fast since 2019.",
    "Sample-Works began in 2011 with two vans.",
    "The company was established in 2011.",
    "The firm started in 2011 with two vans.",
    "Founded by two hauliers, it has planned routes since 2011.",
    "Das Unternehmen plant seit 2011 Routen.",
    "Die Firma plant seit 2011 Routen.",
    "Die Firma wurde 2011 gegründet.",
    "L'entreprise planifie des tournées depuis 2011.",
    "La société, créée en 2011, compte 40 personnes.",
    "Fondée en 2011, elle compte 40 personnes.",
    "Het bedrijf plant routes sinds 2011.",
    "La empresa planifica rutas desde 2011.",
    "A empresa planeja rotas desde 2011.",
    "L'azienda pianifica percorsi dal 2011.",
    "Företaget har planerat rutter sedan 2011.",
    "Virksomheden har planlagt ruter siden 2011.",
    "Selskapet har planlagt ruter siden 2011.",
  ]) {
    assert.equal(await borne(`12 March 2026\n${SAID} ${beside}`, DAY), DAY, beside);
    assert.equal(await borne(`12 March 2026\n${beside} ${SAID}`, DAY), DAY, `in front: ${beside}`);
  }
  // Under another name nobody knows whose age it is, and the date is dropped.
  const other = { company: { name: "Mock Freight", domain: "mockfreight.example" } };
  const grown = `12 March 2026\n${SAID} Sample Works has grown fast since 2019.`;
  assert.equal(await borne(grown, DAY, other), null);
});

test("a full stop inside a name or a date does not hide whose year it is", async () => {
  for (const [name, beside] of [
    ["Sample Works", "Sample Works Ltd. has grown since 2011."],
    ["Sample Works", "Sample Works, Inc. was established in 2011."],
    ["Sample Works", "Sample Works Pty. Ltd. has grown since 2011."],
    ["Sample Works B.V.", "Sample Works B.V. has grown since 2011."],
    ["Sample Works GmbH & Co. KG", "Die Sample Works GmbH & Co. KG plant seit 2011 Routen."],
    ["J. Sample & Sons Ltd", "J. Sample & Sons has grown since 2011."],
    ["Sample Works", "The company, based in St. Ives, has grown since 2011."],
    ["Sample Works", "Sample Works, led by Dr. Mock, was established in 2011."],
    ["Sample Works", "Sample Works, led by Prof. Dr. Mock, was established in 2011."],
    ["Sample Works", "Sample Works said on Dec. 29 that it has grown since 2011."],
    ["Sample Works", "Die Firma teilte am 29. 12. 2026 mit, dass sie seit 2011 Routen plant."],
    // A name with an "'s" of its own.
    ["Mock's Bakery", "Mock's Bakery has grown since 2011."],
    ["Mock\u2019s, Inc.", "Mock\u2019s was established in 2011."],
    // Other short ends of a name, and more than one of them.
    ["Mock Bros.", "Mock Bros. has grown since 2011."],
    ["Mock Bros. Ltd", "Mock Bros. Ltd. has grown since 2011."],
    ["Mock Mfg. Co.", "Mock Mfg. Co. has grown since 2011."],
    ["Mock Mfg. Corp.", "Mock Mfg. Corp. has grown since 2011."],
    ["Mock & Assoc.", "Mock & Assoc. has grown since 2011."],
    ["Mock Intl.", "Mock Intl. was established in 2011."],
    ["Mock & Cie.", "Mock & Cie. has grown since 2011."],
    ["Sample Works Sp. z o.o.", "Sample Works Sp. z o.o. has grown since 2011."],
    ["Sample Works Sdn. Bhd.", "Sample Works Sdn. Bhd. has grown since 2011."],
    ["Sample Works", "Sample Works plc. has grown since 2011."],
    ["Sample Works", "Sample Works LLC. has grown since 2011."],
    ["Sample Works", "Sample Works LLP. has grown since 2011."],
    ["Sample Works", "Sample Works Lda. has grown since 2011."],
    ["Sample Works", "Sample Works Ltda. has grown since 2011."],
    ["Sample Works", "Sample Works Kft. has grown since 2011."],
    ["Sample Works", "Sample Works Zrt. has grown since 2011."],
    ["Sample Works", "Sample Works Nyrt. has grown since 2011."],
    // What is said of a company right behind its name.
    ["Sample Works, Inc.", "Sample Works, Inc. (NYSE: SMPL) has grown since 2011."],
    ["Sample Works Ltd", "Sample Works Ltd. (Leeds) has grown since 2011."],
    ["Sample Works Ltd", "Sample Works Ltd. - established in 2011 - plans routes."],
    ["Sample Works", "The company (Sample Works Ltd.) has grown since 2011."],
    ["Sample Works", "Sample Works (formerly Mock Inc.) has grown since 2011."],
    ["Sample Works", '"Sample Works Ltd." has grown since 2011.'],
    // Two letters that belong together, and a first letter in front of a name with a short end.
    ["Sample Works", "Sample Works e. K. plant seit 2011 Routen."],
    ["Sample Works S. A.", "Sample Works S. A. grandit depuis 2011."],
    ["Sample Works", "Die Firma, z. B. in Leeds, plant seit 2011 Routen."],
    ["J. Mock Bros.", "J. Mock Bros. has grown since 2011."],
    ["J. K. Mock", "J. K. Mock has grown since 2011."],
    ["Sample Works", "Sample Works Ltd. (Leeds) - part of Mock - has grown since 2011."],
    // A number.
    ["Sample Works", "Die Firma hat ca. 40 Leute seit 2011."],
    ["Sample Works Ltd", "Sample Works Ltd (No. 12345) has grown since 2011."],
    ["Sample Works", "Die Firma ist die Nr. 1 seit 2011."],
  ]) {
    const company = { name, domain: "sampleworks.example" };
    assert.equal(await borne(`${HEAD}${SAID} ${beside}`, TODAY, { company }), TODAY, beside);
  }

  // The sentence behind such a name is another one, and what belongs to the company is not the company.
  for (const [name, beside] of [
    ["Sample Works", "It is with Sample Works Ltd. The office has been open since 2019."],
    ["Sample Works", "Sample Works is in Mock St. Work there began in 2019."],
    ["Sample Works", "Sample Works is in St. The office has been open since 2019."],
    ["Sample Works", "sample works plans routes. the office has been open since 2019."],
    ["Sample Works", "Sample Works Ltd.'s office has been open since 2019."],
    ["Sample Works", "Sample Works Ltd's office has been open since 2019."],
    ["Sample Works", "Sample Works (UK) Ltd.'s office has been open since 2019."],
    ["Mock's Bakery", "Mock's Bakery's office has been open since 2019."],
    ["Mock Bros.", "It is with Mock Bros. The office has been open since 2019."],
    ["Mock Bros.", "Mock Bros.' office has been open since 2019."],
    ["Sample Works", "It is with Sample Works LLC. Work there began in 2019."],
    ["Sample Works", "The company says no. Work there began in 2019."],
    ["Sample Works", "It is with Sample Works Ltd. (The office has been open since 2019.)"],
    ["Sample Works", "It is with Sample Works Ltd. - The office has been open since 2019."],
    ["Sample Works", "It is with Sample Works Ltd. - the office has been open since 2019."],
    ["Sample Works", "It is with Sample Works Ltd. (Leeds) - the office has been open since 2019."],
    ["Sample Works", "It is with Sample Works Ltd. (see map) The office has been open since 2019."],
    ["Sample Works", "It is with Sample Works Ltd. (Leeds) Work there began in 2019."],
    ["Sample Works", "It is with Sample Works Ltd. (Work there began in 2019)"],
    ["Sample Works", "It is with Sample Works (Mock Ltd.) The office has been open since 2019."],
    ["J. Mock Bros.", "It is with J. Mock Bros. The office has been open since 2019."],
    ["Sample Works", "It is with Sample Works Ltd. Co-workers have been there since 2019."],
  ]) {
    const company = { name, domain: "sampleworks.example" };
    assert.equal(await borne(`${HEAD}${SAID} ${beside}`, TODAY, { company }), null, beside);
  }
});

test("the founding year of the sentence beside it is not the story's own, whatever name stands between", async () => {
  const quote = "opened an office in Boston with Mock Ltd";
  const said = `Sample Works ${quote}.`;
  for (const [text, q] of [
    [`${said} The firm was founded in 2011.`, quote],
    [`${said} The firm was founded in 2011.`, `${quote}.`],
    [`${said} Founded in 2011, Sample Works has 40 people.`, "opened an office in Boston"],
    [`Sample Works, founded in 2011 as Mock Ltd. ${SAID}`, QUOTE],
    [`Founded in 2011, the firm bought Mock Inc. ${SAID}`, QUOTE],
    [`the firm was founded in 2011. sample works ${QUOTE}.`, QUOTE],
  ])
    assert.equal(await borne(`${HEAD}${text}`, TODAY, { quote: q }), TODAY, `${text} | ${q}`);
});

test("a last-changed line with an old date speaks against today's date", async () => {
  for (const line of [
    "Last updated: 12 March 2019",
    "Zuletzt aktualisiert: 12. März 2019",
    "Letzte Änderung: 12.03.2019",
    "Letzte Änderung: 12.03.19",
    "Stand: 12. März 2019",
    "Mis à jour le 12 mars 2019",
    "Bijgewerkt op 12 maart 2019",
    "Actualizado el 12 de marzo de 2019",
    "Ostatnia aktualizacja: 12 marca 2019",
  ]) {
    assert.equal(await borne(`${HEAD}${line}\n${SAID}`), null, line);
    assert.equal(await borne(`${line}\n${HEAD}${SAID}`), null, `above the head: ${line}`);
    assert.equal(await borne(`${HEAD}${SAID}\n${line}`), null, `behind: ${line}`);
    // Far from the sentence, where only the top of the page speaks for the date.
    assert.equal(await borne(`${HEAD}${line}\n${FILLER}\n${SAID}`), null, `at the top: ${line}`);
    assert.equal(
      await borne(`${HEAD}${FILLER}\n${line}\n${FILLER}\n${SAID}`),
      null,
      `far in front: ${line}`,
    );
    // It speaks against the date in an address, too.
    const url = "https://news.example/2026/12/28/office";
    assert.equal(await borne(`${line}\n${SAID}`, TODAY, { url }), null, `address: ${line}`);
  }
  // Only as far as it goes: a page last changed in May can tell of March, and not of December.
  assert.equal(await borne(`12 March 2026\nUpdated 2 May 2026\n${SAID}`, DAY), DAY);
  assert.equal(await borne(`${HEAD}Updated 2 May 2026\n${SAID}`), "2026");
});

test("a last-changed line proves no date, lends no year and hides no other date", async () => {
  assert.equal(await borne(`Updated 28 December 2026\n${SAID}`), null);
  // It is not the nearest date in front of the sentence, nor the first one behind it.
  assert.equal(await borne(`12 March 2026\nUpdated 28 December 2026\n${SAID}`, DAY), DAY);
  assert.equal(await borne(`${SAID}\nUpdated 28 December 2026\n12 March 2026`, DAY), DAY);
  // Nor the last one in front of it, at any distance.
  const far = `${HEAD}${FILLER}\n12 March 2019\nUpdated 28 December 2026\n${FILLER}\n${SAID}`;
  assert.equal(await borne(far), null);
  // The year of "12 March" is that of the head, and of nothing where only an update line has one.
  assert.equal(
    await borne(`5 May 2026\nUpdated 1 June 2027\n12 March\n${SAID}`, "2027-03-12"),
    null,
  );
  assert.equal(await borne(`Updated 28 December 2026\n12 March\n${SAID}`, DAY), null);
  assert.equal(await borne(`5 May 2026\nUpdated 12 March\n${SAID}`, DAY), "2026");
});

test("a date is read whole wherever it stands, and not as one of 2020 where the part that counts ends", async () => {
  for (let far = 270; far <= 310; far++) {
    const gap = "x".repeat(far);
    for (const line of ["Stand: 12.03.2026", "12.03.2026"])
      assert.equal(await borne(`12 March 2026\n${SAID}\n${gap} ${line}`, DAY), DAY, `${far}`);
    assert.equal(
      await borne(`12 March 2026 ${gap} Stand: 12.03.2026 ${FILLER}\n${SAID}`, DAY),
      DAY,
      `at the top: ${far}`,
    );
  }
});

test("a date behind 'related' is another story's, and does not count at all", async () => {
  assert.equal(await borne(`12 March 2026\nRelated: a depot, 1 May 2019\n${SAID}`, DAY), DAY);
  assert.equal(await borne(`12 March 2026\nRelated: a depot, 01.05.19\n${SAID}`, DAY), DAY);
  assert.equal(await borne(`Related: a depot, 12 March 2026\n${SAID}`, DAY), null);
});

test("more ways to say when a page was changed are known", async () => {
  for (const [today, old] of [
    ["Stand 28.12.2026", "Stand 12.03.2019"],
    ["Preise, Stand 28. Dezember 2026", "Preise, Stand 12. März 2019"],
    ["Zuletzt bearbeitet: 28.12.2026", "Zuletzt bearbeitet: 12.03.2019"],
    ["Dernière modification : 28 décembre 2026", "Dernière modification : 12 mars 2019"],
    ["Última modificación: 28 de diciembre de 2026", "Última modificación: 12 de marzo de 2019"],
    ["Data aktualizacji: 28 grudnia 2026", "Data aktualizacji: 12 marca 2019"],
    ["Last edited 28 December 2026", "Last edited 12 March 2019"],
    ["Last revised: 28 December 2026", "Last revised: 12 March 2019"],
  ]) {
    assert.equal(await borne(`${today}\n${SAID}`), null, today);
    assert.equal(await borne(`${HEAD}${old}\n${SAID}`), null, old);
    // The article's own date in front of such a line still counts.
    assert.equal(await borne(`12 March 2026\n${today}\n${SAID}`, DAY), DAY, `below: ${today}`);
  }
  // As a word in a sentence "Stand" is something else.
  assert.equal(await borne(`Der neue Stand 28. Dezember 2026\n${SAID}`), TODAY);
});

// ---------------------------------------------------------------------------------------------------------------------

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("an old story under today's date is no reason for a follow-up, and gives a fact no year", async () => {
  const { saveBrief } = await import("@/lib/server/growth/agents/brief");
  const { upsertCompany, upsertContact } = await import("@/lib/server/growth/store/crm");
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { q } = await import("@/lib/server/growth/db");
  const { company } = await upsertCompany({ ...COMPANY, country: "US" });
  const { contact } = await upsertContact({
    company_id: company.id,
    email: `info@${COMPANY.domain}`,
    email_kind: "role",
  });
  const first = await storeEmail({
    contact_id: contact.id,
    company_id: company.id,
    step: 0,
    subject: "Hello",
    body_text: "Hello",
    to_addr: contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    research_brief_id: null,
  });
  await q(
    "update growth.emails set status = 'sent', sent_at = now() - interval '10 days' where id = $1",
    [first.id],
  );
  const settings = await getSettings();
  const today = new Date().toISOString().slice(0, 10);
  const year = today.slice(0, 4);
  const url = "https://news.example/story";

  const save = async (step: number, beside: string, over: Record<string, unknown>) => {
    const subject: Subject = {
      company,
      contact,
      step,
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
    const page = `${today}\nMenu News\n${SAID} ${beside}`;
    const web = { fetched: new Map([[url, page]]), found: new Set() };
    const ctx = { runId: run.id, settings, bump: () => {}, web } as unknown as RunCtx;
    const tool = saveBrief(subject, settings);
    const finding = { fact: "Opened an office in Boston", quote: QUOTE, date: today, url };
    const again = step ? { reason_to_write: "A new office.", reason_from: "research" } : {};
    const input = briefInput({
      contact_id: contact.id,
      findings: [{ ...finding, ...over }],
      ...again,
    });
    await tool.run(tool.input.parse(input), ctx);
    return subject.brief!.findings[0];
  };

  assert.equal((await save(1, "", {})).date, today, "a story of today is a reason");
  assert.equal((await save(1, "Sample Works has grown since 2019.", {})).date, today);
  for (const beside of ["Work there began in 2019.", "It has been open to customers since 2019."]) {
    await assert.rejects(save(1, beside, {}), /Nothing you found is dated after our last email/);
    await assert.rejects(
      save(0, beside, { fact: `Opened an office in Boston in ${year}`, date: null }),
      new RegExp(`the page does not give the year ${year}`),
    );
  }
});
