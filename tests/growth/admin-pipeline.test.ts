import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { CompanyStage, EmailStatus } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

type Admin = typeof import("@/lib/server/growth/admin/pipeline");
type Db = typeof import("@/lib/server/growth/db");
type Crm = typeof import("@/lib/server/growth/store/crm");
type Emails = typeof import("@/lib/server/growth/store/emails");

let admin: Admin;
let q: Db["q"];
let one: Db["one"];
let crm: Crm;
let emails: Emails;
let totals: (typeof import("@/lib/server/growth/store/metrics"))["totals"];
let stopContact: (typeof import("@/lib/server/growth/mail/unsubscribe"))["stopContact"];

// Loaded after the database is set, like in the other tests: the growth modules read it when they are first used.
before(async () => {
  await resetDatabase();
  admin = await import("@/lib/server/growth/admin/pipeline");
  ({ q, one } = await import("@/lib/server/growth/db"));
  crm = await import("@/lib/server/growth/store/crm");
  emails = await import("@/lib/server/growth/store/emails");
  ({ totals } = await import("@/lib/server/growth/store/metrics"));
  ({ stopContact } = await import("@/lib/server/growth/mail/unsubscribe"));
});

// The tables are made by the first query; each test starts from empty ones.
beforeEach(async () => {
  const { ensureSchema } = await import("@/lib/server/growth/db");
  await ensureSchema();
  await q(
    `truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
       growth.events, growth.kv restart identity cascade`,
  );
});

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const view = (params: Record<string, string> = {}) => admin.parseCompanyView(params);
const names = async (params: Record<string, string> = {}) =>
  (await admin.findCompanies(view(params))).rows.map((c) => c.name);

async function company(
  name: string,
  o: Partial<Parameters<typeof crm.upsertCompany>[0]> & { stage?: CompanyStage } = {},
) {
  const { stage, ...input } = o;
  const domain = input.domain ?? `${name.toLowerCase()}.com`;
  const { company } = await crm.upsertCompany({ name, ...input, domain });
  if (stage) await crm.setCompanyStage(company.id, stage);
  return (await crm.getCompany(company.id))!;
}

async function person(companyId: number, email: string | null, name = "Ann Smith") {
  const { contact } = await crm.upsertContact({ company_id: companyId, email, full_name: name });
  return contact;
}

async function email(
  to: { id: number; company_id: number; email: string | null },
  status: EmailStatus,
  kind: "sequence" | "reply" = "sequence",
) {
  return emails.createOutbound({
    contact_id: to.id,
    company_id: to.company_id,
    kind,
    step: 0,
    subject: "Hello",
    body_text: "Body",
    to_addr: to.email ?? "",
    status,
    guard: { ok: true, blocks: [], warnings: [] },
  });
}

const statusOf = async (id: number) => (await emails.getEmail(id))!.status;
const contactStatus = async (id: number) => (await crm.getContact(id))!.status;
const list = async (params: Record<string, string> = {}) =>
  admin.findSuppressions(admin.parseSuppressionView(params));
const refusal = (words: RegExp) => ({ name: "Error", message: words });

// ---------------------------------------------------------------------------------------------------------------------
// The list

