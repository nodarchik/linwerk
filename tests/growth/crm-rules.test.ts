import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, mergeSettings } from "@/lib/growth/settings";
import type { ContactStatus } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

/* What the CRM store promises the rest: who is stopped, what research may change, and what is worth researching. */

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await db();
  await q(
    `truncate growth.runs, growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.events,
       growth.suppressions, growth.settings restart identity cascade`,
  );
});

const crm = () => import("@/lib/server/growth/store/crm");
const db = () => import("@/lib/server/growth/db");

/** A company that passed the fit bar. */
async function company(domain: string, o: Record<string, unknown> = {}) {
  const { upsertCompany } = await crm();
  const input = { name: domain.split(".")[0], domain, country: "US", fit_score: 90, qualify: true };
  return (await upsertCompany({ ...input, ...o })).company;
}
async function person(companyId: number, o: Record<string, unknown>) {
  const { upsertContact } = await crm();
  return upsertContact({ company_id: companyId, ...o });
}
const settings = (patch: unknown = {}) => mergeSettings(DEFAULT_SETTINGS, patch);
const domains = (rows: { domain: string }[]) => rows.map((c) => c.domain);

test("a stopped company is offered to nobody, a mailbox saved later included, until the stop is taken back", async () => {
  const store = await crm();
  const { q } = await db();
  const c = await company("acme.example");
  const info = (await person(c.id, { email: "info@acme.example" })).contact;
  await q(
    "update growth.contacts set status = 'in_sequence', next_step_at = now() - interval '1 hour' where id = $1",
    [info.id],
  );
  await person(c.id, { full_name: "Test One", linkedin_url: "https://www.linkedin.com/in/one" });
  const offered = async () => ({
    first: (await store.contactsForFirstTouch(65, 9)).map((t) => t.contact.email),
    next: (await store.contactsForFollowUp(9)).map((t) => t.contact.email),
    note: (await store.contactsForLinkedIn(65, 9)).map((t) => t.contact.full_name),
  });
  await person(c.id, { email: "hello@acme.example" });
  const open = { first: ["hello@acme.example"], next: ["info@acme.example"], note: ["Test One"] };
  assert.deepEqual(await offered(), open);

  await store.stopCompanyOutreach(c.id, "info@ unsubscribed");
  await person(c.id, { email: "sales@acme.example" });
  assert.deepEqual(await offered(), { first: [], next: [], note: [] });

  const before = (await store.getCompany(c.id))!;
  await store.stopCompanyOutreach(c.id, "another reason");
  const after = (await store.getCompany(c.id))!;
  assert.equal(after.outreach_stopped_reason, "info@ unsubscribed", "the first stop is kept");
  assert.deepEqual(after.outreach_stopped_at, before.outreach_stopped_at);
  assert.deepEqual(await store.listSuppressions(), [], "no domain is put on the list by this");

  await store.clearCompanyStop(c.id);
  assert.deepEqual((await offered()).next, open.next);
  assert.equal((await store.getCompany(c.id))!.outreach_stopped_reason, null);
});

test("a blocked company's domain covers an address on its parent domain", async () => {
  const { isSuppressed, suppress } = await crm();
  await suppress("domain", "eu.acme.example", "manual");
  assert.equal(await isSuppressed("info@acme.example"), null);
  assert.equal(await isSuppressed("info@acme.example", "eu.acme.example"), "manual");
  assert.equal(await isSuppressed("info@acme.example", "https://www.eu.acme.example/"), "manual");
  assert.equal(await isSuppressed("info@acme.example", "acme.example"), null);
  assert.equal(await isSuppressed("info@mail.eu.acme.example"), "manual");
  assert.equal(await isSuppressed("info@other.example", ""), null);
});

