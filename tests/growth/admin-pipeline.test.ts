import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { CompanyStage, EmailStatus } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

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
let settings: typeof import("@/lib/server/growth/store/settings");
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
  settings = await import("@/lib/server/growth/store/settings");
});

// The tables are made by the first query; each test starts from empty ones.
beforeEach(async () => {
  const { ensureSchema } = await import("@/lib/server/growth/db");
  await ensureSchema();
  await q(
    `truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
       growth.events, growth.settings, growth.jobs, growth.kv restart identity cascade`,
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
  step = 0,
) {
  return storeEmail({
    contact_id: to.id,
    company_id: to.company_id,
    kind,
    step,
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
  const gone = await email(ann, "sent");
  const scheduled = await email(ann, "approved", "sequence", 1);
  const draft = await email(ann, "pending_approval", "sequence", 2);
  const other = await email(bob, "pending_approval");
  await q(
    `insert into growth.handoffs (kind, contact_id, company_id, title) values ('linkedin_touch', $1, $2, 'Note')`,
    [ann.id, c.id],
  );

  assert.match(
    await admin.stopPerson(ann.id, "ours"),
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
  await assert.rejects(admin.stopPerson(ann.id, "ours"), refusal(/Nothing more is sent/));

  const unreachable = await person(c.id, null, "Carla Ng");
  await admin.stopPerson(unreachable.id, "ours");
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

  assert.match(
    await admin.blockCompany(c.id, "ours"),
    /acme\.com added.*3 unsent emails cancelled/,
  );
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
  await assert.rejects(
    admin.blockCompany(c.id, "ours"),
    refusal(/on the do-not-contact list already/),
  );
});

test('"never again, they asked" holds for the company\'s other records, a decision of our own does not', async () => {
  const offered = async () =>
    (await crm.contactsForFirstTouch(0, 9)).map((t) => t.contact.email).sort();
  const ready = { country: "US", fit_score: 90, stage: "qualified" as const };
  const records = async (domain: string) => {
    const parent = await company("Parent", { ...ready, domain });
    const eu = await company("Eu", { ...ready, domain: `eu.${domain}` });
    await person(parent.id, `info@${domain}`);
    await person(eu.id, `info@eu.${domain}`);
    return { parent, eu };
  };
  const asked = await records("acme.com");
  const ours = await records("other.com");
  assert.equal((await offered()).length, 4);

  await admin.blockCompany(ours.eu.id, "ours");
  assert.equal(await crm.stoppedCompanyFor(["other.com"], ours.parent.id), null);
  await admin.blockCompany(asked.eu.id, "asked");
  assert.deepEqual(await offered(), ["info@other.com"]);
  const stop = await crm.stoppedCompanyFor(["acme.com"], asked.parent.id);
  assert.equal(stop?.id, asked.eu.id);
  // Lifting that stop frees the parent. The domain that objected stays on the list.
  await crm.clearCompanyStop(asked.eu.id);
  assert.deepEqual(await offered(), ["info@acme.com", "info@other.com"]);
});

test("an objection on the list from a domain without a record holds for the company above it, and for nobody else", async () => {
  const c = await company("Acme", { country: "US", fit_score: 90, stage: "qualified" });
  await person(c.id, "info@acme.com");
  const offered = async () => (await crm.contactsForFirstTouch(0, 9)).length;
  await admin.addSuppression("us.acme.com", "", "ours");
  await admin.addSuppression("eu.notacme.com", "", "asked");
  await admin.addSuppression("mail.gmail.com", "", "asked");
  assert.equal(await crm.stoppedCompanyFor(["acme.com", "gmail.com", "", null]), null);
  assert.equal(await offered(), 1);

  await admin.addSuppression("eu.acme.com", "", "asked");
  assert.equal(await offered(), 0);
  assert.deepEqual(await crm.relatedToStopped(["acme.com", "cademe.com"]), ["acme.com"]);
  const { relatedStop } = (await admin.companyDetail(c.id))!;
  assert.deepEqual([relatedStop?.id, relatedStop?.domain], [null, "eu.acme.com"]);
  assert.match(admin.relatedProblem(relatedStop!), /eu\.acme\.com.* is on the do-not-contact list/);
});

test("an address or a domain can be added by hand, and a manual entry removed", async () => {
  const c = await company("Acme");
  const ann = await person(c.id, "ann@acme.com");
  const draft = await email(ann, "approved");

  assert.match(
    await admin.addSuppression("  Ann@ACME.com ", "Asked on the phone", "ours"),
    /ann@acme\.com added to the list\. 1 unsent email cancelled/,
  );
  assert.equal(await statusOf(draft.id), "cancelled");
  assert.equal(await contactStatus(ann.id), "do_not_contact");
  await admin.addSuppression("unknown@nowhere.org", "", "ours");
  await admin.addSuppression("@https-test.io", "", "ours");
  await admin.addSuppression("https://www.rival.com/about", "", "ours");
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

  await assert.rejects(
    admin.addSuppression("ann@acme.com", "", "ours"),
    refusal(/on the list already/),
  );
  await assert.rejects(
    admin.addSuppression("x@mail.rival.com", "", "ours"),
    refusal(/covered by .*rival/),
  );
  await assert.rejects(
    admin.addSuppression("shop.rival.com", "", "ours"),
    refusal(/covered by .*rival/),
  );
  // One entry would silence everybody at a mail provider, a hosting service or under a registry's ending.
  for (const shared of [
    "co.uk",
    "ltd.uk",
    "or.jp",
    "k12.ca.us",
    "uk.com",
    "gmail.com",
    "github.io",
  ])
    await assert.rejects(
      admin.addSuppression(shared, "", "asked"),
      refusal(/shared by many companies/),
      shared,
    );
  const hosted = await company("Hosted", { domain: "myshopify.com" });
  await assert.rejects(admin.blockCompany(hosted.id, "asked"), refusal(/shared by many companies/));
  for (const own of ["somebody.github.io", "alpha.co.uk"])
    assert.match(await admin.addSuppression(own, "", "ours"), /added to the list/);
  await assert.rejects(
    admin.addSuppression("not a domain", "", "ours"),
    refusal(/not an email address/),
  );
  await assert.rejects(admin.addSuppression("a@b", "", "ours"), refusal(/not an email address/));

  const entry = rows.find((r) => r.value === "rival.com")!;
  assert.match(await admin.removeSuppression(entry.id), /rival\.com removed/);
  assert.equal(await crm.isSuppressed("x@rival.com"), null);
  await assert.rejects(admin.removeSuppression(entry.id), refusal(/removed already/));
});

test("an unsubscribe or a complaint cannot be taken off the list", async () => {
  const c = await company("Acme");
  const ann = await person(c.id, "ann@acme.com");
  await stopContact(ann.id, "ann@acme.com", "unsubscribed", "link");
  // It bounced first; the list keeps that reason, although they asked to be left alone afterwards.
  const bea = await person(c.id, "bea@acme.com", "Bea Orr");
  await stopContact(bea.id, "bea@acme.com", "bounced", "delivery failed");
  await stopContact(bea.id, "bea@acme.com", "unsubscribed", "link");
  await crm.suppress("email", "c@x.com", "complaint");
  await crm.suppress("email", "d@x.com", "manual", "asked from this address not to be contacted");
  // Added by hand first, unsubscribed afterwards: what they asked for counts from then on.
  const eve = await person(c.id, "eve@acme.com", "Eve Fox");
  await admin.addSuppression("eve@acme.com", "", "ours");
  await stopContact(eve.id, "eve@acme.com", "unsubscribed", "link");

  const { rows } = await list();
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.equal(row.removable, false, row.value);
    await assert.rejects(admin.removeSuppression(row.id), refusal(/This entry stays/));
  }
  assert.equal((await list()).total, 5);
  await assert.rejects(admin.stopPerson(ann.id, "ours"), refusal(/Nothing more is sent/));
});

test("an address that bounced can be taken off the list and is unchecked again", async () => {
  const c = await company("Acme", { country: "US" });
  const ann = await person(c.id, "ann@acme.com");
  await stopContact(ann.id, "ann@acme.com", "bounced", "delivery failed");
  await crm.setEmailStatus(ann.id, "bounced");
  const [row] = (await list({ q: "ann@" })).rows;
  assert.deepEqual([row.reason, row.removable], ["bounced", true]);
  assert.match(await admin.removeSuppression(row.id), /removed from the list/);
  assert.equal(await crm.isSuppressed("ann@acme.com"), null);
  assert.equal((await crm.getContact(ann.id))!.email_status, "unverified");

  // What we decided about the person ourselves is not undone by the way.
  await stopContact(ann.id, "ann@acme.com", "bounced", "delivery failed");
  await crm.setContactStatus(ann.id, "do_not_contact");
  const [again] = (await list({ q: "ann@" })).rows;
  assert.equal(again.removable, false);
  await assert.rejects(admin.removeSuppression(again.id), refusal(/This entry stays/));

  // Should they ask for it themselves, the row still offers to say so, and the entry becomes theirs.
  assert.ok(admin.mayStillObject("do_not_contact", again.reason));
  await admin.stopPerson(ann.id, "asked");
  assert.equal(await crm.isSuppressed("ann@acme.com"), "unsubscribed");
  assert.equal(await contactStatus(ann.id), "unsubscribed");
  assert.ok(
    admin.mayStillObject("do_not_contact", null) &&
      admin.mayStillObject("do_not_contact", "manual"),
  );
  assert.ok(!admin.mayStillObject("do_not_contact", "unsubscribed"));
  assert.ok(!admin.mayStillObject("unsubscribed", null));
});

test("whoever asked not to be contacted stays on the list, and our own decision can be taken back", async () => {
  const c = await company("Acme", { stage: "contacted" });
  const ann = await person(c.id, "ann@acme.com");
  const bob = await person(c.id, "bob@acme.com", "Bob Stone");
  const other = await company("Other");
  const dee = await person(other.id, "dee@other.com", "Dee Lu");
  const reasonOf = async (value: string) =>
    (await list({ q: value })).rows.map((r) => [r.reason, r.removable])[0];

  await admin.stopPerson(ann.id, "ours");
  assert.deepEqual(await reasonOf("ann@acme.com"), ["manual", true]);
  assert.equal((await crm.getCompany(c.id))!.outreach_stopped_at, null);
  // Then she asks for it herself: the entry is hers now, and it speaks for the company like any opt-out.
  await admin.stopPerson(ann.id, "asked");
  assert.deepEqual(await reasonOf("ann@acme.com"), ["unsubscribed", false]);
  assert.equal(await contactStatus(ann.id), "unsubscribed");
  assert.equal(await contactStatus(bob.id), "finished");
  assert.ok((await crm.getCompany(c.id))!.outreach_stopped_at);
  const [entry] = (await list({ q: "ann@acme.com" })).rows;
  await assert.rejects(admin.removeSuppression(entry.id), refusal(/This entry stays/));
  await assert.rejects(admin.stopPerson(ann.id, "asked"), refusal(/Nothing more is sent/));

  await admin.addSuppression("dee@other.com", "She rang us", "asked");
  assert.deepEqual(await reasonOf("dee@other.com"), ["unsubscribed", false]);
  assert.equal((await list({ q: "rang" })).total, 1, "the person's own words are the note");
  assert.equal(await contactStatus(dee.id), "unsubscribed");
  await admin.addSuppression("rival.com", "", "ours");
  await admin.addSuppression("rival.com", "", "asked");
  assert.deepEqual(await reasonOf("rival.com"), ["unsubscribed", false]);
  await assert.rejects(
    admin.addSuppression("x@rival.com", "", "asked"),
    refusal(/covered by .*rival/),
  );

  const far = await company("Far");
  await admin.blockCompany(far.id, "asked");
  assert.deepEqual(await reasonOf("far.com"), ["unsubscribed", false]);
  const quiet = await person(other.id, null, "Eve Fox");
  await admin.stopPerson(quiet.id, "asked");
  assert.equal(await contactStatus(quiet.id), "unsubscribed");
});

test("what is logged about the list holds no address", async () => {
  const c = await company("Acme");
  await person(c.id, "ann@acme.com");
  await admin.addSuppression("ann@acme.com", "ann@acme.com said so", "asked");
  await admin.addSuppression("unknown@nowhere.org", "", "ours");
  const { rows } = await list({ q: "nowhere" });
  await admin.removeSuppression(rows[0].id);
  const events = await q<{ type: string; summary: string; data: Record<string, unknown> }>(
    `select type, summary, data from growth.events order by id`,
  );
  const text = JSON.stringify(events);
  assert.doesNotMatch(text, /ann@acme|unknown@/);
  const removed = events.find((e) => e.type === "suppression.removed")!;
  assert.deepEqual(removed.data, { entry: rows[0].id, kind: "email", value: "***@nowhere.org" });
});

// ---------------------------------------------------------------------------------------------------------------------
// A person's decisions about a company

test("a person qualifies a company that waits, or sets it aside, and sees what was decided", async () => {
  const good = await company("Good", { country: "US", fit_score: 80 });
  const best = await company("Best", { country: "US", fit_score: 90 });
  await company("Weak", { country: "US", fit_score: 20 });
  await company("Unscored", { country: "US" });
  const waiting = async () => {
    const { rows, total } = await admin.awaitingDecision(await settings.getSettings());
    assert.equal(total, rows.length);
    return rows.map((c) => c.name);
  };
  assert.deepEqual(await waiting(), ["Best", "Good"]);

  assert.match(await admin.moveStage(best.id, "qualify", "", "new"), /Best is ready for outreach$/);
  assert.equal((await crm.getCompany(best.id))!.stage, "qualified");
  await admin.moveStage(good.id, "disqualify", "They build it themselves", "new");
  assert.deepEqual(await waiting(), []);
  const { stageChange } = (await admin.companyDetail(good.id))!;
  assert.deepEqual(
    [stageChange?.stage, stageChange?.reason],
    ["disqualified", "They build it themselves"],
  );
  // Both ways back: a yes after all, or where it was, which was still waiting.
  await admin.moveStage(good.id, "back", "Too quick");
  assert.equal((await crm.getCompany(good.id))!.stage, "new");
  await admin.moveStage(good.id, "disqualify", "No");
  await admin.moveStage(good.id, "qualify", "");
  assert.equal((await crm.getCompany(good.id))!.stage, "qualified");
  const events = await q<{ type: string }>(`select distinct type from growth.events order by type`);
  assert.deepEqual(
    events.map((e) => e.type),
    ["company.disqualified", "company.qualified", "company.reopened"],
  );
});

test("setting a company aside ends its outreach, and a company that is further on is not offered it", async () => {
  const c = await company("Acme", { country: "US", fit_score: 80, stage: "qualified" });
  const ann = await person(c.id, "ann@acme.com");
  await crm.setContactStatus(ann.id, "in_sequence");
  const draft = await email(ann, "approved");
  assert.match(
    await admin.moveStage(c.id, "disqualify", "No"),
    /not a fit\. 1 unsent email cancelled/,
  );
  assert.equal(await statusOf(draft.id), "cancelled");
  assert.equal(await contactStatus(ann.id), "finished");
  assert.equal(await crm.isSuppressed("ann@acme.com"), null, "it is no opt-out");
  const talking = await company("Talking", { country: "US", stage: "engaged" });
  await assert.rejects(admin.moveStage(talking.id, "qualify", ""), refusal(/past that decision/));
  await assert.rejects(admin.moveStage(talking.id, "disqualify", "x"), refusal(/Mark it lost/));
});

test("closing a company clears the dates to come back to its people, but not those at a customer", async () => {
  const waiting = async (name: string) => {
    const c = await company(name, { country: "US", fit_score: 80, stage: "contacted" });
    const k = await person(c.id, `ann@${name.toLowerCase()}.com`);
    await crm.setContactStatus(k.id, "replied");
    await crm.setComeBackDate(k.id, 30);
    return { c, k };
  };
  const dateOf = async (id: number) => (await crm.getContact(id))!.next_step_at;

  const lost = await waiting("Lost");
  assert.match(
    await admin.moveStage(lost.c.id, "lost", "They hired"),
    /1 date to come back to someone there cleared/,
  );
  assert.equal(await dateOf(lost.k.id), null);
  assert.equal(await contactStatus(lost.k.id), "replied", "what they said stays on record");

  const unfit = await waiting("Unfit");
  await crm.setCompanyStage(unfit.c.id, "qualified");
  assert.match(await admin.moveStage(unfit.c.id, "disqualify", "Too small"), /1 date to come back/);
  assert.equal(await dateOf(unfit.k.id), null);

  const won = await waiting("Won");
  assert.equal(await admin.moveStage(won.c.id, "won", "Signed"), "Marked won");
  assert.ok(await dateOf(won.k.id));
  // A pause is lifted again, so it takes no dates away.
  const paused = await waiting("Paused");
  await admin.stopOutreach(paused.c.id, "They are merging");
  assert.ok(await dateOf(paused.k.id));
});

test("a company whose other record said no is named, and nothing is begun with it here", async () => {
  const eu = await company("Acme EU", { domain: "eu.acme.com", country: "US" });
  const c = await company("Acme", { country: "US", fit_score: 80 });
  assert.equal((await admin.companyDetail(c.id))!.relatedStop, null);
  await crm.stopCompanyOutreach(eu.id, "Someone there asked not to be contacted (reply)");
  assert.deepEqual((await admin.companyDetail(c.id))!.relatedStop, {
    id: eu.id,
    name: "Acme EU",
    domain: "eu.acme.com",
    reason: "Someone there asked not to be contacted (reply)",
  });
  assert.equal((await admin.companyDetail(eu.id))!.relatedStop, null, "its own stop is its own");
  await assert.rejects(admin.moveStage(c.id, "qualify", ""), refusal(/Acme EU \(eu\.acme\.com\)/));

  await crm.clearCompanyStop(eu.id);
  assert.equal((await admin.companyDetail(c.id))!.relatedStop, null);
  assert.match(await admin.moveStage(c.id, "qualify", ""), /ready for outreach/);
});

test("a stopped, listed or closed company cannot be qualified, and a stale page decides nothing", async () => {
  const listed = await company("Listed", { country: "US", fit_score: 80 });
  await crm.suppress("domain", "listed.com", "manual");
  const stopped = await company("Stopped", { country: "US", fit_score: 80 });
  await admin.stopOutreach(stopped.id, "They are a partner");
  // Named people are off by default, and Germany is closed to unsolicited email altogether.
  const closed = await company("Closed", { country: "DE", fit_score: 80 });
  for (const [c, why] of [
    [listed, /do-not-contact list/],
    [stopped, /Outreach to Stopped is stopped/],
    [closed, /Germany is closed/],
  ] as const) {
    await assert.rejects(admin.moveStage(c.id, "qualify", ""), refusal(why));
    assert.equal((await crm.getCompany(c.id))!.stage, "new");
  }
  const { rows } = await admin.awaitingDecision(await settings.getSettings());
  assert.deepEqual(
    rows.map((c) => [c.name, Boolean(c.problem)]),
    [
      ["Listed", true],
      ["Closed", true],
    ],
  );

  const c = await company("Acme", { country: "US", fit_score: 80, stage: "disqualified" });
  await assert.rejects(admin.moveStage(c.id, "qualify", "", "new"), refusal(/in the meantime/));
  assert.equal((await crm.getCompany(c.id))!.stage, "disqualified");
  const weak = await company("Weak", { country: "US", fit_score: 10 });
  assert.match(await admin.moveStage(weak.id, "qualify", ""), /fit of 10 is below/);
});

test("outreach to a company is stopped by hand and lifted by whoever has seen who objected", async () => {
  const c = await company("Acme", { country: "US", fit_score: 80, stage: "contacted" });
  const ann = await person(c.id, "ann@acme.com");
  const bob = await person(c.id, "bob@acme.com", "Bob Stone");
  await crm.setContactStatus(ann.id, "in_sequence");
  await crm.setContactStatus(bob.id, "replied");
  const followUp = await email(ann, "approved");
  const answer = await email(bob, "approved", "reply");

  assert.match(
    await admin.stopOutreach(c.id, "They are merging"),
    /is stopped\. 1 unsent email cancelled/,
  );
  assert.equal(await statusOf(followUp.id), "cancelled");
  assert.equal(await statusOf(answer.id), "approved", "an answer to someone who wrote still goes");
  assert.equal((await list()).total, 0, "nobody is on the do-not-contact list for it");
  let { company: now, objectors } = (await admin.companyDetail(c.id))!;
  assert.equal(now.outreach_stopped_reason, "They are merging");
  assert.deepEqual(objectors, []);
  await assert.rejects(admin.stopOutreach(c.id, "again"), refusal(/stopped already/));

  const seen = admin.stopKey(now, objectors);
  await stopContact(bob.id, bob.email, "unsubscribed", "link");
  await assert.rejects(admin.resumeOutreach(c.id, seen), refusal(/changed in the meantime/));
  ({ company: now, objectors } = (await admin.companyDetail(c.id))!);
  assert.deepEqual(objectors, [{ id: bob.id, name: "Bob Stone", asked: true }]);
  await admin.resumeOutreach(c.id, admin.stopKey(now, objectors));
  assert.equal((await crm.getCompany(c.id))!.outreach_stopped_at, null);
  assert.equal(await crm.isSuppressed("bob@acme.com"), "unsubscribed", "his no still counts");
  await assert.rejects(admin.resumeOutreach(c.id, seen), refusal(/not stopped any more/));
});

test("lifting the stop on a company whose domain is listed does not say it may be written to", async () => {
  const c = await company("Acme", { country: "US", fit_score: 80, stage: "contacted" });
  await admin.blockCompany(c.id, "asked");
  const { company: now, objectors } = (await admin.companyDetail(c.id))!;
  assert.ok(now.outreach_stopped_at, "a no of theirs stops the record as well as listing it");
  assert.equal(
    await admin.resumeOutreach(c.id, admin.stopKey(now, objectors)),
    "The stop on Acme is lifted. acme.com is still on the do-not-contact list, so nothing is sent there",
  );
});

test("a person's details are erased on request, and nothing about it names them", async () => {
  const c = await company("Acme", { country: "US" });
  const ann = await person(c.id, "ann@acme.com");
  const bob = await person(c.id, "bob@acme.com", "Bob Stone");
  await admin.eraseContact(ann.id, true);
  const gone = (await crm.getContact(ann.id))!;
  assert.deepEqual([gone.full_name, gone.email], [null, null]);
  assert.ok(gone.purged_at);
  assert.equal(await crm.isSuppressed("ann@acme.com"), "unsubscribed");
  await admin.eraseContact(bob.id, false);
  assert.equal(await crm.isSuppressed("bob@acme.com"), null, "only when it is asked for");
  const events = JSON.stringify(await q(`select summary, data from growth.events`));
  assert.doesNotMatch(events, /Ann|Smith|Bob|Stone|ann@|bob@/);

  await assert.rejects(admin.eraseContact(ann.id, true), refusal(/erased already/));
  const cy = await person(c.id, "cy@acme.com", "Cy Roe");
  await email(cy, "sending");
  await assert.rejects(admin.eraseContact(cy.id, true), refusal(/being sent right now/));
  assert.equal((await crm.getContact(cy.id))!.full_name, "Cy Roe");
});

test("erased and never to be written to again: the company is left alone, notes for LinkedIn included", async () => {
  const c = await company("Acme", { country: "US" });
  const ann = await person(c.id, "ann@acme.com");
  const bob = await person(c.id, null, "Bob Stone");
  const far = await company("Far", { country: "US" });
  const cy = await person(far.id, null, "Cy Roe");
  for (const k of [ann, bob, cy]) {
    await emails.createHandoff({
      kind: "linkedin_touch",
      research_brief_id: null,
      contact_id: k.id,
      company_id: k.company_id,
      title: "Send a note",
      brief: "Why",
    });
  }
  const notes = async () =>
    (
      await q<{ contact_id: number }>(
        `select contact_id from growth.handoffs where status = 'open' order by id`,
      )
    ).map((h) => h.contact_id);

  await admin.eraseContact(cy.id, false);
  assert.ok((await notes()).includes(bob.id), "an erasure alone says nothing about colleagues");
  assert.match(await admin.eraseContact(ann.id, true), /nobody at their company/);
  assert.ok(!(await notes()).includes(ann.id) && !(await notes()).includes(bob.id));
});

// ---------------------------------------------------------------------------------------------------------------------
// By hand

const entry = (o: Partial<Parameters<Admin["addCompany"]>[0]> = {}) => ({
  name: "Hand Found",
  domain: "https://www.handfound.com/about",
  country: "US",
  city: null,
  industry: "Logistics software",
  size: "51-200" as const,
  legal_form: null,
  legal_form_source: null,
  segment: "scaleup-hiring",
  summary: "Runs a booking platform for freight. It is hiring a platform team.",
  signals: [
    {
      type: "hiring" as const,
      detail: "Four platform roles are open",
      url: "https://handfound.com/jobs",
      date: null,
    },
  ],
  fit_score: 80,
  fit_reason: "Hiring for skills we have.",
  source_url: "https://handfound.com",
  ...o,
});

test("a company added by hand passes the scout's checks, and what they refuse is said in words", async () => {
  const id = await admin.addCompany(entry());
  const c = (await crm.getCompany(id))!;
  assert.deepEqual([c.domain, c.stage, c.source], ["handfound.com", "qualified", "added by hand"]);
  await assert.rejects(
    admin.addCompany(entry({ domain: "elsewhere.de", country: "DE" })),
    refusal(/Germany is closed/),
  );
  await assert.rejects(
    admin.addCompany(entry({ domain: "nosource.com", source_url: "x" })),
    refusal(/URL/),
  );
  await crm.suppress("domain", "listed.com", "manual");
  await assert.rejects(
    admin.addCompany(entry({ domain: "listed.com" })),
    refusal(/do-not-contact/),
  );
  assert.equal((await admin.findCompanies(view())).total, 1);
});

test("an entry by hand names a country that exists", async () => {
  await assert.rejects(admin.addCompany(entry({ country: "ZZ" })), refusal(/"ZZ" is not the code/));
  assert.equal(await crm.countCompanies(), 0);
});

test("an entry by hand does not relax a company on record without a word", async () => {
  const german = await company("Hand Found GmbH", { domain: "handfound.com", country: "DE" });
  await assert.rejects(
    admin.addCompany(entry()),
    refusal(/Hand Found GmbH is on record .* country is Germany there and not United States/),
  );
  const still = (await crm.getCompany(german.id))!;
  assert.deepEqual([still.name, still.country, still.stage], ["Hand Found GmbH", "DE", "new"]);

  // Two countries with the same rule, one of them in a region that is switched off.
  await settings.saveSettings({ regions: { US: false } });
  await company("Off", { domain: "off.com", country: "US" });
  await assert.rejects(
    admin.addCompany(entry({ domain: "off.com", country: "GB" })),
    refusal(/United States there/),
  );
  await settings.saveSettings({ regions: { US: true } });

  const trader = {
    domain: "brit.co.uk",
    country: "GB",
    legal_form_source: "https://brit.co.uk/legal",
  };
  const brit = await admin.addCompany(entry({ ...trader, legal_form: "Sole trader" }));
  await assert.rejects(
    admin.addCompany(entry({ ...trader, legal_form: "Ltd" })),
    refusal(/legal form is "Sole trader" there and not "Ltd"/),
  );
  // As strict as the record, or stricter: it goes through, and the event keeps what was replaced.
  assert.equal(await admin.addCompany(entry({ ...trader, legal_form: "Sole trader" })), brit);
  const us = await admin.addCompany(entry({ domain: "tighter.com" }));
  assert.equal(await admin.addCompany(entry({ domain: "tighter.com", country: "GB" })), us);
  const events = await q<{ data: unknown }>(
    `select data from growth.events where type = 'company.edited' order by id`,
  );
  assert.deepEqual(
    events.map((e) => e.data),
    [{}, { country: "GB", country_was: "US" }],
  );
});

test("a mailbox is added by hand with its page; a person only while named people are switched on", async () => {
  const c = await company("Acme", { country: "US" });
  const add = (o: Partial<Parameters<Admin["addContact"]>[0]> = {}) =>
    admin.addContact({
      company_id: c.id,
      email: "info@acme.com",
      email_source_url: "https://acme.com/contact",
      country: null,
      ...o,
    } as Parameters<Admin["addContact"]>[0]);
  await assert.rejects(add({ email_source_url: "" }), refusal(/public page/));
  const ann = { full_name: "Ann Smith", email: null, email_source_url: null };
  await assert.rejects(add(ann), refusal(/People are not recorded/));
  assert.equal((await crm.listContacts(c.id)).length, 0);
  assert.match(await add(), /^Added/);
  const [box] = await crm.listContacts(c.id);
  assert.deepEqual(
    [box.email, box.email_kind, box.email_source],
    ["info@acme.com", "role", "https://acme.com/contact"],
  );
  await settings.saveSettings({ outreach: { namedContacts: true } });
  assert.match(await add(ann), /^Added/);
  assert.equal((await crm.listContacts(c.id)).length, 2);
});

test("a person corrects the country and the legal form, with the page that states it", async () => {
  const c = await company("Acme", { country: "GB" });
  const fix = async (o: Partial<Parameters<Admin["correctRecord"]>[1]>) =>
    admin.correctRecord(c.id, {
      country: "",
      legalForm: "",
      legalFormSource: "",
      seen: admin.recordKey((await crm.getCompany(c.id))!),
      ...o,
    });
  await assert.rejects(fix({}), refusal(/Nothing is changed/));
  await assert.rejects(fix({ country: "gb" }), refusal(/Nothing is changed/));
  await assert.rejects(fix({ country: "UK" }), refusal(/Nothing is changed/));
  await assert.rejects(fix({ legalForm: "Ltd" }), refusal(/needs the address of the page/));
  await assert.rejects(fix({ country: "United" }), refusal(/two-letter code/));
  // Two letters that name no country would leave the company under no rule at all.
  for (const country of ["ZZ", "QQ", "EU"])
    await assert.rejects(fix({ country }), refusal(/is not the code of a country/));
  assert.equal(await fix({ legalForm: "Ltd", legalFormSource: "https://acme.com/legal" }), "Saved");
  await fix({ legalForm: "Ltd", legalFormSource: "https://register.example/acme" });
  const now = (await crm.getCompany(c.id))!;
  assert.deepEqual(
    [now.country, now.legal_form, now.legal_form_source, now.name],
    ["GB", "Ltd", "https://register.example/acme", "Acme"],
  );
  assert.match(
    await fix({ country: "de" }),
    /^Saved\. Country changed from United Kingdom to Germany\. Nobody there may be written to: Germany/,
  );
  assert.equal((await crm.getCompany(c.id))!.country, "DE");

  // As "UK" it would be a country nobody has checked, and the rule about British legal forms would not hold.
  const british = await company("Brit", { country: "US" });
  assert.match(
    await admin.correctRecord(british.id, {
      country: "uk",
      legalForm: "",
      legalFormSource: "",
      seen: admin.recordKey(british),
    }),
    /Nobody there may be emailed yet: the company's legal form/,
  );
  assert.equal((await crm.getCompany(british.id))!.country, "GB");
});

test("a correction from an old page never writes the old country back", async () => {
  const c = await company("Acme", { country: "US" });
  // The form sends all its fields, as they were when the page was opened.
  const old = { country: "US", legalForm: "Inc.", legalFormSource: "https://acme.com/legal" };
  const seen = admin.recordKey(c);
  assert.match(
    await admin.correctRecord(c.id, {
      ...old,
      legalForm: "",
      legalFormSource: "",
      country: "DE",
      seen,
    }),
    /from United States to Germany/,
  );
  await assert.rejects(
    admin.correctRecord(c.id, { ...old, seen }),
    refusal(/changed in the meantime/),
  );
  const now = (await crm.getCompany(c.id))!;
  assert.deepEqual([now.country, now.legal_form], ["DE", null]);

  // The scout saves a stricter country between the check and the write: it is compared once more under the lock.
  const d = await company("Beta", { country: "US" });
  const { getPool } = await import("@/lib/server/db");
  const other = await getPool().connect();
  try {
    await other.query("begin");
    await other.query("select pg_advisory_xact_lock(hashtext($1))", [
      "linwerk.growth.company.beta.com",
    ]);
    const saving = admin.correctRecord(d.id, { ...old, seen: admin.recordKey(d) });
    const refused = assert.rejects(saving, refusal(/changed in the meantime/));
    await waitForLock();
    await other.query("update growth.companies set country = 'DE' where id = $1", [d.id]);
    await other.query("commit");
    await refused;
  } finally {
    other.release();
  }
  assert.equal((await crm.getCompany(d.id))!.country, "DE");

  // Only the legal form is typed over an unchanged record: saved at once, and the country's source stays.
  const e = await company("Gamma", {
    country: "US",
    country_source: "https://gamma.com/about",
    legal_form: "Unknown",
  });
  assert.equal(await admin.correctRecord(e.id, { ...old, seen: admin.recordKey(e) }), "Saved");
  const saved = (await crm.getCompany(e.id))!;
  assert.deepEqual(
    [saved.country, saved.country_source, saved.legal_form],
    ["US", "https://gamma.com/about", "Inc."],
  );
});

/** Until somebody waits for an advisory lock: the statement under test has then got as far as its write. */
async function waitForLock() {
  for (let i = 0; i < 200; i += 1) {
    const row = await one(
      `select 1 from pg_stat_activity where datname = current_database() and wait_event = 'advisory'`,
    );
    if (row) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error("Nobody waited for the lock");
}

test("research is asked for once more, once, and not where it leads nowhere", async (t) => {
  // Without a key no run is queued. Nothing here starts one, so nothing is ever called with it.
  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-key";
  t.after(() => {
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  });
  const c = await company("Acme", { country: "US", fit_score: 40, stage: "disqualified" });
  const { jobId, message } = await admin.researchAgain(c.id);
  const asked = "Research on Acme was asked for.";
  const appears = "What the scout finds appears here when it is ready.";
  assert.equal(message, `${asked} ${appears}`);
  const job = await one<{ agent: string; kind: string; payload: unknown }>(
    `select agent, kind, payload from growth.jobs where id = $1`,
    [jobId],
  );
  assert.deepEqual(job, { agent: "scout", kind: "enrich", payload: { companyId: c.id } });
  assert.ok((await crm.getCompany(c.id))!.research_requested_at);
  assert.equal(
    (await admin.researchAgain(c.id)).jobId,
    jobId,
    "a second click is the same request",
  );

  // Every place for a run is taken: the page says that nothing has started, and the message does not say otherwise.
  const other = (agent: string) =>
    q(
      `insert into growth.jobs (agent, kind, payload, trigger, status, locked_at)
       values ($1, 'test', '{}', 'cron', 'running', now())`,
      [agent],
    );
  for (const agent of ["inbox", "content", "chief", "coach"]) await other(agent);
  assert.equal((await admin.researchAgain(c.id)).message, `${asked} ${appears}`);
  await other("scout");
  assert.equal(
    (await admin.researchAgain(c.id)).message,
    `${asked} The scout is at work on an earlier task and starts on this after it. ${appears}`,
  );
  await q("delete from growth.jobs where status = 'running'");
  // The earlier task may be this very company: the request does not join that run, it waits as one of its own.
  await q("update growth.jobs set status = 'running', locked_at = now() where id = $1", [jobId]);
  const second = await admin.researchAgain(c.id);
  assert.notEqual(second.jobId, jobId);
  assert.equal(
    second.message,
    `${asked} The scout is at work on an earlier task and starts on this after it. ${appears}`,
  );
  await q("delete from growth.jobs where id = $1", [second.jobId]);
  await q("update growth.jobs set status = 'queued', locked_at = null where id = $1", [jobId]);
  await settings.saveSettings({ dailyBudgetUsd: 0 });
  assert.equal(
    (await admin.researchAgain(c.id)).message,
    `${asked} Today's model budget is used up, so the scout starts after 00:00 UTC. ${appears}`,
  );
  await settings.saveSettings({ dailyBudgetUsd: DEFAULT_SETTINGS.dailyBudgetUsd });

  const closed = await company("Closed", { country: "DE" });
  await assert.rejects(admin.researchAgain(closed.id), refusal(/Germany is closed/));
  const eu = await company("Acme EU", { domain: "eu.acme.com", country: "US" });
  await crm.stopCompanyOutreach(eu.id, "They said no");
  await assert.rejects(admin.researchAgain(c.id), refusal(/outreach to Acme EU .* is stopped/));
  await crm.clearCompanyStop(eu.id);
  await admin.stopOutreach(c.id, "Pause");
  await assert.rejects(admin.researchAgain(c.id), refusal(/outreach to it is stopped/));
  // What cannot run now is refused, and nothing is said to have been asked for.
  const next = await company("Next", { country: "US" });
  const { agents } = DEFAULT_SETTINGS;
  await settings.saveSettings({ agents: { scout: { ...agents.scout, enabled: false } } });
  await assert.rejects(admin.researchAgain(next.id), refusal(/is switched off\.$/));
  await settings.saveSettings({ agents: { scout: agents.scout }, killSwitch: true });
  await assert.rejects(admin.researchAgain(next.id), refusal(/kill switch/));
  assert.equal((await one<{ n: number }>(`select count(*)::int as n from growth.jobs`))!.n, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// Where the data comes from

test("the import says what it leaves out, as its question did", async () => {
  const { starterPreview } = await import("@/lib/server/growth/seed");
  await settings.saveSettings({ regions: { US: false } });
  const { take, closed } = await starterPreview(await settings.getSettings());
  assert.ok(take > 0 && closed.US > 0);
  const said = await admin.importStarter();
  assert.ok(said.startsWith(`Starter list: ${take} added, 0 updated`), said);
  assert.match(
    said,
    new RegExp(`${admin.tallyCount(closed)} left out .*United States ${closed.US}`),
  );
});

test("the import leaves out a switched-off segment and says so by its name", async () => {
  const { starterPreview } = await import("@/lib/server/growth/seed");
  const { segments } = await settings.getSettings();
  const switched = (enabled: boolean) =>
    settings.saveSettings({
      segments: segments.map((s) => ({
        ...s,
        enabled: s.key === "midmarket-modernisation" || s.key === "ai-product" ? enabled : true,
      })),
    });
  await switched(false);
  const { take, segmentsOff } = await starterPreview(await settings.getSettings());
  const [mid, ai] = ["midmarket-modernisation", "ai-product"].map(
    (key) => segments.find((s) => s.key === key)!.name,
  );
  assert.ok(segmentsOff[mid] > 0 && segmentsOff[ai] > 0);
  const out = segmentsOff[mid] + segmentsOff[ai];
  assert.equal(admin.tallyCount(segmentsOff), out);
  const said = await admin.importStarter();
  assert.ok(said.startsWith(`Starter list: ${take} added, 0 updated`), said);
  assert.ok(
    said.endsWith(
      `; ${out} left out because their segment is switched off (${admin.segmentList(segmentsOff)})`,
    ),
    said,
  );
  assert.ok(
    said.includes(`${mid} ${segmentsOff[mid]}`) && said.includes(`${ai} ${segmentsOff[ai]}`),
  );

  await switched(true);
  const again = await admin.importStarter();
  assert.ok(again.startsWith(`Starter list: ${out} added, ${take} updated`), again);
  assert.doesNotMatch(again, /segment/);
});

test("the starter list and demo data refuse to mix", async () => {
  await assert.rejects(admin.clearDemo(), refusal(/no demo data to clear/));
  assert.match(await admin.importStarter(), /^Starter list: 40 added, 0 updated, 0 skipped/);
  assert.match(await admin.importStarter(), /0 added, 40 updated, 0 skipped/);
  await assert.rejects(admin.loadDemo(), refusal(/real companies/));

  await q("truncate growth.companies restart identity cascade");
  assert.match(await admin.loadDemo(), /Demo data loaded: \d+ fictional companies/);
  await assert.rejects(admin.addCompany(entry()), refusal(/Clear the demo data first/));
  await assert.rejects(admin.importStarter(), refusal(/Clear the demo data first/));
  assert.equal(await admin.clearDemo(), "Demo data cleared");
  assert.equal((await admin.findCompanies(view())).total, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// Messages and research a person asks for

test("a company's page has its newest research, whom a message could go to, and what was asked for", async () => {
  const { briefFor } = await import("./stored-email");
  const { enqueueJob } = await import("@/lib/server/growth/store/runs");
  const c = await company("Acme", { country: "US", fit_score: 10 });
  const other = await company("Beta", { country: "US" });
  const mailbox = (
    await crm.upsertContact({ company_id: c.id, email: "info@acme.com", email_kind: "role" })
  ).contact;
  const nobody = await person(c.id, null, "Ben Sample");
  const elsewhere = await person(other.id, "ann@beta.com");
  await briefFor({ company_id: c.id });
  const newest = await briefFor({ contact_id: mailbox.id, company_id: c.id });

  let detail = (await admin.companyDetail(c.id))!;
  assert.equal(detail.brief?.id, newest.id);
  assert.deepEqual(detail.requests, { messages: [], research: null });
  const way = (id: number) => detail.targets.find((t) => t.contactId === id)!;
  assert.deepEqual(
    [way(mailbox.id).name, way(mailbox.id).channel, way(mailbox.id).step],
    ["General mailbox", "email", 0],
  );
  assert.deepEqual(way(mailbox.id).stops, [], "the fit score does not hold up a person's choice");
  assert.match(way(nobody.id).stops.join(), /no email address on record/);

  const ask = (contactId: number) =>
    enqueueJob({ agent: "outreach", kind: "draft", payload: { contactId, note: "Hello" } });
  const mine = await ask(mailbox.id);
  await ask(elsewhere.id);
  const research = await enqueueJob({
    agent: "outreach",
    kind: "brief",
    payload: { companyId: c.id },
  });
  await q(`update growth.jobs set status = 'running' where id = $1`, [research!.id]);
  detail = (await admin.companyDetail(c.id))!;
  assert.deepEqual(detail.requests, {
    messages: [{ jobId: mine!.id, contactId: mailbox.id, name: "General mailbox", running: false }],
    research: { jobId: research!.id, running: true },
  });
  await q(`update growth.jobs set status = 'done'`);
  assert.deepEqual(await admin.requestState(c.id), { messages: [], research: null });
});

test("qualifying says that a message can be asked for below the fit score and without one", async () => {
  const none = await company("Acme", { country: "US", fit_score: null });
  assert.match(
    await admin.moveStage(none.id, "qualify", ""),
    /until the scout has researched it, unless you ask for a message$/,
  );
  const low = await company("Beta", { country: "US", fit_score: 10 });
  assert.match(
    await admin.moveStage(low.id, "qualify", ""),
    /until that changes, unless you ask for a message$/,
  );
});