test("the list of companies filters, searches, sorts and pages, and shows or hides demo rows", async () => {
  const acme = await company("Acme", {
    country: "DE",
    segment: "ai-product",
    fit_score: 80,
    stage: "contacted",
    signals: [
      { type: "hiring", detail: "Older", url: null, date: "2026-01" },
      { type: "funding", detail: "Newest", url: null, date: "2026-11-02" },
      { type: "other", detail: "Undated", url: null, date: null },
    ],
  });
  await company("Beta", { country: "US", segment: "scaleup-hiring", fit_score: 90 });
  await company("Gamma", { country: "US", fit_score: null });
  await company("Demo%Co", { domain: "demo.example", country: "GB", is_demo: true, fit_score: 10 });
  await person(acme.id, "a@acme.com", "A One");
  await person(acme.id, "b@acme.com", "B Two");

  assert.deepEqual(await names(), ["Beta", "Acme", "Demo%Co", "Gamma"], "best fit first");
  assert.deepEqual(await names({ sort: "fit" }), ["Demo%Co", "Acme", "Beta", "Gamma"]);
  assert.deepEqual(await names({ sort: "name" }), ["Acme", "Beta", "Demo%Co", "Gamma"]);
  assert.equal((await names({ sort: "-contacts" }))[0], "Acme");
  assert.equal((await names({ sort: "-signal" }))[0], "Acme");
  assert.equal((await names({ sort: "stage" })).at(-1), "Acme", "in the order of the pipeline");
  assert.equal((await names({ sort: "nonsense; drop table" })).length, 4);

  assert.deepEqual(await names({ stage: "contacted" }), ["Acme"]);
  assert.deepEqual(await names({ country: "US", sort: "name" }), ["Beta", "Gamma"]);
  assert.deepEqual(await names({ country: "us", segment: "scaleup-hiring" }), ["Beta"]);
  assert.deepEqual(await names({ q: "BET" }), ["Beta"]);
  assert.deepEqual(await names({ q: "demo.exa" }), ["Demo%Co"], "by domain too");
  assert.deepEqual(await names({ q: "%" }), ["Demo%Co"], "a percent sign is only itself");
  assert.deepEqual(await names({ demo: "only" }), ["Demo%Co"]);
  assert.equal((await names({ demo: "hide" })).length, 3);

  const [line] = (await admin.findCompanies(view({ stage: "contacted" }))).rows;
  assert.equal(line.contacts, 2);
  assert.equal(line.signal?.detail, "Newest");
  assert.ok(line.last_activity instanceof Date);

  const second = await admin.findCompanies({ ...view({ sort: "name" }), perPage: 3, offset: 3 });
  assert.deepEqual([second.total, second.rows.map((c) => c.name)], [4, ["Gamma"]]);

  const facts = await admin.pipelineFacts();
  assert.deepEqual(facts.stages, { contacted: 1, new: 3 });
  assert.deepEqual(facts.countries, ["DE", "GB", "US"]);
  assert.deepEqual([facts.companies, facts.demoCompanies, facts.demo], [4, 1, true]);
  assert.deepEqual((await admin.pipelineFacts("hide")).stages, { contacted: 1, new: 2 });
});

// ---------------------------------------------------------------------------------------------------------------------
// Won, lost and back

test("marking a company won ends its outreach and can be put back", async () => {
  const c = await company("Acme", { fit_score: 80, stage: "engaged" });
  const ann = await person(c.id, "ann@acme.com");
  const bob = await person(c.id, "bob@acme.com", "Bob Stone");
  const fresh = await person(c.id, "info@acme.com", "");
  await crm.setContactStatus(ann.id, "in_sequence");
  await crm.setContactStatus(bob.id, "interested");
  const followUp = await email(ann, "pending_approval");
  const answer = await email(bob, "pending_approval", "reply");

  const message = await admin.moveStage(c.id, "won", "Signed on Friday");
  assert.match(message, /Marked won\. 1 unsent email cancelled/);
  assert.equal((await crm.getCompany(c.id))!.stage, "won");
  assert.equal(await statusOf(followUp.id), "cancelled");
  assert.equal(await statusOf(answer.id), "pending_approval", "an answer to them stays");
  assert.equal(await contactStatus(ann.id), "finished");
  assert.equal(await contactStatus(bob.id), "interested");
  assert.equal(await contactStatus(fresh.id), "new");
  const wins = async () => (await totals(new Date(0), new Date(Date.now() + 60_000))).won;
  assert.equal(await wins(), 1, "the figures count it");
  const detail = (await admin.companyDetail(c.id))!;
  assert.deepEqual(
    [detail.stageChange?.stage, detail.stageChange?.reason],
    ["won", "Signed on Friday"],
  );
  assert.equal(detail.activity[0].summary, "Acme marked won: Signed on Friday");
  assert.equal(detail.activity[0].href, null, "no link to the page it is on");

  await assert.rejects(admin.moveStage(c.id, "won", "again"), refusal(/marked won already/));
  assert.match(await admin.moveStage(c.id, "back", "It was a mistake"), /as engaged/);
  assert.equal((await admin.companyDetail(c.id))!.stageChange?.reopened, true);
  assert.equal((await crm.getCompany(c.id))!.stage, "engaged", "where it was");
  assert.equal(await wins(), 0, "a mistake does not stay in the figures");
  await assert.rejects(
    admin.moveStage(c.id, "back", "again"),
    refusal(/still in the pipeline, so there is nothing to put back/),
  );
  await assert.rejects(admin.moveStage(999, "lost", "x"), refusal(/not on record/));
});

