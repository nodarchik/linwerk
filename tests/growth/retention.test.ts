import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Contact, ContactStatus, Email, Handoff } from "@/lib/growth/types";
import { scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

/* The daily work on people's records: erasing what is no longer needed, and bringing back those who said "later". */

const NOW = new Date("2026-12-22T09:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  for (const name of ["ANTHROPIC_API_KEY", "OUTREACH_MAILBOXES", "LINKEDIN_ACCESS_TOKEN"]) {
    delete process.env[name];
  }
  const { q } = await import("@/lib/server/growth/db");
  const tables = await q<{ name: string }>(
    `select quote_ident(tablename) as name from pg_tables where schemaname = 'growth' and tablename <> 'migrations'`,
  );
  await q(`truncate ${tables.map((t) => `growth.${t.name}`).join(", ")} restart identity cascade`);
});

const load = async () => ({
  ...(await import("@/lib/server/growth/retention")),
  ...(await import("@/lib/server/growth/orchestrator/tick")),
  db: await import("@/lib/server/growth/db"),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
});

let n = 0;
/** A person stored so many days ago. */
async function person(o: { age: number; status?: ContactStatus; demo?: boolean }) {
  const { db, crm } = await load();
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({
    name: `Sample ${n}`,
    domain,
    country: "GB",
    summary: "Sells route planning software.",
    is_demo: o.demo,
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: `Robin Testname${n}`,
    title: "CTO",
    email: `robin.testname${n}@${domain}`,
    email_kind: "named",
    email_source: `https://${domain}/team/robin-testname`,
    linkedin_url: `https://linkedin.example/in/robin-testname${n}`,
    country: "GB",
  });
  await db.q(
    `update growth.contacts set created_at = $2, status = $3, notes = 'Met at a synthetic fair' where id = $1`,
    [contact.id, ago(o.age), o.status ?? "new"],
  );
  return (await crm.getContact(contact.id))!;
}

/** An outgoing email to someone, sent so many days ago when `sent` is given. */
async function email(to: Contact, o: { sent?: number; status?: string; transport?: string } = {}) {
  const { db, emails } = await load();
  const mail = await emails.createOutbound({
    contact_id: to.id,
    company_id: to.company_id,
    step: 0,
    subject: "Backend hiring",
    body_text: "Hello Robin,\n\nA synthetic message.",
    to_addr: to.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await db.q(
    `update growth.emails set status = $2, sent_at = $3, transport = $4, updated_at = coalesce($3, updated_at)
     where id = $1`,
    [
      mail.id,
      o.status ?? (o.sent === undefined ? "pending_approval" : "sent"),
      o.sent === undefined ? null : ago(o.sent),
      o.transport ?? "smtp",
    ],
  );
  return (await emails.getEmail(mail.id))!;
}

/** Something they, or their mail system, sent back. */
async function received(
  from: Contact,
  kind: "inbound" | "auto" | "bounce",
  days: number,
  body = "A synthetic answer.",
) {
  const { emails } = await load();
  return (await emails.saveInbound({
    contact_id: from.id,
    company_id: from.company_id,
    kind,
    subject: "Re: Backend hiring",
    body_text: body,
    from_addr: from.email!,
    to_addr: "team@outreach.example",
    message_id: `<in-${++n}@prospect.example>`,
    in_reply_to: null,
    classification: null,
    received_at: ago(days),
  }))!;
}

const purge = async (retention = DEFAULT_SETTINGS.retention) =>
  (await load()).purgeContacts({ ...DEFAULT_SETTINGS, retention }, NOW);
const contactOf = async (p: Contact) => (await (await load()).crm.getContact(p.id))!;
const isErased = async (p: Contact) => (await contactOf(p)).purged_at !== null;
const handoffsOf = async (p: Contact) =>
  (await load()).db.q<Handoff>("select * from growth.handoffs where contact_id = $1 order by id", [
    p.id,
  ]);

// ---------------------------------------------------------------------------------------------------------------------
// Erasing

test("someone never written to is erased after 30 days, and the row stays out of every queue", async () => {
  const { crm, db } = await load();
  const old = await person({ age: 31 });
  const recent = await person({ age: 29 });
  await db.q("update growth.companies set stage = 'qualified', fit_score = 90");

  assert.deepEqual(await purge(), { neverContacted: 1, noResponse: 0 });

  const row = await contactOf(old);
  assert.deepEqual(
    [row.full_name, row.first_name, row.title, row.email, row.linkedin_url, row.notes],
    [null, null, null, null, null, null],
  );
  assert.equal(row.email_source, null, "the address of a profile page can hold the name");
  assert.deepEqual(row.purged_at, NOW);
  assert.equal(row.country, "GB");
  assert.deepEqual(await contactOf(recent), recent);

  const company = (await crm.getCompany(old.company_id))!;
  assert.equal(company.summary, "Sells route planning software.");
  const queued = [
    ...(await crm.contactsForFirstTouch(0, 50)),
    ...(await crm.contactsForLinkedIn(0, 50)),
    ...(await crm.contactsForFollowUp(50)),
  ].map((t) => t.contact.id);
  assert.deepEqual(queued, [recent.id]);
});

test("someone who never answered is erased a year after the last email, which loses the address", async () => {
  const { emails, db } = await load();
  const silent = await person({ age: 500, status: "in_sequence" });
  await email(silent, { sent: 400 });
  const last = await email(silent, { sent: 366 });
  const written = await person({ age: 500, status: "finished" });
  await email(written, { sent: 400 });
  await email(written, { sent: 364 });

  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 1 });

  assert.equal((await contactOf(silent)).status, "finished");
  assert.ok(await isErased(silent));
  assert.ok(!(await isErased(written)), "the last email counts, not the first");
  const kept = (await emails.getEmail(last.id))!;
  assert.deepEqual(
    [kept.status, kept.to_addr, kept.subject, kept.body_text, kept.sent_at],
    ["sent", null, last.subject, last.body_text, last.sent_at],
  );
  const left = await db.q("select 1 from growth.emails where to_addr = $1", [silent.email]);
  assert.equal(left.length, 0);
});

