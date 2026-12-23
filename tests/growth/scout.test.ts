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
    `truncate growth.companies, growth.contacts, growth.events, growth.runs, growth.steps, growth.settings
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

async function settingsWith(namedContacts: boolean): Promise<Settings> {
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const s = await getSettings();
  return { ...s, outreach: { ...s.outreach, namedContacts } };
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

/** Runs the scout against a script and returns the tool results of every turn and what was stored. */
async function run(settings: Settings, turns: ReturnType<typeof call>[][]) {
  const { prospectRun, runLoop, q } = await load();
  const plan = await prospectRun(settings, settings.segments[0]);
  const script: ModelMessage[] = [...turns.map((t) => reply(t)), reply("Done.")];
  const model = scripted(script);
  const result = await runLoop({
    ...plan,
    trigger: "test",
    deadline: Date.now() + 60_000,
    client: model.client,
  });
  assert.equal(result.status, "ok", result.error);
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
    [company("one.example", "US"), company("two.example", "DE")],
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
      box(2, "info@two.example"),
      box(1, "hello@one.example", { country: "DE" }),
    ],
  ]);
  const [saved, contacts] = out.results;
  assert.match(saved[0].content, /Record no person/);
  assert.match(saved[0].content, /neither stored nor written to in any country/);
  assert.match(saved[1].content, /save no contact/);
  assert.deepEqual(
    contacts.map((r) => Boolean(r.is_error)),
    [false, true, true, true, true, true],
  );
  assert.match(contacts[1].content, /counts as a person's address/);
  assert.match(contacts[2].content, /counts as a person's address/);
  assert.match(contacts[3].content, /another purpose/);
  assert.match(contacts[4].content, /No unsolicited email goes to this country/);
  assert.match(contacts[5].content, /No unsolicited email goes to this country/);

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
  assert.match(first[0].content, /legal_form_needed/);
  assert.ok(!first[1].content.includes("legal_form_needed"), "only UK law asks for it");
  assert.equal(first[2].is_error, true);
  assert.match(first[2].content, /needs legal_form_source/);
  assert.ok(!second[0].content.includes("legal_form_needed"));
  assert.ok(!third[0].content.includes("legal_form_needed"), "saving again without it keeps it");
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
