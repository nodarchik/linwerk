import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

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
  "research_briefs",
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

/** The settings as shipped, with the changes given. */
async function settingsWith(over: Record<string, unknown> = {}) {
  const { DEFAULT_SETTINGS, mergeSettings } = await import("@/lib/growth/settings");
  return mergeSettings(DEFAULT_SETTINGS, over);
}

const starterFile = async () =>
  (await import("@/data/growth/starter-prospects.json")).default as unknown as {
    name: string;
    domain: string;
    country: string;
    segment: string;
    industry: string;
    summary: string;
    signals: { type: string; detail: string; url: string }[];
    source_url: string;
  }[];

const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0);

test("of the starter list only companies that can be written to are taken, as the preview says", async () => {
  await wipe();
  const { usableChannel } = await import("@/lib/growth/compliance");
  const { importStarterProspects, starterPreview } = await seed();
  const crm = await import("@/lib/server/growth/store/crm");
  const file = await starterFile();
  const settings = await settingsWith();
  const closed: Record<string, number> = {};
  for (const r of file)
    if (!usableChannel(r.country, settings)) closed[r.country] = (closed[r.country] ?? 0) + 1;
  assert.ok(sum(closed) > 0 && closed.SA > 0 && closed.DE > 0);

  const preview = await starterPreview(settings);
  assert.deepEqual(preview, {
    take: file.length - sum(closed),
    known: 0,
    closed,
    segmentsOff: {},
  });
  const result = await importStarterProspects(undefined, settings);
  assert.equal(result.skipped, 0, "a record in the file is invalid or listed twice");
  assert.deepEqual(result, {
    added: preview.take,
    updated: 0,
    skipped: 0,
    closed,
    segmentsOff: {},
  });
  for (const c of await crm.companiesToEnrich(100))
    assert.ok(usableChannel(c.country, settings), `${c.name} in ${c.country}`);

  // Without settings, those in force decide.
  assert.deepEqual((await importStarterProspects()).closed, closed);

  // With people allowed the others are open for LinkedIn, and a second import takes them. One is on the list by now.
  const everyone = await settingsWith({ outreach: { namedContacts: true } });
  const german = file.find((r) => r.country === "DE")!;
  await crm.suppress("domain", german.domain, "manual");
  const again = await starterPreview(everyone);
  assert.deepEqual(again, {
    take: sum(closed) - 1,
    known: preview.take,
    closed: {},
    segmentsOff: {},
  });
  assert.deepEqual(await importStarterProspects(undefined, everyone), {
    added: again.take,
    updated: preview.take,
    skipped: 1,
    closed: {},
    segmentsOff: {},
  });
  const noUs = await starterPreview(await settingsWith({ regions: { US: false } }));
  assert.equal(noUs.known, file.length - 1, "what is on record is not counted as closed");
});

/** The shipped segments, with those named switched off. */
async function segmentsWithout(...off: string[]) {
  const { DEFAULT_SEGMENTS } = await import("@/lib/growth/settings");
  return DEFAULT_SEGMENTS.map((s) => ({ ...s, enabled: !off.includes(s.key) }));
}

const nameOfSegment = async (key: string) =>
  (await import("@/lib/growth/settings")).DEFAULT_SEGMENTS.find((s) => s.key === key)!.name;

/** How many of the records fall to each value of `of`. */
function tally<T>(records: T[], of: (record: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of records) out[of(r)] = (out[of(r)] ?? 0) + 1;
  return out;
}

