import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetDatabase } from "./helpers";

before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const db = () => import("@/lib/server/growth/db");
const seed = () => import("@/lib/server/growth/seed");
const demo = () => import("@/lib/server/growth/demo");

const TABLES = [
  "companies",
  "contacts",
  "emails",
  "handoffs",
  "content",
  "lessons",
  "playbooks",
  "experiments",
  "runs",
  "steps",
  "reports",
  "events",
  "suppressions",
  "campaigns",
  "jobs",
] as const;

/** Every row of every table, so that "nothing else was touched" can be checked to the column. */
async function snapshot() {
  const { q } = await db();
  const out: Record<string, unknown[]> = {};
  for (const table of TABLES) {
    out[table] = await q(`select * from growth.${table} order by id`);
  }
  return out;
}

const counts = async () =>
  Object.fromEntries(Object.entries(await snapshot()).map(([k, v]) => [k, v.length]));

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { one } = await db();
  return (await one<{ n: number }>(`select count(*)::int as n from ${sql}`, params))!.n;
}

async function wipe() {
  const { q, ensureSchema } = await db();
  await ensureSchema();
  await q(`truncate ${[...TABLES, "kv"].map((t) => `growth.${t}`).join(", ")} cascade`);
}

const record = (domain: string, over: Record<string, unknown> = {}) => ({
  name: `Test ${domain}`,
  domain,
  website: `https://${domain}`,
  country: "GB",
  city: "Leeds",
  industry: "Software",
  size: "51-200",
  segment: "scaleup-hiring",
  summary: "A test company.",
  signals: [
    { type: "hiring", detail: "4 roles open", url: `https://${domain}/jobs`, date: "2026-11" },
  ],
  source_url: `https://${domain}/about`,
  ...over,
});

// ---------------------------------------------------------------------------------------------------------------------
// The starter list

test("the starter list in the repository is accepted whole", async () => {
  await wipe();
  const file = (await import("@/data/growth/starter-prospects.json")).default as unknown[];
  const result = await (await seed()).importStarterProspects();
  assert.equal(result.skipped, 0, "a record in the file is invalid or listed twice");
  assert.equal(result.added, file.length);
});

test("import saves unscored companies and skips invalid, repeated and suppressed records", async () => {
  await wipe();
  const crm = await import("@/lib/server/growth/store/crm");
  await crm.suppress("domain", "blocked.example", "manual");

  const result = await (
    await seed()
  ).importStarterProspects([
    record("one.example", { email: "test.person@one.example" }),
    record("https://www.Two.example/about", {
      country: "uk",
      website: "",
      city: null,
      signals: null,
      source_url: undefined,
    }),
    record("one.example", { name: "The same company again" }),
    record("blocked.example"),
    record("not a domain"),
    record("gmail.com"),
    record("segment.example", { segment: "no-such-segment" }),
    record("country.example", { country: "England" }),
    record("script.example", { website: "javascript:alert(1)" }),
    record("signal.example", { signals: [{ type: "hiring", detail: "", url: null, date: null }] }),
    record("date.example", { signals: [{ type: "x", detail: "y", url: null, date: "May" }] }),
    { name: "No domain" },
    "not even an object",
  ]);
  assert.deepEqual(result, { added: 2, updated: 0, skipped: 11 });

  const saved = await crm.companiesToEnrich(20);
  assert.deepEqual(saved.map((c) => c.domain).sort(), ["one.example", "two.example"]);
  const one = saved.find((c) => c.domain === "one.example")!;
  assert.equal(one.name, "Test one.example", "the first of two records wins");
  assert.equal(one.source, "starter list");
  assert.equal(one.stage, "new");
  assert.equal(one.fit_score, null);
  assert.equal(one.region, "UK");
  assert.equal(one.signals.length, 1);
  assert.equal(one.is_demo, false);
  const two = saved.find((c) => c.domain === "two.example")!;
  assert.equal(two.country, "GB");
  assert.equal(two.website, "https://two.example");
  assert.equal(await count("growth.contacts"), 0, "only company facts are imported");
  assert.equal(await count("growth.events where type = 'companies.imported'"), 1);
});

