import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { isForTests, resetDatabase } from "./helpers";

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(
    `truncate growth.companies, growth.contacts, growth.emails, growth.suppressions restart identity cascade`,
  );
});

test("the tests empty only a database that is named for them", () => {
  for (const name of ["linwerk_test", "test", "linwerk_growth_test", "linwerk-test-r2"])
    assert.ok(isForTests(name), name);
  for (const name of ["linwerk_latest", "contest", "protest_prod", "linwerk", "testimonials"])
    assert.ok(!isForTests(name), name);
});

const settings: Settings = mergeSettings(DEFAULT_SETTINGS, { sender: { name: "Test Sender" } });

const load = async () => ({
  ...(await import("@/lib/server/growth/guards")),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
});

async function target(domain = "eu.acme.example"): Promise<{ company: Company; contact: Contact }> {
  const { crm } = await load();
  const { company } = await crm.upsertCompany({
    name: "Acme",
    domain,
    country: "US",
    fit_score: 80,
    qualify: true,
    summary: "Sells route planning software and has 12 engineers.",
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: "info@acme.example",
    email_kind: "role",
  });
  return { company, contact };
}

const BODY =
  "Hello,\n\nI read that four platform roles have been open since October while the new platform is being built. We place senior engineers who join a team within two weeks, or build a part of the work end to end. Each placement begins with a two-week trial, so you can see the work before you decide.\n\nWould a short call next week be useful?";
const stored = (over: Partial<Email>) =>
  ({
    kind: "sequence",
    step: 0,
    subject: "Your open platform roles",
    body_text: BODY,
    in_reply_to: null,
    ...over,
  }) as Email;