test("a segment that is switched off keeps its companies out until it is switched on", async () => {
  await wipe();
  const { usableChannel } = await import("@/lib/growth/compliance");
  const { importStarterProspects, starterPreview } = await seed();
  const { q } = await db();
  const file = await starterFile();
  // The plan's first import: the two segments that are live, and only the US.
  const off = ["midmarket-modernisation", "ai-product", "gulf-digital"];
  const usOnly = { regions: { EU: false, UK: false, MENA: false } };
  const before = await settingsWith({ ...usOnly, segments: await segmentsWithout(...off) });
  const open = file.filter((r) => usableChannel(r.country, before));
  const taken = open.filter((r) => !off.includes(r.segment));
  const held = open.filter((r) => off.includes(r.segment));
  assert.ok(taken.length > 0 && held.length > 0);
  const names = new Map(
    await Promise.all(off.map(async (k) => [k, await nameOfSegment(k)] as const)),
  );
  const segmentsOff = tally(held, (r) => names.get(r.segment)!);
  // A closed country is counted as closed whatever the segment: switching the segment on would not bring it.
  const closed = tally(
    file.filter((r) => !usableChannel(r.country, before)),
    (r) => r.country,
  );

  assert.deepEqual(await starterPreview(before), {
    take: taken.length,
    known: 0,
    closed,
    segmentsOff,
  });
  assert.deepEqual(await importStarterProspects(undefined, before), {
    added: taken.length,
    updated: 0,
    skipped: 0,
    closed,
    segmentsOff,
  });
  const onRecord = async () =>
    (await q<{ domain: string }>("select domain from growth.companies order by domain")).map(
      (c) => c.domain,
    );
  assert.deepEqual(await onRecord(), taken.map((r) => r.domain).sort());

  // Switched on, a second run takes what was held back, and leaves the rest as it was.
  const after = await settingsWith({ ...usOnly, segments: await segmentsWithout() });
  assert.deepEqual(await starterPreview(after), {
    take: held.length,
    known: taken.length,
    closed,
    segmentsOff: {},
  });
  assert.deepEqual(await importStarterProspects(undefined, after), {
    added: held.length,
    updated: taken.length,
    skipped: 0,
    closed,
    segmentsOff: {},
  });
  assert.deepEqual(await onRecord(), open.map((r) => r.domain).sort());

  // What is on record already stays there, and is not counted, when its segment is switched off later.
  const later = await starterPreview(before);
  assert.deepEqual([later.take, later.known, later.segmentsOff], [0, open.length, {}]);
});

test("for the import a segment counts by its switch, as for a first email, not by its regions", async () => {
  await wipe();
  const { importStarterProspects } = await seed();
  // The agencies' segment lists no Gulf region: that says where the scout searches. An agency in the UAE that is on
  // record is written to as long as the segment is on, so the import takes it.
  const list = [record("agency.example", { country: "AE", segment: "agency-overflow" })];
  const on = await settingsWith({ regions: { EU: false, UK: false, US: false } });
  assert.equal((await importStarterProspects(list, on)).added, 1);

  await wipe();
  const off = await settingsWith({ segments: await segmentsWithout("agency-overflow") });
  assert.deepEqual(await importStarterProspects(list, off), {
    added: 0,
    updated: 0,
    skipped: 0,
    closed: {},
    segmentsOff: { [await nameOfSegment("agency-overflow")]: 1 },
  });
  assert.equal(await count("growth.companies"), 0);
});