test("importing again updates what is still unresearched and leaves researched companies alone", async () => {
  await wipe();
  const crm = await import("@/lib/server/growth/store/crm");
  const { importStarterProspects } = await seed();
  const list = [record("one.example"), record("two.example")];
  assert.deepEqual(await importStarterProspects(list), { added: 2, updated: 0, skipped: 0 });

  // The scout researches one of them.
  await crm.upsertCompany({
    name: "Researched Name",
    domain: "two.example",
    summary: "What the scout found.",
    fit_score: 77,
  });

  assert.deepEqual(await importStarterProspects(list), { added: 0, updated: 1, skipped: 1 });
  assert.equal(await count("growth.companies"), 2);
  const [researched] = await crm.listCompanies({ search: "two.example" });
  assert.equal(researched.name, "Researched Name");
  assert.equal(researched.summary, "What the scout found.");
  assert.equal(researched.signals.length, 1, "the same signal is not added twice");
});

// ---------------------------------------------------------------------------------------------------------------------
// Demo data

test("demo data is refused while real companies exist", async () => {
  await wipe();
  const { loadDemoData, hasDemoData } = await demo();
  await (await seed()).importStarterProspects([record("real.example")]);
  const before = await counts();
  await assert.rejects(loadDemoData(), /real companies/);
  assert.equal(await hasDemoData(), false);
  assert.deepEqual(await counts(), before);
});

test("a demo load fills every screen of the admin panel", async () => {
  await wipe();
  const { loadDemoData, hasDemoData, clearDemoData } = await demo();
  const metrics = await import("@/lib/server/growth/store/metrics");
  const { q } = await db();
  assert.equal(await hasDemoData(), false);
  await clearDemoData(); // nothing to remove is not an error

  assert.deepEqual(await loadDemoData(), { companies: 40 });
  assert.equal(await hasDemoData(), true);

  const n = await counts();
  assert.equal(n.companies, 40);
  assert.ok(n.contacts >= 60 && n.contacts <= 80, `${n.contacts} contacts`);
  for (const table of TABLES) if (table !== "jobs") assert.ok(n[table] > 0, `${table} is empty`);
  assert.equal(await count("growth.companies where not is_demo"), 0);

  const has = async (sql: string, column: string) =>
    (await q<{ v: string }>(`select distinct ${column} as v from ${sql}`)).map((r) => r.v).sort();
  assert.deepEqual(await has("growth.emails", "status"), [
    "approved",
    "blocked",
    "bounced",
    "cancelled",
    "draft",
    "failed",
    "pending_approval",
    "received",
    "rejected",
    "sending",
    "sent",
  ]);
  assert.deepEqual(await has("growth.emails where direction = 'in'", "classification"), [
    "bounce",
    "interested",
    "not_interested",
    "not_now",
    "other",
    "out_of_office",
    "question",
    "referral",
    "unsubscribe",
  ]);
  for (const channel of ["blog", "linkedin"]) {
    assert.deepEqual(
      await has(`growth.content where channel = '${channel}'`, "status"),
      ["approved", "archived", "draft", "idea", "pending_approval", "published", "rejected"],
      channel,
    );
  }
  assert.deepEqual(await has("growth.handoffs", "status"), ["dismissed", "done", "open"]);
  assert.deepEqual(await has("growth.lessons", "status"), ["active", "proposed", "retired"]);
  assert.deepEqual(await has("growth.playbooks where agent = 'outreach'", "status"), [
    "active",
    "proposed",
  ]);
  assert.equal(n.playbooks, 2);
  assert.equal(
    (await has("growth.runs where started_at > now() - interval '14 days'", "agent")).length,
    6,
  );
  assert.equal(await count("growth.reports where kind = 'daily'"), 3);
  assert.equal(await count("growth.reports where kind = 'ask' and question is not null"), 1);
  assert.equal(
    await count(
      `growth.reports where kind = 'daily' and period_end - period_start = interval '1 day'
         and metrics ?& array['companies', 'sent', 'replied', 'positive', 'bounced', 'meetings',
                             'failed_runs', 'spend', 'waiting']`,
    ),
    3,
    "a demo report has the shape of a real one",
  );

  const from = new Date(Date.now() - 40 * 86_400_000);
  const t = await metrics.totals(from, new Date());
  assert.equal(t.companies, 40);
  assert.ok(t.sent >= 50 && t.sent <= 120, `sent ${t.sent}`);
  assert.ok(t.bounced >= 2 && t.bounced < 6, `bounced ${t.bounced}`);
  assert.ok(t.replied >= 10 && t.replied < t.contacted, `replied ${t.replied}/${t.contacted}`);
  assert.ok(t.positive >= 5 && t.positive < t.replied, `positive ${t.positive}`);
  assert.ok(t.unsubscribes >= 1 && t.meetings >= 3 && t.won >= 2);
  assert.ok(t.blog >= 1 && t.linkedin >= 2 && t.failedRuns >= 1);
  assert.ok(t.spend > 5 && t.spend < 100, `spend ${t.spend}`);

  const funnel = await metrics.funnel();
  assert.equal(funnel.length, 8, "every stage has companies");
  assert.equal(
    funnel.reduce((sum, row) => sum + row.n, 0),
    40,
  );

  const waiting = await metrics.pending();
  for (const [key, value] of Object.entries(waiting)) assert.ok(value > 0, `pending ${key}`);

  const points = await metrics.daily(30, "Asia/Tbilisi");
  assert.ok(points.filter((p) => p.sent > 0).length >= 15, "sends are spread over the month");
  assert.ok((await metrics.bySegment(from, new Date())).length >= 4);
  assert.equal((await metrics.byVariant(from, new Date())).length, 2);
  const feedback = await metrics.feedback(from);
  assert.ok(feedback.edited.length > 0 && feedback.rejected.length > 0);
  assert.ok(feedback.contentEdited.length > 0 && feedback.contentRejected.length > 0);
});

