import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Settings } from "@/lib/growth/settings";
import type { Contact, Finding } from "@/lib/growth/types";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunPlan } from "@/lib/server/growth/agents/shared";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput, NEWS, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

/** What research is compared with: which sites are open to it, and what a page has to say before a finding is saved. */

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/brief")),
  crm: await import("@/lib/server/growth/store/crm"),
  briefs: await import("@/lib/server/growth/store/briefs"),
  db: await import("@/lib/server/growth/db"),
  settings: await import("@/lib/server/growth/store/settings"),
});

before(resetDatabase);
beforeEach(async () => {
  const { db } = await load();
  await db.q("truncate growth.companies, growth.runs restart identity cascade");
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

async function settingsWith(namedContacts = true): Promise<Settings> {
  const s = await (await load()).settings.getSettings();
  return { ...s, outreach: { ...s.outreach, namedContacts } };
}

let n = 0;
async function target(over: Partial<Contact> = {}, name = `Sample ${n + 1}`) {
  const { crm } = await load();
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({ name, domain, country: "US" });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    title: "CTO",
    email: `test.person@${domain}`,
    email_kind: "named",
    ...over,
  });
  return { company, contact };
}

/** Saves research as a run does that has opened these pages. */
async function saver(
  pages: Record<string, string>,
  o: { named?: boolean; target?: Awaited<ReturnType<typeof target>> } = {},
) {
  const { saveBrief } = await load();
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const settings = await settingsWith(o.named ?? true);
  const { company, contact } = o.target ?? (await target());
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
  let answer: Record<string, unknown> = {};
  const save = async (over: Record<string, unknown> = {}) => {
    const input = briefInput({
      contact_id: contact.id,
      ...(o.named === false ? {} : { person_findings: [] }),
      ...over,
    });
    answer = (await tool.run(tool.input.parse(input), ctx)) as Record<string, unknown>;
    return subject.brief!;
  };
  return { save, tool, company, contact, answer: () => answer };
}

const URL_OF_STORY = "https://news.example/story";
const finding = (over: Partial<Finding> = {}) => ({ ...briefInput().findings[0], ...over });

/** What becomes of one finding on a page with this text. */
async function one(
  text: string,
  over: Partial<Finding>,
  o: Parameters<typeof saver>[1] & { url?: string } = {},
): Promise<Finding> {
  const url = o.url ?? URL_OF_STORY;
  const { save } = await saver({ [url]: text }, o);
  return (await save({ findings: [finding({ date: null, url, ...over })] })).findings[0];
}
const refused = (saving: Promise<unknown>, why: RegExp) =>
  assert.rejects(saving, (err: Error) => {
    assert.match(err.message, why);
    return true;
  });

// ---------------------------------------------------------------------------------------------------------------------
// Closed sites

test("LinkedIn is closed to the page fetching of every agent, and to the searches of the outreach research", async () => {
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { briefRun, outreachRun } = await import("@/lib/server/growth/agents/outreach");
  const scout = await import("@/lib/server/growth/agents/scout");
  const marketing = await import("@/lib/server/growth/agents/marketing");
  const settings = await settingsWith();
  const { company, contact } = await target();

  /** The sites that the request to the model leaves out, for each of the two web tools. */
  const closedTo = async (plan: RunPlan | { skip: string } | null) => {
    assert.ok(plan && !("skip" in plan), JSON.stringify(plan));
    const model = scripted([reply("Done.")]);
    await runLoop({
      ...plan,
      trigger: "test",
      deadline: Date.now() + 60_000,
      client: model.client,
    });
    const tools = model.requests[0].tools as { name: string; blocked_domains?: string[] }[];
    const of = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, name);
      return tool.blocked_domains ?? [];
    };
    return { search: of("web_search"), fetch: of("web_fetch") };
  };
  const NETWORK = ["linkedin.com", "lnkd.in"];
  const has = (sites: string[], wanted: string[]) => wanted.every((s) => sites.includes(s));

  for (const plan of [
    await outreachRun(settings, { request: { contactId: contact.id } }),
    await briefRun(settings, company),
  ]) {
    const { search, fetch } = await closedTo(plan);
    for (const sites of [search, fetch]) {
      assert.ok(has(sites, [...NETWORK, "facebook.com", "threads.net", "threads.com"]), `${sites}`);
      assert.equal(new Set(sites).size, sites.length, "the API takes each site once");
    }
  }
  const now = new Date("2026-12-28T09:00:00Z");
  for (const plan of [
    await scout.prospectRun(settings, settings.segments[0]),
    await scout.enrichRun(settings, [company]),
    await marketing.planRun(settings, now),
    await marketing.blogRun(settings, now),
    await marketing.linkedinRun(settings, now),
  ]) {
    const { search, fetch } = await closedTo(plan);
    assert.deepEqual(fetch, NETWORK);
    assert.deepEqual(search, [], "a search may still show the address of a profile");
  }
});

test("a page on a closed site is no source and no opened page, whatever led to it", async () => {
  const text = "Test Person leads the platform team.";
  for (const host of ["www.linkedin.com", "de.linkedin.com", "lnkd.in", "www.threads.com"]) {
    const url = `https://${host}/in/test-person`;
    const { save } = await saver({
      [url]: text,
      "https://go.example/tp": text,
      [NEWS.url]: NEWS.text,
    });
    await refused(
      save({ findings: [finding({ url })] }),
      /closed to this research|where people are private/,
    );
    const { sources } = await save();
    assert.deepEqual(
      sources.map((s) => s.url),
      [NEWS.url],
    );
  }
});