test("drafts nobody sent are withdrawn, and a rehearsal does not count as writing to someone", async () => {
  const { emails } = await load();
  const p = await person({ age: 31, status: "in_sequence" });
  const rehearsed = await email(p, { sent: 5, transport: "dry_run" });
  const draft = await email(p);

  assert.deepEqual(await purge(), { neverContacted: 1, noResponse: 0 });
  const mail = (await emails.getEmail(draft.id))!;
  assert.deepEqual([mail.status, mail.to_addr], ["cancelled", null]);
  assert.equal((await emails.getEmail(rehearsed.id))!.status, "sent");
});

test("a message that is going out, or was cut off and may have arrived, counts as written", async () => {
  const { emails } = await load();
  const going = await person({ age: 900 });
  await email(going, { status: "sending" });
  const draft = await email(going);
  const cutOff = await person({ age: 100 });
  await email(cutOff, { status: "failed", sent: 10 });
  const refused = await person({ age: 100 });
  await email(refused, { status: "failed" });

  assert.deepEqual(await purge(), { neverContacted: 1, noResponse: 0 });
  assert.ok(await isErased(refused));
  assert.ok(!(await isErased(going)) && !(await isErased(cutOff)));
  assert.equal((await emails.getEmail(draft.id))!.status, "pending_approval");
});

test("a company's shared mailbox is no person's detail and stays", async () => {
  const { crm, db } = await load();
  const { company_id } = await person({ age: 1 });
  const add = (email: string, full_name?: string) =>
    crm.upsertContact({ company_id, email, full_name, email_kind: "role" });
  const shared = (await add("info@shared.example")).contact;
  const personal = (await add("robin.testname@shared.example")).contact;
  const named = (await add("hello@shared.example", "Robin Testname")).contact;
  await db.q("update growth.contacts set created_at = $1", [ago(900)]);

  await purge();
  assert.equal((await contactOf(shared)).email, "info@shared.example");
  assert.ok(!(await isErased(shared)));
  assert.ok((await isErased(personal)) && (await isErased(named)));
});

test("people who answered, are in a conversation or have an open handoff are kept", async () => {
  const { emails } = await load();
  const answered = await person({ age: 900, status: "not_interested" });
  await email(answered, { sent: 800 });
  await received(answered, "inbound", 790);
  const replied = await person({ age: 900, status: "replied" });
  const interested = await person({ age: 900, status: "interested" });
  const open = await person({ age: 900 });
  const handoff = await emails.createHandoff({
    kind: "review",
    contact_id: open.id,
    title: "Look at this",
    brief: "Synthetic",
  });

  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 0 });
  for (const p of [answered, replied, interested, open]) {
    assert.deepEqual(await contactOf(p), p);
  }

  await emails.closeHandoff(handoff.id, "dismissed");
  assert.deepEqual(await purge(), { neverContacted: 1, noResponse: 0 });
  assert.ok(await isErased(open));
});

