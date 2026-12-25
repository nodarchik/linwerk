import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact } from "@/lib/growth/types";
import type { ModelMessage, ModelRequest } from "@/lib/server/growth/llm/model";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(
    `truncate growth.companies, growth.contacts, growth.suppressions, growth.events, growth.runs, growth.steps, growth.settings, growth.kv
       restart identity cascade`,
  );
});

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/scout")),
  ...(await import("@/lib/server/growth/agents/shared")),
  ...(await import("@/lib/server/growth/llm/loop")),
  ...(await import("@/lib/server/growth/db")),
  crm: await import("@/lib/server/growth/store/crm"),
});

async function settingsWith(
  namedContacts: boolean,
  scout: Partial<Settings["agents"]["scout"]> = {},
): Promise<Settings> {
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const s = await getSettings();
  return {
    ...s,
    outreach: { ...s.outreach, namedContacts },
    agents: { ...s.agents, scout: { ...s.agents.scout, ...scout } },
  };
}

const company = (domain: string, country: string, over: Record<string, unknown> = {}) =>
  call("save_company", {
    name: `Sample ${domain}`,
    domain,
    country,
    city: null,
    industry: "Logistics software",
    size: "51-200",
    legal_form: null,
    legal_form_source: null,
    segment: "scaleup-hiring",
    summary: "Sells route planning software. It is moving to a new platform.",
    signals: [
      {
        type: "hiring",
        detail: "Four roles open",
        url: `https://${domain}/jobs`,
        date: "2026-12-01",
      },
    ],
    fit_score: 80,
    fit_reason: "Hiring ahead of a platform move",
    source_url: `https://${domain}`,
    ...over,
  });

interface Result {
  is_error?: boolean;
  content: string;
}
const resultsIn = (r: ModelRequest) => r.messages.at(-1)!.content as unknown as Result[];

/**
 * Runs the scout against a script and returns the tool results of every turn and what was stored. With `batch` it is a
 * research run on those companies, and what follows the run is done as well.
 */
async function run(settings: Settings, turns: ReturnType<typeof call>[][], batch?: Company[]) {
  const { prospectRun, enrichRun, runLoop, q } = await load();
  const { onDone, ...plan } = batch
    ? await enrichRun(settings, batch)
    : await prospectRun(settings, settings.segments[0]);
  const script: ModelMessage[] = [...turns.map((t) => reply(t)), reply("Done.")];
  const model = scripted(script);
  const result = await runLoop({
    ...plan,
    trigger: "test",
    deadline: Date.now() + 60_000,
    client: model.client,
  });
  assert.equal(result.status, "ok", result.error);
  await onDone?.(result);
  return {
    plan,
    results: model.requests.slice(1).map(resultsIn),
    companies: await q<Company>("select * from growth.companies order by id"),
    contacts: await q<Contact>("select * from growth.contacts order by id"),
  };
}

const box = (id: number, email: string, over: Record<string, unknown> = {}) =>
  call("save_contact", {
    company_id: id,
    email,
    email_source_url: `https://${email.split("@")[1]}/contact`,
    country: null,
    ...over,
  });
const someone = (id: number, over: Record<string, unknown> = {}) =>
  box(id, "test.person@one.example", {
    full_name: "Test Person",
    title: "CTO",
    linkedin_url: "https://www.linkedin.com/in/test-person",
    ...over,
  });