test("the demo is plainly fictional, obeys the sending rules and lies in the past", async () => {
  const { q } = await db();
  const { isRoleAddress, ruleFor, regionOf } = await import("@/lib/growth/compliance-rules");

  const companies = await q<{ name: string; domain: string; country: string }>(
    "select name, domain, country from growth.companies",
  );
  for (const c of companies) {
    assert.match(c.name, / Example /);
    assert.match(c.domain, /^[a-z-]+\.example$/);
  }
  const regions = new Set(companies.map((c) => regionOf(c.country)));
  assert.deepEqual([...regions].sort(), ["EU", "MENA", "UK", "US"]);
  assert.ok(companies.some((c) => ruleFor(c.country).policy === "block"));

  const contacts = await q<{ email: string | null; linkedin_url: string | null }>(
    "select email, linkedin_url from growth.contacts",
  );
  for (const k of contacts) {
    if (k.email) assert.match(k.email, /@[a-z-]+\.example$/);
    if (k.linkedin_url)
      assert.match(k.linkedin_url, /^https:\/\/www\.linkedin\.com\/in\/demo-[a-z0-9-]+$/);
  }
  assert.ok(contacts.some((k) => !k.email && k.linkedin_url));
  assert.ok(contacts.some((k) => k.email && isRoleAddress(k.email)));

  const outbound = await q<{ to_addr: string; country: string }>(
    `select e.to_addr, c.country from growth.emails e join growth.companies c on c.id = e.company_id
     where e.direction = 'out'`,
  );
  for (const e of outbound) {
    const policy = ruleFor(e.country).policy;
    assert.notEqual(policy, "block", `an email was written to ${e.country}`);
    if (policy === "role_only") assert.ok(isRoleAddress(e.to_addr), `${e.to_addr} is a person`);
  }

  assert.equal(
    await count(
      `(select sent_at as t from growth.emails union all select received_at from growth.emails
        union all select started_at from growth.runs union all select finished_at from growth.runs
        union all select created_at from growth.events union all select created_at from growth.companies
        union all select published_at from growth.content union all select created_at from growth.reports
        union all select created_at from growth.handoffs union all select closed_at from growth.handoffs) x
       where t > now()`,
    ),
    0,
  );
  assert.equal(
    await count(`growth.emails r join growth.emails o on o.message_id = r.in_reply_to
                 where r.direction = 'in' and r.received_at <= o.sent_at`),
    0,
    "a reply arrives after the message it answers",
  );
  assert.equal(await count("growth.emails where direction = 'in' and in_reply_to is null"), 0);
  assert.equal(
    await count(
      `(select 1 from growth.emails where direction = 'out' and kind = 'sequence'
         group by contact_id, step having count(*) > 1) x`,
    ),
    0,
    "nobody has the same touch twice",
  );

  // Nothing demo may show on the public site, or be due for posting.
  const content = await import("@/lib/server/growth/store/content");
  assert.deepEqual(await content.publishedPosts(), []);
  assert.deepEqual(await content.dueToPublish(100), []);
});

