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
async function target(over: Partial<Contact> = {}) {
  const { crm } = await load();
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({ name: `Sample ${n}`, domain, country: "US" });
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