test("stored text is judged by the rules in force now", async () => {
  const { judgeStoredCopy } = await load();
  const t = await target();
  const judge = async (over: Partial<Email>, s = settings) =>
    (await judgeStoredCopy(stored(over), t, s)).blocks.join(" | ");
  assert.equal(await judge({}), "");
  // Withdrawn or forbidden since it was written.
  const { facts } = settings;
  const claim = "We have 40 engineers.";
  const body_text = `${BODY}\n\n${claim}`;
  const with40 = { ...settings, facts: { ...facts, approvedClaims: [claim] } };
  assert.equal(await judge({ body_text }, with40), "");
  assert.match(await judge({ body_text }), /40 engineers" is a company figure that/);
  assert.match(
    await judge({}, { ...settings, facts: { ...facts, forbiddenTerms: ["platform"] } }),
    /not to use/,
  );
  assert.match(await judge({ body_text: `${BODY} pay.example/x` }), /Links to pay\.example/);
  assert.equal(await judge({ body_text: `${BODY} linwerk.com/services` }), "");
  // The limits of the touch it is, and none of a first email for an answer.
  assert.match(await judge({ step: 1, body_text: `${BODY} ${BODY}` }), /follow-up is at most/);
  assert.equal(await judge({ kind: "reply", step: null, body_text: "Thank you, noted." }), "");
});

test("the recipient may be named when its name has a word in it that is not to be used", async () => {
  const { checkEmailCopy } = await load();
  const t = await target();
  const to = { ...t, company: { ...t.company, name: "Ninja Van" } };
  const subject = "Your open platform roles";
  for (const [step, body] of [
    [0, `${BODY}\n\nNinja Van came up in the news.`],
    [1, "Hello,\n\nNinja Van came up in the news."],
    [null, "Hello,\n\nThank you. Ninja Van would start with two weeks."],
  ] as const) {
    assert.deepEqual(checkEmailCopy({ subject, body, step }, to, settings).blocks, []);
    assert.match(checkEmailCopy({ subject, body, step }, t, settings).blocks.join(), /"ninja"/);
  }
});

test("a finding that was not compared, or whose page does not name the company, supports no figure", async () => {
  const { researchContext } = await load();
  const finding = (fact: string, checked: boolean) => ({
    fact,
    date: null,
    quote: fact,
    url: "https://news.example/report.pdf",
    checked,
  });
  const elsewhere = { ...finding("Has 80 vans", true), unnamed: true as const };
  const { research: text } = researchContext((await target()).company, {
    what_they_do: "Sells software.",
    findings: [finding("Has 40 engineers", true), finding("Has 70 depots", false), elsewhere],
    person: [finding("Leads 90 people", false)],
  });
  assert.match(text, /40 engineers/);
  assert.doesNotMatch(text, /70 depots|80 vans|90 people/);
});

test("what was only thought about a company supports no figure", async () => {
  const { researchContext } = await load();
  const brief = {
    what_they_do: "Has 40 engineers.",
    findings: [],
    person: null,
    why_fit: "Has 51 depots.",
    angle: "Has 52 depots.",
    reason_to_write: "Has 53 depots.",
    owner_note: "Has 54 depots.",
  };
  const { research: text } = researchContext((await target()).company, brief);
  assert.match(text, /40 engineers/);
  assert.doesNotMatch(text, /5\d depots/);
});

test("an answer may repeat a figure from the message it answers, and nothing else", async () => {
  const { judgeStoredCopy, emails } = await load();
  const t = await target();
  await emails.saveInbound({
    company_id: t.company.id,
    contact_id: t.contact.id,
    kind: "inbound",
    subject: "Re: Your open platform roles",
    body_text: "We are 70 engineers and SOC 2 matters to us. Pay at pay.example/x",
    from_addr: "info@acme.example",
    to_addr: "test@linwerk.example",
    message_id: "<theirs@acme.example>",
    in_reply_to: null,
    classification: null,
    received_at: new Date(),
  });
  const judge = (text: string, in_reply_to: string | null = "<theirs@acme.example>") =>
    judgeStoredCopy(
      stored({ kind: "reply", step: null, body_text: text, in_reply_to }),
      t,
      settings,
    );
  const echo = await judge(
    "With 70 engineers the review of changes is the first thing to look at.",
  );
  assert.deepEqual(echo.blocks, []);
  assert.match(echo.warnings.join(), /repeats a figure from their message/);
  assert.equal((await judge("With 70 engineers it is hard.", null)).ok, false);
  assert.equal((await judge("With 71 engineers it is hard.")).ok, false);
  assert.equal((await judge("We are SOC 2 certified.")).ok, false);
  assert.equal((await judge("Please use pay.example/x")).ok, false);
});

test("an entry for the company's domain covers an address it publishes elsewhere", async () => {
  const { checkRecipient, crm } = await load();
  const t = await target("acme-group.example");
  assert.equal((await checkRecipient(t, 0, settings)).ok, true);
  await crm.suppress("domain", "acme-group.example", "manual");
  assert.match((await checkRecipient(t, 0, settings)).blocks.join(), /suppression list/);
  assert.equal((await checkRecipient(t, 0, settings, { isReply: true })).ok, false);
});

test("a stopped company gets no sequence email, and still an answer", async () => {
  const { checkRecipient, crm } = await load();
  const t = await target();
  await crm.stopCompanyOutreach(t.company.id, "They asked for it");
  const now = { ...t, company: (await crm.getCompany(t.company.id))! };
  assert.match((await checkRecipient(now, 0, settings)).blocks.join(), /has been stopped/);
  assert.match((await checkRecipient(now, 1, settings)).blocks.join(), /has been stopped/);
  assert.equal((await checkRecipient(now, 0, settings, { isReply: true })).ok, true);
});

test("the stop of a related company holds for its other record and for an address on its domain", async () => {
  const { checkRecipient, crm } = await load();
  const asked = await target("eu.acme.example");
  const add = async (name: string, domain: string, email: string) => {
    const { company } = await crm.upsertCompany({
      name,
      domain,
      country: "US",
      fit_score: 80,
      qualify: true,
    });
    const { q } = await import("@/lib/server/growth/db");
    // Filed before the stop, as an older record would be.
    const [contact] = await q<Contact>(
      `insert into growth.contacts (company_id, email, email_kind) values ($1, $2, 'role') returning *`,
      [company.id, email],
    );
    return { company, contact };
  };
  const parent = await add("Acme Group", "acme.example", "hello@acme.example");
  const byAddress = await add("Acme Trading", "trading.example", "sales@eu.acme.example");
  const other = await add("Acmeland", "notacme.example", "info@notacme.example");
  for (const t of [parent, byAddress, other])
    assert.equal((await checkRecipient(t, 0, settings)).ok, true, t.company.name);

  await crm.stopCompanyOutreach(asked.company.id, "They asked for it");
  for (const t of [parent, byAddress]) {
    for (const step of [0, 1]) {
      const { blocks } = await checkRecipient(t, step, settings);
      assert.match(blocks.join(), /Outreach to Acme has been stopped/, t.company.name);
    }
    assert.equal((await checkRecipient(t, 0, settings, { isReply: true })).ok, true);
  }
  assert.equal((await checkRecipient(other, 0, settings)).ok, true);
});