test("an opt-out takes the place of an entry made by hand, never the reverse, and cannot be taken off", async () => {
  const { listSuppressions, suppress, unsuppress } = await crm();
  const { q } = await db();
  await suppress("email", "a@acme.example", "manual", "typed in");
  await q("update growth.suppressions set created_at = now() - interval '9 days'");
  await suppress("email", "a@acme.example", "unsubscribed", "link");
  await suppress("email", "a@acme.example", "manual", "typed in again");
  await suppress("email", "a@acme.example", "bounced", "later");
  await suppress("email", "b@acme.example", "manual", "typed in");
  const list = await listSuppressions();
  const [a, b] = ["a@acme.example", "b@acme.example"].map((v) => list.find((s) => s.value === v)!);
  assert.deepEqual([a.reason, a.note], ["unsubscribed", "link"]);
  assert.ok(Date.now() - a.created_at.getTime() < 60_000, "dated by the opt-out, not by the entry");
  assert.equal(await unsuppress(a.id), false);
  assert.equal(await unsuppress(b.id), true);
  assert.equal(await unsuppress(b.id), false, "gone already");
  assert.deepEqual(
    (await listSuppressions()).map((s) => s.value),
    ["a@acme.example"],
  );
});

test("someone who objected is recognised by name or profile, whatever they are saved with next", async () => {
  const store = await crm();
  const c = await company("acme.example");
  const robin = await person(c.id, {
    full_name: "Róbin  O'Test",
    email: "robin.test@acme.example",
    linkedin_url: "https://uk.linkedin.com/in/robin-test/?x=1",
  });
  assert.deepEqual([robin.created, robin.stopped], [true, undefined]);
  await store.setContactStatus(robin.contact.id, "unsubscribed");

  const again = [
    { full_name: "robin o test", linkedin_url: "https://www.linkedin.com/in/robin-t2" },
    { full_name: "Robin O'Test", email: "robin@acme.example" },
    { full_name: "R. Test", linkedin_url: "https://www.linkedin.com/in/Robin-Test" },
    { email: "robin.test@acme.example", title: "CTO" },
  ];
  for (const o of again) {
    const r = await person(c.id, o);
    assert.equal(r.created, false, JSON.stringify(o));
    assert.match(r.stopped ?? "", /asked not to be contacted/);
    assert.equal(r.contact.id, robin.contact.id);
    assert.equal(r.contact.status, "unsubscribed");
    assert.equal(r.contact.title, null, "nothing new is stored about them");
  }
  assert.equal((await store.listContacts(c.id)).length, 1);

  const other = await company("other.example");
  const namesake = await person(other.id, { full_name: "Robin O'Test", email: "r@other.example" });
  assert.deepEqual([namesake.created, namesake.stopped], [true, undefined], "another company");
});

test("an address of an objector that was saved earlier without a name is stopped as well", async () => {
  const store = await crm();
  const c = await company("acme.example");
  const nameless = await person(c.id, { email: "rt@acme.example" });
  const robin = await person(c.id, { full_name: "Robin Test" });
  await store.setContactStatus(robin.contact.id, "do_not_contact");
  const r = await person(c.id, { full_name: "Robin Test", email: "rt@acme.example" });
  assert.deepEqual(
    [r.contact.id, r.contact.status, r.contact.full_name],
    [nameless.contact.id, "do_not_contact", null],
  );
  assert.ok(r.stopped);
  assert.deepEqual(await store.contactsForFirstTouch(65, 9), []);
});

test("a colleague's own address is not stopped because research gives it to somebody who objected", async () => {
  const store = await crm();
  const c = await company("acme.example");
  const anna = await person(c.id, { full_name: "Anna Example", email: "anna@acme.example" });
  await store.setContactStatus(anna.contact.id, "interested");
  const robin = await person(c.id, { full_name: "Robin Test", email: "robin@acme.example" });
  await store.setContactStatus(robin.contact.id, "not_interested");
  const r = await person(c.id, { full_name: "Robin Test", email: "anna@acme.example" });
  assert.deepEqual([r.contact.id, r.created], [robin.contact.id, false]);
  assert.match(r.stopped ?? "", /not interested/);
  assert.equal((await store.getContact(anna.contact.id))!.status, "interested");
});