test("loading twice does not duplicate, even when both clicks arrive together", async () => {
  const { loadDemoData, clearDemoData } = await demo();
  const first = await counts();
  assert.deepEqual(await loadDemoData(), { companies: 40 });
  assert.deepEqual(await counts(), first);

  await clearDemoData();
  const results = await Promise.allSettled([loadDemoData(), loadDemoData()]);
  assert.ok(results.some((r) => r.status === "fulfilled"));
  assert.equal(await count("growth.companies"), 40);
  assert.equal((await counts()).emails, first.emails);
});

test("the same demo is built every time", async () => {
  const { q } = await db();
  const { loadDemoData, clearDemoData } = await demo();
  const picture = async () => ({
    companies: await q(
      "select name, stage, fit_score, country from growth.companies order by name",
    ),
    contacts: await q("select full_name, email from growth.contacts order by email, full_name"),
    emails: await q(
      "select to_addr, subject, body_text, status from growth.emails order by to_addr, subject, status, body_text",
    ),
  });
  const first = await picture();
  await clearDemoData();
  await loadDemoData();
  assert.deepEqual(await picture(), first);
});

test("a demo email is never due, however long it has been approved", async () => {
  const crm = await import("@/lib/server/growth/store/crm");
  const emails = await import("@/lib/server/growth/store/emails");
  const { q } = await db();
  await q(
    "update growth.emails set send_after = now() - interval '1 day' where status = 'approved'",
  );
  assert.ok((await count("growth.emails where status = 'approved'")) > 0);
  assert.deepEqual(await emails.dueToSend(100), []);

  const { company } = await crm.upsertCompany({ name: "Real Co", domain: "due.example" });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    email: "test.person@due.example",
  });
  await emails.createOutbound({
    contact_id: contact.id,
    company_id: company.id,
    step: 0,
    subject: "A real one",
    body_text: "Hello",
    to_addr: contact.email!,
    status: "approved",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  const due = await emails.dueToSend(1);
  assert.deepEqual(
    due.map((d) => d.email.subject),
    ["A real one"],
    "demo emails do not take up the places of real ones",
  );
});