test("a LinkedIn note a person sent counts as writing to someone", async () => {
  const { emails, db } = await load();
  const p = await person({ age: 40 });
  const note = await emails.createHandoff({
    kind: "linkedin_touch",
    contact_id: p.id,
    title: `LinkedIn note to ${p.full_name} at Sample`,
    brief: `${p.full_name}, CTO: ${p.linkedin_url}`,
  });
  const close = (days: number) =>
    db.q("update growth.handoffs set status = 'done', closed_at = $2 where id = $1", [
      note.id,
      ago(days),
    ]);
  await close(2);
  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 0 });
  await close(366);
  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 1 });
  const [closed] = await handoffsOf(p);
  assert.equal(closed.title, "LinkedIn note to [erased] at Sample");
  assert.ok(!closed.brief.includes("robin") && !closed.brief.includes("Robin"));
});

test("an automatic answer is not an answer, and nothing in it or in the feed names them afterwards", async () => {
  const { runs, db } = await load();
  const p = await person({ age: 500, status: "bounced" });
  const bounced = await email(p, { sent: 400, status: "bounced" });
  await db.q("update growth.emails set error = $2 where id = $1", [
    bounced.id,
    `550 5.1.1 <${p.email}>: no such user`,
  ]);
  await received(p, "bounce", 400, `Delivery to ${p.email} failed`);
  await received(p, "auto", 401, `I am away. ${p.full_name}, CTO`);
  await runs.logEvent("email.sent", `Email 1 to ${p.full_name} at Sample`, {
    refType: "email",
    refId: bounced.id,
  });
  await runs.logEvent("contact.skipped", `Skipped ${p.email}`, {
    refType: "contact",
    refId: p.id,
  });

  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 1 });

  assert.equal((await contactOf(p)).status, "bounced", "why the emails stopped is still known");
  for (const table of ["contacts", "emails", "handoffs", "events"]) {
    const rows = await db.q<{ t: string }>(`select t::text as t from growth.${table} t`);
    for (const { t } of rows) assert.doesNotMatch(t, /testname/i, table);
  }
  const summaries = (await runs.listEvents()).map((e) => e.summary);
  assert.ok(summaries.includes("Email 1 to [erased] at Sample"));
});

test("the suppression list is left alone and still protects an erased person", async () => {
  const { crm } = await load();
  const p = await person({ age: 500, status: "unsubscribed" });
  await email(p, { sent: 400 });
  await crm.suppress("email", p.email!, "unsubscribed", "one-click");
  const list = await crm.listSuppressions();

  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 1 });
  assert.deepEqual(await crm.listSuppressions(), list);
  assert.equal(await crm.isSuppressed(p.email!), "unsubscribed");
  assert.equal((await contactOf(p)).status, "unsubscribed");
});

test("demo people are left alone", async () => {
  const demo = await person({ age: 900, demo: true });
  const written = await person({ age: 900, demo: true });
  const mail = await email(written, { sent: 800 });
  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 0 });
  assert.deepEqual(await contactOf(demo), demo);
  assert.deepEqual(await (await load()).emails.getEmail(mail.id), mail);
});

test("a second run changes nothing more, and each run leaves one event with the counts", async () => {
  const { db, runs } = await load();
  await person({ age: 31 });
  const silent = await person({ age: 500 });
  await email(silent, { sent: 366 });
  const rows = async () => ({
    contacts: await db.q("select * from growth.contacts order by id"),
    emails: await db.q("select * from growth.emails order by id"),
  });

  await purge();
  const first = await rows();
  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 0 });
  assert.deepEqual(await rows(), first);
  const events = await runs.listEvents({ types: ["contacts.purged"] });
  assert.deepEqual(
    events.map((e) => e.data),
    [
      { neverContacted: 0, noResponse: 0 },
      { neverContacted: 1, noResponse: 1 },
    ],
  );
});

test("the periods come from the settings, within limits that protect against a slip", async () => {
  const p = await person({ age: 8 });
  const silent = await person({ age: 100 });
  await email(silent, { sent: 59 });
  for (const wrong of [0, Number.NaN]) {
    await assert.rejects(purge({ neverContactedDays: wrong, noResponseDays: 365 }), /at least 1/);
    await assert.rejects(purge({ neverContactedDays: 30, noResponseDays: wrong }), /at least 1/);
  }
  assert.ok(!(await isErased(p)));

  assert.deepEqual(await purge({ neverContactedDays: 7, noResponseDays: 10 }), {
    neverContacted: 1,
    noResponse: 0,
  });
  assert.ok(!(await isErased(silent)), "the opt-out link in the email still has to work");
});