test("the starter list names no person, in its texts or its links", async () => {
  const { recordCompany } = await import("@/lib/server/growth/agents/scout");
  await wipe();
  const everywhere = await settingsWith();
  for (const r of await starterFile()) {
    const all = JSON.stringify(r);
    assert.doesNotMatch(all, /linkedin\.com\/(?:in|pub)\//i, r.name);
    assert.doesNotMatch(all, /[\w.+-]+@[\w-]+\.\w/, r.name);
    // The address of a news item about an appointment holds the name of whoever was appointed.
    assert.doesNotMatch(all, /-(?:appoints|names|hires|welcomes|promotes|nuevo|nombra)-/i, r.name);
    // So does one about a round led by an investor's own firm.
    assert.doesNotMatch(all, /-firm\b/i, r.name);
    // The check every company's record passes, in a country that is open.
    const signals = r.signals.map((s) => ({
      type: "other" as const,
      detail: s.detail,
      url: s.url || "https://news.example/a",
      date: null,
    }));
    await recordCompany(
      {
        ...r,
        country: "US",
        city: null,
        size: "unknown",
        signals,
        legal_form: null,
        legal_form_source: null,
        fit_score: 80,
        fit_reason: "Fits",
      },
      everywhere,
    );
  }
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
  assert.deepEqual(result, { added: 2, updated: 0, skipped: 11, closed: {}, segmentsOff: {} });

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
  assert.deepEqual(await importStarterProspects(list), {
    added: 2,
    updated: 0,
    skipped: 0,
    closed: {},
    segmentsOff: {},
  });

  // The scout researches one of them.
  await crm.upsertCompany({
    name: "Researched Name",
    domain: "two.example",
    summary: "What the scout found.",
    fit_score: 77,
  });

  assert.deepEqual(await importStarterProspects(list), {
    added: 0,
    updated: 1,
    skipped: 1,
    closed: {},
    segmentsOff: {},
  });
  assert.equal(await count("growth.companies"), 2);
  const [researched] = await crm.listCompanies({ search: "two.example" });
  assert.equal(researched.name, "Researched Name");
  assert.equal(researched.summary, "What the scout found.");
  assert.equal(researched.signals.length, 1, "the same signal is not added twice");
});

test("the starter list brings no other record of a company that was stopped", async () => {
  await wipe();
  const crm = await import("@/lib/server/growth/store/crm");
  const { importStarterProspects } = await seed();
  const { company } = await crm.upsertCompany({ name: "Acme Europe", domain: "eu.acme.example" });
  await crm.upsertCompany({ name: "Old", domain: "shop.eu.acme.example" });
  await crm.stopCompanyOutreach(company.id, "asked");
  const list = ["acme", "eu.acme", "shop.eu.acme", "us.acme"].map((d) => record(`${d}.example`));
  assert.deepEqual(await importStarterProspects(list), {
    added: 1,
    updated: 0,
    skipped: 3,
    closed: {},
    segmentsOff: {},
  });
  assert.equal(await count("growth.companies where domain = 'us.acme.example'"), 1);
  await crm.clearCompanyStop(company.id);
  assert.equal(
    (await importStarterProspects(list)).added,
    1,
    "acme.example, once the stop is lifted",
  );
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
  assert.ok(n.contacts >= 50 && n.contacts <= 80, `${n.contacts} contacts`);
  for (const table of TABLES) if (table !== "jobs") assert.ok(n[table] > 0, `${table} is empty`);
  assert.equal(await count("growth.companies where not is_demo"), 0);

  const has = async (sql: string, column: string) =>
    (await q<{ v: string }>(`select distinct ${column} as v from ${sql}`)).map((r) => r.v).sort();
  assert.deepEqual(await has("growth.emails", "status"), [
    "approved",
    "blocked",
    "bounced",
    "cancelled",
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
  assert.equal(
    await count("growth.content where (status = 'idea') <> (jsonb_array_length(body) = 0)"),
    0,
    "an idea has no text yet, and everything else has one",
  );
  assert.equal(
    await count(
      `growth.contacts k where next_step_at > now() + interval '14 days' and status = 'replied'
         and exists (select 1 from growth.emails e where e.contact_id = k.id and e.classification = 'not_now')`,
    ),
    1,
    "who answered 'not now' has a day to come back to",
  );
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
  assert.ok(t.sent >= 45 && t.sent <= 120, `sent ${t.sent}`);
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

  // As shipped, nobody is written to but general mailboxes, and no person is on record.
  const contacts = await q<{ email: string; email_kind: string; person: string | null }>(
    "select email, email_kind, coalesce(full_name, title, linkedin_url) as person from growth.contacts",
  );
  for (const k of contacts) {
    assert.match(k.email, /@[a-z-]+\.example$/);
    assert.ok(isRoleAddress(k.email) && k.email_kind === "role", k.email);
    assert.equal(k.person, null);
  }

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

test("every demo piece that waits passes the checks, and the demo reports count in words that fit", async () => {
  const { q } = await db();
  const { contentDetail } = await import("@/lib/server/growth/admin/content");
  const waiting = await q<{ id: number; title: string }>(
    "select id, title from growth.content where status in ('idea', 'draft', 'pending_approval', 'approved')",
  );
  assert.ok(waiting.length >= 8, `${waiting.length} are waiting`);
  for (const { id, title } of waiting)
    assert.deepEqual((await contentDetail(id))!.problems, [], title);
  const reports = await q<{ body_md: string }>(
    "select body_md from growth.reports where kind = 'daily'",
  );
  for (const { body_md } of reports)
    assert.doesNotMatch(body_md, /\b1 (?:emails|replies|companies)\b/);
});

/** What the checks say about every email of the demo in these states, with the settings given. */
async function verdicts(
  statuses: string[],
  settings: import("@/lib/growth/settings").Settings,
): Promise<{ about: string; blocks: string[]; stored: string[]; warnings: string[] }[]> {
  const { q } = await db();
  const crm = await import("@/lib/server/growth/store/crm");
  const { checkRecipient, judgeStoredCopy } = await import("@/lib/server/growth/guards");
  const emails = await q<import("@/lib/growth/types").Email>(
    "select * from growth.emails where direction = 'out' and status = any($1) order by id",
    [statuses],
  );
  return Promise.all(
    emails.map(async (e) => {
      const contact = (await crm.getContact(e.contact_id!))!;
      const company = (await crm.getCompany(e.company_id!))!;
      const isReply = e.kind === "reply";
      const recipient = await checkRecipient({ contact, company }, e.step ?? 0, settings, {
        isReply,
      });
      const copy = await judgeStoredCopy(e, { contact, company }, settings);
      return {
        about: `${e.status} ${e.kind} to ${company.name}`,
        blocks: [...recipient.blocks, ...copy.blocks],
        stored: e.guard!.blocks,
        warnings: e.guard!.warnings,
      };
    }),
  );
}

test("the demo's messages come with research, as an agent would have saved it", async () => {
  const { q } = await db();
  type Row = import("@/lib/growth/types").Email & {
    brief: import("@/lib/growth/types").ResearchBrief | null;
  };
  const emails = await q<Row>(
    `select e.*, to_jsonb(b) as brief from growth.emails e
     left join growth.research_briefs b on b.id = e.research_brief_id where e.direction = 'out' order by e.id`,
  );
  const without = emails.filter((e) => !e.brief);
  assert.deepEqual(
    without.map((e) => [e.status, e.kind, e.step]),
    [["pending_approval", "sequence", 0]],
    "one draft shows how a message without research looks",
  );
  for (const { brief, ...e } of emails) {
    if (!brief) continue;
    const about = `${e.kind} ${e.step} to ${e.to_addr}`;
    assert.deepEqual([brief.contact_id, brief.company_id], [e.contact_id, e.company_id], about);
    assert.ok(new Date(brief.created_at) <= e.created_at, about);
    if (e.kind === "sequence") {
      assert.equal(brief.reason_from, e.step ? "research" : null, about);
      assert.equal(Boolean(brief.reason_to_write), e.step! > 0, about);
    }
    const opened = brief.sources.map((s) => s.url);
    assert.ok(brief.findings.length > 0, about);
    for (const f of brief.findings) {
      assert.ok(opened.includes(f.url), `${f.url} was opened`);
      assert.match(f.url, /^https:\/\/[a-z-]+\.example\//);
      for (const figure of f.fact.match(/\d+/g) ?? []) assert.ok(f.quote.includes(figure), f.fact);
    }
    // These texts widen the claim check, so nothing about us may be in them.
    assert.doesNotMatch(JSON.stringify([brief.what_they_do, brief.findings]), /linwerk/i);
  }
  const newest = await q(
    `select 1 from growth.emails e where e.kind = 'reply' and e.research_brief_id is distinct from
       (select max(b.id) from growth.research_briefs b where b.company_id = e.company_id and b.created_at <= e.created_at)`,
  );
  assert.equal(newest.length, 0, "an answer goes with the newest research there was");
  assert.ok(
    (await count("growth.emails where kind = 'reply' and status = 'pending_approval'")) > 0,
  );
  assert.ok(
    emails.some((e) => e.step && e.status === "pending_approval"),
    "a follow-up with its reason waits",
  );
  assert.equal(
    await count(
      `growth.research_briefs b join growth.companies c on c.id = b.company_id
       where b.owner_note <> '' and c.chosen_at is not null`,
    ),
    1,
    "one message was asked for by a person",
  );
  assert.ok((await count(`growth.research_briefs where findings @> '[{"checked": false}]'`)) > 0);
  assert.equal(
    await count("growth.research_briefs where person is not null"),
    0,
    "as shipped, nobody is looked up",
  );
  for (const table of ["emails", "research_briefs", "handoffs", "runs", "events", "lessons"]) {
    const column = table === "emails" ? "concat_ws(' ', t.subject, t.body_text)" : "t::text";
    assert.equal(
      await count(`growth.${table} t where ${column} ~* 'cold email|campaign|sequence'`),
      0,
      table,
    );
  }
});

test("every demo draft that waits can be approved, and the blocked one is blocked by the rules", async () => {
  const waiting = await verdicts(["draft", "pending_approval", "approved"], await settingsWith());
  assert.ok(waiting.length >= 10, `${waiting.length} are waiting`);
  for (const v of waiting) assert.deepEqual([v.blocks, v.stored], [[], []], v.about);
  const blocked = await verdicts(["blocked"], await settingsWith());
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].blocks.join(), /150\+ engineers" is a company figure that/);
  assert.deepEqual(blocked[0].stored, blocked[0].blocks);

  // Some have nothing to look at but the text, and there is one with a warning.
  const pending = await verdicts(["pending_approval"], await settingsWith());
  assert.ok(pending.filter((v) => !v.warnings.length).length >= 3);
  assert.ok(pending.some((v) => v.warnings.length));

  assert.equal(await count("growth.companies where outreach_stopped_at is not null"), 1);
  assert.equal(await count("growth.experiments where status = 'proposed'"), 1);
  assert.equal(
    await count("growth.companies where country = 'GB' and legal_form_source is null"),
    0,
  );
});

test("with named people switched on the demo has people, and its drafts still pass", async () => {
  const { loadDemoData, clearDemoData } = await demo();
  const { q } = await db();
  const { saveSettings } = await import("@/lib/server/growth/store/settings");
  await clearDemoData();
  await saveSettings({ outreach: { namedContacts: true } });
  try {
    await loadDemoData();
    const people = await q<{ email: string | null; linkedin_url: string }>(
      "select email, linkedin_url from growth.contacts where full_name is not null",
    );
    for (const k of people) {
      if (k.email) assert.match(k.email, /@[a-z-]+\.example$/);
      assert.match(k.linkedin_url, /^https:\/\/www\.linkedin\.com\/in\/demo-[a-z0-9-]+$/);
    }
    assert.ok(people.some((k) => k.email) && people.some((k) => !k.email));
    const notes = await q<{ about: string; person: { fact: string }[] }>(
      `select k.full_name as about, b.person from growth.handoffs h
       join growth.contacts k on k.id = h.contact_id
       left join growth.research_briefs b on b.id = h.research_brief_id and b.contact_id = h.contact_id
       where h.kind = 'linkedin_touch'`,
    );
    assert.ok(notes.length > 0);
    for (const { about, person } of notes) assert.ok(person[0].fact.startsWith(about), about);
    const on = await settingsWith({ outreach: { namedContacts: true } });
    for (const v of await verdicts(["draft", "pending_approval", "approved"], on))
      assert.deepEqual([v.blocks, v.stored], [[], []], v.about);
  } finally {
    await clearDemoData();
    await q("truncate growth.settings");
    await loadDemoData();
  }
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
  await storeEmail({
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
  await storeEmail({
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
  const added = { companies: 1, contacts: 1, research_briefs: 1, emails: 1 };
  for (const table of TABLES) {
    if (table in added) assert.equal(left[table].length, added[table as keyof typeof added], table);
    else assert.deepEqual(left[table], early[table], table);
  }
  assert.equal((await crm.getCompany(company.id))?.name, "Real Co");
  assert.equal((await crm.getContact(contact.id))?.email, "test.person@kept.example");
  assert.deepEqual(await q("select subject from growth.emails"), [{ subject: "A real one" }]);
  assert.equal(await count("growth.kv where key = 'demo'"), 0);
});

test("what a person wrote or set while the demo was loaded stays, as the question before clearing says", async () => {
  await wipe();
  const crm = await import("@/lib/server/growth/store/crm");
  const learning = await import("@/lib/server/growth/store/learning");
  const { saveByHand } = await import("@/lib/server/growth/admin/learning");
  const { getSettings, saveSettings } = await import("@/lib/server/growth/store/settings");
  const { loadDemoData, clearDemoData } = await demo();
  await loadDemoData();
  const base = (await learning.activePlaybook("outreach"))?.version ?? 0;
  await saveByHand({ agent: "outreach", body: "Written by hand", note: "", base });
  const { dailyBudgetUsd } = await getSettings();
  await saveSettings({ dailyBudgetUsd: dailyBudgetUsd + 1 });
  await crm.suppress("email", "someone@elsewhere.example", "manual");
  await clearDemoData();
  assert.equal((await learning.activePlaybook("outreach"))?.body, "Written by hand");
  assert.equal((await getSettings()).dailyBudgetUsd, dailyBudgetUsd + 1);
  assert.equal(await crm.isSuppressed("someone@elsewhere.example"), "manual");
  await saveSettings({ dailyBudgetUsd });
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