test("for an address on the list only the address is stored again, and it is not offered", async () => {
  const store = await crm();
  const c = await company("acme.example");
  const status: Record<string, ContactStatus> = {
    unsubscribed: "unsubscribed",
    bounced: "bounced",
    complaint: "do_not_contact",
  };
  for (const [reason, expected] of Object.entries(status)) {
    const email = `${reason}@acme.example`;
    await store.suppress("email", email, reason);
    const r = await person(c.id, { full_name: `Test ${reason}`, title: "CTO", email });
    assert.match(r.stopped ?? "", new RegExp(`do-not-contact list \\(${reason}\\)`));
    const { status: now, full_name, first_name, title, email: stored } = r.contact;
    assert.deepEqual([now, full_name, first_name, title], [expected, null, null, null]);
    assert.equal(stored, email);
    assert.ok((await person(c.id, { email })).stopped);
  }
  assert.deepEqual(await store.contactsForFirstTouch(65, 9), []);
});

test("a person known without an address gets the one found later instead of a second record", async () => {
  const store = await crm();
  const c = await company("acme.example");
  const one = await person(c.id, {
    full_name: "Test One",
    linkedin_url: "https://www.linkedin.com/in/one",
  });
  await store.setContactStatus(one.contact.id, "interested");
  const found = await person(c.id, {
    full_name: "Test One",
    email: "one@acme.example",
    email_kind: "named",
    email_source: "https://acme.example/team",
    email_status: "invalid",
  });
  assert.equal(found.created, false);
  const { id, email, email_kind, email_status, status, linkedin_url } = found.contact;
  assert.deepEqual(
    [id, email, email_kind, email_status, status],
    [one.contact.id, "one@acme.example", "named", "invalid", "interested"],
  );
  assert.equal(linkedin_url, "https://www.linkedin.com/in/one");
  assert.equal((await person(c.id, { full_name: "Test One" })).contact.id, id);
  // A profile that research has pinned on two names does not make them one person.
  const two = { full_name: "Test Two", linkedin_url: "https://www.linkedin.com/in/one" };
  assert.equal((await person(c.id, two)).created, true);
});

test("research cannot replace a country by one with a laxer rule, and a person can", async () => {
  const { upsertCompany } = await crm();
  const save = (o: Record<string, unknown>, by = {}) =>
    upsertCompany({ name: "Muster", domain: "muster.example", source: "scout run 7", ...o }, by);
  const first = await save({ country: "DE", country_source: "https://muster.example/impressum" });
  assert.equal(first.kept, undefined);
  assert.equal(first.company.country_source, "https://muster.example/impressum");

  const lax = await save({ country: "US", city: "Austin", legal_form: "Inc" });
  assert.deepEqual(lax.kept, { country: "DE" });
  const { country, region, city, legal_form, country_source } = lax.company;
  assert.deepEqual([country, region, city], ["DE", "EU", "Austin"], "the rest is research as ever");
  assert.equal(legal_form, null, "nor the legal form of what may be a namesake");
  assert.equal(country_source, "https://muster.example/impressum");

  const same = await save({ country: "de" });
  assert.deepEqual([same.kept, same.company.country], [undefined, "DE"]);

  const byHand = await save({ country: "US" }, { byPerson: true });
  assert.deepEqual(
    [byHand.kept, byHand.company.country, byHand.company.region, byHand.company.country_source],
    [undefined, "US", "US", "person"],
  );
  const stricter = await save({ country: "GB" });
  assert.deepEqual([stricter.kept, stricter.company.country], [undefined, "GB"]);
  assert.equal(stricter.company.country_source, "scout run 7");
  assert.deepEqual((await save({ country: "US" })).kept, { country: "GB" }, "a condition counts");
});

test("a legal form that forbids email is not replaced by one that allows it", async () => {
  const { upsertCompany } = await crm();
  const page = "https://acme.example/legal";
  const save = (legal_form: string | null, o: Record<string, unknown> = {}, by = {}) =>
    upsertCompany(
      {
        name: "Acme",
        domain: "acme.example",
        country: "GB",
        legal_form,
        legal_form_source: page,
        ...o,
      },
      by,
    );
  // "Unknown" is no answer, so a later one takes its place.
  await save("unknown");
  assert.equal((await save("Ltd")).company.legal_form, "Ltd");
  assert.equal((await save("Sole trader")).company.legal_form, "Sole trader", "stricter");
  const lax = await save("Ltd", { legal_form_source: "https://elsewhere.example/" });
  assert.deepEqual(lax.kept, { legal_form: "Sole trader" });
  assert.deepEqual(
    [lax.company.legal_form, lax.company.legal_form_source],
    ["Sole trader", page],
    "the page stays with the form it states",
  );
  assert.equal((await save("Ltd", {}, { byPerson: true })).company.legal_form, "Ltd");
});