test("with named people switched off the scout stores general mailboxes and no person", async () => {
  const out = await run(await settingsWith(false), [
    [company("one.example", "US"), company("two.example", "IE")],
    [
      // A model that ignores its instructions and sends a person's details all the same.
      box(1, "info@one.example", {
        full_name: "Test Person",
        title: "CTO",
        linkedin_url: "https://www.linkedin.com/in/test-person",
      }),
      box(1, "test.person@one.example"),
      box(1, "jane@one.example"),
      box(1, "careers@one.example"),
      box(2, "info@two.example", { country: "DE" }),
      box(1, "hello@one.example", { country: "DE" }),
    ],
  ]);
  const [saved, contacts] = out.results;
  assert.match(saved[0].content, /Record no person/);
  assert.match(saved[0].content, /neither stored nor written to in any country/);
  assert.deepEqual(
    contacts.map((r) => Boolean(r.is_error)),
    [false, true, true, true, true, true],
  );
  assert.match(contacts[1].content, /counts as a person's address/);
  assert.match(contacts[2].content, /counts as a person's address/);
  assert.match(contacts[3].content, /another purpose/);
  assert.match(contacts[4].content, /Germany is closed/);
  assert.match(contacts[5].content, /Germany is closed/);

  assert.equal(out.contacts.length, 1);
  const [k] = out.contacts;
  assert.equal(k.email, "info@one.example");
  assert.equal(k.email_kind, "role");
  assert.equal(k.email_source, "https://one.example/contact");
  assert.deepEqual([k.full_name, k.first_name, k.title, k.linkedin_url], [null, null, null, null]);

  assert.match(out.plan.system, /People: none/);
  assert.ok(!out.plan.system.includes("LinkedIn profile URL"));
  assert.match(out.plan.task, /then the general mailbox/);
});

test("the email finder is offered only when named people are switched on", async () => {
  const { scoutTools } = await load();
  const before = process.env.HUNTER_API_KEY;
  process.env.HUNTER_API_KEY = "synthetic-key";
  try {
    const names = async (on: boolean) => scoutTools(await settingsWith(on)).map((t) => t.name);
    assert.ok((await names(true)).includes("find_email"));
    assert.deepEqual(await names(false), ["known_companies", "save_company", "save_contact"]);
  } finally {
    if (before === undefined) delete process.env.HUNTER_API_KEY;
    else process.env.HUNTER_API_KEY = before;
  }
});

test("with named people switched on the country decides what is kept", async () => {
  const at = (n: number, domain: string, name: string) =>
    someone(n, {
      email: `${name.toLowerCase().replace(" ", ".")}@${domain}`,
      email_source_url: `https://${domain}/team`,
      full_name: name,
    });
  const out = await run(await settingsWith(true), [
    [company("one.example", "US"), company("two.example", "BE"), company("three.example", "DE")],
    [
      at(1, "one.example", "Test One"),
      at(2, "two.example", "Test Two"),
      at(3, "three.example", "Test Three"),
      someone(1, { email: "jane@one.example", full_name: null }),
      someone(2, { email: "info@two.example", full_name: null, title: null, linkedin_url: null }),
      someone(3, { email: "info@three.example", full_name: null }),
      // The person works in a stricter country than their company.
      someone(1, { email: "test.four@one.example", full_name: "Test Four", country: "IT" }),
    ],
  ]);
  assert.match(out.results[0][0].content, /One or two decision-makers, with a business address/);
  assert.match(out.results[1][3].content, /Give the person's name/);
  assert.equal(out.results[1][5].is_error, true);
  assert.deepEqual(
    out.contacts.map((k) => [k.full_name, k.email, k.email_kind]),
    [
      ["Test One", "test.one@one.example", "named"],
      ["Test Two", null, null],
      ["Test Three", null, null],
      [null, "info@two.example", "role"],
      ["Test Four", null, null],
    ],
  );
});

test("the legal form is stored with its page, and its absence is reported for a British company", async () => {
  const ltd = {
    legal_form: "Private limited company (Ltd)",
    legal_form_source: "https://one.example/legal",
  };
  const out = await run(await settingsWith(false), [
    [
      company("one.example", "GB"),
      company("two.example", "US"),
      company("three.example", "GB", { legal_form: "Ltd" }),
    ],
    [company("one.example", "GB", ltd)],
    [company("one.example", "GB")],
    [company("four.example", "GB", { ...ltd, legal_form: "Sole trader" })],
  ]);
  const [first, second, third, fourth] = out.results;
  assert.match(first[0].content, /may be emailed yet: the company's legal form is not on record/);
  assert.ok(!first[1].content.includes("may be emailed yet"), "only UK law asks for it");
  assert.equal(first[2].is_error, true);
  assert.match(first[2].content, /legal form needs the URL of the page/);
  assert.ok(!second[0].content.includes("may be emailed yet"));
  assert.ok(!third[0].content.includes("may be emailed yet"), "saving again without it keeps it");
  assert.match(fourth[0].content, /Sole trader/);
  assert.deepEqual(
    out.companies.map((c) => [c.domain, c.legal_form, c.legal_form_source]),
    [
      ["one.example", ltd.legal_form, ltd.legal_form_source],
      ["two.example", null, null],
      ["four.example", "Sole trader", ltd.legal_form_source],
    ],
  );
  assert.match(out.plan.system, /Companies House/);
});

test("a corrected legal form does not keep the page of the old one", async () => {
  const { crm } = await load();
  const save = (legal_form: string | null, legal_form_source: string | null) =>
    crm
      .upsertCompany({ name: "One", domain: "one.example", legal_form, legal_form_source })
      .then(({ company: c }) => [c.legal_form, c.legal_form_source]);
  assert.deepEqual(await save("Ltd", "https://one.example/a"), ["Ltd", "https://one.example/a"]);
  assert.deepEqual(await save("Ltd", null), ["Ltd", "https://one.example/a"]);
  assert.deepEqual(await save("LLP", null), ["LLP", null]);
});

test("what an agent is told about a country never allows named people while the setting is off", async () => {
  const { approachFor } = await load();
  const on = await settingsWith(true);
  const off = await settingsWith(false);
  for (const country of ["US", "GB", "IE", "FR", "FI", "BE", "SE"]) {
    assert.equal(approachFor(country, { settings: off }).email, "role_only", country);
    assert.equal(approachFor(country).email, "role_only", "without settings it counts as off");
  }
  assert.equal(approachFor("US", { settings: on }).email, "named");
  assert.equal(approachFor("BE", { settings: on }).email, "role_only");
  assert.equal(approachFor("US", { settings: on, company: "BE" }).email, "role_only");
  assert.equal(approachFor("US", { settings: on, company: null }).email, "none");
  for (const country of ["DE", "IT", "ZZ", null]) {
    for (const settings of [on, off])
      assert.equal(approachFor(country, { settings }).email, "none");
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Which companies are taken

test("a company in a closed country is refused, and the prompt lists the countries by the same rule", async () => {
  const off = await settingsWith(false);
  const out = await run(off, [
    [
      company("one.example", "DE"),
      company("two.example", "SA"),
      company("three.example", "AU"),
      company("four.example", "AE"),
      company("five.example", "BE"),
    ],
  ]);
  const [de, sa, au, ae, be] = out.results[0];
  assert.equal(de.is_error, true);
  assert.match(de.content, /Germany is closed: no unsolicited email .*go on with the next/);
  assert.equal(sa.is_error, true);
  assert.match(sa.content, /Saudi Arabia is closed/);
  assert.equal(au.is_error, true);
  assert.match(au.content, /Australia is in a region that is switched off/);
  assert.ok(!ae.is_error && !be.is_error);
  assert.deepEqual(
    out.companies.map((c) => c.domain),
    ["four.example", "five.example"],
  );

  const { usableChannel, countryName } = await import("@/lib/growth/compliance");
  const { COUNTRIES_BY_REGION } = await import("@/lib/growth/compliance-rules");
  const { prospectRun } = await load();
  const labels = {
    email: "- Open, a named",
    general_mailbox: "- Open, but only",
    linkedin: "- No email.",
    closed: "- Closed:",
  };
  for (const settings of [off, await settingsWith(true)]) {
    const { system, task } = await prospectRun(settings, settings.segments[0]);
    const listed = (country: string, under: string) =>
      system
        .split("\n")
        .find((l) => l.startsWith(under))
        ?.replace(/\.$/, "")
        .split(/: |, /)
        .includes(countryName(country));
    for (const country of Object.values(COUNTRIES_BY_REGION).flat()) {
      const channel = usableChannel(country, settings) ?? "closed";
      for (const [key, label] of Object.entries(labels))
        assert.equal(listed(country, label) ?? false, key === channel, `${country} ${key}`);
    }
    assert.match(task, /The countries open there are/);
    assert.equal(task.includes("Germany"), settings.outreach.namedContacts);
  }
});

test("a company given as UK is a British one, by whoever enters it", async () => {
  const out = await run(await settingsWith(false), [
    [company("one.example", "UK")],
    [box(1, "info@one.example", { country: "UK" })],
  ]);
  assert.ok(!out.results[0][0].is_error, out.results[0][0].content);
  assert.match(out.results[0][0].content, /legal form is not on record/);
  assert.deepEqual([out.companies[0].country, out.companies[0].region], ["GB", "UK"]);
  assert.ok(!out.results[1][0].is_error, out.results[1][0].content);
  assert.equal(out.contacts[0].country, "GB");
});

test("with named people switched on a country closed to email is taken for LinkedIn alone", async () => {
  const out = await run(await settingsWith(true), [[company("one.example", "DE")]]);
  assert.ok(!out.results[0][0].is_error);
  assert.match(out.results[0][0].content, /Do not look for email addresses/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Research on companies already on record

const imported = async (domain: string, country = "US", over: Record<string, unknown> = {}) => {
  const { crm } = await load();
  return (await crm.upsertCompany({ name: `Sample ${domain}`, domain, country, ...over })).company;
};

test("a company on record that has closed or fits nothing is saved with its low score", async () => {
  const batch = [await imported("one.example"), await imported("two.example")];
  const nothing = {
    signals: [],
    segment: null,
    country: null,
    source_url: "",
    fit_score: 5,
    fit_reason: "The company was wound up in May",
  };
  const settings = await settingsWith(false);
  const out = await run(
    settings,
    [
      [
        company("one.example", "US", nothing),
        // A good score still needs its evidence, a low one its reason, and a new company of this kind is left out.
        company("two.example", "US", { ...nothing, fit_score: 80 }),
        company("two.example", "US", { ...nothing, fit_reason: " " }),
        company("new.example", "US", { ...nothing, country: "US" }),
      ],
      [company("two.example", "DE", { fit_score: 85 })],
    ],
    batch,
  );
  const [first, second] = out.results;
  assert.deepEqual(
    first.map((r) => Boolean(r.is_error)),
    [false, true, true, true],
  );
  assert.match(first[0].content, /Set aside/);
  assert.match(first[1].content, /only be saved with a fit score below 65/);
  assert.deepEqual(
    [out.companies[0].fit_score, out.companies[0].fit_reason, out.companies[0].country],
    [5, nothing.fit_reason, "US"],
  );
  // One that turns out to be in a closed country is on record already: the finding is kept, and nobody is looked for.
  assert.ok(!second[0].is_error);
  assert.match(second[0].content, /Germany is closed/);
  assert.match(second[0].content, /save no contact/);
  assert.deepEqual([out.companies[1].country, out.companies[1].stage], ["DE", "new"]);
  assert.equal(out.companies.length, 2);
  assert.match(out.plan.task, /signals may be empty, segment may be null/);

  const { crm } = await load();
  assert.deepEqual(await crm.companiesLeftToEnrich(6, { settings }), []);
});

test("research again says what is stored and why, and is not repeated", async () => {
  const { crm } = await load();
  const researched = {
    fit_score: 80,
    fit_reason: "Three platform roles open",
    segment: "scaleup-hiring",
    qualify: true,
  };
  await imported("one.example", "US", researched);
  await imported("two.example", "GB", researched);
  const settings = await settingsWith(true, { autonomy: "auto" });
  const batch = await crm.companiesToResearchAgain(settings, 6);
  assert.equal(batch.length, 2);
  // Only one of the two is saved: the other has had its second look all the same.
  const out = await run(settings, [[company("one.example", "US")]], batch);
  assert.match(out.plan.task, /Three platform roles open/);
  assert.match(out.plan.task, /People may be recorded now, and nobody is on record/);
  assert.match(out.plan.task, /legal form is not on record/);
  assert.ok(!out.plan.task.includes("From an imported list"));
  assert.deepEqual(await crm.companiesToResearchAgain(settings, 6), []);
});

test("the first research on an imported company does not put off the second look", async () => {
  const { crm } = await load();
  const off = await settingsWith(false, { autonomy: "auto" });
  const batch = [await imported("one.example"), await imported("gb.example", "GB")];
  for (const c of batch)
    await crm.upsertContact({ company_id: c.id, email: `info@${c.domain}`, email_kind: "role" });
  await run(off, [[company("one.example", "US"), company("gb.example", "GB")]], batch);
  // The British company's form was looked for a moment ago; it does not come straight back.
  assert.deepEqual(await crm.companiesToResearchAgain(off, 6), []);
  // People are switched on the week after: whoever has just been researched is looked at for them.
  const on = await settingsWith(true, { autonomy: "auto" });
  const again = await crm.companiesToResearchAgain(on, 6);
  assert.deepEqual(
    again.map((c) => c.domain),
    ["one.example"],
  );
});

test("a run cut short leaves the companies it did not reach for the next one", async () => {
  const { crm, enrichRun, q } = await load();
  const settings = await settingsWith(false);
  const seen = { fit_score: 80 };
  const batch = [
    await imported("one.example", "US", seen),
    await imported("two.example", "US", seen),
  ];
  for (const c of batch)
    await crm.upsertContact({ company_id: c.id, email: `info@${c.domain}`, email_kind: "role" });
  const marked = async () =>
    (await q("select 1 from growth.companies where researched_again_at is not null")).length;
  const end = async (status: "stopped" | "error", stats: Record<string, number>, costUsd: number) =>
    (await enrichRun(settings, batch)).onDone!({ runId: 1, status, summary: "", stats, costUsd });
  await end("stopped", { companies_updated: 1 }, 0.5);
  await end("error", {}, 0);
  assert.equal(await marked(), 0);
  // Nothing came of it and it cost money: the same companies must not take the next run as well.
  await end("error", {}, 0.5);
  assert.equal(await marked(), 2);
});

/** Runs the scout until the model fails, as in an outage, and does what follows the run. */
async function cutOff(settings: Settings, turns: ReturnType<typeof call>[][], batch?: Company[]) {
  const { prospectRun, enrichRun, runLoop } = await load();
  const { onDone, ...plan } = batch
    ? await enrichRun(settings, batch)
    : await prospectRun(settings, settings.segments[0]);
  const model = scripted([
    ...turns.map((t) => reply(t)),
    () => {
      throw Object.assign(new Error("overloaded"), { status: 529 });
    },
  ]);
  const result = await runLoop({
    ...plan,
    trigger: "test",
    deadline: Date.now() + 60_000,
    client: model.client,
    retryWaitsMs: [],
  });
  assert.equal(result.status, "error");
  await onDone?.(result);
}

test("a company whose mailbox was not saved, because the run was cut off, is looked at again", async () => {
  const { crm } = await load();
  const settings = await settingsWith(false, { autonomy: "auto" });
  const due = () => crm.companiesToResearchAgain(settings, 6);
  const names = async () => (await due()).map((c) => c.domain).sort();
  await cutOff(settings, [[company("one.example", "US")]]);
  const imports = [await imported("two.example")];
  await cutOff(settings, [[company("two.example", "US")]], imports);
  assert.deepEqual(await names(), ["one.example", "two.example"]);

  // The second look breaks off in the same place: the chance is not used up.
  const batch = await due();
  const save = batch.map((c) => company(c.domain, "US"));
  await cutOff(settings, [save], batch);
  assert.deepEqual(await names(), ["one.example", "two.example"]);

  // It breaks off once more, but the mailbox of one of them was saved before.
  const one = batch.find((c) => c.domain === "one.example")!;
  await cutOff(settings, [save, [box(one.id, "info@one.example")]], await due());
  assert.deepEqual(await names(), ["two.example"]);
  // The third try is the last, however it ends.
  await cutOff(settings, [[company("two.example", "US")]], await due());
  assert.deepEqual(await names(), []);
});

test("a second look that saves nothing is tried three times, and an outage is no try", async () => {
  const { crm, enrichRun } = await load();
  const settings = await settingsWith(false);
  const batch = [await imported("one.example", "US", { fit_score: 80 })];
  const end = async (status: "stopped" | "error" | "refused", costUsd: number) => {
    await (
      await enrichRun(settings, batch)
    ).onDone!({
      runId: 1,
      status,
      summary: "",
      stats: {},
      costUsd,
    });
    return (await crm.getCompany(batch[0].id))!.researched_again_at !== null;
  };
  for (let i = 0; i < 4; i++) assert.equal(await end("error", 0), false);
  assert.equal(await end("error", 0.5), false);
  assert.equal(await end("refused", 0.1), false);
  assert.equal(await end("stopped", 0.5), true);
});

test("a company that publishes no mailbox is looked at once more and then left alone", async () => {
  const { crm, q } = await load();
  const settings = await settingsWith(false, { autonomy: "auto" });
  const due = () => crm.companiesToResearchAgain(settings, 6);
  const form = { legal_form: "Ltd", legal_form_source: "https://two.example/legal" };
  const find = [[company("one.example", "US"), company("two.example", "GB", form)]];
  await run(settings, find, [await imported("two.example", "GB")]);
  const batch = await due();
  assert.deepEqual(batch.map((c) => c.domain).sort(), ["one.example", "two.example"]);
  const out = await run(settings, find, batch);
  assert.match(out.plan.task, /No general mailbox is on record/);
  assert.deepEqual(await due(), []);
  await q("update growth.companies set researched_again_at = now() - interval '40 days'");
  assert.deepEqual(await due(), []);
  // A person can still ask, and the count of tries starts afresh.
  await crm.requestResearch(batch[0].id);
  await cutOff(settings, [[company(batch[0].domain, batch[0].country!, form)]], await due());
  assert.equal((await due()).length, 1);
});

test("a better verdict brings back a company that had been set aside, but no stop is undone", async () => {
  const { crm } = await load();
  for (const [autonomy, stage] of [
    ["auto", "qualified"],
    ["review", "new"],
  ] as const) {
    const domain = `${autonomy}.example`;
    const c = await imported(domain, "US", { fit_score: 30, fit_reason: "Too small" });
    await crm.setCompanyStage(c.id, "disqualified");
    const settings = await settingsWith(false, { autonomy });
    const low = await run(
      settings,
      [[company(domain, "US", { fit_score: 40 })]],
      [(await crm.getCompany(c.id))!],
    );
    assert.equal(low.companies.find((x) => x.id === c.id)?.stage, "disqualified");
    const high = await run(settings, [[company(domain, "US")]], [(await crm.getCompany(c.id))!]);
    assert.equal(high.companies.find((x) => x.id === c.id)?.stage, stage);
  }
  const stopped = await imported("stopped.example");
  await crm.stopCompanyOutreach(stopped.id, "They asked for it");
  const out = await run(await settingsWith(false), [
    [company("stopped.example", "US")],
    [box(stopped.id, "info@stopped.example")],
  ]);
  assert.match(out.results[0][0].content, /has been stopped/);
  assert.match(out.results[1][0].content, /has been stopped/);
});

test("another domain of a stopped company is refused, and so is an address on it", async () => {
  const { crm } = await load();
  const eu = await imported("eu.acme.example", "US", { name: "Acme Europe", fit_score: 80 });
  const known = await imported("shop.eu.acme.example", "US", { fit_score: 80 });
  await crm.stopCompanyOutreach(eu.id, "They asked for it");
  const settings = await settingsWith(false);
  const out = await run(settings, [
    [
      call("known_companies", {
        domains: ["acme.example", "eu.acme.example", "us.acme.example", "beta.example"],
      }),
      company("acme.example", "US"),
      company("shop.eu.acme.example", "US"),
      company("us.acme.example", "US"),
      box(known.id, "info@shop.eu.acme.example"),
    ],
    [box(known.id + 1, "info@acme.example"), box(known.id + 1, "info@us.acme.example")],
  ]);
  const [first, second] = out.results;
  assert.deepEqual(JSON.parse(first[0].content), {
    already_in_pipeline: ["eu.acme.example"],
    do_not_contact: ["acme.example"],
  });
  assert.deepEqual(
    first.map((r) => Boolean(r.is_error)),
    [false, true, true, false, true],
  );
  for (const r of [first[1], first[2], first[4]])
    assert.match(r.content, /Acme Europe \(eu\.acme\.example\) has been stopped.*same company/);
  // us.acme.example is no relation by its own domain, but an address at acme.example is one of the stopped company.
  assert.deepEqual(
    second.map((r) => Boolean(r.is_error)),
    [true, false],
  );
  assert.match(second[0].content, /not to be contacted/);
  assert.deepEqual(
    out.contacts.map((k) => k.email),
    ["info@us.acme.example"],
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// People

test("an address on the do-not-contact list is not stored again, and the answer gives nothing away", async () => {
  const { crm } = await load();
  // What an erasure leaves: an entry on the list, and no person.
  await crm.suppress("email", "jane.sample@one.example", "unsubscribed");
  await crm.suppress("email", "info@one.example", "manual");
  const jane = { full_name: "Jane Sample", email: "jane.sample@one.example" };
  const out = await run(await settingsWith(true), [
    [company("one.example", "US"), company("two.example", "DE")],
    [
      someone(1, jane),
      someone(1, { email: "info@one.example", full_name: null, linkedin_url: null }),
      // The country would have the address dropped and the person kept: the objection comes first.
      someone(1, { ...jane, country: "DE" }),
    ],
  ]);
  for (const r of out.results[1]) {
    assert.equal(r.is_error, true);
    assert.match(r.content, /not to be contacted.*Do not store them again/);
    assert.ok(!/jane|unsubscribed|manual/i.test(r.content), r.content);
  }
  assert.deepEqual(out.contacts, []);
});

test("somebody who objected is recognised by name, without an address", async () => {
  const { crm } = await load();
  const c = await imported("one.example", "US", { fit_score: 80 });
  const { contact } = await crm.upsertContact({ company_id: c.id, full_name: "Jane Sample" });
  await crm.setContactStatus(contact.id, "unsubscribed");
  const out = await run(await settingsWith(true), [
    [someone(c.id, { full_name: "Jane Sample", email: null, email_source_url: null })],
  ]);
  assert.equal(out.results[0][0].is_error, true);
  assert.match(out.results[0][0].content, /Do not store them again/);
  assert.equal(out.contacts.length, 1);
  assert.equal(out.contacts[0].linkedin_url, null);
});

test("erased people leave room for new contacts, and someone on record can be completed at the limit", async () => {
  const { crm, q, recordContact } = await load();
  const settings = await settingsWith(true);
  const c = await imported("one.example", "US", { fit_score: 80 });
  const entry = (over: Record<string, unknown>) => ({
    company_id: c.id,
    full_name: null,
    title: null,
    email: null,
    email_source_url: "https://one.example/team",
    linkedin_url: null,
    country: null,
    ...over,
  });
  for (let i = 0; i < 6; i++)
    await crm.upsertContact({
      company_id: c.id,
      full_name: `Test ${"ABCDEF"[i]}son`,
      email: `p${i}@one.example`,
      email_kind: "named",
      linkedin_url: `https://www.linkedin.com/in/p${i}`,
    });
  const info = entry({ email: "info@one.example" });
  await assert.rejects(recordContact(info, settings), /already has six contacts/);
  const titled = await recordContact(
    entry({ full_name: "Test Ason", email: "p0@one.example", title: "CTO" }),
    settings,
  );
  assert.deepEqual([titled.created, titled.contact.title], [false, "CTO"]);
  const byProfile = entry({
    full_name: "Test Bson",
    title: "CIO",
    linkedin_url: "https://uk.linkedin.com/in/p1/",
  });
  assert.equal((await recordContact(byProfile, settings)).created, false);

  await q(
    `update growth.contacts set full_name = null, first_name = null, email = null, linkedin_url = null,
       status = 'finished', purged_at = now()`,
  );
  assert.equal((await recordContact(info, settings)).created, true);
});

test("a company's record holds no person's address, profile or, while people are off, name", async () => {
  const signals = (detail: string, url = "https://one.example/news") => [
    { type: "leadership", detail, url, date: null },
  ];
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ summary: "Sells software. Write to jane.sample@one.example." }, /person's email address/],
    [{ fit_reason: "Asked by jane@one.example" }, /person's email address/],
    [{ signals: signals("New hire: https://linkedin.com/in/jane-sample") }, /LinkedIn profile/],
    [{ signals: signals("New CTO", "https://de.linkedin.com/in/jane-sample") }, /LinkedIn profile/],
    [{ source_url: "https://www.linkedin.com/in/jane-sample" }, /LinkedIn profile/],
  ];
  const named: Record<string, unknown>[] = [
    { signals: signals("Jane Sample joins as its new CTO") },
    { signals: signals("Appointed new CTO Jane Sample in May") },
    { summary: "Sells software. Its founder, Zoë van Sample, wants to rebuild it." },
    { fit_reason: "Jane O’Sample (VP Engineering) says the team is short" },
    { fit_reason: "Jane Sample was appointed Chief Technology Officer" },
    { summary: "Sells software. Founded by Jane Sample in Boston." },
    { signals: signals("Jane Sample promoted to VP of Engineering") },
    { signals: signals("Jane Sample takes over as CTO") },
    { signals: signals("Promoted Jane Sample to VP of Engineering") },
    { signals: signals("Jane Sample will join as CTO in January") },
    { signals: signals("Jane Sample to become Head of Data") },
    { signals: signals("Named Omar Al Sample Chief Digital Officer") },
    { signals: signals("Appointed Jane Sample Managing Director") },
    { signals: signals("CTO J. Sample joined in November") },
    // Beside an advert too, when the words are about somebody.
    { signals: signals("Open role: VP Engineering, reports to the CTO, Jane Sample") },
    { signals: signals("Five open roles, says the CEO, Jane Sample") },
    { signals: signals("Open role: CTO, Jane Sample leaves in May") },
    { signals: signals("Open role: Head of Data (Jane Sample left)") },
    { signals: signals("Open roles: 5. CTO Jane Sample wants them filled") },
    { signals: signals("Four open roles since the new CTO, Jane Sample") },
    { signals: signals("Open positions after the CTO, Jane Sample") },
    { signals: signals("The vacancy was filled: Head of Data, Jane Sample") },
    { signals: signals("No open roles; Head of Data, Jane Sample") },
    { signals: signals("Job ad names the CTO, Jane Sample") },
    { city: "Leeds", signals: signals("Jane Sample, CTO") },
  ];
  const fine: Record<string, unknown>[] = [
    { name: "Keller Logistics", summary: "Keller Logistics, CTO wanted. It moves freight." },
    { signals: signals("A new CTO started in March", "https://www.linkedin.com/company/one") },
    { summary: "Sells software. Its mailbox is info@one.example." },
    { fit_reason: "Hiring a Head of Engineering in New York and a VP Data Platform" },
    { fit_reason: "Sample Group appointed a CTO; Series B led by Morgan Stanley" },
    // A job advert: the role, then the city or the next role.
    { signals: signals("Open role: VP Engineering, San Francisco") },
    { signals: signals("Open role: VP Engineering, Fort Worth, posted in November") },
    { signals: signals("Open role: Head of Data, Sample Heights.") },
    { signals: signals("Open roles on the careers page: Head of Data, Sample Heights") },
    { signals: signals("Open roles: Head of Digital, Milton Keynes; Data Engineer, Leeds") },
    { signals: signals("Hiring a CTO (Las Vegas) and a Head of IT (Virginia Beach)") },
    { city: "Sample Springs", fit_reason: "Head of Technology, Sample Springs, since October" },
    { signals: signals("Partnership with Goldman Sachs, CEO announced in May") },
    { signals: signals("Hiring a Head of Engineering (Los Angeles)") },
    { signals: signals("Open roles: Head of Data, Staff Engineer and Machine Learning Lead") },
    { signals: signals("Hiring a VP Engineering, N. America, and a CTO, U.S. Midwest") },
    { signals: signals("Appointed a new Chief Digital Officer to run the ERP replacement") },
    { signals: signals("Named Northwind Freight a company to watch; will hire a CTO") },
    { signals: signals("Promoted its Head of Engineering to CTO") },
    { signals: signals("Appointed Interim Managing Director in June") },
    { signals: signals("Hired Executive Vice President of Sales") },
    { signals: signals("Promoted from Solution Architect to Head of Engineering") },
    { signals: signals("Hired Deloitte Digital to support the CTO") },
    { signals: signals("Opened an office in Abu Dhabi to be close to clients; the CTO moves too") },
  ];
  const off = await run(await settingsWith(false), [
    [...refused.map(([o]) => o), ...named, ...fine].map((o) => company("one.example", "US", o)),
  ]);
  const results = off.results[0];
  refused.forEach(([o, why], i) => {
    assert.equal(results[i].is_error, true, JSON.stringify(o));
    assert.match(results[i].content, why);
  });
  named.forEach((o, i) => {
    const r = results[refused.length + i];
    assert.equal(r.is_error, true, JSON.stringify(o));
    assert.match(r.content, /reads like a person's name.*Write the role and the event/);
  });
  fine.forEach((o, i) => {
    const r = results[refused.length + named.length + i];
    assert.ok(!r.is_error, `${JSON.stringify(o)}: ${r.content}`);
  });

  // Switched on, people are recorded as contacts, which can be erased; the company's record names nobody either way.
  const on = await run(await settingsWith(true), [
    [...refused.map(([o]) => o), named[0]].map((o) => company("two.example", "US", o)),
  ]);
  assert.deepEqual(
    on.results[0].map((r) => Boolean(r.is_error)),
    [...refused.map(() => true), true],
  );
});

test("what a person enters by hand passes the same checks as the agent", async () => {
  const { recordCompany, recordContact, companyInput, mailboxInput } = await load();
  const { ToolError } = await import("@/lib/server/growth/llm/tools");
  const settings = await settingsWith(false);
  const entry = (domain: string, country: string, over: Record<string, unknown> = {}) =>
    companyInput.parse({ ...(company(domain, country) as { input?: object }).input, ...over });
  const refuses = (work: Promise<unknown>, why: RegExp) =>
    assert.rejects(work, (err) => err instanceof ToolError && why.test(err.message));

  await refuses(recordCompany(entry("de.example", "DE"), settings), /Germany is closed/);
  await refuses(
    recordCompany(entry("one.example", "US", { source_url: "" }), settings),
    /URL of the main page/,
  );
  await refuses(
    recordCompany(entry("one.example", "US", { summary: "CTO Jane Sample leads it" }), settings),
    /person's name/,
  );
  const saved = await recordCompany(entry("one.example", "US"), settings);
  assert.deepEqual(
    [saved.created, saved.company.stage, saved.company.source, saved.note],
    [true, "qualified", "added by hand", undefined],
  );
  const british = await recordCompany(entry("gb.example", "GB"), settings);
  assert.match(british.note!, /legal form is not on record/);
  // A person may correct what research has to hold on to.
  await recordCompany(
    entry("gb.example", "GB", {
      legal_form: "Sole trader",
      legal_form_source: "https://a.example",
    }),
    settings,
  );
  const form = { legal_form: "Ltd", legal_form_source: "https://gb.example/legal" };
  const kept = await recordCompany(entry("gb.example", "GB", form), settings, { run: 1 });
  assert.match(kept.note!, /stays "Sole trader"/);
  const mended = await recordCompany(entry("gb.example", "GB", form), settings);
  assert.deepEqual([mended.company.legal_form, mended.note], ["Ltd", undefined]);

  const mailbox = mailboxInput.parse(
    (box(saved.company.id, "info@one.example") as { input?: object }).input,
  );
  const { contact, created } = await recordContact(mailbox, settings);
  assert.deepEqual(
    [contact.email, contact.email_kind, created],
    ["info@one.example", "role", true],
  );
  await refuses(
    recordContact({ ...mailbox, email_source_url: "" }, settings),
    /public page where it is published/,
  );
  await refuses(
    recordContact(
      { ...mailbox, full_name: "Jane Sample", title: null, linkedin_url: null },
      settings,
    ),
    /switched off in Settings/,
  );
  await refuses(recordContact({ ...mailbox, company_id: 99 }, settings), /no company with id 99/);
});

test("the email finder's word is taken only with a public page, a good score and no objection", async (t) => {
  const { crm, scoutTools } = await load();
  const { findEmail } = await import("@/lib/server/growth/enrich");
  const c = await imported("one.example", "US", { fit_score: 80 });
  const before = process.env.HUNTER_API_KEY;
  process.env.HUNTER_API_KEY = "synthetic-key";
  t.after(() => {
    if (before === undefined) delete process.env.HUNTER_API_KEY;
    else process.env.HUNTER_API_KEY = before;
  });
  let data: Record<string, unknown> = {};
  t.mock.method(globalThis, "fetch", async () => Response.json({ data }));
  const answer = (over: Record<string, unknown> = {}) => ({
    email: "Jane.Sample@one.example",
    score: 92,
    verification: { status: "valid" },
    sources: [{ uri: null }, { uri: "https://one.example/team" }],
    ...over,
  });
  const settings = await settingsWith(true);
  const tool = scoutTools(settings).find((x) => x.name === "find_email")!;
  const look = async (over: Record<string, unknown> = {}) => {
    data = answer(over);
    return tool.run({ company_id: c.id, first_name: "Jane", last_name: "Sample" }, {
      settings,
    } as never) as Promise<Record<string, unknown>>;
  };

  const hit = await look();
  assert.deepEqual(
    [hit.found, hit.email, hit.email_source_url],
    [true, "jane.sample@one.example", "https://one.example/team"],
  );
  for (const over of [
    { sources: [] },
    { sources: null },
    { sources: [{ domain: "one.example" }] },
    { score: 69 },
    { verification: { status: "accept_all" } },
  ])
    assert.deepEqual(await look(over), { found: false }, JSON.stringify(over));
  data = answer({ sources: [] });
  assert.equal(await findEmail("one.example", "Jane", "Sample"), null);

  await crm.suppress("email", "jane.sample@one.example", "unsubscribed");
  const stopped = await look();
  assert.equal(stopped.found, false);
  assert.equal(stopped.email, undefined);
  assert.match(String(stopped.note), /Do not store them again/);

  const out = await run(settings, [
    [
      someone(c.id, { email_source_url: "https://hunter.io" }),
      someone(c.id, { email_source_url: "https://api.hunter.io/v2/x" }),
    ],
  ]);
  for (const r of out.results[0]) assert.match(r.content, /email finder is not a source/);
});

test("no address is looked up once everything is stopped", async (t) => {
  const { scoutTools } = await load();
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  const c = await imported("one.example", "US", { fit_score: 80 });
  const before = process.env.HUNTER_API_KEY;
  process.env.HUNTER_API_KEY = "synthetic-key";
  t.after(async () => {
    if (before === undefined) delete process.env.HUNTER_API_KEY;
    else process.env.HUNTER_API_KEY = before;
    await saveSettings({ killSwitch: false });
  });
  const finder = t.mock.method(globalThis, "fetch", async () => Response.json({ data: {} }));
  const settings = await settingsWith(true);
  const tool = scoutTools(settings).find((x) => x.name === "find_email")!;
  const look = () =>
    tool.run({ company_id: c.id, first_name: "Jane", last_name: "Sample" }, { settings } as never);
  await look();
  assert.equal(finder.mock.callCount(), 1);
  await saveSettings({ killSwitch: true });
  await assert.rejects(look(), /Everything is stopped; no lookup was made/);
  assert.equal(finder.mock.callCount(), 1);
});
