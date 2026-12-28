import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, Finding } from "@/lib/growth/types";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput, NEWS } from "./fake-model";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

/** What save_brief accepts and refuses. The runs that use it are tested in outreach.test.ts. */

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/brief")),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
  briefs: await import("@/lib/server/growth/store/briefs"),
  db: await import("@/lib/server/growth/db"),
  settings: await import("@/lib/server/growth/store/settings"),
});

before(resetDatabase);
beforeEach(async () => {
  const { db } = await load();
  await db.q(
    "truncate growth.companies, growth.emails, growth.handoffs, growth.runs restart identity cascade",
  );
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

let n = 0;
async function target(over: Partial<Contact> = {}) {
  const { crm } = await load();
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({ name: `Sample ${n}`, domain, country: "GB" });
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

async function settingsWith(namedContacts = true): Promise<Settings> {
  const s = await (await load()).settings.getSettings();
  return { ...s, outreach: { ...s.outreach, namedContacts } };
}

interface Setup {
  target?: { company: Company; contact: Contact | null };
  step?: number;
  named?: boolean;
  pages?: Record<string, string>;
  found?: string[];
}

/** A saver as a run has it, with the pages that run has opened. Null for the reason makes no difference. */
async function saver(o: Setup = {}) {
  const { saveBrief } = await load();
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const settings = await settingsWith(o.named ?? true);
  const { company, contact } = o.target ?? (await target());
  const subject: Subject = {
    company,
    contact,
    step: o.step ?? 0,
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
  const ctx = {
    runId: run.id,
    settings,
    bump: () => {},
    web: {
      fetched: new Map(Object.entries(o.pages ?? { [NEWS.url]: NEWS.text })),
      found: new Set(o.found ?? []),
    },
  } as unknown as RunCtx;
  const tool = saveBrief(subject, settings);
  const shape = Object.keys((tool.input as unknown as { shape: object }).shape);
  /** Goes through the schema first, as the loop does. */
  const save = async (over: Record<string, unknown> = {}) => {
    const input = briefInput({
      ...(contact ? { contact_id: contact.id } : {}),
      ...(shape.includes("person_findings") ? { person_findings: [] } : {}),
      ...over,
    });
    await tool.run(tool.input.parse(input), ctx);
    return subject.brief!;
  };
  return { save, subject, shape, company, contact: contact!, run };
}

/** A page that names the company of the run, which stands in every test here for one about that company. */
const naming = (company: Company, text = NEWS.text) => `${text} ${company.name} runs it.`;

const finding = (over: Partial<Finding> = {}) => ({ ...briefInput().findings[0], ...over });
const refused = (saving: Promise<unknown>, why: RegExp) =>
  assert.rejects(saving, (err: Error) => {
    assert.match(err.message, why);
    return true;
  });

test("research is saved with the pages that were opened, whatever the model lists", async () => {
  const { save, company, contact, run } = await saver({
    pages: { [NEWS.url]: NEWS.text, "https://www.sample.example/about": "We plan routes." },
  });
  const brief = await save({
    source_titles: [
      { url: `${NEWS.url}/`, title: " Company\n news " },
      { url: "https://never-opened.example/", title: "Invented" },
    ],
  });
  assert.deepEqual(brief.sources, [
    { title: "Company news", url: NEWS.url },
    { title: "sample.example", url: "https://www.sample.example/about" },
  ]);
  assert.deepEqual(
    [brief.company_id, brief.contact_id, brief.run_id],
    [company.id, contact.id, run.id],
  );
  assert.deepEqual(brief.findings, [
    { ...finding(), sentence: NEWS.quote, checked: true, unnamed: true },
  ]);
  assert.deepEqual([brief.person, brief.reason_to_write, brief.reason_from], [null, null, null]);
});

test("a page that was redirected is listed once", async () => {
  const { save } = await saver({
    pages: { [NEWS.url]: NEWS.text, "https://n.example/d": NEWS.text },
  });
  const brief = await save({ source_titles: [{ url: "https://n.example/d", title: "Depot" }] });
  assert.deepEqual(brief.sources, [{ title: "Depot", url: NEWS.url }]);
});

test("there is no brief without an opened page", async () => {
  const { save, subject } = await saver({ pages: {}, found: [NEWS.url] });
  await refused(save(), /no page has been opened/);
  assert.equal(subject.brief, null);
});

test("a finding stands on a page of this run, in the words that are quoted", async () => {
  const { save } = await saver({ found: ["https://listed.example/"] });
  const cases: [Partial<Finding>, RegExp][] = [
    [{ url: "https://never.example/" }, /was not opened in this run/],
    [{ url: "https://listed.example/" }, /only listed in search results/],
    [{ quote: "The new depot in Leeds opened with 12 loading docks." }, /not on the page/],
    [{ quote: "Leeds", fact: "A depot in Leeds" }, /too short/],
    [{ quote: "", fact: "A depot in Leeds" }, /too short/],
    [{ fact: "A new depot opened with 40 loading bays" }, /the figure "40" is not in the quote/],
    [{ date: "3 December 2026" }, /is not written as YYYY/],
    [{ date: "2026-13" }, /is not written as YYYY/],
    [{ fact: " " }, /no text/],
  ];
  for (const [over, why] of cases) await refused(save({ findings: [finding(over)] }), why);
  // Another case, line break and dash than on the page is still the same sentence.
  await save({
    findings: [
      finding({ quote: "“the new depot in  Leeds\nopened on 3 December”", fact: "A depot opened" }),
    ],
  });
});

test("all problems are told at once, and a corrected brief is a new row", async () => {
  const { save, subject } = await saver();
  await refused(
    save({
      what_they_do: "Has 900 staff.",
      findings: [finding({ url: "https://never.example/" })],
    }),
    /not opened[^]*"900" in what_they_do is on no page/,
  );
  await save();
  const first = subject.brief!.id;
  await save({ what_they_do: "Runs a depot with 12 loading bays." });
  assert.ok(subject.brief!.id > first);
});

test("a finding is marked when nothing on its page ties it to the company", async () => {
  const quote = "A depot with 12 loading bays opened in Leeds in December 2026.";
  const crm = (await load()).crm;
  const marked = async (
    name: string,
    page: { url?: string; text?: string; also?: Record<string, string> },
    person = false,
  ) => {
    const domain = `sample${++n}.example`;
    const { company } = await crm.upsertCompany({ name, domain, country: "GB" });
    const { contact } = await crm.upsertContact({
      company_id: company.id,
      full_name: "Test Person",
    });
    const url = page.url?.replace("DOMAIN", domain) ?? "https://press.example/1";
    const also = Object.entries(page.also ?? {}).map(([k, v]) => [k.replace("DOMAIN", domain), v]);
    const text = `${(page.text ?? "").replace("DOMAIN", domain)} ${quote}`;
    const { save } = await saver({
      target: { company, contact },
      pages: { ...Object.fromEntries(also.map(([k, v]) => [k, v || text])), [url]: text },
    });
    const found = [finding({ quote, url, date: null })];
    const brief = await save(
      person ? { person_findings: found, findings: [], not_found: ["News"] } : { findings: found },
    );
    const [f] = person ? brief.person! : brief.findings;
    assert.equal(f.checked, true);
    return f.unnamed ?? false;
  };
  const other = { text: "Quite Other Ltd in the news." };
  assert.equal(await marked("Sample Works Ltd", other), true);
  assert.equal(await marked("Sample Works Ltd", other, true), true);
  assert.equal(await marked("Sample Works Ltd", { text: "Samples work." }), true);
  assert.equal(await marked("Sample Works Ltd", { text: "At not-DOMAIN and DOMAIN.other." }), true);
  assert.equal(await marked("Sample Works Ltd", { url: "https://other-DOMAIN/news" }), true);

  // Its own site, a part of it, or a page that its site sends the reader on to.
  assert.equal(await marked("Sample Works Ltd", { url: "https://DOMAIN/news" }), false);
  assert.equal(await marked("Sample Works Ltd", { url: "https://careers.DOMAIN/news" }), false);
  assert.equal(await marked("Sample Works Ltd", { also: { "https://www.DOMAIN/": "" } }), false);
  // Its name, with or without the legal form and however it is joined, or its address.
  for (const text of ["SAMPLE WORKS said:", "The Sample-Works site.", "See www.DOMAIN."])
    assert.equal(await marked("Sample Works Ltd", { text }), false, text);
  assert.equal(await marked("Müster & Söhne GmbH & Co. KG", { text: "Müster & Söhne." }), false);
  assert.equal(await marked("Limited", { text: "Limited opens." }), false);
});

test("a page without text cannot be checked, and the finding says so", async () => {
  const { save } = await saver({ pages: { [NEWS.url]: "" } });
  const brief = await save();
  assert.deepEqual(brief.findings, [{ ...finding(), checked: false }]);
  await refused(
    save({ findings: [finding({ fact: "It has 40 bays" })] }),
    /"40" is not in the quote/,
  );
});

test("a quote is whole words and numbers, and leaves out no denial in front of it", async () => {
  const text = `Contrary to rumours, the company did not
open a second office in Leeds. Today 1,500 engineers work on the planner. The company raised 5.4 million in a seed round.
It raised $20 million later and pays 40% more. No login needed
Products
They run a depot in York`;
  const { save } = await saver({ pages: { [NEWS.url]: text } });
  const quote = (q: string, fact = "News") =>
    save({ findings: [finding({ fact, quote: q, date: null })] });
  await refused(quote("open a second office in Leeds"), /leaves out the "not"/);
  for (const cut of [
    "500 engineers work on the planner",
    "The company raised 5",
    "20 million later and pays",
    "later and pays 40",
    "ompany raised 5.4 million",
    "The company raised 5.4 mill",
  ])
    await refused(quote(cut), /cut out of a longer word or number/);
  for (const whole of [
    "the company did not open a second office in Leeds",
    "Today 1,500 engineers work on the planner.",
    "The company raised 5.4 million",
    "raised $20 million later and pays 40% more",
    // The "No" stands in another line of a menu.
    "They run a depot in York",
  ])
    assert.equal((await quote(whole)).findings[0].checked, true, whole);
  // Once behind a "not" and once without one: the second place proves it.
  const twice = await saver({
    pages: { [NEWS.url]: "They did not open an office. In May they did open an office." },
  });
  await twice.save({
    findings: [finding({ fact: "An office", quote: "open an office", date: null })],
  });
});

test("a figure in words, a currency and a certificate are compared as well", async () => {
  const text =
    "The company plans routes for hauliers. We move 20 million parcels each year. Twelve depots, €3 million in sales. SOC 2 report on request.";
  const { save } = await saver({ pages: { [NEWS.url]: text } });
  const one = (fact: string, quote: string) =>
    save({ findings: [finding({ fact, quote, date: null })] });
  const plans = "The company plans routes for hauliers.";
  const moves = "We move 20 million parcels each year";
  await refused(one("They employ forty engineers", plans), /"forty" is not in the quote/);
  await refused(
    one("They raised twenty million dollars", moves),
    /"twenty million dollars" is not in/,
  );
  await refused(one("They raised $20 million this year", moves), /"\$20 million" is not in/);
  const sales = "Twelve depots, €3 million in sales";
  await refused(one("Sales of $3 million", sales), /"\$3 million" is not in/);
  await refused(one("3 million customers", sales), /"3 million" is not in/);
  await one("They move twenty million parcels", moves);
  await one("12 depots and sales of 3 million euros", sales);

  const does = (what_they_do: string) => save({ what_they_do, findings: [], not_found: ["News"] });
  await refused(
    does("A SaaS firm of two hundred engineers, HIPAA compliant."),
    /"two hundred" in what_they_do[^]*"HIPAA" in what_they_do is on no page/,
  );
  await does("Runs twelve depots and is SOC-2 certified.");

  // A certificate in a fact has to stand in its own quote, and not only somewhere on the page.
  await refused(one("They are HIPAA certified", plans), /"HIPAA" is not in the quote/);
  await refused(one("They hold a SOC 2 report", plans), /"SOC 2" is not in the quote/);
  await one("They have a SOC-2 report", "SOC 2 report on request.");
});

test("a date and a year hold only as far as the page bears them out", async () => {
  const url = "https://news.example/story";
  const of = async (text: string, date: string | null, over: Partial<Finding> = {}, at = url) => {
    const { save } = await saver({ pages: { [at]: text } });
    const quote = "opened an office in Leeds";
    const brief = await save({
      findings: [finding({ fact: "An office opened in Leeds", quote, date, url: at, ...over })],
    });
    return brief.findings[0].date;
  };
  const old = "In May 2019 the firm opened an office in Leeds for its planners.";
  assert.equal(await of(old, "2026-12-20"), null);
  assert.equal(await of(old, "2019-05"), "2019-05");
  assert.equal(await of(old, "2019-05-07"), "2019-05");
  await refused(
    of(old, null, { fact: "They opened an office in December 2026" }),
    /the page does not give the year 2026 for the sentence/,
  );
  assert.equal(
    await of("December 2026. The firm opened an office in Leeds in May 2019.", "2026-12"),
    null,
  );
  const said = "The firm opened an office in Leeds.";
  assert.equal(await of(said, "2026-12-20"), null);
  assert.equal(await of(`${said}\n© 2026 Sample`, "2026"), null);
  await refused(of(`${said}\n© 2026 Sample`, null, { fact: "An office in 2026" }), /year 2026/);
  for (const head of [
    "20 December 2026",
    "December 20, 2026",
    "Dec 20th, 2026",
    "2026-12-20",
    "20.12.2026",
    "12/20/2026",
    "20. Dezember 2026",
    "20 décembre 2026",
  ])
    assert.equal(await of(`${head}\n${said}`, "2026-12-20"), "2026-12-20", head);
  // Far below the head of a long page it still counts, and far from both it does not.
  const filler = "Routes are planned for hauliers every day. ".repeat(30);
  assert.equal(await of(`20 December 2026. ${filler}${said}`, "2026-12-20"), "2026-12-20");
  assert.equal(await of(`${filler}20 December 2026. ${filler}${said}`, "2026-12-20"), null);
  assert.equal(
    await of(`Posted in January 2026. In December the firm ${said.slice(9)}`, "2026-12"),
    null,
    "that was the December before",
  );
  assert.equal(await of(said, "2026-12-20", {}, "https://news.example/2026/12/story"), "2026-12");
  assert.equal(
    await of(said, "2026-12-20", {}, "https://news.example/2026-12-20-leeds"),
    "2026-12-20",
  );
});

test("of several dates the one that belongs to the sentence counts, and an older one speaks against it", async () => {
  const url = "https://news.example/story";
  const said = "The firm opened an office in Leeds.";
  const of = async (text: string, date: string, at = url) => {
    const { save } = await saver({ pages: { [at]: text } });
    const quote = "opened an office in Leeds";
    const brief = await save({ findings: [finding({ fact: "An office", quote, date, url: at })] });
    return brief.findings[0].date;
  };
  const filler = "Routes are planned for hauliers every day. ".repeat(30);
  const [today, old] = ["2026-12-20", "2019-03-12"];
  // Many news sites begin with the date of today, and name other stories and the last change of the page.
  const article = `Sunday, 20 December 2026\nNews\n12 March 2019\n${said}`;
  for (const text of [
    article,
    `20 December 2026\nBy Test Writer, 12 March 2019\n${filler}${said}`,
    `12 March 2019\n${said}\nRelated: 20 December 2026 Another depot`,
    `12 March 2019\n${said}\nLast updated: 20 December 2026`,
    `Updated 20 December 2026, first published 12 March 2019.\n${said}`,
  ]) {
    assert.equal(await of(text, today), null, text);
    assert.equal(await of(text, old), old, text);
  }
  for (const text of [
    `${said}\nRelated: 20 December 2026 Another depot`,
    `${said}\nLast updated: 20 December 2026`,
    // Whether a date stands over its item or under it cannot be told.
    `20 December 2026\n${said}\n12 March 2019`,
    `20 December 2026. ${filler}${said}\n12 March 2019`,
  ])
    assert.equal(await of(text, today), null, text);
  assert.equal(
    await of(`20 December 2026\n${said}`, today, "https://n.example/2019/03/12/a"),
    null,
  );
  // What does not speak against it.
  for (const text of [
    `12 March 2019 A depot opened.\n20 December 2026\n${said}`,
    `20 December 2026\n${said}\nRelated: 12 March 2019 A depot`,
    `20 December 2026\nThe firm, founded in 2018, opened an office in Leeds.`,
    `Posted 20 December 2026\nThe firm opened an office in Leeds that is to grow until 2028.`,
    `${said}\nPublished 20 December 2026`,
  ])
    assert.equal(await of(text, today), today, text);
  assert.equal(await of(`Am 20. Dezember 2026 the firm opened an office in Leeds.`, today), today);
});

test("nothing about Linwerk gets in as a fact about them", async () => {
  const quote = "Linwerk has 150 engineers in Tbilisi.";
  const { save } = await saver({ pages: { [NEWS.url]: `${NEWS.text} ${quote}` } });
  await refused(
    save({ findings: [finding({ fact: "Linwerk has 150 engineers", quote })] }),
    /do not name Linwerk/,
  );
  await refused(
    save({ findings: [finding({ fact: "150 engineers", quote })] }),
    /do not name Linwerk/,
  );
  await refused(save({ what_they_do: "A client of LIN\u00adWERK." }), /do not name Linwerk/);
  assert.ok(await save({ why_fit: "Linwerk could take over the move." }));
});

test("private social sites are no source for a finding", async () => {
  for (const host of ["www.facebook.com", "m.facebook.com", "x.com", "old.reddit.com"]) {
    const url = `https://${host}/sample`;
    const { save } = await saver({ pages: { [url]: NEWS.text } });
    await refused(save({ findings: [finding({ url })] }), /where people are private/);
  }
  // Such a page is no source and no opened page, also when another address led to it.
  const text = "Test Person likes hiking.";
  const only = { "https://www.facebook.com/test.person": text, "https://go.example/tp": text };
  const nothing = { findings: [], not_found: ["Any news"], source_titles: [] };
  const alone = await saver({ pages: only });
  await refused(alone.save(nothing), /only one where people are private/);
  const beside = await saver({ pages: { ...only, [NEWS.url]: NEWS.text } });
  assert.deepEqual(
    (await beside.save(nothing)).sources.map((s) => s.url),
    [NEWS.url],
  );
  const url = "https://netflix.com.example/x.com";
  const { save } = await saver({ pages: { [url]: NEWS.text } });
  await save({ findings: [finding({ url })] });
});

test("without a finding the brief says what was looked for", async () => {
  const { save } = await saver();
  await refused(save({ findings: [], not_found: [" "] }), /There is no finding/);
  const brief = await save({ findings: [], not_found: ["Any news of this year"] });
  assert.deepEqual([brief.findings, brief.not_found], [[], ["Any news of this year"]]);
});

test("a person is looked up only when named people may be written to and one is on record", async () => {
  const person_findings = [finding({ fact: "Leads the platform team", quote: NEWS.quote })];
  const on = await saver();
  assert.equal((await on.save({ person_findings })).person![0].fact, "Leads the platform team");

  const mailbox = await target({
    full_name: null,
    title: null,
    email: `info@box${++n}.example`,
    email_kind: "role",
  });
  for (const o of [{ named: false }, { target: mailbox }]) {
    const { save, shape } = await saver(o);
    assert.ok(!shape.includes("person_findings"), "the tool does not ask for it");
    await assert.rejects(save({ person_findings }), /person_findings/, "and takes none");
    assert.equal((await save()).person, null);
  }
});

test("nobody on record is named in the research while people may not be looked up", async () => {
  const { crm } = await load();
  const sentence = "Tést  Person joined the company as CTO in March.";
  const pages = { [NEWS.url]: `${NEWS.text} ${sentence}` };
  const about = (over: Partial<Finding>) => ({ findings: [finding({ date: null, ...over })] });
  const named = about({ fact: "Test Person joined as CTO", quote: sentence });
  const quoting = about({ fact: "A CTO joined in March", quote: sentence });

  const who = await target();
  const alone = { company: who.company, contact: null };
  for (const o of [{ named: false, target: who }, { target: alone }]) {
    const { save } = await saver({ ...o, pages });
    await refused(save(named), /names a person\. Say what happened at the company/);
    await refused(save(quoting), /its quote names a person/);
    await refused(
      save({ what_they_do: "The firm of TEST PERSON." }),
      /what_they_do names a person/,
    );
    await save({ what_they_do: "Sells test personalisation." });
  }

  // With named people on, a fact about them has its own field, and a quote may name them.
  const { save } = await saver({ target: who, pages });
  await refused(save(named), /goes into person_findings/);
  await save(quoting);
  assert.equal((await save({ person_findings: named.findings })).person!.length, 1);

  // The company bears the name of its founder.
  const { company } = await crm.upsertCompany({
    name: "Test Person Ltd",
    domain: `founder${++n}.example`,
    country: "GB",
  });
  await crm.upsertContact({ company_id: company.id, full_name: "Test Person", email: null });
  const own = await saver({ target: { company, contact: null }, pages });
  await own.save(named);
});

test("nothing is saved for another person, or for one who was erased meanwhile", async () => {
  const { save, contact, subject } = await saver();
  await refused(save({ contact_id: contact.id + 1 }), /This run is for contact/);
  const { erasePerson } = await import("@/lib/server/growth/retention");
  await erasePerson(contact.id, { suppress: true });
  await refused(save(), /were erased/);
  assert.match(subject.closed!, /were erased/);
  assert.equal((await (await load()).db.q("select 1 from growth.research_briefs")).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// The reason for a follow-up

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const dateAgo = (days: number) => ago(days).toISOString().slice(0, 10);

/** Somebody who was sent a first email some days ago, with the research given or with none. */
async function written(
  briefId: number | null,
  t: { company: Company; contact: Contact },
  days = 10,
) {
  const { db } = await load();
  const email = await storeEmail({
    contact_id: t.contact.id,
    company_id: t.company.id,
    step: 0,
    subject: "Hello",
    body_text: "Hello",
    to_addr: t.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    research_brief_id: briefId,
  });
  await db.q("update growth.emails set status = 'sent', sent_at = $2 where id = $1", [
    email.id,
    ago(days),
  ]);
}

const research = { reason_to_write: "A depot opened.", reason_from: "research" };

test("a follow-up needs a reason, and an old finding is none", async () => {
  const { briefs } = await load();
  const t = await target();
  const old = await briefs.addBrief({
    company_id: t.company.id,
    contact_id: t.contact.id,
    what_they_do: "x",
    findings: [
      { ...finding(), quote: "The new depot in Leeds opened on 3 December", checked: true },
    ],
    sources: [{ title: "News", url: NEWS.url }],
  });
  await written(old.id, t);
  const second = "The company hired a head of routing.";
  const { save } = await saver({
    target: t,
    step: 1,
    pages: { [NEWS.url]: naming(t.company, `${NEWS.text} ${second}`) },
  });
  await assert.rejects(save(), /reason_to_write/, "the tool asks for it");
  await refused(save({ ...research, reason_to_write: " " }), /no reason to write again/);
  await refused(save(research), /known when the last email was written/);
  const brief = await save({
    ...research,
    findings: [
      finding(),
      finding({ fact: "They hired a head of routing", quote: second, date: null }),
    ],
  });
  assert.deepEqual([brief.reason_to_write, brief.reason_from], ["A depot opened.", "research"]);
});

test("after an email without research, new means dated after it", async () => {
  const t = await target();
  await written(null, t, 10);
  const quote = "The new depot in Leeds opened with 12 loading bays.";
  const dated = async (date: string | null, onPage = date) => {
    const { save } = await saver({
      target: t,
      step: 1,
      pages: { [NEWS.url]: naming(t.company, `${onPage ?? ""} ${quote}`) },
    });
    return save({ ...research, findings: [finding({ date, quote })] });
  };
  const none = /dated after our last email/;
  await refused(dated(null), none);
  await refused(dated(dateAgo(11)), none);
  await refused(dated(dateAgo(10)), none);
  // The year began before the email, so the finding may be older than it.
  await refused(dated(String(ago(10).getUTCFullYear())), none);
  await refused(dated(dateAgo(-20)), none);
  // A date that the page does not give proves nothing.
  await refused(dated(dateAgo(3), "In May 2019"), none);
  await refused(dated(dateAgo(0), `${dateAgo(0)}\n12 March 2019\n`), none);
  assert.ok(await dated(dateAgo(3)));
});

test("news that may be about another company is no reason to write again", async () => {
  const { briefs, db } = await load();
  const t = await target();
  await written(null, t);
  const quote = `Another firm opened a depot on ${dateAgo(1)}.`;
  const over = {
    ...research,
    findings: [finding({ fact: "A depot opened", quote, date: dateAgo(1) })],
  };
  const pages = { [NEWS.url]: quote };
  const { save } = await saver({ target: t, step: 1, pages });
  const none = /pages that do not name Sample \d+, so it does not count/;
  await refused(save(over), none);
  const old = await briefs.addBrief({
    company_id: t.company.id,
    contact_id: t.contact.id,
    what_they_do: "x",
    findings: [{ ...finding(), checked: true }],
  });
  await db.q("update growth.emails set research_brief_id = $1", [old.id]);
  await refused(save(over), none);
  const named = await saver({
    target: t,
    step: 1,
    pages: { [NEWS.url]: naming(t.company, quote) },
  });
  assert.ok(await named.save(over));
});

test("what stands on a page that could not be read is no reason to write again", async () => {
  const { briefs } = await load();
  const t = await target();
  const over = { ...research, findings: [finding({ date: dateAgo(1) })] };
  const none = /pages that could not be read/;
  await written(null, t);
  const { save } = await saver({ target: t, step: 1, pages: { [NEWS.url]: "" } });
  await refused(save(over), none);
  const old = await briefs.addBrief({
    company_id: t.company.id,
    contact_id: t.contact.id,
    what_they_do: "x",
    findings: [{ ...finding(), quote: "Something else entirely", checked: true }],
    sources: [{ title: "News", url: NEWS.url }],
  });
  const { db } = await load();
  await db.q("update growth.emails set research_brief_id = $1", [old.id]);
  await refused(save(over), none);
});

test("a reason from the thread needs a message of theirs that was read and is no absence note", async () => {
  const { db } = await load();
  const t = await target();
  await written(null, t);
  const { save } = await saver({ target: t, step: 1 });
  const thread = { reason_to_write: "They asked about the audit.", reason_from: "thread" };
  const none = /have not written anything/;
  await refused(save(thread), none);
  await db.q(
    `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, received_at)
     values ($1, $2, 'in', 'inbound', 'Re: Hello', 'Text', 'received', now())`,
    [t.contact.id, t.company.id],
  );
  const read = (as: string | null) =>
    db.q("update growth.emails set classification = $1 where direction = 'in'", [as]);
  await refused(save(thread), none);
  for (const as of ["out_of_office", "bounce"]) {
    await read(as);
    await refused(save(thread), none);
  }
  await read("not_now");
  assert.equal((await save(thread)).reason_from, "thread");
});