test("clearing removes every demo row and leaves real ones exactly as they were", async () => {
  await wipe();
  const crm = await import("@/lib/server/growth/store/crm");
  const emails = await import("@/lib/server/growth/store/emails");
  const content = await import("@/lib/server/growth/store/content");
  const learning = await import("@/lib/server/growth/store/learning");
  const reports = await import("@/lib/server/growth/store/reports");
  const runs = await import("@/lib/server/growth/store/runs");
  const { q, one } = await db();
  const { loadDemoData, clearDemoData, hasDemoData } = await demo();

  // What can exist before there is a single real company.
  const run = await runs.createRun({
    agent: "marketing",
    kind: "write",
    trigger: "manual",
    model: "m",
    title: "A real run",
  });
  await runs.addStep(run.id, 1, { type: "note" });
  await runs.logEvent("test.real", "A real event", { refType: "run", refId: run.id });
  await runs.enqueueJob({ agent: "chief", kind: "daily" });
  await content.createContent({ channel: "blog", status: "draft", title: "Real", body: ["Real"] });
  await learning.addLesson({
    agent: "all",
    scope: "tone",
    lesson: "A real lesson",
    evidence: "",
    confidence: 0.5,
    status: "active",
  });
  const playbook = await learning.addPlaybook({
    agent: "outreach",
    body: "The real playbook",
    change_note: "",
    created_by: "seed",
    activate: true,
  });
  await learning.addExperiment({
    name: "Real",
    hypothesis: "h",
    metric: "reply_rate",
    variants: [{ key: "a", description: "a" }],
  });
  await reports.addReport({ kind: "daily", title: "A real report", body_md: "Real" });
  await crm.suppress("email", "someone@elsewhere.example", "manual", "asked by phone");
  await crm.ensureCampaign("ai-product", "delivery", "A real campaign");
  const early = await snapshot();

  await loadDemoData();
  assert.equal(
    (await learning.activePlaybook("outreach"))?.id,
    playbook.id,
    "the real playbook stays in force",
  );
  assert.equal(await count("growth.playbooks where status = 'proposed'"), 1);

  // While the demo is on screen, a person adds a real company with a contact and an email...
  const { company } = await crm.upsertCompany({ name: "Real Co", domain: "kept.example" });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    email: "test.person@kept.example",
  });
  await emails.createOutbound({
    contact_id: contact.id,
    company_id: company.id,
    step: 0,
    subject: "A real one",
    body_text: "Hello",
    to_addr: contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  // ...and tries the demo's buttons.
  const demoEmail = (await one<{ id: number; to_addr: string }>(
    "select id, to_addr from growth.emails where status = 'pending_approval' and company_id <> $1 limit 1",
    [company.id],
  ))!;
  await runs.logEvent("email.approved", "Approved", { refType: "email", refId: demoEmail.id });
  await crm.suppress("email", demoEmail.to_addr, "manual");
  const proposed = (await learning.listPlaybooks("outreach")).find((p) => p.status === "proposed")!;
  await learning.activatePlaybook(proposed.id);

  await clearDemoData();
  assert.equal(await hasDemoData(), false);

  const left = await snapshot();
  const added = { companies: 1, contacts: 1, emails: 1 };
  for (const table of TABLES) {
    if (table in added) assert.equal(left[table].length, added[table as keyof typeof added], table);
    else assert.deepEqual(left[table], early[table], table);
  }
  assert.equal((await crm.getCompany(company.id))?.name, "Real Co");
  assert.equal((await crm.getContact(contact.id))?.email, "test.person@kept.example");
  assert.deepEqual(await q("select subject from growth.emails"), [{ subject: "A real one" }]);
  assert.equal(await count("growth.kv where key = 'demo'"), 0);
});

test("a load that fails or is cut off leaves nothing behind that cannot be cleared", async () => {
  await wipe();
  const { q } = await db();
  const { loadDemoData, clearDemoData, hasDemoData } = await demo();
  const empty = await counts();

  // Reports are written last: failing there leaves everything else already in place.
  await q(`create function growth.refuse() returns trigger language plpgsql as
           'begin raise exception ''no reports today''; end'`);
  await q(
    "create trigger refuse before insert on growth.reports for each row execute function growth.refuse()",
  );
  await assert.rejects(loadDemoData(), /no reports today/);
  assert.deepEqual(await counts(), empty);
  assert.equal(await hasDemoData(), false);
  await q("drop function growth.refuse() cascade");

  // A process that was killed leaves the mark of an unfinished load; the next load starts over.
  await loadDemoData();
  const whole = await counts();
  await q(
    `update growth.kv set value = '{"complete": false, "playbook": null}' where key = 'demo'`,
  );
  await q("delete from growth.reports");
  assert.equal(await hasDemoData(), true);
  await loadDemoData();
  assert.deepEqual(await counts(), whole);
  await clearDemoData();
  assert.deepEqual(await counts(), empty);
});