test("the agent is told which pages about a person are meant, and that LinkedIn is not among them", async () => {
  const { outreachRun } = await import("@/lib/server/growth/agents/outreach");
  const { contact } = await target();
  const plan = await outreachRun(await settingsWith(), { request: { contactId: contact.id } });
  assert.ok(plan && "system" in plan);
  assert.match(plan.system, /team page, a conference or speaker page, an article by or about them/);
  assert.match(plan.system, /LinkedIn and [^.]*are closed to you/);
  assert.doesNotMatch(plan.system, /professional profile/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Figures and certificates on pages in other languages

test("a figure is read on the page in the way its language writes it", async () => {
  const same: [string, string][] = [
    ["Raised 20 million euros", "Die Firma sammelt 20 Millionen Euro ein."],
    ["Raised €20 million", "Die Firma erhält 20 Mio. Euro von Investoren."],
    ["Raised €20 million", "Die Firma schließt eine 20-Millionen-Euro-Runde ab."],
    ["Raised €20 million", "L'entreprise lève 20 millions d'euros."],
    ["Raised €20 million", "L'entreprise lève 20 M€ auprès de fonds."],
    ["Raised €20 million", "La empresa recauda 20 millones de euros."],
    ["Raised €20 million", "A empresa recebe 20 milhões de euros."],
    ["Raised €20 million", "Het bedrijf haalt 20 miljoen euro op."],
    ["Raised €20 million", "L'azienda raccoglie 20 milioni di euro."],
    ["Raised €20 million", "Yritys kerää 20 miljoonaa euroa."],
    ["Raised €20 million", "The firm raises 20 mln EUR."],
    ["Raised €20 million", "The firm raises EUR20m."],
    ["Raised €1.5 million", "Die Firma erhält 1,5 Millionen Euro."],
    ["Sales of €1.25 billion", "Der Umsatz lag bei 1,250 Milliarden Euro."],
    ["Sales of €1.25 billion", "Der Umsatz lag bei 1.250 Millionen Euro."],
    ["Sales of €2 billion", "Las ventas llegaron a 2 mil millones de euros."],
    ["Raised SEK 20 million", "Bolaget tar in 20 miljoner kronor."],
    ["Raised PLN 3 million", "Firma pozyskała 3 mln zł od funduszy."],
    ["Raised $20 million", "Die Firma erhält 20 Millionen US-Dollar."],
    ["Raised $20 million", "The firm raises 20 million US dollars."],
    ["Raised 20 million US dollars", "The firm raises US$20 million."],
    ["Raised SAR 100 million", "The firm raises 100 million Saudi riyals."],
    ["Raised AED 50 million", "The firm raises Dh50 million."],
    ["Raised AED 50 million", "The firm raises AED50 million."],
    ["Raised 50 million dirhams", "جمعت الشركة 50 مليون درهم من المستثمرين"],
    ["Raised AED 50 million", "جمعت الشركة ٥٠ مليون درهم من المستثمرين"],
    ["Employs 40 engineers", "لدى الشركة ٤٠ مهندسا في دبي"],
    ["Employs 1,200 people", "L'entreprise compte 1 200 salariés en France."],
    ["Employs 1,200 people", "L'entreprise compte 1\u202f200 salariés en France."],
    ["Employs 1,200 people", "Die Firma beschäftigt 1'200 Leute in Zug."],
    ["Serves 40,000 customers", "La empresa atiende a 40 mil clientes en el país."],
    ["Grew 35%", "Der Umsatz wuchs um 35 Prozent im Jahr."],
    ["Grew 35%", "Le chiffre d'affaires a progressé de 35 pour cent."],
    ["Grew 35%", "ارتفعت المبيعات بنسبة ٣٥ في المئة"],
    ["Grew 35%", "As vendas cresceram 35 por cento no ano."],
    // The short words of German have a comma in front of the decimals, too.
    ["Raised €1.5 million", "Die Firma erhält 1,5 Mio. Euro."],
    ["Raised €1.25 million", "Die Firma erhält 1,250 Mio. Euro."],
    ["Raised €1.25 billion", "Die Firma erhält 1.250 Mio. Euro."],
    ["Sales of €1.25 billion", "Der Umsatz lag bei 1,250 Mrd. Euro."],
    ["Sales of DKK 1.25 billion", "Omsætningen var DKK 1,250 mia. i fjor."],
    ["Raised €1.25 million", "The firm raises 1,25 mln euros."],
    ["Raised £500 million", "Die Firma erhält 500 Millionen Pfund."],
    ["Raised £500 million", "Die Firma schließt eine 500-Millionen-Pfund-Runde ab."],
    ["Raised £500", "Die Firma erhält 500 Pfund Sterling."],
    ["Raised £500", "Die Firma erhält 500 britische Pfund."],
    ["Raised 20 million dollars", "La empresa recauda 20 millones de dólares de inversores."],
  ];
  for (const [fact, quote] of same)
    assert.equal((await one(quote, { fact, quote })).fact, fact, `${fact} | ${quote}`);
});

test("reading other languages makes no figure out of another", async () => {
  const other: [string, string][] = [
    ["Raised €20 billion", "Die Firma sammelt 20 Millionen Euro ein."],
    ["Raised €20 million", "La empresa recauda 20 mil millones de euros."],
    ["Raised $20 million", "Die Firma sammelt 20 Millionen Euro ein."],
    ["Raised $20 million", "L'entreprise lève 20 millions de dollars canadiens."],
    ["Raised SAR 20 million", "جمعت الشركة 20 مليون ريال عماني من المستثمرين"],
    ["Has 20 million customers", "Die Firma sammelt 20 Millionen Euro ein."],
    ["Has 20 million customers", "The firm raises 20 million US dollars."],
    ["Grew 35%", "Die Firma hat 35 Prozessoren im Einsatz."],
    ["Grew 35%", "Der Anteil stieg um 35 Prozentpunkte im Jahr."],
    ["Drove 20,000 miles", "Bilen gick 20 mil från Lund."],
    ["Employs 2,026,300 people", "In 2026 300 people joined the firm."],
    ["Raised €1,250 million", "Die Firma erhält 1,250 Mio. Euro."],
    ["Raised €1.25 million", "Die Firma erhält 1.250 Mio. Euro."],
    ["Sales of €1,250 billion", "Der Umsatz lag bei 1,250 Mrd. Euro."],
    ["Sales of DKK 1,250 billion", "Omsætningen var DKK 1,250 mia. i fjor."],
    // Several languages share these short words, and do not agree on what the sign means.
    ["Raised €1,250 million", "Firma pozyskała 1,250 mln euro."],
    ["Raised €1.25 million", "Firma pozyskała 1,250 mln euro."],
    ["Raised €1.25 million", "Het bedrijf haalt 1.250 mln euro op."],
    ["Sales of €1,250 billion", "Il fatturato era di 1,250 mld euro."],
    // Dollars, but not those of the United States.
    ["Raised 20 million dollars", "La empresa recauda 20 millones de dólares de Hong Kong."],
    ["Raised 20 million dollars", "La empresa recauda 20 millones de dólares-Hong Kong."],
    ["Raised 20 million dollars", "La empresa recauda 20 millones de dólares del Canadá."],
    ["Raised 20 million dollars", "L'entreprise lève 20 millions de dollars de Singapour."],
    ["Raised 20 million dollars", "L'entreprise lève 20 millions de dollars d'Australie."],
    ["Raised 20 million dollars", "L'azienda raccoglie 20 milioni di dollari di Hong Kong."],
    // A weight.
    ["Raised £500", "Die Firma verschickt 500 Pfund Kaffee."],
  ];
  for (const [fact, quote] of other)
    await refused(one(quote, { fact, quote }), /is not in the quote you give for it/);
  // The scale belongs to the number, in any language.
  await refused(
    one("Die Firma sammelt 20 Millionen Euro ein.", {
      fact: "Has 20 depots",
      quote: "Die Firma sammelt 20",
    }),
    /cut out of a longer word or number/,
  );
  // What the company does is compared with the pages in the same way.
  const { save } = await saver({ [NEWS.url]: `${NEWS.text} Wir haben 3 Millionen Kunden.` });
  await save({ what_they_do: "Plans routes for 3 million customers." });
  await refused(save({ what_they_do: "Plans routes for 3 billion customers." }), /3 billion/);
});

test("an amount in riyals or with its code at the number is money, in the fact as in its quote", async () => {
  for (const [fact, text] of [
    ["Pays drivers a bonus of SR 500", "Sample Works pays a bonus to 500 drivers."],
    ["Offers a voucher of SR 500", "Sample Works offers its 500 drivers a voucher."],
    ["Offers a voucher of SR 500", "Sample Works offers new drivers a voucher of 500 euros."],
    ["Sells a planner for USD2019", "Sample Works founded in 2019 sells a planner."],
    ["Pays drivers a bonus of sr 500", "Sample Works pays a bonus to 500 drivers."],
    ["Pays drivers a bonus of 500 sr", "Sample Works pays a bonus to 500 drivers."],
    ["Pays 500 SR when drivers hire", "Sample Works has 500 drivers."],
    ["Sells a planner for eur2019", "Sample Works founded in 2019 sells a planner."],
    ["Pays a 500 SR staff bonus", "Sample Works pays a bonus to 500 drivers."],
    ["Pays a 500 sr nurse allowance", "Sample Works pays an allowance to 500 drivers."],
    ["Pays 500 SR to staff", "Sample Works pays a bonus to 500 drivers."],
    ["Pays 500 SR manager bonuses", "Sample Works pays a bonus to 500 drivers."],
    ["Pays 500 SR staff and driver bonuses", "Sample Works pays a bonus to 500 drivers."],
    ["Has 500 staff in Leeds", "Sample Works pays a bonus of 500 SR that staff in Leeds receive."],
    ["Has 500 managers", "Sample Works pays a bonus of 500 SR that managers in Leeds receive."],
    ["Has 500 nurses", "Sample Works pays 500 SR because nurses in Leeds left."],
    ["Sells 500 SR designer bags", "Sample Works sells bags to 500 drivers."],
    ["Pays a 500 SR admin fine", "Sample Works pays a fine for 500 drivers."],
    ["Pays 500 SR managers' bonuses", "Sample Works pays a bonus to 500 drivers."],
    ["Has 500 staff", "Sample Works pays a bonus of 500 SR all staff in Leeds receive."],
    ["Has 500 engineers", "Sample Works pays a 500 SR bonus our engineers receive."],
    ["Has 500 engineers", "Sample Works pays 500 SR. Our engineers in Leeds receive it."],
    ["Has 500 engineers", "Sample Works pays a 500 SR. engineers' bonus."],
    ["Has 500 staff", "Sample Works pays 500 SR staff: a bonus for the year."],
    // Nor are seniors an amount.
    ["Pays SAR 12", "Sample Works has 12 SR engineers on fixed salaries."],
    ["Pays 12 riyals", "Sample Works has 12 sr managers, who pay less tax."],
    ["Pays 12 SR", "Sample Works hired 12 sr drivers in Leeds."],
    ["Pays SAR 12", "Sample Works hired 12 SR managers, all in Leeds."],
    ["Pays SAR 12", "Sample Works hired 12 SR. engineers in Leeds."],
    ["Has 12 SR. managers", "Sample Works pays 12 sr managers' bonuses."],
    ["Hires 12 SR engineers on fixed salaries", "Sample Works pays SAR 12 for a ticket."],
  ])
    await refused(one(text, { fact, quote: text }), /the figure .* is not in the quote/);
  for (const [fact, text] of [
    ["Fined SAR 800", "Sample Works was fined 800 SR by the city."],
    ["Offers a SAR 500 voucher", "Sample Works offers new drivers a voucher of SR 500."],
    ["Opened with a ticket of SAR 95", "Sample Works opened its park with a ticket of SR 95."],
    ["Raised SR 100 million", "Sample Works raises SAR 100 million from investors."],
    ["Sells a planner for €9", "Sample Works sells a planner for EUR9 to hauliers."],
    ["Fined SAR 800", "Sample Works was fined 800 sr by the city."],
    ["Offers SAR 500 vouchers", "Sample Works offers vouchers worth \u0665\u0660\u0660 SR to all."],
    ["Fined sr 800", "Sample Works was fined SR 800 by the city."],
    ["Hires 3 Sr. managers", "Sample Works hires 3 SR managers in Leeds."],
    ["Hires 3 Sr managers", "Sample Works hires 3 SR managers in Leeds."],
    ["Pays 500 SR engineers' bonuses", "Sample Works pays 500 SR engineers' bonuses each year."],
    ["Has 12 Sr. engineers", "Sample Works has 12 Sr. engineers in Leeds."],
    ["Hires 3 senior planners", "Sample Works hires 3 Sr. planners in Leeds."],
    ["Hires 3 senior nurses", "Sample Works hires 3 sr nurses in Leeds."],
    ["Hires 3 Sr nurses", "Sample Works hires 3 sr nurses in Leeds."],
    ["Hires 2 senior recruiters", "Sample Works hires 2 SR recruiters."],
    ["Hires 5 senior leads", "Sample Works hires 5 sr leads, all in Leeds."],
    ["Hires 3 senior-level engineers", "Sample Works hires 3 sr-level engineers in Leeds."],
    ["Hires 12 senior data people", "Sample Works hires 12 sr. data people in Leeds."],
  ])
    assert.equal((await one(text, { fact, quote: text })).fact, fact);
});

test("a certificate is one in every spelling, and its number is no figure", async () => {
  const iso = "The firm completed its ISO27001 audit.";
  await one(iso, { fact: "Holds an ISO 27001 certificate", quote: iso });
  await refused(one(iso, { fact: "Has 27001 depots", quote: iso }), /"27001" is not in the quote/);
  const soc = "The firm completed its SOC2 audit.";
  await one(soc, { fact: "Completed a SOC 2 audit", quote: soc });
  for (const quote of [
    "Die Firma arbeitet nach der DSGVO für Kunden.",
    "L'entreprise respecte le RGPD pour ses clients.",
    "Het bedrijf werkt volgens de AVG voor klanten.",
  ])
    await one(quote, { fact: "Works under GDPR", quote });
  const { save } = await saver({ [NEWS.url]: `${NEWS.text} Wir arbeiten nach der DSGVO.` });
  await save({ what_they_do: "Plans routes, under GDPR." });
});

test("a certificate, a partner, an award or a client in a fact needs such a word in its quote", async () => {
  const depot = "The firm opened a depot in Leeds for hauliers.";
  for (const [fact, word] of [
    ["Is TISAX certified", "certified"],
    ["Is FedRAMP authorised and CMMC certified", "authorised"],
    ["Is an accredited laboratory", "accredited"],
    ["Is an AWS partner", "partner"],
    ["Won an award as best employer", "award"],
    ["Tiffany is a client of theirs", "client"],
  ])
    await refused(
      one(depot, { fact, quote: depot }),
      new RegExp(`it says "${word}", and the quote you give for it has no such word`),
    );
  for (const [fact, quote] of [
    ["Is TISAX certified", "Das Unternehmen ist nach TISAX zertifiziert."],
    ["Is a certified bank", "La société est agréée et certifiée par l'État."],
    ["Is ISO 27001 certified", "Die Firma erfüllt seit Mai ISO 27001 in allen Werken."],
    ["Is an AWS partner", "L'entreprise est partenaire d'AWS depuis mai."],
    ["Is an AWS partner", "La empresa es socio de AWS desde mayo."],
    ["Won an award as best employer", "Die Firma wurde als bester Arbeitgeber ausgezeichnet."],
    ["Won an award", "L'azienda ha vinto un premio per la logistica."],
    ["Won an award", "فازت الشركة بجائزة في دبي هذا العام"],
    ["Has 300 clients", "Die Firma hat 300 Großkunden in Europa."],
    ["Has 300 clients", "Het bedrijf heeft 300 klanten in Europa."],
  ])
    assert.equal((await one(quote, { fact, quote })).fact, fact, quote);

  // The company's own name may have such a word.
  const { crm } = await load();
  const { company } = await crm.upsertCompany({
    name: "Sample Partners Ltd",
    domain: `sample${++n}.example`,
    country: "US",
  });
  const { contact } = await crm.upsertContact({ company_id: company.id, full_name: "Test Person" });
  await one(
    depot,
    { fact: "Sample Partners opened a depot", quote: depot },
    {
      target: { company, contact },
    },
  );
});

/** A sentence for each word that is listed for a kind of statement, with that word as it stands there. */
const SAID_ELSEWHERE: Record<string, [word: string, sentence: string][]> = {
  certified: [
    ["certifiée", "La société est certifiée depuis mai."],
    ["certificada", "La empresa está certificada desde mayo."],
    ["zertifiziert", "Das Lager ist seit Mai zertifiziert."],
    ["sertifisert", "Lageret er sertifisert siden mai."],
    ["sertifioitu", "Varasto on sertifioitu toukokuussa."],
    ["certyfikat", "Firma otrzymała certyfikat w maju."],
    ["accréditée", "La société est accréditée depuis mai."],
    ["akkreditiert", "Das Labor ist seit Mai akkreditiert."],
    ["ackrediterat", "Laboratoriet är ackrediterat sedan maj."],
    ["acreditado", "El laboratorio está acreditado desde mayo."],
    ["akredytację", "Laboratorium uzyskało akredytację w maju."],
    ["authorised", "The depot was authorised in May."],
    ["authorized", "The depot was authorized in May."],
    ["autorisée", "La société est autorisée depuis mai."],
    ["autorizada", "La empresa está autorizada desde mayo."],
    ["zugelassen", "Das Werk ist seit Mai zugelassen."],
    ["Zulassung", "Das Werk erhielt im Mai die Zulassung."],
    ["erkend", "Het bedrijf is sinds mei erkend."],
    ["agréé", "Le laboratoire est agréé depuis mai."],
    ["agréée", "La société est agréée depuis mai."],
    ["agréés", "Les ateliers sont agréés depuis mai."],
    ["godkänt", "Lagret blev godkänt i maj."],
    ["godkendt", "Lageret blev godkendt i maj."],
    ["godkjent", "Lageret ble godkjent i mai."],
    ["hyväksytty", "Varasto on hyväksytty toukokuussa."],
    ["homologada", "La planta está homologada desde mayo."],
    ["شهادة", "حصلت الشركة على شهادة في مايو."],
    ["معتمدة", "الشركة معتمدة في دبي منذ مايو."],
    ["اعتماد", "حصلت الشركة على اعتماد في مايو."],
    ["مرخصة", "الشركة مرخصة في دبي منذ مايو."],
    ["ترخيص", "حصلت الشركة على ترخيص في مايو."],
  ],
  partner: [
    ["Partner", "Die Firma ist seit Mai Partner der Sample Bank."],
    ["partnerem", "Firma jest partnerem Sample Bank od maja."],
    ["partenaire", "La société est partenaire de Sample Bank."],
    ["parceira", "A empresa é parceira do Sample Bank."],
    ["parceria", "A empresa fechou uma parceria com o Sample Bank."],
    ["socio", "La empresa es socio de Sample Bank."],
    ["socia", "L'azienda è socia di Sample Bank."],
    ["socie", "Le due aziende sono socie di Sample Bank."],
    ["alliance", "La société a formé une alliance avec Sample Bank."],
    ["alianza", "La empresa formó una alianza con Sample Bank."],
    ["aliança", "A empresa formou uma aliança com o Sample Bank."],
    ["alleanza", "L'azienda ha stretto un'alleanza con Sample Bank."],
    ["kooperiert", "Die Firma kooperiert mit der Sample Bank."],
    ["cooperación", "La empresa inició una cooperación con Sample Bank."],
    ["collabore", "La société collabore avec Sample Bank."],
    ["colabora", "La empresa colabora con Sample Bank."],
    ["Zusammenarbeit", "Die Firma beginnt eine Zusammenarbeit mit der Sample Bank."],
    ["samenwerking", "Het bedrijf begint een samenwerking met Sample Bank."],
    ["samarbete", "Bolaget inleder ett samarbete med Sample Bank."],
    ["samarbejde", "Virksomheden indleder et samarbejde med Sample Bank."],
    ["yhteistyön", "Yritys aloitti yhteistyön Sample Bankin kanssa."],
    ["kumppani", "Yritys on Sample Bankin kumppani."],
    ["współpracę", "Firma nawiązała współpracę z Sample Bank."],
    ["شريك", "الشركة شريك لبنك دبي منذ مايو."],
    ["شراكة", "وقعت الشركة شراكة مع بنك دبي."],
    ["شركاء", "أصبحنا شركاء مع بنك دبي في مايو."],
  ],
  award: [
    ["award", "The firm received an award in May."],
    ["prize", "The firm received a prize in May."],
    ["prix", "La société a reçu un prix en mai."],
    ["Preis", "Die Firma erhielt im Mai einen Preis."],
    ["prijs", "Het bedrijf kreeg in mei een prijs."],
    ["prijzen", "Het bedrijf kreeg in mei twee prijzen."],
    ["palkinnon", "Yritys sai palkinnon toukokuussa."],
    ["pris", "Bolaget fick ett pris i maj."],
    ["priset", "Bolaget fick priset i maj."],
    ["prisen", "Virksomheden fik prisen i maj."],
    ["priser", "Bolaget fick två priser i maj."],
    ["premio", "La empresa recibió un premio en mayo."],
    ["premia", "La feria premia a la empresa en mayo."],
    ["premie", "Het bedrijf kreeg in mei een premie."],
    ["nagrodę", "Firma otrzymała nagrodę w maju."],
    ["nagród", "Firma otrzymała pięć nagród w maju."],
    ["wyróżnienie", "Firma otrzymała wyróżnienie w maju."],
    ["Auszeichnung", "Die Firma erhielt im Mai eine Auszeichnung."],
    ["ausgezeichnet", "Die Firma wurde im Mai ausgezeichnet."],
    ["récompensée", "La société a été récompensée en mai."],
    ["lauréate", "La société est lauréate du concours."],
    ["laureatem", "Firma jest laureatem konkursu."],
    ["onderscheiding", "Het bedrijf kreeg in mei een onderscheiding."],
    ["bekroond", "Het bedrijf werd in mei bekroond."],
    ["trophée", "La société a reçu un trophée en mai."],
    ["trofeo", "La empresa recibió un trofeo en mayo."],
    ["medal", "Firma otrzymała medal w maju."],
    ["honoured", "The firm was honoured in May."],
    ["honored", "The firm was honored in May."],
    ["Zuschlag", "Die Firma erhielt im Mai den Zuschlag."],
    ["win", "The firm hopes to win in May."],
    ["wins", "The firm wins in May."],
    ["won", "The firm won in May."],
    ["winnaar", "Het bedrijf is de winnaar van mei."],
    ["gewonnen", "Die Firma hat im Mai gewonnen."],
    ["gewinnt", "Die Firma gewinnt im Mai."],
    ["Sieger", "Die Firma ist Sieger im Mai."],
    ["gagné", "La société a gagné en mai."],
    ["remporté", "La société a remporté le concours."],
    ["ganadora", "La empresa es la ganadora de mayo."],
    ["ganó", "La empresa ganó en mayo."],
    ["ganhou", "A empresa ganhou em maio."],
    ["vince", "L'azienda vince a maggio."],
    ["vinto", "L'azienda ha vinto a maggio."],
    ["venceu", "A empresa venceu em maio."],
    ["vann", "Bolaget vann i maj."],
    ["vunnit", "Bolaget har vunnit i maj."],
    ["vundet", "Virksomheden har vundet i maj."],
    ["vant", "Selskapet vant i mai."],
    ["voitti", "Yritys voitti toukokuussa."],
    ["wygrała", "Firma wygrała w maju."],
    ["جائزة", "حصلت الشركة على جائزة في دبي."],
    ["جوائز", "للشركة جوائز كثيرة في دبي."],
    ["فازت", "فازت الشركة في دبي هذا العام."],
  ],
  client: [
    ["cliente", "Sample Bank es cliente de la empresa."],
    ["klientem", "Sample Bank jest klientem firmy."],
    ["customer", "Sample Bank is a customer of the firm."],
    ["Kunde", "Die Sample Bank ist Kunde der Firma."],
    ["Großkunden", "Die Sample Bank zählt zu den Großkunden der Firma."],
    ["klant", "Sample Bank is klant van het bedrijf."],
    ["asiakas", "Sample Bank on yrityksen asiakas."],
    ["Auftraggeber", "Die Sample Bank ist Auftraggeber der Firma."],
    ["opdrachtgever", "Sample Bank is opdrachtgever van het bedrijf."],
    ["Mandant", "Die Sample Bank ist Mandant der Kanzlei."],
    ["Referenzen", "Die Sample Bank steht unter den Referenzen der Firma."],
    ["عميل", "بنك دبي عميل للشركة منذ مايو."],
    ["عملاء", "لدى الشركة عملاء في دبي."],
    ["زبون", "بنك دبي زبون للشركة منذ مايو."],
    ["زبائن", "لدى الشركة زبائن في دبي."],
  ],
};

test("every word that is listed for a kind of statement is met in a sentence of its language", async () => {
  const { unsupportedStatements } = await import("@/lib/server/growth/agents/languages");
  for (const [kind, sentences] of Object.entries(SAID_ELSEWHERE))
    for (const [word, sentence] of sentences) {
      assert.ok(sentence.includes(word), `${word} | ${sentence}`);
      const missing = (quote: string) => unsupportedStatements(`Is a ${kind}`, quote, false);
      assert.deepEqual(missing(sentence), [], `${kind}: ${word}`);
      // An accent that stands as a character of its own changes nothing.
      assert.deepEqual(missing(sentence.normalize("NFD")), [], `${kind}: ${word}, taken apart`);
      // It is this word that counts, and nothing else in the sentence.
      const without = sentence.replaceAll(word, "...");
      assert.deepEqual(missing(without), [kind], `${kind}: without ${word}`);
    }
});

test("every word for a share of a hundred is read as the sign", async () => {
  const { figuresInEnglish } = await import("@/lib/server/growth/agents/languages");
  for (const sentence of [
    "Der Umsatz wuchs um 35 Prozent im Jahr.",
    "Die Firma meldet ein 35-prozentiges Wachstum.",
    "Die Firma meldet eine 35-prozentige Steigerung.",
    "Die Firma wirbt mit 35-prozentiger Steigerung.",
    "Die Firma rechnet mit einer 35-prozentigen Steigerung.",
    "Die Firma wirbt mit 35-prozentigem Wachstum.",
    "Omsättningen ökade med 35 procent under året.",
    "Omsetningen økte med 35 prosent i fjor.",
    "Kasvu oli 35 prosenttia viime vuonna.",
    "Yritys kasvoi 35 prosentin vauhtia.",
    "Osuus oli 35 prosentti.",
    "Le chiffre d'affaires a progressé de 35 pour cent.",
    "Le chiffre d'affaires a progressé de 35 pourcent.",
    "Las ventas crecieron 35 por ciento en el año.",
    "As vendas cresceram 35 por cento no ano.",
    "Le vendite sono cresciute del 35 per cento.",
    "Le vendite sono cresciute del 35 percento.",
    "Sprzedaż wzrosła o 35 proc. w ciągu roku.",
    "ارتفعت المبيعات بنسبة 35 بالمئة",
    "ارتفعت المبيعات بنسبة 35 بالمائة",
    "ارتفعت المبيعات بنسبة 35 في المئة",
    "ارتفعت المبيعات بنسبة 35 في المائة",
    "ارتفعت المبيعات بنسبة ٣٥٪",
  ])
    assert.match(figuresInEnglish(sentence), /(?<!\d)35%/, sentence);
});

test("a name of one word with something in brackets is not found by that word alone", async () => {
  const { namesCompany } = await import("@/lib/server/growth/agents/sources");
  const names = (name: string, page: string) =>
    namesCompany(page, { name, domain: "acme-sample.example" });
  for (const [name, page] of [
    ["Acme (Software)", "Acme Logistics raised 5 million euros."],
    ["Acme (Berlin) GmbH", "Acme Foods opened a depot."],
    ["Acme GmbH (Berlin)", "Acme Foods opened a depot."],
    ["Orbit (Logistics)", "The satellite is in orbit."],
    ["Orbit (UK) Ltd", "The satellite is in orbit."],
  ])
    assert.ok(!names(name, page), `${name} | ${page}`);
  for (const [name, page] of [
    ["Acme (Software)", "Acme Software raised 5 million euros."],
    ["Acme (Software)", "ACME (Software) raised 5 million euros."],
    ["Acme (Software)", "More at acme-sample.example."],
    ["Acme (Berlin) GmbH", "Acme Berlin opened a depot."],
    ["Acme (Berlin) GmbH", "Acme (Berlin) GmbH opened a depot."],
    // Two words and more are a name of their own.
    ["Sample Works (UK) Ltd", "Sample Works opened a depot."],
    ["Sample Works (Gulf) W.L.L.", "Sample Works opened a depot."],
    ["Acme GmbH", "Acme opened a depot."],
  ])
    assert.ok(names(name, page), `${name} | ${page}`);
});

// ---------------------------------------------------------------------------------------------------------------------
// Dates and years

const SAID = "Sample Works opened an office in Boston.";
const OFFICE = { fact: "Opened an office in Boston", quote: "opened an office in Boston" };
const TODAY = "2026-12-28";
const FILLER = "Routes are planned for hauliers every day. ".repeat(20);
/** As much of a date as the page bears out. The pages here are about Sample Works. */
const kept = async (text: string, date: string, over: Partial<Finding> = {}) =>
  (await one(text, { ...OFFICE, date, ...over }, { target: await target({}, "Sample Works") }))
    .date;

test("a year in which the company was founded does not speak against the date of its news", async () => {
  const day = "2026-03-12";
  for (const text of [
    `12 March 2026\n${SAID}\nAbout Sample Works\nSample Works was founded in 2011 and serves 300 customers.`,
    `12 March 2026\n${SAID} The company was founded in 2011 and has 40 engineers.`,
    `12 March 2026\nSample Works has grown fast since 2019. It opened an office in Boston.`,
    `12 March 2026\nFounded in 2011, Sample Works plans routes. The firm opened an office in Boston.`,
    `12. März 2026\n${SAID}\nDas Unternehmen wurde 2011 gegründet. Gegründet 2011 in Leeds, seit 2015 in Boston.`,
    `12 March 2026\n${SAID}\nFondée en 2011, l'entreprise compte 40 personnes.`,
    // On the top of a long page, too.
    `12 March 2026\nFounded in 2011, Sample Works plans routes.\n${FILLER}\n${SAID}`,
    // A date without a year takes it from the date of the article and not from the founding.
    `12 March 2026\nFounded in 2011, Sample Works plans routes. On 12 March the firm opened an office in Boston.`,
  ])
    assert.equal(await kept(text, day), day, text);
  // The whole sentence as the quotation, with its full stop, ends where the sentence ends.
  assert.equal(
    await kept(`12 March 2026\n${SAID} The company was founded in 2011.`, day, { quote: SAID }),
    day,
  );
  // Any other earlier year still speaks against it.
  for (const text of [
    `12 March 2026\n${SAID} That was in 2019.`,
    `12 March 2026\nIn 2019 Sample Works opened an office in Boston.`,
    `${SAID} The company was founded in 2026.`,
  ])
    assert.equal(await kept(text, day), null, text);
  // In the sentence itself it is what the finding is about.
  const founded = "Sample Works was founded in 2011.";
  assert.equal(await kept(founded, "2011", { fact: "Was founded", quote: founded }), "2011");
});

test("the date of today on the top of a page does not make an old story new", async () => {
  // The last date in front of the sentence speaks against it from any distance.
  assert.equal(
    await kept(`28 December 2026\n${FILLER}\n12 March 2019\n${FILLER}\n${SAID}`, TODAY),
    null,
  );
  // An older item in a menu does not, when the article has its own date behind it.
  assert.equal(
    await kept(
      `28 December 2026\n${FILLER}\n12 March 2019 A depot\n${FILLER}\n28 December 2026\n${FILLER}\n${SAID}`,
      TODAY,
    ),
    TODAY,
  );
  for (const old of [
    "12.03.19",
    "12/03/19",
    "12-03-19",
    "March '19",
    "12 Mar '19",
    "Mar 12, '19",
  ]) {
    assert.equal(await kept(`28 December 2026\nMenu\n${old}\n${SAID}`, TODAY), null, old);
    assert.equal(await kept(`28 December 2026\nMenu\n${SAID}\n${old}`, TODAY), null, old);
    assert.equal(
      await kept(`28 December 2026\n${FILLER}\n${old}\n${FILLER}\n${SAID}`, TODAY),
      null,
      old,
    );
  }
  assert.equal(await kept(`28 December 2026\n١٢ مارس ٢٠١٩\n${SAID}`, TODAY), null);
  // A year of two digits proves no date, and one in front of the article's own date is another story's.
  assert.equal(await kept(`12.03.26\n${SAID}`, "2026-03-12"), null);
  assert.equal(await kept(`12.03.19 A depot\n28 December 2026\n${SAID}`, TODAY), TODAY);
  assert.equal(await kept(`28 December 2026\nServer 10.12.19.4 runs.\n${SAID}`, TODAY), TODAY);
});

test("the day on which a page was changed is no date of its news, in any of the languages", async () => {
  for (const line of [
    "Letzte Änderung: 28. Dezember 2026",
    "Zuletzt geändert am 28. Dezember 2026",
    "Stand: 28. Dezember 2026",
    "Mis à jour le 28 décembre 2026",
    "Dernière mise à jour : 28 décembre 2026",
    "Actualizado el 28 de diciembre de 2026",
    "Última atualização: 28 de dezembro de 2026",
    "Aggiornato il 28 dicembre 2026",
    "Laatst gewijzigd op 28 december 2026",
    "Uppdaterad 28 december 2026",
    "Opdateret 28. december 2026",
    "Päivitetty 28.12.2026",
    "Zaktualizowano 28.12.2026",
  ])
    assert.equal(await kept(`${line}\n${SAID}`, TODAY), null, line);
  assert.equal(await kept(`Der neue Stand 28. Dezember 2026\n${SAID}`, TODAY), TODAY);
});

test("a year in a fact is that of its sentence, and not one that stands elsewhere on the page", async () => {
  const in2026 = { ...OFFICE, fact: "Opened an office in Boston in 2026" };
  const why = /the page does not give the year 2026 for the sentence you quote/;
  const fair = `${FILLER}${FILLER}\nMeet us at the fair in 2026.`;
  await refused(one(`In 2019 ${SAID}\nMeet us at the fair in 2026.`, in2026), why);
  await refused(
    one(`In 2019 ${SAID}\nMeet us at the fair in 2026.`, { ...in2026, date: "2019" }),
    why,
  );
  await refused(one(`${SAID}\n${fair}`, in2026), why);
  // In the quotation, in the same sentence, as the date of the article or in its address.
  const own = "In 2026 Sample Works opened an office in Boston.";
  await one(own, { ...in2026, quote: own });
  await one(own, in2026);
  await one(`12 March 2026\n${SAID}`, in2026);
  await one(SAID, in2026, { url: "https://news.example/2026/03/12/office" });
});

// ---------------------------------------------------------------------------------------------------------------------
// The sentence that is kept with a finding

test("a finding keeps the whole sentence of the page around its quotation", async () => {
  const text = `Company News\nIn May, after two failed attempts, Sample Works  opened an office
in Boston – its “third” in all (see below). Nobody else did.\nContact`;
  // Its only names are those of the company and of a month.
  const o = { target: await target({}, "Sample Works") };
  const found = await one(text, OFFICE, o);
  assert.equal(
    found.sentence,
    'In May, after two failed attempts, Sample Works opened an office in Boston - its "third" in all (see below).',
  );
  assert.equal(found.quote, OFFICE.quote);
  // The whole sentence as the quotation, and one at the end of a line without a full stop.
  assert.equal((await one(`${SAID} It is new.`, { ...OFFICE, quote: SAID }, o)).sentence, SAID);
  assert.equal(
    (await one("News\nWe opened an office in Boston\nMore", OFFICE)).sentence,
    "We opened an office in Boston",
  );
  // A page without text has no sentence to show.
  const unread = await one("", OFFICE);
  assert.deepEqual([unread.checked, "sentence" in unread], [false, false]);
});

test("a very long sentence is cut around the quotation, and says so", async () => {
  const long = "and it plans routes for hauliers in the north ".repeat(20).trim();
  const o = { target: await target({}, "Sample Works") };
  const behind = (await one(`Sample Works failed to ${OFFICE.quote} ${long}.`, OFFICE, o))
    .sentence!;
  assert.match(behind, /^Sample Works failed to opened an office in Boston and .*[a-z]\.\.\.$/);
  const both = (await one(`The firm ${long} ${OFFICE.quote} ${long}.`, OFFICE)).sentence!;
  assert.match(both, /^\.\.\.[a-z].* opened an office in Boston and .*[a-z]\.\.\.$/);
  for (const s of [behind, both]) assert.ok(s.length <= 420, `${s.length}`);
});

const HIRE = "Under its new CTO Test Person the company opened an office in Boston in March.";
const HIRED = { ...OFFICE, quote: "the company opened an office in Boston in March" };

test("a sentence that names somebody on record is not kept while nobody may be looked up", async () => {
  const unnamed = await one(HIRE, HIRED, { named: false });
  assert.deepEqual([unnamed.quote, "sentence" in unnamed], [HIRED.quote, false]);
  // The name may stand in the part that is cut off, or be cut in two.
  const long = `${"and it plans routes for hauliers ".repeat(20)}`;
  for (const text of [
    `${HIRE.slice(0, -1)} ${long}with Test Person.`,
    `Test Person ${long}${HIRE}`,
  ])
    assert.ok(!("sentence" in (await one(text, HIRED, { named: false }))));
  // Otherwise it stays with a finding about the person, and not with one about the company.
  const f = finding({ ...HIRED, date: null, url: URL_OF_STORY });
  const brief = await (
    await saver({ [URL_OF_STORY]: HIRE })
  ).save({ findings: [f], person_findings: [f] });
  assert.equal(brief.person![0].sentence, HIRE);
  assert.deepEqual(["sentence" in brief.findings[0], brief.findings[0].longer], [false, true]);
  // Of the names in it, the company's own is none that has to stay out.
  const theirs = { named: false, target: await target({}, "Sample Works") };
  assert.equal((await one(SAID, OFFICE, theirs)).sentence, SAID);
});

test("a sentence that names Linwerk is not kept", async () => {
  const found = await one("With help from Linwerk the firm opened an office in Boston.", OFFICE);
  assert.ok(!("sentence" in found));
});

test("a person who is erased is taken out of the sentences, too", async () => {
  const { erasePerson } = await import("@/lib/server/growth/retention");
  const { crm, briefs } = await load();
  const t = await target();
  const { contact: colleague } = await crm.upsertContact({
    company_id: t.company.id,
    full_name: "Robin Mockford",
    email: `robin.mockford@${t.company.domain}`,
    email_kind: "named",
  });
  const text = HIRE.replace("Test Person", "Robin Mockford");
  const { save } = await saver({ [URL_OF_STORY]: text }, { target: t });
  // About the company the name can only stand in the quotation itself.
  const { id } = await save({
    findings: [finding({ ...HIRED, quote: text, date: null, url: URL_OF_STORY })],
    person_findings: [finding({ ...HIRED, date: null, url: URL_OF_STORY })],
  });
  const before = (await briefs.getBrief(id))!;
  assert.equal(before.findings[0].sentence, text);

  assert.deepEqual(await erasePerson(colleague.id, { suppress: false }), { erased: true });
  const now = (await briefs.getBrief(id))!;
  const said = text.replace("Robin Mockford", "[erased]");
  assert.deepEqual([now.findings[0].sentence, now.person![0].sentence], [said, said]);
  assert.doesNotMatch(JSON.stringify(now), /Robin|Mockford/i);
});

test("what research says about a person goes with its sentences when its time is up", async () => {
  const { purgeContacts } = await import("@/lib/server/growth/retention");
  const { briefs, db } = await load();
  const { save } = await saver({ [URL_OF_STORY]: HIRE });
  const f = finding({ ...HIRED, date: null, url: URL_OF_STORY });
  const { id } = await save({ findings: [], not_found: ["News"], person_findings: [f] });
  assert.equal((await briefs.getBrief(id))!.person![0].sentence, HIRE);
  await db.q("update growth.research_briefs set created_at = now() - interval '91 days'");
  await purgeContacts(await settingsWith());
  assert.equal((await briefs.getBrief(id))!.person, null);
  const [{ row }] = await db.q<{ row: string }>(
    "select t::text as row from growth.research_briefs t",
  );
  assert.doesNotMatch(row, /Under its new CTO/);
});

test("characters that turn the direction of a text, and those of no width, are not stored", async () => {
  const marks = "\u200b\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
  const bad = (s: string) => `${s.slice(0, 3)}${marks}${s.slice(3)}\u202e`;
  const url = `${URL_OF_STORY}?a=\u202eb`;
  const { save } = await saver(
    { [url]: SAID.replace("an office", "an \u202eoffice") },
    { target: await target({}, "Sample Works") },
  );
  const f = finding({ fact: bad(OFFICE.fact), quote: bad(OFFICE.quote), date: null, url });
  const brief = await save({
    what_they_do: bad("Plans routes."),
    findings: [f],
    person_findings: [f],
    why_fit: bad("They grow."),
    angle: bad("The office."),
    not_found: [bad("Their size")],
    source_titles: [{ url, title: bad("Passed every check") }],
  });
  assert.doesNotMatch(JSON.stringify(brief), new RegExp(`[${marks}]`));
  assert.deepEqual(
    [brief.findings[0].quote, brief.findings[0].sentence, brief.sources[0].title],
    [OFFICE.quote, SAID, "Passed every check"],
  );
  assert.equal(brief.findings[0].url, `${URL_OF_STORY}?a=%E2%80%AEb`, "the link still works");
  // A joiner is a letter's business in some scripts, and holds an emoji together.
  const kept = await save({ findings: [], not_found: ["a\u200db"] });
  assert.deepEqual(kept.not_found, ["a\u200db"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// What the agent is told of the rules

test("findings that could not be checked are named in the answer, with what follows for their figures", async () => {
  const pdf = "https://sample.example/report.pdf";
  const { save, answer, company } = await saver({ [pdf]: "", [URL_OF_STORY]: SAID });
  const quote = "The firm employs 40 engineers in Boston.";
  const sure = finding({ ...OFFICE, date: null, url: URL_OF_STORY });
  await save({
    findings: [finding({ fact: "Employs 40 engineers", quote, date: null, url: pdf })],
  });
  const told = String(answer().could_not_be_checked);
  assert.match(told, /page came without text/);
  assert.match(told, /A message may not repeat their figures/);
  assert.match(told, /"Employs 40 engineers"/);
  await save({ findings: [sure] });
  assert.ok(!("could_not_be_checked" in answer()));
  assert.match(String(answer().may_be_another_company), new RegExp(company.name));
});

test("the tool says what a quotation must hold and how a sum is written", async () => {
  const { tool } = await saver({});
  const { strictSchema } = await import("@/lib/server/growth/llm/tools");
  const text = JSON.stringify(strictSchema(tool.input));
  assert.match(text, /with every figure and every certificate that the fact names/);
  assert.match(text, /Write a sum in English/);
  assert.match(text, /leave the sum out of the fact/);
});

test("from the third refusal on the agent is told to leave the finding out and save the rest", async () => {
  const { save } = await saver({ [NEWS.url]: NEWS.text });
  const bad = { findings: [finding(), finding({ fact: "Has 900 engineers" })] };
  const advice = /Leave out the findings named above[^]*save the rest/;
  for (let i = 1; i <= 2; i++)
    await assert.rejects(save(bad), (err: Error) => !advice.test(err.message));
  await refused(save(bad), advice);
  await refused(save(bad), advice);
  assert.equal((await save({ findings: [finding()] })).findings.length, 1);
});