async function enrichRun(names: string[], status: string, turns = 1) {
  const { q } = await db();
  await q(
    `insert into growth.runs (agent, kind, status, turns, input) values ('scout', 'enrich', $1, $2, $3::jsonb)`,
    [status, turns, JSON.stringify({ companies: names })],
  );
}

test("a company the model refuses is given up after three runs, and takes nobody down with it", async () => {
  const store = await crm();
  const { q } = await db();
  for (const n of ["bad", "good", "fine"])
    await store.upsertCompany({ name: n, domain: `${n}.example`, country: "US" });
  const batch = async () => domains(await store.companiesLeftToEnrich(6, { forRun: true }));

  assert.deepEqual(await batch(), ["bad.example", "good.example", "fine.example"]);
  await enrichRun(await batch(), "refused");
  await store.upsertCompany({ name: "late", domain: "late.example", country: "US" });
  assert.deepEqual(await batch(), ["late.example"], "those with no failed run go first");
  await store.upsertCompany({ name: "late", domain: "late.example", fit_score: 40 });

  // From then on each is by itself, so the refusals fall on the one that causes them.
  assert.deepEqual(await batch(), ["bad.example"]);
  await enrichRun(["bad.example"], "refused");
  // An outage before the first answer says nothing about the company.
  await enrichRun(["bad.example"], "error", 0);
  assert.deepEqual(await batch(), ["bad.example"]);
  assert.deepEqual(await q("select 1 from growth.events"), []);
  await enrichRun(["bad.example"], "error", 2);
  assert.deepEqual(await batch(), ["good.example"]);
  assert.deepEqual(domains(await store.companiesLeftToEnrich(200)), [
    "good.example",
    "fine.example",
  ]);

  const events = await q<{ type: string; summary: string; ref_type: string }>(
    "select type, summary, ref_type from growth.events",
  );
  assert.equal(events.length, 1, "the owners are told once, however often the list is read");
  assert.equal(events[0].type, "company.given_up");
  assert.match(events[0].summary, /^bad is left out of research from now on: 3 runs/);
  // The second argument as it was before there were options.
  assert.deepEqual(domains(await store.companiesLeftToEnrich(9, 1)), []);
});

test("research leaves out companies nobody may write to", async () => {
  const store = await crm();
  const add = (n: string, country: string | null) =>
    store.upsertCompany({ name: n, domain: `${n}.example`, country });
  await add("closed", "DE");
  await add("elsewhere", "BR");
  await add("listed", "US");
  await add("open", "US");
  await add("unknown", null);
  const stopped = await add("stopped", "US");
  await store.stopCompanyOutreach(stopped.company.id, "asked");
  await store.suppress("domain", "listed.example", "manual");
  const left = async (patch = {}) =>
    domains(await store.companiesLeftToEnrich(9, { settings: settings(patch) }));

  assert.deepEqual(await left(), ["open.example", "unknown.example"]);
  assert.deepEqual(await left({ outreach: { namedContacts: true } }), [
    "closed.example",
    "open.example",
    "unknown.example",
  ]);
  assert.deepEqual(await left({ regions: { US: false } }), ["unknown.example"]);
  // Without settings the ones in force decide.
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  await saveSettings({ regions: { US: false } });
  assert.deepEqual(domains(await store.companiesLeftToEnrich(9)), ["unknown.example"]);
});