test("a company marked won by mistake and then lost no longer counts as won", async () => {
  const c = await company("acme.com", { stage: "meeting" });
  await admin.moveStage(c.id, "won", "Signed");
  await admin.moveStage(c.id, "lost", "They did not sign after all");
  const counted = await q<{ stage: string }>(
    `select data->>'stage' as stage from growth.events where type = 'company.stage' order by id`,
  );
  assert.deepEqual(
    counted.map((e) => e.stage),
    ["lost"],
  );
});

test("a company closed by an agent is put back as far as its record shows", async () => {
  const unscored = await company("One", { stage: "disqualified" });
  const scored = await company("Two", { fit_score: 70, stage: "disqualified" });
  const written = await company("Three", { fit_score: 70, stage: "lost" });
  const ann = await person(written.id, "ann@three.com");
  const sent = await email(ann, "pending_approval");
  await q(`update growth.emails set status = 'sent', sent_at = now() where id = $1`, [sent.id]);

  for (const [c, expected] of [
    [unscored, "new"],
    [scored, "qualified"],
    [written, "contacted"],
  ] as const) {
    await admin.moveStage(c.id, "back", "Worth another look");
    assert.equal((await crm.getCompany(c.id))!.stage, expected, c.name);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Not to be contacted

test("stopping a person cancels their unsent email and suppresses the address", async () => {
  const c = await company("Acme");
  const ann = await person(c.id, "ann@acme.com");
  const bob = await person(c.id, "bob@acme.com", "Bob Stone");
  await crm.setContactStatus(ann.id, "in_sequence");
  const draft = await email(ann, "pending_approval");
  const scheduled = await email(ann, "approved");
  const gone = await email(ann, "sent");
  const other = await email(bob, "pending_approval");
  await q(
    `insert into growth.handoffs (kind, contact_id, company_id, title) values ('linkedin_touch', $1, $2, 'Note')`,
    [ann.id, c.id],
  );

  assert.match(
    await admin.stopPerson(ann.id),
    /Ann Smith will not be contacted\. 2 unsent emails cancelled/,
  );
  assert.deepEqual(
    [await statusOf(draft.id), await statusOf(scheduled.id), await statusOf(gone.id)],
    ["cancelled", "cancelled", "sent"],
  );
  assert.equal(await statusOf(other.id), "pending_approval", "a colleague is not touched");
  assert.equal(await contactStatus(ann.id), "do_not_contact");
  assert.ok(await crm.isSuppressed("ann@acme.com"));
  assert.equal(await crm.isSuppressed("bob@acme.com"), null);
  assert.equal(
    (await one<{ status: string }>("select status from growth.handoffs"))!.status,
    "dismissed",
  );
  await assert.rejects(admin.stopPerson(ann.id), refusal(/Nothing more is sent/));

  const unreachable = await person(c.id, null, "Carla Ng");
  await admin.stopPerson(unreachable.id);
  assert.equal(await contactStatus(unreachable.id), "do_not_contact");
});

test("never contacting a company covers its domain and everyone recorded there", async () => {
  const c = await company("Acme");
  const elsewhere = await company("Other");
  const ann = await person(c.id, "ann@acme.com");
  const abroad = await person(c.id, "bo@acme-group.de", "Bo Berg");
  const sub = await person(c.id, "cy@mail.acme.com", "Cy Roe");
  const stranger = await person(elsewhere.id, "dee@other.com", "Dee Lu");
  const drafts = [
    await email(ann, "pending_approval"),
    await email(abroad, "approved"),
    await email(sub, "blocked"),
  ];
  const untouched = await email(stranger, "approved");

  assert.match(await admin.blockCompany(c.id), /acme\.com added.*3 unsent emails cancelled/);
  for (const d of drafts) assert.equal(await statusOf(d.id), "cancelled");
  assert.equal(await statusOf(untouched.id), "approved");
  for (const k of [ann, abroad, sub]) {
    assert.equal(await contactStatus(k.id), "do_not_contact");
    assert.ok(await crm.isSuppressed(k.email!), k.email!);
  }
  assert.equal(await crm.isSuppressed("dee@other.com"), null);
  const detail = (await admin.companyDetail(c.id))!;
  assert.equal(detail.domainBlock?.value, "acme.com");
  assert.equal(Object.keys(detail.blocked).length, 3);
  await assert.rejects(admin.blockCompany(c.id), refusal(/on the do-not-contact list already/));
});

test("an address or a domain can be added by hand, and a manual entry removed", async () => {
  const c = await company("Acme");
  const ann = await person(c.id, "ann@acme.com");
  const draft = await email(ann, "approved");

  assert.match(
    await admin.addSuppression("  Ann@ACME.com ", "Asked on the phone"),
    /ann@acme\.com added to the list\. 1 unsent email cancelled/,
  );
  assert.equal(await statusOf(draft.id), "cancelled");
  assert.equal(await contactStatus(ann.id), "do_not_contact");
  await admin.addSuppression("unknown@nowhere.org", "");
  await admin.addSuppression("@https-test.io", "");
  await admin.addSuppression("https://www.rival.com/about", "");
  const { rows, total } = await list({ sort: "value" });
  assert.equal(total, 4);
  assert.deepEqual(
    rows.map((r) => [r.kind, r.value, r.reason, r.removable]),
    [
      ["email", "ann@acme.com", "manual", true],
      ["domain", "https-test.io", "manual", true],
      ["domain", "rival.com", "manual", true],
      ["email", "unknown@nowhere.org", "manual", true],
    ],
  );
  assert.equal(rows[0].note, "Asked on the phone");
  assert.equal((await list({ kind: "domain" })).total, 2);
  assert.equal((await list({ q: "phone" })).total, 1, "the note is searched too");

  await assert.rejects(admin.addSuppression("ann@acme.com", ""), refusal(/on the list already/));
  await assert.rejects(admin.addSuppression("x@mail.rival.com", ""), refusal(/covered by .*rival/));
  await assert.rejects(admin.addSuppression("shop.rival.com", ""), refusal(/covered by .*rival/));
  await assert.rejects(admin.addSuppression("co.uk", ""), refusal(/shared by many companies/));
  await assert.rejects(admin.addSuppression("not a domain", ""), refusal(/not an email address/));
  await assert.rejects(admin.addSuppression("a@b", ""), refusal(/not an email address/));

  const entry = rows.find((r) => r.value === "rival.com")!;
  assert.match(await admin.removeSuppression(entry.id), /rival\.com removed/);
  assert.equal(await crm.isSuppressed("x@rival.com"), null);
  await assert.rejects(admin.removeSuppression(entry.id), refusal(/removed already/));
});

test("an unsubscribe, a bounce or a complaint cannot be taken off the list", async () => {
  const c = await company("Acme");
  const ann = await person(c.id, "ann@acme.com");
  await stopContact(ann.id, "ann@acme.com", "unsubscribed", "link");
  await crm.suppress("email", "b@x.com", "bounced");
  await crm.suppress("email", "c@x.com", "complaint");
  await crm.suppress("email", "d@x.com", "manual", "asked from this address not to be contacted");
  // Added by hand first, unsubscribed afterwards: the list keeps the first reason.
  const eve = await person(c.id, "eve@acme.com", "Eve Fox");
  await admin.addSuppression("eve@acme.com", "");
  await stopContact(eve.id, "eve@acme.com", "unsubscribed", "link");

  const { rows } = await list();
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.equal(row.removable, false, row.value);
    await assert.rejects(admin.removeSuppression(row.id), refusal(/This entry stays/));
  }
  assert.equal((await list()).total, 5);
  await assert.rejects(admin.stopPerson(ann.id), refusal(/Nothing more is sent/));
});

// ---------------------------------------------------------------------------------------------------------------------
// Where the data comes from

test("the starter list and demo data refuse to mix", async () => {
  await assert.rejects(admin.clearDemo(), refusal(/no demo data to clear/));
  assert.match(await admin.importStarter(), /^Starter list: 66 added, 0 updated, 0 skipped$/);
  assert.match(await admin.importStarter(), /0 added, 66 updated, 0 skipped/);
  await assert.rejects(admin.loadDemo(), refusal(/real companies/));

  await q("truncate growth.companies restart identity cascade");
  assert.match(await admin.loadDemo(), /Demo data loaded: \d+ fictional companies/);
  await assert.rejects(admin.importStarter(), refusal(/Clear the demo data first/));
  assert.equal(await admin.clearDemo(), "Demo data cleared");
  assert.equal((await admin.findCompanies(view())).total, 0);
});