test("a reply that is being filed at the same moment wins over the purge", async () => {
  const { db, purgeContacts } = await load();
  const { getPool } = await import("@/lib/server/db");
  const p = await person({ age: 500, status: "finished" });
  await email(p, { sent: 400 });
  const other = await getPool().connect();
  try {
    await other.query("begin");
    await other.query("update growth.contacts set status = 'replied' where id = $1", [p.id]);
    const report = await purgeContacts(DEFAULT_SETTINGS, NOW);
    assert.deepEqual(report, { neverContacted: 0, noResponse: 0 });
    await other.query("commit");
  } finally {
    other.release();
  }
  assert.equal((await db.one<Contact>("select * from growth.contacts"))!.email, p.email);
});

// ---------------------------------------------------------------------------------------------------------------------
// Coming back

/** Someone who said "not now" 90 days ago, and whose date came yesterday. */
async function later(text = "Please try again after the summer.") {
  const { db, runs } = await load();
  const p = await person({ age: 200, status: "replied" });
  const mail = await received(p, "inbound", 90, text);
  await db.q("update growth.emails set classification = 'not_now' where id = $1", [mail.id]);
  await db.q("update growth.contacts set next_step_at = $2 where id = $1", [p.id, ago(1)]);
  await runs.logEvent("reply.classified", "not now", { refType: "email", refId: mail.id });
  return { p: (await contactOf(p))!, mail };
}
const raise = async () => (await load()).raiseComeBacks(DEFAULT_SETTINGS, NOW);

test("a person whose date has come is handed to the team once, with their own words", async () => {
  const { db, emails } = await load();
  const { p, mail } = await later();
  await received(p, "auto", 20, "I am away.");
  const early = await later();
  await db.q("update growth.contacts set next_step_at = $2 where id = $1", [early.p.id, ago(-1)]);

  assert.deepEqual(await raise(), { handoffs: 1 });

  const [handoff] = await handoffsOf(p);
  assert.deepEqual(
    [handoff.kind, handoff.status, handoff.company_id, handoff.email_id, handoff.draft],
    ["reply_needed", "open", p.company_id, mail.id, null],
  );
  assert.ok(handoff.title.includes(p.full_name!));
  assert.match(
    handoff.brief,
    /On 23 September 2026 they wrote:\n"Please try again after the summer\."/,
  );
  assert.match(handoff.brief, /21 December 2026/);
  assert.deepEqual(await handoffsOf(early.p), []);
  assert.equal((await contactOf(p)).status, "replied");

  // Not while it is open, and not again once a person has dealt with it.
  assert.deepEqual(await raise(), { handoffs: 0 });
  await emails.closeHandoff(handoff.id, "done");
  assert.deepEqual(await raise(), { handoffs: 0 });
  assert.equal((await handoffsOf(p)).length, 1);
  const out = await db.q<Email>("select * from growth.emails where direction = 'out'");
  assert.deepEqual(out, [], "nothing is written to them automatically");
});

test("an open handoff holds the return back until it is closed", async () => {
  const { emails } = await load();
  const { p } = await later();
  const open = await emails.createHandoff({
    kind: "review",
    contact_id: p.id,
    title: "Another matter",
    brief: "Synthetic",
  });
  assert.deepEqual(await raise(), { handoffs: 0 });
  assert.equal((await handoffsOf(p)).length, 1);
  await emails.closeHandoff(open.id, "done");
  assert.deepEqual(await raise(), { handoffs: 1 });
});

test("nobody who opted out since, or whose company did, is brought back", async () => {
  const { crm, db } = await load();
  const { stopContact } = await import("@/lib/server/growth/mail/unsubscribe");
  const a = await later();
  await stopContact(a.p.id, a.p.email!, "unsubscribed", "one-click");
  const b = await later();
  await crm.suppress("domain", b.p.email!.split("@")[1], "manual");
  const demo = await later();
  await db.q("update growth.companies set is_demo = true where id = $1", [demo.p.company_id]);

  assert.deepEqual(await raise(), { handoffs: 0 });
});

// ---------------------------------------------------------------------------------------------------------------------
// The tick

const at = (now: Date) => async () => {
  const { tick } = await load();
  const never = async (): Promise<never> => assert.fail("nothing may leave in this test");
  return tick({ now, client: scripted([]).client, publish: { fetch: never } });
};
/** Settings in which no agent runs, so that a tick does only its own work. */
const agentsOff = async () =>
  (await load()).settings.saveSettings({
    agents: Object.fromEntries(
      Object.keys(DEFAULT_SETTINGS.agents).map((a) => [a, { enabled: false }]),
    ),
  } as never);