test("a company is researched again when the settings now ask for more than is on record", async () => {
  const store = await crm();
  const { q } = await db();
  const ltd = { legal_form: "Ltd", legal_form_source: "https://x.example/legal" };
  await company("people.example");
  await company("noform.example", { country: "GB" });
  await company("trader.example", { country: "GB", ...ltd, legal_form: "Sole trader" });
  await company("complete.example", { country: "GB", ...ltd });
  await company("mailbox.example", { country: "BE" });
  await company("closed.example", { country: "DE" });
  await company("weak.example", { fit_score: 60, qualify: false });
  await company("demo.example", { country: "GB", is_demo: true });
  const again = async (patch = {}) =>
    domains(await store.companiesToResearchAgain(settings(patch), 20)).sort();

  assert.deepEqual(await again(), ["noform.example"]);
  const named = { outreach: { namedContacts: true } };
  assert.deepEqual(await again(named), [
    "closed.example",
    "complete.example",
    "noform.example",
    "people.example",
    "trader.example",
  ]);
  // The bar was lowered: on auto the scout looks again, on review the company may be waiting for a person.
  const lower = { scout: { minFitScore: 55 } };
  assert.deepEqual(await again(lower), ["noform.example", "weak.example"]);
  assert.deepEqual(await again({ ...lower, agents: { scout: { autonomy: "review" } } }), [
    "noform.example",
  ]);

  // Somebody erased since is not looked up a second time.
  const people = (
    await q<{ id: number }>("select id from growth.companies where name = 'people'")
  )[0];
  await q("insert into growth.contacts (company_id, purged_at) values ($1, now())", [people.id]);
  assert.ok(!(await again(named)).includes("people.example"));

  const noform = (
    await q<{ id: number }>("select id from growth.companies where name = 'noform'")
  )[0];
  await store.markResearchedAgain(noform.id);
  assert.deepEqual(await again(), [], "at most once in 30 days");
  await q("update growth.companies set researched_again_at = now() - interval '31 days'");
  assert.deepEqual(await again(), ["noform.example"]);
});

test("a person's request comes first and is done once, but never for whoever is not to be contacted", async () => {
  const store = await crm();
  const { q } = await db();
  await company("noform.example", { country: "GB" });
  const asked = await company("asked.example");
  const stopped = await company("stopped.example");
  const listed = await company("listed.example");
  const written = await company("written.example");
  await store.stopCompanyOutreach(stopped.id, "asked");
  await store.suppress("domain", "listed.example", "unsubscribed");
  await q(
    "insert into growth.emails (company_id, direction, status, sent_at) values ($1, 'out', 'sent', now())",
    [written.id],
  );
  const again = async (limit = 9) =>
    domains(await store.companiesToResearchAgain(settings(), limit));
  await store.markResearchedAgain(asked.id);
  assert.deepEqual(await again(), ["noform.example"]);

  for (const c of [asked, stopped, listed, written]) await store.requestResearch(c.id);
  assert.deepEqual(await again(), ["asked.example", "noform.example"]);
  assert.deepEqual(await again(1), ["asked.example"]);
  const [first] = await store.companiesToResearchAgain(settings(), 1);
  assert.deepEqual(
    first,
    await store.getCompany(asked.id),
    "a plain company, without helper columns",
  );
  await store.markResearchedAgain(asked.id);
  assert.deepEqual(await again(), ["noform.example"]);
});

test("nobody is offered a follow-up that could not be stored, because one for that step failed", async () => {
  const store = await crm();
  const { createOutbound, DuplicateEmail } = await import("@/lib/server/growth/store/emails");
  const { q } = await db();
  const c = await company("acme.example");
  const { contact } = await person(c.id, { email: "info@acme.example" });
  await q(
    `update growth.contacts set status = 'in_sequence', sequence_step = 1, next_step_at = now() - interval '1 hour'`,
  );
  const write = (step: number) =>
    createOutbound({
      contact_id: contact.id,
      company_id: c.id,
      step,
      subject: "Again",
      body_text: "Again",
      to_addr: contact.email!,
      status: "approved",
      guard: { ok: true, blocks: [], warnings: [] },
    });
  const offered = async () => (await store.contactsForFollowUp(9)).length;
  const first = await write(0);
  await q("update growth.emails set status = 'sent', sent_at = now() where id = $1", [first.id]);
  assert.equal(await offered(), 1);
  const next = await write(1);
  await q("update growth.emails set status = 'failed' where id = $1", [next.id]);
  await assert.rejects(write(1), DuplicateEmail);
  assert.equal(await offered(), 0, "it is for a person to send it again or to turn it down");
  await q("update growth.emails set status = 'rejected' where id = $1", [next.id]);
  assert.equal(await offered(), 1);
});