test("the tick does both once a day, also when ticks overlap", async () => {
  const { runs } = await load();
  await agentsOff();
  const old = await person({ age: 31 });
  const { p } = await later();

  const pair = await Promise.all([at(NOW)(), at(NOW)()]);
  const total = (pick: (r: (typeof pair)[number]) => number | undefined) =>
    pair.reduce((sum, r) => sum + (pick(r) ?? 0), 0);
  assert.equal(
    total((r) => r.steps.retention?.result?.neverContacted),
    1,
  );
  assert.equal(
    total((r) => r.steps.comeBacks?.result?.handoffs),
    1,
  );
  assert.ok(await isErased(old));
  assert.equal((await handoffsOf(p)).length, 1);

  const another = await person({ age: 31 });
  const again = await at(new Date(NOW.getTime() + 3_600_000))();
  assert.match(again.steps.retention!.result!.skipped!, /today/);
  assert.match(again.steps.comeBacks!.result!.skipped!, /today/);
  assert.ok(!(await isErased(another)));
  assert.equal((await runs.listEvents({ types: ["contacts.purged"] })).length, 1);

  // 20:30 UTC is the next day in Tbilisi.
  const next = await at(new Date("2026-12-22T20:30:00Z"))();
  assert.equal(next.steps.retention?.result?.neverContacted, 1);
  assert.ok(await isErased(another));
});

test("a failure in one is reported, the rest goes on, and it is tried again", async (t) => {
  const { settings } = await load();
  t.mock.method(console, "error", () => {});
  await agentsOff();
  const old = await person({ age: 31 });
  const { p } = await later();
  await settings.saveSettings({ retention: { neverContactedDays: 0 } });

  const report = await at(NOW)();
  assert.match(report.steps.retention!.error!, /neverContactedDays/);
  assert.equal(report.steps.comeBacks?.result?.handoffs, 1);
  assert.ok(report.steps.leftovers?.result);
  assert.equal((await handoffsOf(p)).length, 1);

  await settings.saveSettings({ retention: { neverContactedDays: 30 } });
  const second = await at(new Date(NOW.getTime() + 300_000))();
  assert.equal(second.steps.retention?.result?.neverContacted, 1);
  assert.ok(await isErased(old));
});

test("neither runs while the kill switch is on or demo data is loaded", async () => {
  const { purgeDaily, comeBacksDaily, settings, db } = await load();
  await agentsOff();
  const old = await person({ age: 31 });
  const { p } = await later();
  const s = await settings.getSettings();
  const both = async (why: RegExp) => {
    const report = await at(NOW)();
    assert.match(report.stopped!, why);
    assert.equal(report.steps.retention, undefined);
    assert.equal(report.steps.comeBacks, undefined);
    // Thrown after the tick had read its settings.
    assert.match((await purgeDaily(s, NOW)).skipped!, why);
    assert.match((await comeBacksDaily(s, NOW)).skipped!, why);
    assert.ok(!(await isErased(old)));
    assert.deepEqual(await handoffsOf(p), []);
  };

  await settings.saveSettings({ killSwitch: true });
  await both(/kill switch/);
  await settings.saveSettings({ killSwitch: false });
  const demo = await person({ age: 900, demo: true });
  await both(/Demo data/);

  await db.q("delete from growth.companies where id = $1", [demo.company_id]);
  assert.equal((await purgeDaily(s, NOW)).neverContacted, 1);
  assert.equal((await comeBacksDaily(s, NOW)).handoffs, 1);
});

// ---------------------------------------------------------------------------------------------------------------------
// What prospects are told

test("the notice for prospects states the periods in force and is in the sitemap", async () => {
  const { PROSPECT_NOTICE } = await import("@/app/(site)/privacy/prospects/notice");
  const { default: sitemap } = await import("@/app/sitemap");
  const text = JSON.stringify(PROSPECT_NOTICE.body);
  const { neverContactedDays, noResponseDays } = DEFAULT_SETTINGS.retention;
  assert.ok(text.includes(`erase your details ${neverContactedDays} days after`));
  assert.ok(text.includes(`erase them ${Math.round(noResponseDays / 30.4)} months after`));
  const urls = (await sitemap()).map((entry) => entry.url);
  assert.ok(urls.includes("https://linwerk.com/privacy/prospects"));
});
