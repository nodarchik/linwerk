import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Contact, ContactStatus, Email, Handoff, Job } from "@/lib/growth/types";
import { scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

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
  const [{ step }] = await db.q<{ step: number }>(
    "select count(*)::int as step from growth.emails where contact_id = $1 and direction = 'out'",
    [to.id],
  );
  const mail = await storeEmail({
    contact_id: to.id,
    company_id: to.company_id,
    step,
    subject: "Backend hiring",
    body_text: "Hello Robin,\n\nA synthetic message.",
    to_addr: to.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await db.q(
    `update growth.emails set status = $2, sent_at = $3, transport = $4, updated_at = coalesce($3, updated_at),
       approved_by = case when $2 = 'approved' then 'person' end where id = $1`,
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

const purge = async (
  retention: Partial<typeof DEFAULT_SETTINGS.retention> = {},
  limitMs?: number,
) =>
  (await load()).purgeContacts(
    { ...DEFAULT_SETTINGS, retention: { ...DEFAULT_SETTINGS.retention, ...retention } },
    NOW,
    limitMs,
  );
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

test("someone who never answered is erased a year after the last email, and the texts go with them", async () => {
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
    ["sent", null, "", "", last.sent_at],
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
  const row = (await emails.getEmail(rehearsed.id))!;
  assert.equal(row.status, "sent");
  for (const m of [mail, row]) {
    assert.deepEqual(
      [m.subject, m.original_subject, m.body_text, m.original_body, m.approved_body, m.guard],
      ["", null, "", null, null, null],
      "a text that never left has no reason to stay",
    );
  }
});

test("a message that was still to be read or sent is not withdrawn in silence", async () => {
  const { db, emails } = await load();
  const waiting = await person({ age: 31 });
  await email(waiting);
  const approved = await person({ age: 31 });
  await email(approved, { status: "approved" });
  const noted = await person({ age: 31 });
  await emails.createHandoff({
    kind: "linkedin_touch",
    contact_id: noted.id,
    company_id: noted.company_id,
    research_brief_id: null,
    title: `LinkedIn note to ${noted.full_name}`,
    brief: "x",
    draft: "Hi Robin",
  });
  const blocked = await person({ age: 31 });
  await email(blocked, { status: "blocked" });
  await person({ age: 31 });

  assert.deepEqual(await purge(), { neverContacted: 5, noResponse: 0 });
  const tasks = await db.q<Handoff>(
    "select * from growth.handoffs where status = 'open' order by id",
  );
  assert.deepEqual(
    tasks.map((h) => [h.kind, h.contact_id, h.company_id]),
    [waiting, approved, noted].map((p) => ["review", null, p.company_id]),
  );
  for (const h of tasks) {
    assert.match(h.title, /^A message to Sample \d+ was withdrawn$/);
    assert.match(h.brief, /Nothing was sent/);
    assert.doesNotMatch(`${h.title} ${h.brief}`, /Robin|Testname/);
  }
  await purge();
  assert.equal((await db.q("select 1 from growth.handoffs where status = 'open'")).length, 3);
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
  await email(answered, { sent: 720 });
  await received(answered, "inbound", 710);
  const replied = await person({ age: 700, status: "replied" });
  const interested = await person({ age: 700, status: "interested" });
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
    research_brief_id: null,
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
  const due = await person({ age: 31 });
  for (const wrong of [0, Number.NaN]) {
    for (const name of ["neverContactedDays", "noResponseDays", "answeredDays", "traceDays"]) {
      await assert.rejects(purge({ [name]: wrong }), /at least 1/);
      assert.ok(!(await isErased(due)), `nobody is erased with ${name} at ${wrong}`);
    }
  }
  assert.ok(!(await isErased(p)));

  assert.deepEqual(await purge({ neverContactedDays: 7, noResponseDays: 10 }), {
    neverContacted: 2,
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

test("someone who answered is erased two years after the last message, unless there is a reason to keep them", async () => {
  const { db, emails } = await load();
  /** Someone whose last message is older than the period. */
  const quiet = async (status: ContactStatus = "not_interested") => {
    const p = await person({ age: 900, status });
    await email(p, { sent: 800 });
    await received(p, "inbound", 731, "My number is 555 0100");
    return p;
  };
  const gone = await quiet();
  const interested = await quiet("interested");
  const recent = await quiet();
  await received(recent, "inbound", 729);
  const byHand = await quiet("replied");
  const note = await emails.createHandoff({
    kind: "reply_needed",
    contact_id: byHand.id,
    title: "Answer them",
    brief: "Synthetic",
  });
  await db.q("update growth.handoffs set status = 'done', closed_at = $2 where id = $1", [
    note.id,
    ago(100),
  ]);
  const client = await quiet();
  await db.q("update growth.companies set stage = 'won' where id = $1", [client.company_id]);
  const returning = await quiet("replied");
  await db.q("update growth.contacts set next_step_at = $2 where id = $1", [
    returning.id,
    ago(-20),
  ]);
  const asking = await quiet();
  await emails.createHandoff({
    kind: "review",
    contact_id: asking.id,
    title: "They ask what we hold",
    brief: "Synthetic",
  });

  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 0, answered: 2 });
  for (const p of [gone, interested]) {
    assert.ok(await isErased(p));
    assert.equal((await contactOf(p)).email, null);
  }
  for (const p of [recent, byHand, client, returning, asking]) assert.ok(!(await isErased(p)));
  const left = await db.q("select 1 from growth.emails where contact_id = $1 and body_text <> ''", [
    gone.id,
  ]);
  assert.equal(left.length, 0, "their own words go as well as ours");
});

test("whoever objected by reply is erased like someone who used the link, and stays on the list", async () => {
  const { crm } = await load();
  const byReply = await person({ age: 500, status: "unsubscribed" });
  await email(byReply, { sent: 370 });
  await received(byReply, "inbound", 366, "Unsubscribe");
  const lately = await person({ age: 500, status: "unsubscribed" });
  await email(lately, { sent: 370 });
  await received(lately, "inbound", 364, "Unsubscribe");

  assert.equal(await crm.isSuppressed(byReply.email!), null);
  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 1 });
  assert.ok((await isErased(byReply)) && !(await isErased(lately)));
  assert.equal((await contactOf(byReply)).status, "unsubscribed");
  assert.equal(
    await crm.isSuppressed(byReply.email!),
    "unsubscribed",
    "listed before it is erased",
  );
});

test("a LinkedIn note that nobody sent does not keep a person for ever", async () => {
  const { emails } = await load();
  const p = await person({ age: 31 });
  await emails.createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    contact_id: p.id,
    title: `LinkedIn note to ${p.full_name} at Sample`,
    brief: "Synthetic",
    draft: "Hi Robin, a synthetic note.",
  });
  assert.deepEqual(await purge(), { neverContacted: 1, noResponse: 0 });
  const [note] = await handoffsOf(p);
  assert.deepEqual([note.status, note.draft], ["dismissed", null]);
});

/** Leaves a person in every place where the agents' work names people. */
async function traced(p: Contact) {
  const { db, runs, emails } = await load();
  const run = async (kind: string, input: object, title: string) => {
    const { id } = await runs.createRun({
      agent: "inbox",
      kind,
      trigger: "manual",
      model: "synthetic",
      title,
    });
    await db.q(
      `update growth.runs set status = 'ok', cost_usd = 0.25, turns = 3, input = $2::jsonb, title = $3,
         summary = $4, error = $5 where id = $1`,
      [id, JSON.stringify(input), title, `Read what ${p.full_name} wrote`, `550 <${p.email}>`],
    );
    return id;
  };
  const step = (run_id: number, input: unknown, output: unknown) =>
    db.q(
      `insert into growth.steps (run_id, seq, type, name, input, output)
       values ($1, 1, 'tool', 'synthetic', $2::jsonb, $3::jsonb)`,
      [run_id, JSON.stringify(input), JSON.stringify(output)],
    );
  const mail = await email(p, { sent: 10 });
  const own = await run(
    "triage",
    { email_id: mail.id, contact_id: p.id },
    `Reply from ${p.full_name}`,
  );
  await step(own, { email_id: mail.id }, "They take over as head of platform and Robin is away");
  const scout = await run("find", { segment: "x" }, "Find companies");
  await step(
    scout,
    { company_id: p.company_id, first_name: "Robin", last_name: p.full_name!.split(" ")[1] },
    { found: [{ name: p.full_name, email: p.email, profile: p.linkedin_url }], count: 2 },
  );
  await db.q(
    `insert into growth.reports (kind, title, question, body_md, metrics)
     values ('question', $1, $1, $2, $3::jsonb)`,
    [
      `What did ${p.full_name} say?`,
      `They wrote on Monday.\n\n${p.full_name!.replace(" ", "\n")} is the CTO (${p.email}).`,
      JSON.stringify({ sent: 4, names: [p.full_name] }),
    ],
  );
  await runs.logEvent("email.drafted", `Draft for ${p.full_name}`, {
    refType: "email",
    refId: mail.id,
    data: { why: "Robin took over as CTO in May", step: 0, variant: "fact-first" },
  });
  await runs.logEvent("companies.imported", `Two rows, one of them ${p.email}`, {
    data: { sample: p.full_name },
  });
  await emails.createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    contact_id: p.id,
    title: `LinkedIn note to ${p.full_name}`,
    brief: `See ${p.linkedin_url}`,
    draft: "Hi Robin, a synthetic note.",
  });
  await db.q(
    `insert into growth.suppressions (kind, value, reason, note) values ('domain', $1, 'manual', $2)`,
    [`listed${p.id}.example`, `${p.full_name} asked for it on the phone`],
  );
  await db.q(
    `update growth.companies set summary = $2, fit_reason = $3, notes = $4, signals = $5::jsonb, source_url = $6
     where id = $1`,
    [
      p.company_id,
      `Sells route planning software. ${p.full_name} joined in May.`,
      `The team under Ms ${p.full_name!.split(" ")[1]} is growing.`,
      `Ask ${p.email}`,
      JSON.stringify([
        {
          type: "news",
          detail: `${p.full_name!.toUpperCase()} joins`,
          url: null,
          date: "2026-05-01",
        },
      ]),
      `https://news.example/${p.full_name!.replace(" ", "-").toLowerCase()}-joins`,
    ],
  );
  return { own, scout, mail };
}

const everything = async () => {
  const { db } = await load();
  const tables = await db.q<{ name: string }>(
    `select tablename as name from pg_tables where schemaname = 'growth' and tablename not in ('migrations', 'suppressions')`,
  );
  const rows: { table: string; t: string }[] = [];
  for (const { name } of tables) {
    // The company's own address stays: it is not the person's.
    const found = await db.q<{ t: string }>(`select t::text as t from growth.${name} t`);
    rows.push(...found.map(({ t }) => ({ table: name, t })));
  }
  return rows;
};

test("a request to be forgotten clears a person out of everything the agents stored", async () => {
  const { erasePerson, crm, db, runs } = await load();
  const p = await person({ age: 3, status: "in_sequence" });
  const { own, scout } = await traced(p);
  const answer = await received(p, "inbound", 1, "I am Robin, please delete my data");
  const waiting = await email(p, { status: "approved" });
  const other = await person({ age: 3 });

  assert.deepEqual(await erasePerson(p.id, { suppress: true }), { erased: true });

  for (const { table, t } of await everything()) {
    assert.doesNotMatch(t, new RegExp(`testname${n - 2}\\b|testname${n - 2}@`, "i"), table);
  }
  const text = (await everything()).filter((r) => !r.t.includes(other.email!));
  for (const { table, t } of text) {
    if (table === "contacts" || table === "companies") continue;
    assert.doesNotMatch(t, /\bRobin\b/, `${table} keeps the first name`);
  }
  assert.equal(await crm.isSuppressed(p.email!), "unsubscribed");
  const listed = await crm.listSuppressions();
  assert.equal(
    listed.find((s) => s.kind === "domain")!.note,
    "[erased] asked for it on the phone",
    "the entry stays, without the name",
  );
  const row = await contactOf(p);
  assert.deepEqual([row.full_name, row.email, row.status], [null, null, "unsubscribed"]);
  const mails = await db.q<Email>("select * from growth.emails where contact_id = $1", [p.id]);
  assert.equal(mails.find((m) => m.id === waiting.id)!.status, "cancelled");
  assert.ok(mails.every((m) => m.body_text === "" && m.subject === ""));
  assert.equal(
    mails.find((m) => m.id === answer.id)!.classification,
    "other",
    "nobody has to read it",
  );

  // What is left is what the figures and the rest of the work need.
  const kept = await db.q<{ id: number; cost: number; turns: number; status: string }>(
    "select id, cost_usd::float8 as cost, turns, status from growth.runs where id = any($1) order by id",
    [[own, scout]],
  );
  assert.deepEqual(
    kept.map((r) => [r.cost, r.turns, r.status]),
    [
      [0.25, 3, "ok"],
      [0.25, 3, "ok"],
    ],
  );
  const company = (await crm.getCompany(p.company_id))!;
  assert.equal(company.summary, "Sells route planning software. [erased] joined in May.");
  assert.equal(company.fit_reason, "The team under Ms [erased] is growing.");
  const [step] = await db.q<{ output: { count: number } }>(
    "select output from growth.steps where run_id = $1",
    [scout],
  );
  assert.equal(step.output.count, 2);
  const [report] = await db.q<{ body_md: string; metrics: { sent: number } }>(
    "select body_md, metrics from growth.reports",
  );
  assert.match(report.body_md, /They wrote on Monday\./);
  assert.equal(report.metrics.sent, 4);
  const [drafted] = await runs.listEvents({ types: ["email.drafted"] });
  assert.deepEqual(drafted.data, { step: 0, variant: "fact-first" });

  assert.equal((await contactOf(other)).full_name, other.full_name, "somebody else is left alone");
  assert.deepEqual(await erasePerson(p.id, { suppress: false }), {
    erased: false,
    why: "The details of this person were erased already.",
  });
  assert.equal((await erasePerson(9999, { suppress: true })).erased, false);
});

/** A job as a person's request leaves it. */
async function request(
  payload: Record<string, unknown>,
  o: { kind?: string; status?: string; age?: number; error?: string } = {},
) {
  const { db } = await load();
  const over = !["queued", "running"].includes(o.status ?? "queued");
  return (await db.one<Job>(
    `insert into growth.jobs (agent, kind, trigger, payload, status, last_error, created_at, finished_at)
     values ($1, $2, 'manual', $3::jsonb, $4, $5, $6, $7) returning *`,
    [
      o.kind === "answer" ? "inbox" : "outreach",
      o.kind ?? "draft",
      JSON.stringify(payload),
      o.status ?? "queued",
      o.error ?? null,
      ago(o.age ?? 0),
      over ? ago(o.age ?? 0) : null,
    ],
  ))!;
}
const jobOf = async (j: Job) =>
  (await (await load()).db.one<Job>("select * from growth.jobs where id = $1", [j.id]))!;

/** Another person at the same company. */
async function colleagueOf(p: Contact) {
  const { crm } = await load();
  const { contact } = await crm.upsertContact({
    company_id: p.company_id,
    full_name: `Kim Mockford${++n}`,
    email: `kim.mockford${n}@${p.email!.split("@")[1]}`,
    email_kind: "named",
  });
  return contact;
}

test("research on a person goes with them, and their name leaves research on others", async () => {
  const { erasePerson, crm, db, emails } = await load();
  const { addBrief, getBrief } = await import("@/lib/server/growth/store/briefs");
  const p = await person({ age: 3 });
  const last = p.full_name!.split(" ")[1];
  const colleague = await colleagueOf(p);
  const other = await person({ age: 3 });
  const naming = (fact: string) => ({
    fact,
    date: "2026-11",
    quote: fact,
    url: `https://news.example/${p.full_name!.replace(" ", "-").toLowerCase()}`,
    checked: true,
  });
  const own = await addBrief({
    company_id: p.company_id,
    contact_id: p.id,
    what_they_do: "Sells route planning software.",
    person: [naming("Robin spoke about routing")],
    owner_note: "Say hello to Robin",
  });
  const waiting = await email(p);
  await db.q("update growth.emails set research_brief_id = $2 where id = $1", [waiting.id, own.id]);
  const note = await emails.createHandoff({
    kind: "linkedin_touch",
    contact_id: p.id,
    research_brief_id: own.id,
    title: `LinkedIn note to ${p.full_name}`,
    brief: "Synthetic",
    draft: "Hi Robin",
  });
  await db.q("update growth.handoffs set status = 'dismissed', reject_reason = $2 where id = $1", [
    note.id,
    "Robin knows us already",
  ]);
  const texts = (company_id: number, contact_id: number | null) =>
    addBrief({
      company_id,
      contact_id,
      what_they_do: `Sells route planning software. ${p.full_name} founded it in 2009.`,
      findings: [naming(`${p.full_name} announced a new product`)],
      person: contact_id ? [naming(`Works with Ms ${last} on routing`)] : null,
      why_fit: `The team under Ms ${last} is growing`,
      angle: `Mention the talk of ${p.full_name}`,
      not_found: [`Whether ${p.full_name} decides`],
      sources: [{ title: `Interview with ${p.full_name}`, url: naming("").url }],
      reason_to_write: `${p.email} is quoted in the news`,
      reason_from: "research",
      owner_note: `Say that ${p.full_name} sent me`,
    });
  const theirs = await texts(p.company_id, colleague.id);
  const companys = await texts(p.company_id, null);
  const elsewhere = await texts(other.company_id, other.id);
  const untouched = await briefFor({ contact_id: colleague.id, company_id: p.company_id });

  assert.deepEqual(await erasePerson(p.id, { suppress: false }), { erased: true });

  assert.equal(await getBrief(own.id), null);
  const [closed] = await handoffsOf(p);
  assert.deepEqual([closed.research_brief_id, closed.reject_reason], [null, null]);
  assert.equal((await emails.getEmail(waiting.id))!.research_brief_id, null);
  const left = await db.q<{ t: string }>(`select t::text as t from growth.research_briefs t`);
  assert.equal(left.length, 4);
  for (const { t } of left) assert.doesNotMatch(t, new RegExp(`${last}|robin`, "i"));
  for (const b of [theirs, companys, elsewhere]) {
    const now = (await getBrief(b.id))!;
    assert.equal(
      now.what_they_do,
      "Sells route planning software. [erased] founded it in 2009.",
      "the rest of it stays",
    );
    assert.equal(now.findings[0].fact, "[erased] announced a new product");
    assert.deepEqual([now.findings[0].date, now.findings[0].checked], ["2026-11", true]);
    assert.equal(now.why_fit, "The team under Ms [erased] is growing");
    assert.equal(now.owner_note, "Say that [erased] sent me");
  }
  assert.deepEqual(await getBrief(untouched.id), untouched);
  assert.equal((await crm.getContact(colleague.id))!.full_name, colleague.full_name);
});

test("a request for a message to an erased person is withdrawn, and one for a colleague goes on", async () => {
  const { erasePerson, db } = await load();
  const { takeEndedRequests } = await import("@/lib/server/growth/store/runs");
  const p = await person({ age: 3 });
  const last = p.full_name!.split(" ")[1];
  const colleague = await colleagueOf(p);
  const answer = await received(p, "inbound", 1);
  const theirs = await received(colleague, "inbound", 1);
  const note = "Robin asked me about the audit";
  const queued = await request({ contactId: p.id, note, again: "research" });
  const rewrite = await request({ email_id: answer.id, note }, { kind: "answer" });
  const running = await request({ contactId: p.id, note }, { status: "running" });
  const failed = await request(
    { contactId: p.id, note },
    { status: "failed", error: "Robin was away" },
  );
  const goesOn = await request({
    contactId: colleague.id,
    note: `${p.full_name} sent me, and Ms ${last} says hello`,
  });
  const titled = await request(
    { email_id: theirs.id, note: `Ms ${last} says hello` },
    { kind: "answer" },
  );
  const company = await request({ companyId: p.company_id }, { kind: "brief" });
  // The queue takes any payload, so one that makes no sense may not stop an erasure.
  const odd = await request({ contactId: "nobody", note: "Synthetic" });

  assert.deepEqual(await erasePerson(p.id, { suppress: false }), { erased: true });

  const why = "The details of this person were erased";
  for (const [job, status, error] of [
    [queued, "cancelled", why],
    [rewrite, "cancelled", why],
    [running, "running", null],
    [failed, "failed", null],
  ] as const) {
    const now = await jobOf(job);
    assert.deepEqual([now.status, now.last_error, "note" in now.payload], [status, error, false]);
  }
  assert.deepEqual((await jobOf(queued)).payload, { contactId: p.id, again: "research" });
  const kept = await jobOf(goesOn);
  assert.equal(kept.status, "queued");
  assert.deepEqual(kept.payload, {
    contactId: colleague.id,
    note: "[erased] sent me, and Ms [erased] says hello",
  });
  assert.equal((await jobOf(titled)).payload.note, "Ms [erased] says hello");
  assert.deepEqual(await jobOf(company), company);
  assert.deepEqual(await jobOf(odd), odd);
  const all = await db.q<{ t: string }>(`select t::text as t from growth.jobs t`);
  for (const { t } of all) assert.doesNotMatch(t, new RegExp(`${last}|robin`, "i"));
  assert.deepEqual(await takeEndedRequests(), [], "nobody is told that no message was prepared");
});

const OF_TEAM = "Say that we heard she is on leave";
/** A run of the outreach agent that wrote to one person, or was about several as runs were before. */
async function runAbout(ids: number[], text: string, status: "ok" | "running" = "ok") {
  const { createRun, addStep, finishRun, getRun, listSteps } =
    await import("@/lib/server/growth/store/runs");
  const run = await createRun({
    agent: "outreach",
    kind: "draft",
    trigger: "manual",
    model: "test",
    title: "Prepare a message to Sample",
    input: { contacts: ids, channel: "email", step: 0 },
  });
  const work = async () => {
    await addStep(run.id, 1, { type: "model", output: { calls: [{ input: { quote: text } }] } });
    if (status === "ok") await finishRun(run.id, { status: "ok", summary: text });
  };
  await work();
  return {
    ...run,
    work,
    left: async () => {
      const now = (await getRun(run.id))!;
      const steps = (await listSteps(run.id)).map((s) => [s.input, s.output]);
      return JSON.stringify([now.title, now.summary, now.error, steps]);
    },
  };
}

test("the run that wrote to an erased person keeps nothing of what it found", async () => {
  const { erasePerson } = await load();
  const p = await person({ age: 3 });
  const other = await person({ age: 3 });
  const found = "She won the regatta of Testville in 1998";
  const own = await runAbout([p.id], found);
  const theirs = await runAbout([other.id], found);
  const several = await runAbout([p.id, other.id], `${p.full_name} won. ${found}`);
  assert.deepEqual(await erasePerson(p.id, { suppress: false }), { erased: true });
  assert.equal(await own.left(), JSON.stringify([own.title, null, null, [[null, null]]]));
  assert.match(await theirs.left(), /regatta/);
  assert.match(await several.left(), /\[erased\] won\. She won the regatta/);
  // The clean-up of the day finds nothing more to do, and leaves the others alone.
  const before = [await own.left(), await theirs.left(), await several.left()];
  await purge();
  assert.deepEqual([await own.left(), await theirs.left(), await several.left()], before);
});

test("what a run stores about a person after they were erased goes with the next clean-up", async () => {
  const { erasePerson, db } = await load();
  const p = await person({ age: 3 });
  const text = `${p.full_name} won the regatta`;
  const cut = await runAbout([p.id], text);
  const byEmail = await runAbout([], text);
  const answer = await received(p, "inbound", 1);
  await db.q(
    "update growth.runs set input = jsonb_build_object('email_id', $2::int) where id = $1",
    [byEmail.id, answer.id],
  );
  const going = await runAbout([p.id], text, "running");
  await erasePerson(p.id, { suppress: false });
  assert.doesNotMatch(await cut.left(), /regatta/);
  for (const run of [cut, byEmail, going]) await run.work();
  await purge();
  for (const run of [cut, byEmail]) assert.doesNotMatch(await run.left(), /regatta/);
  assert.match(await going.left(), /regatta/, "one that is still at work is left alone");
  await db.q("update growth.runs set status = 'stopped' where id = $1", [going.id]);
  await purge();
  assert.doesNotMatch(await going.left(), /regatta/);
});

test("what a person wrote when they asked for another message goes with the person", async () => {
  const { erasePerson, emails, db } = await load();
  const p = await person({ age: 3 });
  const rejected = await email(p);
  await emails.rejectEmail(rejected.id, `Asked for again: ${OF_TEAM}`);
  const cancelled = await email(p, { status: "cancelled" });
  await db.q("update growth.emails set reject_reason = $2 where id = $1", [cancelled.id, OF_TEAM]);
  const waiting = await email(p);
  await erasePerson(p.id, { suppress: false });
  const reasons = async () =>
    (await db.q<Email>("select * from growth.emails order by id")).map((e) => [
      e.id,
      e.status,
      e.reject_reason,
    ]);
  const after = [
    [rejected.id, "rejected", null],
    [cancelled.id, "cancelled", null],
    [waiting.id, "cancelled", "The details of this person were erased"],
  ];
  assert.deepEqual(await reasons(), after);
  // Stored in the moment of the erasure.
  await db.q("update growth.emails set reject_reason = $2 where id = $1", [rejected.id, OF_TEAM]);
  await purge();
  assert.deepEqual(await reasons(), after);
});

test("the daily erasure clears the same traces as a request", async () => {
  const { db } = await load();
  const p = await person({ age: 500, status: "finished" });
  const { mail } = await traced(p);
  await db.q("update growth.emails set sent_at = $2 where id = $1", [mail.id, ago(400)]);
  await db.q("update growth.handoffs set status = 'dismissed'");
  assert.deepEqual(await purge(), { neverContacted: 0, noResponse: 1 });
  for (const { table, t } of await everything()) {
    assert.doesNotMatch(t, new RegExp(`testname${n}\\b|testname${n}@`, "i"), table);
  }
});

test("nobody is erased while an email to them is on its way, but the objection counts at once", async () => {
  const { erasePerson, crm } = await load();
  const p = await person({ age: 3 });
  await email(p, { status: "sending" });
  const answer = await erasePerson(p.id, { suppress: true });
  assert.equal(answer.erased, false);
  assert.match(answer.why!, /being sent/);
  assert.equal((await contactOf(p)).email, p.email);
  assert.equal(await crm.isSuppressed(p.email!), "unsubscribed");
});

test("an email to somebody else that names an erased person does not go out with a hole in it", async () => {
  const { erasePerson, db, emails } = await load();
  const p = await person({ age: 3 });
  const colleague = await person({ age: 3 });
  const naming = await email(colleague, { status: "approved" });
  await db.q("update growth.emails set body_text = $2, approved_by = 'person' where id = $1", [
    naming.id,
    `Hello,\n\n${p.full_name} joined you as CTO in May.`,
  ]);
  const other = await email(colleague, { status: "approved" });

  assert.deepEqual(await erasePerson(p.id, { suppress: false }), { erased: true });
  const held = (await emails.getEmail(naming.id))!;
  assert.equal(held.body_text, "Hello,\n\n[erased] joined you as CTO in May.");
  assert.deepEqual([held.status, held.approved_by, held.guard!.ok], ["blocked", null, false]);
  assert.match(held.guard!.blocks[0], /erased/);
  assert.equal((await emails.getEmail(other.id))!.status, "approved");
});

test("a failed email to an erased person waits for nobody any more", async () => {
  const { erasePerson, emails } = await load();
  const p = await person({ age: 3 });
  const failed = await email(p, { status: "failed" });
  await erasePerson(p.id, { suppress: false });
  const row = (await emails.getEmail(failed.id))!;
  assert.equal(row.status, "failed");
  assert.ok(row.settled_at);
});

test("a request without an objection leaves the do-not-contact list as it is", async () => {
  const { erasePerson, crm } = await load();
  const p = await person({ age: 3 });
  assert.deepEqual(await erasePerson(p.id, { suppress: false }), { erased: true });
  assert.deepEqual(await crm.listSuppressions(), []);
  assert.equal((await contactOf(p)).status, "finished");
});

test("a short or ordinary name takes no other text with it", async () => {
  const { erasePerson, db, crm } = await load();
  const text =
    "In May the ailing plant was sold. Al dente, Li-ion cells, and May Lissom's team also do it. Ali Do signed.";
  const erase = async (full_name: string, email: string | null = null) => {
    const { company } = await crm.upsertCompany({
      name: "Baker Tools",
      domain: `short${++n}.example`,
      country: "GB",
      summary: text,
    });
    const { contact } = await crm.upsertContact({ company_id: company.id, full_name, email });
    assert.deepEqual(await erasePerson(contact.id, { suppress: false }), { erased: true });
    return (await crm.getCompany(company.id))!.summary;
  };
  for (const name of ["Al Do", "May Li", "Li", "A. B.", "Tools Baker"]) {
    assert.equal(await erase(name), text, name);
  }
  assert.equal(await erase("May Lissom"), text.replace("May Lissom", "[erased]"));

  // Written another way: accents left out, the last name first, or as part of an address.
  await db.q(
    `insert into growth.reports (kind, title, body_md)
     values ('question', 'x', $1), ('question', 'x', $2)`,
    [
      "Chloe Mueller; Müller, Chloë; https://people.example/chloe-mueller/cv; CHLOË MÜLLER. Chloë came in May",
      "Chloe Muellerin; Marchloe Mueller; Chloë; Müller",
    ],
  );
  await erase("Chloë Müller");
  const reports = await db.q<{ body_md: string }>("select body_md from growth.reports order by id");
  assert.deepEqual(
    reports.map((r) => r.body_md),
    [
      "[erased]; [erased]; https://people.example/[erased]/cv; [erased]. [erased] came in May",
      // Nothing in it says that this is her.
      "Chloe Muellerin; Marchloe Mueller; Chloë; Müller",
    ],
  );
});

/** Erases somebody of this name after these texts were stored about other things, and says what each reads now. */
async function eraseNamed(
  full_name: string,
  texts: string[],
  at: { company?: string; summary?: string; colleague?: string } = {},
) {
  const { erasePerson, db, crm, emails } = await load();
  await db.q("truncate growth.reports, growth.lessons, growth.emails restart identity cascade");
  const { company } = await crm.upsertCompany({
    name: at.company ?? `Sample ${++n}`,
    domain: `named${++n}.example`,
    country: "GB",
    summary: at.summary,
  });
  const { contact } = await crm.upsertContact({ company_id: company.id, full_name });
  const { contact: colleague } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Zed Quill",
    title: at.colleague,
  });
  const other = await person({ age: 1 });
  const mails = [];
  for (const text of texts) {
    await db.q("insert into growth.reports (kind, title, body_md) values ('ask', 'x', $1)", [text]);
    // As the text of a JSON value, in which a line break is written with a backslash.
    await db.q(
      "insert into growth.reports (kind, title, body_md, metrics) values ('ask', 'json', '', jsonb_build_object('t', $1::text))",
      [text],
    );
    await db.q(
      "insert into growth.lessons (agent, scope, lesson, status) values ('outreach', 'x', $1, 'active')",
      [text],
    );
    const mail = await email(other, { status: "approved" });
    await db.q("update growth.emails set body_text = $2 where id = $1", [mail.id, text]);
    mails.push(mail.id);
  }
  assert.deepEqual(await erasePerson(contact.id, { suppress: false }), { erased: true });
  const rows = await db.q<{ body_md: string }>(
    "select body_md from growth.reports where title = 'x' order by id",
  );
  const json = await db.q<{ t: string }>(
    "select metrics->>'t' as t from growth.reports where title = 'json' order by id",
  );
  const lessons = await db.q<{ lesson: string; status: string }>(
    "select lesson, status from growth.lessons order by id",
  );
  const left = rows.map((r) => r.body_md);
  assert.deepEqual(
    json.map((r) => r.t),
    left,
  );
  assert.deepEqual(
    lessons.map((l) => l.lesson),
    left,
  );
  for (const [i, text] of texts.entries()) {
    const same = left[i] === text;
    assert.equal(lessons[i].status, same ? "active" : "proposed", text);
    assert.equal((await emails.getEmail(mails[i]))!.status, same ? "approved" : "blocked", text);
  }
  return {
    left,
    summary: (await crm.getCompany(company.id))!.summary,
    colleague: (await contactOf(colleague)).title,
  };
}

test("a name that is also a word leaves texts about other things alone", async () => {
  const untouched: [name: string, texts: string[], summary: string, colleague: string][] = [
    [
      "Mark Price",
      [
        "Do not mark price changes as offers. Price per engineer comes last.",
        "Leave a check mark. Price talks come later.",
        "A price mark-up is normal. Mark each claim.",
      ],
      "Price comparison platform for insurers. Price engine in Java.",
      "Head of Price Analytics",
    ],
    [
      "Will May",
      ["We ship in May. Will you be there?", "They will may", "In May, Will and Ann left"],
      "Will launch in May.",
      "Head of May events",
    ],
    [
      "Jack London",
      ["A fintech in London. Jack of all trades"],
      "London fintech with 80 staff in London.",
      "Head of London",
    ],
    ["Grace Young", ["They grace young firms"], "Young company in Leeds", "Grace period manager"],
    ["Robin Testname", ["Ask Robin. Testname is a word"], "The Testname engine", "Testname lead"],
    // One ordinary word is enough when the last name comes first.
    [
      "Will Testname",
      ["Anna Testname will join", "Testname will do"],
      "Anna Testname will lead it.",
      "Anna Testname will know",
    ],
    ["Anna Price", ["The price Anna quoted"], "The price Anna quoted", "Price lead"],
    // Two words that stand side by side in ordinary texts, in small letters.
    [
      "Bill Price",
      ["Check the bill price first."],
      "Shows the bill price at once.",
      "Head of Sales",
    ],
    [
      "Miles Long",
      ["The queue is miles long."],
      "Sells hoses that are miles long.",
      "Head of Sales",
    ],
    ["Penny Stock", ["No penny stock firms."], "Lists penny stock offers.", "Head of Sales"],
    ["Jack Lang", ["Fit the jack lang strap."], "Sells a jack lang strap.", "Head of Sales"],
    ["Sandy Beach", ["Hotels at a sandy beach."], "Runs a sandy beach hotel.", "Head of Sales"],
  ];
  for (const [name, texts, summary, colleague] of untouched) {
    assert.deepEqual(
      await eraseNamed(name, texts, { summary, colleague }),
      { left: texts, summary, colleague },
      name,
    );
  }
});

test("two colleagues who name each other can be erased at the same moment", async () => {
  const { erasePerson, crm, db } = await load();
  for (let turn = 0; turn < 8; turn += 1) {
    const a = await person({ age: 1 });
    const { contact: b } = await crm.upsertContact({
      company_id: a.company_id,
      full_name: `Bea Colleague${turn}`,
      email: `bea${turn}@listed${a.id}.example`,
      email_kind: "named",
      email_source: "https://listed.example/team",
    });
    await db.q("update growth.contacts set notes = $2 where id = $1", [
      a.id,
      `With ${b.full_name}`,
    ]);
    await db.q("update growth.contacts set notes = $2 where id = $1", [
      b.id,
      `With ${a.full_name}`,
    ]);
    assert.deepEqual(
      await Promise.all([a.id, b.id].map((id) => erasePerson(id, { suppress: false }))),
      [{ erased: true }, { erased: true }],
    );
  }
});

test("a name is found in the spellings that lists, capitals and signatures give it", async () => {
  for (const [name, texts] of [
    ["Bill Price", ["Bill Price", "BILL PRICE", "bill.price", "Price, Bill"]],
    ["Mark Price", ["Price, Mark"]],
    ["Tim Berg", ["Tim Berg", "tim.berg", "Berg, Tim"]],
    [
      "Jürgen Müller-Groß",
      ["JÜRGEN MÜLLER-GROSS", "Jürgen Müller-Gross", "Juergen Mueller-Gross", "J. Müller-Groß"],
    ],
    [
      "Jan van der Berg",
      [
        "Jan van der Berg",
        "J. van der Berg",
        "Jan v.d. Berg",
        "Jan v. d. Berg",
        "jan-van-der-berg",
        "Jan Van Der Berg",
        "J. Van der Berg",
      ],
    ],
    ["Jan Van Der Berg", ["Jan van der Berg", "Jan Van der Berg"]],
    // Letters that are typed in another way where the keyboard has none of them.
    ["Łukasz Wiśniewski", ["Lukasz Wisniewski", "LUKASZ WISNIEWSKI", "lukasz.wisniewski"]],
    ["Søren Kjær", ["Soren Kjaer", "Soeren Kjaer", "SØREN KJÆR"]],
    ["Đorđe Åsberg", ["Dorde Asberg", "Dorde Aasberg"]],
  ] as const) {
    const { left } = await eraseNamed(
      name,
      texts.map((t) => `${t} (CTO) wrote.`),
    );
    assert.deepEqual(
      left,
      texts.map(() => "[erased] (CTO) wrote."),
      name,
    );
  }
  const others = ["Hans van der Berg wrote.", "P. van der Berg wrote.", "J. Berg wrote."];
  assert.deepEqual((await eraseNamed("Jan van der Berg", others)).left, others);
});

test("a person with such a name is still taken out where they are meant", async () => {
  const mark = await eraseNamed(
    "Mark Price",
    [
      "Mark Price joined. Price per engineer comes last.",
      "MARK PRICE",
      "Mark J. Price",
      "Mark Price joined. Mr Price asks for the price.",
    ],
    {
      summary:
        "Price engine in Java. Mark Price leads it, see https://a.example/mark-price. Ms Price and Dr. Price agree.",
      colleague: "Reports to Mr Price, Head of Price Analytics",
    },
  );
  assert.deepEqual(mark.left, [
    "[erased] joined. Price per engineer comes last.",
    "[erased]",
    "[erased]",
    "[erased] joined. Mr [erased] asks for the price.",
  ]);
  assert.equal(
    mark.summary,
    "Price engine in Java. [erased] leads it, see https://a.example/[erased]. Ms [erased] and Dr. [erased] agree.",
  );
  assert.equal(mark.colleague, "Reports to Mr [erased], Head of Price Analytics");

  const robin = await eraseNamed("Robin Testname", [], {
    summary: "Robin Testname leads it. Testname came in May.",
    colleague: "Assistant to Frau Testname",
  });
  assert.equal(robin.summary, "[erased] leads it. [erased] came in May.");
  assert.equal(robin.colleague, "Assistant to Frau [erased]");

  const will = await eraseNamed(
    "Will Testname",
    ["Testname, Will", "will.testname", "TESTNAME WILL"],
    { summary: "See https://a.example/testname-will. Anna Testname will know." },
  );
  assert.deepEqual(will.left, ["[erased]", "[erased]", "[erased]"]);
  assert.match(will.summary!, /^See https:\/\/a\.example\/\[erased\]\. Anna /);
});

test("the common spellings of a name are erased too", async () => {
  const spelled: [name: string, texts: string[], summary: string, clean: string][] = [
    [
      "Sean O'Brien",
      ["Sean O’Brien", "Sean O'Brien", "sean-obrien", "Sean OBrien", "O‘Brien, Sean"],
      "Sean O’Brien runs the team. Mr O’Brien said so.",
      "[erased] runs the team. Mr [erased] said so.",
    ],
    // On record with the other apostrophe.
    ["Sean O’Brien", ["Sean O'Brien", "SEAN O'BRIEN"], "Ask Mr O'Brien", "Ask Mr [erased]"],
    [
      "Jean-Pierre Dupont",
      ["Jean Pierre Dupont", "Jean\u2011Pierre Dupont", "jean-pierre.dupont", "jeanpierre-dupont"],
      "Led by Jean Pierre Dupont.",
      "Led by [erased].",
    ],
    [
      "Robin Testname",
      [
        "Robin J. Testname",
        "Robin J Testname",
        "robin.j.testname",
        "Robin (Bob) Testname",
        'Robin "Bob" Testname',
        "Robin “Bob” Testname",
        "ROBIN TESTNAME",
        "Robin\u00a0Testname",
        "Robin\u202fTestname",
        "Robin\nTestname",
        "robin.testname",
      ],
      "Led by Robin J. Testname.",
      "Led by [erased].",
    ],
    [
      "Robin James Testname",
      ["Robin J. Testname", "Robin Testname"],
      "Led by R. Testname",
      "Led by R. Testname",
    ],
    ["J.-P. Testname", ["J.-P. Testname"], "J.-P. Testname", "[erased]"],
  ];
  for (const [name, texts, summary, clean] of spelled) {
    const after = await eraseNamed(name, texts, { summary });
    assert.deepEqual(
      after.left,
      texts.map(() => "[erased]"),
      name,
    );
    assert.equal(after.summary, clean, name);
  }
  const words = "Robin's boss Testname";
  assert.deepEqual((await eraseNamed("Robin Testname", [words])).left, [words]);
});

test("an erased name leaves the playbooks and what is not published, and a piece with a hole waits for a person", async () => {
  const { erasePerson, db } = await load();
  const p = await person({ age: 3 });
  await db.q(
    `insert into growth.playbooks (agent, version, body, change_note, status)
     values ('outreach', 1, $1, $2, 'active')`,
    [`${p.full_name} liked short emails`, `after ${p.email}`],
  );
  const piece = (status: string, text: string) =>
    db.q(
      `insert into growth.content (channel, status, title, summary, body, original_body, reject_reason)
       values ('linkedin', $1, 'A piece', $2, jsonb_build_array($2::text), jsonb_build_array($2::text), $3)`,
      [status, text, status === "rejected" ? `Do not name ${p.full_name}` : null],
    );
  const text = `As ${p.full_name} told us`;
  for (const status of ["rejected", "approved", "published"]) await piece(status, text);
  await piece("approved", "About something else");

  await erasePerson(p.id, { suppress: false });
  assert.deepEqual(await db.q("select body, change_note, status from growth.playbooks"), [
    { body: "[erased] liked short emails", change_note: "after [erased]", status: "active" },
  ]);
  const pieces = await db.q<{
    status: string;
    summary: string;
    body: string[];
    reject_reason: string | null;
  }>("select status, summary, body, reject_reason from growth.content order by id");
  assert.deepEqual(
    pieces.map((c) => [c.status, c.summary, c.body[0]]),
    [
      ["rejected", "As [erased] told us", "As [erased] told us"],
      ["pending_approval", "As [erased] told us", "As [erased] told us"],
      ["published", text, text],
      ["approved", "About something else", "About something else"],
    ],
  );
  assert.equal(pieces[0].reject_reason, "Do not name [erased]");
  assert.match(pieces[1].reject_reason!, /Rewrite the sentence/);
});

test("whoever asks to be erased and never written to stops their company, like any opt-out", async () => {
  const { erasePerson, crm, emails, db } = await load();
  const company = async (suppress: boolean) => {
    const domain = `whole${++n}.example`;
    const { company } = await crm.upsertCompany({
      name: domain,
      domain,
      country: "GB",
      fit_score: 90,
      qualify: true,
    });
    const add = async (box: string) =>
      (
        await crm.upsertContact({
          company_id: company.id,
          email: `${box}@${domain}`,
          email_kind: "role",
        })
      ).contact;
    const [info, sales, hello] = [await add("info"), await add("sales"), await add("hello")];
    const waiting = await email(sales, { status: "approved" });
    assert.deepEqual(await erasePerson(info.id, { suppress }), { erased: true });
    const offered = (await crm.contactsForFirstTouch(0, 50)).map((t) => t.contact.id);
    return {
      stopped: (await crm.getCompany(company.id))!.outreach_stopped_at !== null,
      status: (await emails.getEmail(waiting.id))!.status,
      offered: offered.includes(hello.id),
      due: (await emails.dueToSend(50)).some((d) => d.contact.id === sales.id),
    };
  };
  assert.deepEqual(await company(true), {
    stopped: true,
    status: "cancelled",
    offered: false,
    due: false,
  });
  // Someone who only wants their details gone speaks for nobody else.
  assert.deepEqual(await company(false), {
    stopped: false,
    status: "approved",
    offered: true,
    due: true,
  });

  // Someone without an address, who is known by a profile alone.
  const { id } = (await crm.upsertCompany({ name: "Quiet", domain: "quiet.example" })).company;
  const { contact } = await crm.upsertContact({ company_id: id, full_name: "Robin Testname" });
  assert.deepEqual(await erasePerson(contact.id, { suppress: true }), { erased: true });
  assert.ok((await crm.getCompany(id))!.outreach_stopped_at);
  const [{ t }] = await db.q<{ t: string }>(
    "select t::text as t from growth.companies t where id = $1",
    [id],
  );
  assert.doesNotMatch(t, /Robin/);
});

test("a draft that was turned down before the erasure is no new objection for the coach", async () => {
  const { feedback } = await import("@/lib/server/growth/store/metrics");
  const { emails, db } = await load();
  const p = await person({ age: 31 });
  const draft = await email(p);
  await emails.rejectEmail(draft.id, "Too pushy");
  await db.q("update growth.emails set updated_at = $1", [ago(20)]);
  const since = new Date(Date.now() - 86_400_000);
  assert.deepEqual((await feedback(since)).rejected, []);
  assert.deepEqual(await purge(), { neverContacted: 1, noResponse: 0 });
  assert.equal((await emails.getEmail(draft.id))!.body_text, "");
  assert.deepEqual((await feedback(since)).rejected, []);
});

test("what was written for a person while they were erased is found by the daily clean-up", async () => {
  const { erasePerson, emails, runs, db } = await load();
  const p = await person({ age: 3 });
  assert.deepEqual(await erasePerson(p.id, { suppress: false }), { erased: true });
  const run = await runs.createRun({
    agent: "outreach",
    kind: "outreach",
    trigger: "manual",
    model: "synthetic",
    title: "x",
  });
  // Straight into the tables: the stores may refuse such a row, and this is for what gets past them.
  const mail = (direction: string, status: string, kind = "sequence") =>
    db.one<{ id: number }>(
      `insert into growth.emails (contact_id, company_id, direction, kind, status, subject, body_text, original_body,
         from_addr, to_addr, guard)
       values ($1, $2, $3, $4, $5, 'Hello', $6, $6, $7, $8, '{"ok": true}') returning id`,
      [
        p.id,
        p.company_id,
        direction,
        kind,
        status,
        `Hello ${p.full_name}`,
        direction === "in" ? p.email : "team@outreach.example",
        direction === "in" ? "team@outreach.example" : p.email,
      ],
    );
  const waiting = await mail("out", "pending_approval");
  const sending = await mail("out", "sending");
  const answer = await mail("in", "received", "inbound");
  const task = (title: string, run_id: number | null, brief: string) =>
    db.q(
      `insert into growth.handoffs (kind, contact_id, company_id, run_id, title, brief)
       values ('review', $1, $2, $3, $4, $5)`,
      [p.id, p.company_id, run_id, title, brief],
    );
  await task(`Answer ${p.full_name}`, run.id, `${p.full_name} asks for a call`);
  await task("Someone at Sample: request about their data", null, "Answer by 1 February");
  const other = await person({ age: 3 });
  const theirs = await received(other, "inbound", 1);
  for (const [who, id] of [
    [p, answer!.id],
    [other, theirs.id],
  ] as const)
    await runs.logEvent("email.reply", `Reply from ${who.full_name}: Hello`, {
      refType: "email",
      refId: id,
      data: { reply_to: who.email },
    });

  await purge();
  const noted = await db.q(
    `select summary, data from growth.events where type = 'email.reply' order by id`,
  );
  assert.deepEqual(noted, [
    { summary: "Reply from somebody whose details were erased", data: {} },
    { summary: `Reply from ${other.full_name}: Hello`, data: { reply_to: other.email } },
  ]);
  const row = async (r: { id: number } | null) => (await emails.getEmail(r!.id))!;
  const cancelled = await row(waiting);
  assert.deepEqual(
    [cancelled.status, cancelled.subject, cancelled.body_text, cancelled.original_body],
    ["cancelled", "", "", null],
  );
  assert.deepEqual([cancelled.to_addr, cancelled.guard], [null, null]);
  const read = await row(answer);
  assert.deepEqual([read.body_text, read.from_addr, read.classification], ["", null, "other"]);
  assert.match((await row(sending)).body_text, /Hello/, "its outcome is not known yet");
  const tasks = await handoffsOf(p);
  assert.deepEqual(
    tasks.map((h) => [h.title, h.brief, h.status]),
    [
      ["About a person whose details were erased", "[erased]", "dismissed"],
      // They can ask about their data after the erasure, and the law gives a month for the answer.
      ["Someone at Sample: request about their data", "Answer by 1 February", "open"],
    ],
  );
  await db.q("update growth.emails set status = 'sent' where id = $1", [sending!.id]);
  await purge();
  assert.equal((await row(sending)).to_addr, null);
  const settled = await everything();
  await purge();
  assert.deepEqual(
    (await everything()).filter((r) => r.table !== "events"),
    settled.filter((r) => r.table !== "events"),
    "nothing is left to do",
  );
});

test("work records go after 90 days, and what is counted from them stays", async () => {
  const { db, runs } = await load();
  const make = async (age: number) => {
    const at = ago(age);
    const { id } = await runs.createRun({
      agent: "scout",
      kind: "enrich",
      trigger: "manual",
      model: "synthetic",
      title: "Research",
    });
    await db.q(
      `update growth.runs set status = 'ok', started_at = $2, finished_at = $2, cost_usd = 0.5,
         summary = 'Done', input = '{"companies": ["a.example"], "note": "x"}' where id = $1`,
      [id, at],
    );
    await db.q(
      `insert into growth.steps (run_id, seq, type, input, created_at) values ($1, 1, 'tool', '{"a": 1}', $2)`,
      [id, at],
    );
    for (const status of ["done", "queued"]) {
      await db.q(
        `insert into growth.jobs (agent, kind, status, created_at, finished_at) values ('chief', 'daily', $1, $2, $3)`,
        [status, at, status === "done" ? at : null],
      );
    }
    for (const type of ["mailbox.error", "company.stage", "company.disqualified"]) {
      await db.q(`insert into growth.events (type, summary, created_at) values ($1, 'x', $2)`, [
        type,
        at,
      ]);
    }
    return id;
  };
  const old = await make(91);
  const recent = await make(89);

  await purge();
  const steps = await db.q<{ run_id: number }>("select run_id from growth.steps");
  assert.deepEqual(steps, [{ run_id: recent }]);
  const [run] = await db.q("select * from growth.runs where id = $1", [old]);
  assert.deepEqual(
    [run.title, run.summary, run.input, Number(run.cost_usd), run.status],
    [null, null, { companies: ["a.example"] }, 0.5, "ok"],
  );
  assert.equal(
    (await db.one("select title from growth.runs where id = $1", [recent]))!.title,
    "Research",
  );
  const jobs = await db.q<{ status: string }>("select status from growth.jobs order by id");
  assert.deepEqual(
    jobs.map((j) => j.status),
    ["queued", "done", "queued"],
  );
  const events = await db.q<{ type: string }>(
    "select type from growth.events where type <> 'contacts.purged' order by id",
  );
  assert.deepEqual(
    events.map((e) => e.type),
    [
      "company.stage",
      "company.disqualified",
      "mailbox.error",
      "company.stage",
      "company.disqualified",
    ],
  );
});

test("research is kept while a message rests on it, and goes when nothing needs it", async () => {
  const { db, emails } = await load();
  const { addBrief, getBrief } = await import("@/lib/server/growth/store/briefs");
  const p = await person({ age: 3 });
  const make = async (age: number) => {
    const brief = await addBrief({
      company_id: p.company_id,
      contact_id: p.id,
      what_they_do: "Sells route planning software.",
      person: [
        {
          fact: "Speaks at fairs",
          date: null,
          quote: "Speaks",
          url: "https://a.example",
          checked: true,
        },
      ],
      owner_note: "Say hello",
    });
    await db.q("update growth.research_briefs set created_at = $2 where id = $1", [
      brief.id,
      ago(age),
    ]);
    return brief.id;
  };
  const withEmail = async (age: number, status: string) => {
    const id = await make(age);
    const mail = await email(p, { status });
    await db.q("update growth.emails set research_brief_id = $2 where id = $1", [mail.id, id]);
    return id;
  };
  const withNote = async (age: number, close: boolean) => {
    const id = await make(age);
    const { id: note } = await emails.createHandoff({
      kind: "linkedin_touch",
      contact_id: p.id,
      research_brief_id: id,
      title: "Note",
      brief: "Synthetic",
    });
    if (close) await emails.closeHandoff(note, "dismissed");
    return id;
  };
  const inUse: number[] = [];
  for (const status of ["draft", "blocked", "pending_approval", "approved", "sending"])
    inUse.push(await withEmail(400, status));
  const recent = await make(89);
  const older = [await make(91), await withEmail(91, "rejected"), await withNote(91, true)];
  const old = [await make(366), await withEmail(366, "sent"), await withNote(366, true)];
  // Last, because a person has one open note at a time.
  inUse.push(await withNote(400, false));
  const mails = (await db.q("select 1 from growth.emails")).length;

  await purge();
  for (const id of [...inUse, recent]) {
    const brief = (await getBrief(id))!;
    assert.deepEqual([brief.person?.length, brief.owner_note], [1, "Say hello"]);
  }
  for (const id of older) {
    const brief = (await getBrief(id))!;
    assert.deepEqual([brief.person, brief.owner_note], [null, null]);
    assert.equal(brief.what_they_do, "Sells route planning software.");
  }
  for (const id of old) assert.equal(await getBrief(id), null);
  assert.equal((await db.q("select 1 from growth.emails")).length, mails, "the emails stay");
});

test("what somebody wrote with a request does not stay in the queue for ever", async () => {
  const { db } = await load();
  const p = await person({ age: 3 });
  const gone = await person({ age: 3 });
  await db.q("update growth.contacts set purged_at = now() where id = $1", [gone.id]);
  const old = await request({ contactId: p.id, note: "Say hello" }, { age: 91 });
  const recent = await request({ contactId: p.id, note: "Say hello" }, { age: 89 });
  // Asked for in the moment in which the person was erased.
  const late = await request({ contactId: gone.id, note: "Say hello" });
  await db.q(
    `insert into growth.research_briefs (company_id, contact_id, what_they_do) values ($1, $2, 'x'), ($1, $3, 'x')`,
    [p.company_id, p.id, gone.id],
  );
  await purge();
  assert.deepEqual((await jobOf(old)).payload, { contactId: p.id });
  assert.deepEqual((await jobOf(late)).payload, { contactId: gone.id });
  assert.deepEqual(await jobOf(recent), recent);
  assert.deepEqual(await db.q("select contact_id from growth.research_briefs"), [
    { contact_id: p.id },
  ]);
});

test("a stop of sending that a person has dealt with does not come back when the feed is cleared", async () => {
  const { runs, db } = await load();
  const { overview } = await import("@/lib/server/growth/admin/overview");
  const why = async () =>
    JSON.stringify((await overview(DEFAULT_SETTINGS, 7)).needs).includes("Too many bounces");
  await runs.logEvent("sending.paused", "Too many bounces");
  assert.ok(await why());
  await runs.logEvent("settings.changed", "Sending mode: off");
  assert.ok(!(await why()));
  await db.q("update growth.events set created_at = $1", [ago(100)]);
  await purge();
  assert.ok(!(await why()));
});

test("an answer from somebody who is not on record goes with those who answered", async () => {
  const { db } = await load();
  const p = await person({ age: 3 });
  const [old, recent] = [await received(p, "inbound", 731), await received(p, "inbound", 729)];
  await db.q("update growth.emails set contact_id = null");
  await purge();
  const rows = await db.q<Email>("select * from growth.emails order by id");
  assert.deepEqual(
    rows.map((r) => [r.id, r.body_text === "", r.from_addr]),
    [
      [old.id, true, null],
      [recent.id, false, p.email],
    ],
  );
});

test("what came in at a shared mailbox, and what was noted about it, does not stay for ever", async () => {
  const { crm, db, emails } = await load();
  const { company_id } = await person({ age: 3 });
  const { contact } = await crm.upsertContact({
    company_id,
    email: "info@shared.example",
    email_kind: "role",
  });
  const note = async (days: number) => {
    const mail = await received(
      contact,
      "inbound",
      days,
      "Talk to Jo Colleague, jo@shared.example",
    );
    const { id } = await emails.createHandoff({
      kind: "review",
      contact_id: contact.id,
      title: "They refer us to a colleague",
      brief: "Referred to: Jo Colleague",
      draft: "Hello Jo",
    });
    await db.q("update growth.handoffs set status = 'done', closed_at = $2 where id = $1", [
      id,
      ago(days),
    ]);
    return mail.id;
  };
  const old = await note(731);
  const recent = await note(729);
  await purge();
  assert.equal((await contactOf(contact)).email, "info@shared.example");
  assert.equal((await emails.getEmail(old))!.body_text, "");
  assert.match((await emails.getEmail(recent))!.body_text, /Jo Colleague/);
  const notes = await handoffsOf(contact);
  assert.deepEqual(
    notes.map((h) => [h.brief, h.draft]),
    [
      ["", null],
      ["Referred to: Jo Colleague", "Hello Jo"],
    ],
  );
});

/** A company's shared mailbox on record, with a note a person has closed about each message in it. */
async function sharedMailbox() {
  const { crm, db, emails } = await load();
  const domain = `shared${++n}.example`;
  const { company } = await crm.upsertCompany({ name: domain, domain, country: "GB" });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: `info@${domain}`,
    email_kind: "role",
  });
  const from = async (address: string, days: number, classification: string | null = null) => {
    const mail = await received(contact, "inbound", days, "Regards, Jane Doe");
    await db.q("update growth.emails set from_addr = $2, classification = $3 where id = $1", [
      mail.id,
      address,
      classification,
    ]);
    await emails.createHandoff({
      kind: "review",
      contact_id: contact.id,
      email_id: mail.id,
      title: `Read the reply from ${address}`,
      brief: "Jane Doe wrote",
    });
    // Closed a while after it came in.
    await db.q(
      "update growth.handoffs set status = 'done', closed_at = $2 where email_id = $1 and status = 'open'",
      [mail.id, ago(days - 5)],
    );
    return mail.id;
  };
  return { contact, from };
}

test("whoever objects from behind a shared mailbox is erased after 12 months, others after 2 years", async () => {
  const { crm, emails, db } = await load();
  const { contact, from } = await sharedMailbox();
  const cases: [id: number, gone: boolean][] = [
    [await from("jane@a.example", 366, "unsubscribe"), true],
    [await from("jane@b.example", 364, "unsubscribe"), false],
    // Stopped later, by the link or by a person: what they wrote before goes as well.
    [await from("Jane@c.example", 366, "question"), true],
    [await from("jane@d.example", 366, "question"), false],
    [await from("jane@e.example", 366, "question"), false],
    [await from("jane@f.example", 731, "question"), true],
  ];
  await crm.suppress("email", "jane@c.example", "unsubscribed", "link");
  await crm.suppress("email", "jane@d.example", "bounced", "notice");

  await purge();
  for (const [id, gone] of cases) {
    const mail = (await emails.getEmail(id))!;
    assert.deepEqual([mail.body_text === "", mail.from_addr === null], [gone, gone], `${id}`);
    const [note] = await db.q<Handoff>("select * from growth.handoffs where email_id = $1", [id]);
    assert.equal(note.brief === "", gone, "what was noted goes with the message");
    assert.equal(note.title.includes("[erased]"), gone);
    assert.equal(note.title.includes("@"), !gone);
  }
  assert.equal((await contactOf(contact)).email, contact.email);
  assert.equal(await crm.isSuppressed("jane@c.example"), "unsubscribed");
});

test("our answers to a person behind a shared mailbox are erased with what they wrote", async () => {
  const { crm, emails, db } = await load();
  const { contact } = await sharedMailbox();
  const answer = async (to: string, days: number, status = "sent", by = contact) => {
    const mail = await storeEmail({
      contact_id: by.id,
      company_id: by.company_id,
      kind: "reply",
      step: null,
      subject: "Re: Hiring",
      body_text: "Hello Jane",
      to_addr: to,
      status: "pending_approval",
      guard: { ok: true, blocks: [], warnings: [] },
    });
    await db.q(
      `update growth.emails set status = $2, created_at = $3, sent_at = $4, transport = 'smtp', approved_by = 'person'
       where id = $1`,
      [mail.id, status, ago(days), status === "sent" ? ago(days) : null],
    );
    return mail.id;
  };
  const client = (await sharedMailbox()).contact;
  await db.q("update growth.companies set stage = 'won' where id = $1", [client.company_id]);
  const own = [await answer(contact.email!, 731), await answer(contact.email!, 729)];
  const first = await storeEmail({
    contact_id: contact.id,
    company_id: contact.company_id,
    step: 0,
    subject: "Hiring",
    body_text: "Hello",
    to_addr: contact.email!,
    status: "pending_approval",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await db.q(
    "update growth.emails set status = 'sent', transport = 'smtp', sent_at = $2, created_at = $2 where id = $1",
    [first.id, ago(731)],
  );
  const cases: [id: number, gone: boolean, status: string][] = [
    [await answer("jane@a.example", 731), true, "sent"],
    [await answer("jane@a.example", 729), false, "sent"],
    [await answer("jane@a.example", 731, "approved"), true, "cancelled"],
    [await answer("jane@a.example", 731, "sending"), false, "sending"],
    [await answer("jane@b.example", 366), true, "sent"],
    [await answer("jane@b.example", 364), false, "sent"],
    [await answer("jane@a.example", 731, "sent", client), false, "sent"],
  ];
  await crm.suppress("email", "jane@b.example", "unsubscribed", "reply");

  await purge();
  for (const [id, gone, status] of cases) {
    const mail = (await emails.getEmail(id))!;
    assert.equal(mail.status, status, `${id}`);
    assert.deepEqual(
      [mail.to_addr === null, mail.body_text === "", mail.original_body === null],
      [gone, gone, gone],
      `${id}`,
    );
  }
  // An answer to the company's own address can greet somebody by name too. The address is the company's and stays, as
  // does what we wrote to it before anybody answered.
  const [old, recent, unasked] = await Promise.all(
    [...own, first.id].map(async (id) => (await emails.getEmail(id))!),
  );
  assert.deepEqual(
    [old.subject, old.body_text, old.original_body, old.guard, old.to_addr],
    ["", "", null, null, contact.email],
  );
  assert.deepEqual([recent.body_text, unasked.body_text], ["Hello Jane", "Hello"]);
});

test("the address somebody asked to be answered at goes with their message", async () => {
  const { erasePerson, runs, db } = await load();
  const reply = async (mail: Email) => {
    await runs.logEvent("email.reply", "Reply from someone", {
      refType: "email",
      refId: mail.id,
      data: { reply_to: "jane@elsewhere.example", step: 1 },
    });
  };
  const kept = async () =>
    (await runs.listEvents({ types: ["email.reply"] })).map((e) => e.data).reverse();

  const p = await person({ age: 3 });
  await reply(await received(p, "inbound", 1));
  // One that could not be tied to them.
  const loose = await received(p, "inbound", 1);
  await db.q("update growth.emails set contact_id = null where id = $1", [loose.id]);
  await reply(loose);
  const { contact } = await sharedMailbox();
  await reply(await received(contact, "inbound", 731));
  await reply(await received(contact, "inbound", 3));
  await erasePerson(p.id, { suppress: false });
  assert.deepEqual(
    (await kept()).map((d) => "reply_to" in d),
    [false, false, true, true],
  );
  // The events are of today, so the message goes before them.
  await purge();
  assert.deepEqual(
    (await kept()).map((d) => ["reply_to" in d, d.step]),
    [
      [false, 1],
      [false, 1],
      [false, 1],
      [true, 1],
    ],
  );
});

test("the marks of messages a task was made for go with the work records", async () => {
  const { db } = await load();
  for (const [key, days] of [
    ["asked:old", 91],
    ["asked:new", 89],
    ["other:old", 91],
  ] as const) {
    await db.kvSet(key, 1);
    await db.q("update growth.kv set updated_at = $2 where key = $1", [key, ago(days)]);
  }
  await purge();
  assert.deepEqual(
    [await db.kvGet("asked:old"), await db.kvGet("asked:new"), await db.kvGet("other:old")],
    [null, 1, 1],
  );
});

test("the text of a report goes after two years, and its figures stay", async () => {
  const { db } = await load();
  const { abandonedQuestions } = await import("@/lib/server/growth/store/reports");
  for (const days of [731, 729]) {
    await db.q(
      `insert into growth.reports (kind, title, question, body_md, metrics, created_at)
       values ('ask', 'A question', 'What did Jo Colleague say?', 'Jo Colleague was named', '{"sent": 4}', $1)`,
      [ago(days)],
    );
  }
  await db.q(
    `insert into growth.reports (kind, title, body_md, created_at) values ('daily', '1 May 2024', 'x', $1)`,
    [ago(731)],
  );
  await purge();
  const rows = await db.q(
    "select title, question, body_md, metrics from growth.reports order by id",
  );
  assert.deepEqual(rows[0], {
    title: "Answered question",
    question: null,
    body_md: "The text of this report was deleted because of its age.",
    metrics: { sent: 4 },
  });
  assert.deepEqual([rows[1].title, rows[1].body_md], ["A question", "Jo Colleague was named"]);
  assert.equal(rows[2].title, "1 May 2024", "the date of a morning report names nobody");
  assert.deepEqual(await abandonedQuestions(5), [], "it is not taken for one without an answer");
});

test("the clean-up works in portions, stops when its time is up, and goes on with the next tick", async () => {
  const { purgeDaily, db } = await load();
  for (let i = 0; i < 45; i++) await person({ age: 31 });
  const first = await purge({}, 0);
  assert.deepEqual(first, { neverContacted: 20, noResponse: 0, unfinished: true });
  // Not noted as done, so the next tick finishes it.
  const second = await purgeDaily(DEFAULT_SETTINGS, NOW);
  assert.deepEqual(second, { neverContacted: 25, noResponse: 0 });
  assert.match((await purgeDaily(DEFAULT_SETTINGS, NOW)).skipped!, /today/);
  const left = await db.q("select 1 from growth.contacts where purged_at is null");
  assert.equal(left.length, 0);
});

test("a clean-up that ran out of time does not count as done today", async () => {
  const { purgeDaily, db } = await load();
  await person({ age: 31 });
  const report = await purgeDaily(DEFAULT_SETTINGS, NOW, -1);
  assert.equal(report.unfinished, true);
  assert.equal(await db.kvGet("daily:purge"), null);
  assert.equal((await purgeDaily(DEFAULT_SETTINGS, NOW)).skipped, undefined);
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
  // A colleague asked for the whole company.
  const c = await later();
  await crm.stopCompanyOutreach(c.p.company_id, "Someone there asked not to be contacted (reply)");
  const demo = await later();
  await db.q("update growth.companies set is_demo = true where id = $1", [demo.p.company_id]);

  assert.deepEqual(await raise(), { handoffs: 0 });

  await crm.clearCompanyStop(c.p.company_id);
  assert.deepEqual(await raise(), { handoffs: 1 }, "until a person lifts the stop");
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

test("a task about an unread reply says who wrote without their address", async () => {
  const { emails, db } = await load();
  await agentsOff();
  const p = await person({ age: 3 });
  const { contact } = await sharedMailbox();
  const known = await received(p, "inbound", 1);
  const shared = await received(contact, "inbound", 1);
  const nobody = await received(contact, "inbound", 1);
  await db.q("update growth.emails set from_addr = 'jane.reader@six.example' where id <> $1", [
    known.id,
  ]);
  await db.q("update growth.emails set contact_id = null, company_id = null where id = $1", [
    nobody.id,
  ]);
  await db.q("update growth.companies set name = 'Six' where id = $1", [contact.company_id]);
  await at(NOW)();
  const tasks = await emails.listHandoffs({ status: "open" });
  assert.deepEqual(
    tasks.sort((a, b) => a.email_id! - b.email_id!).map((h) => [h.email_id, h.title]),
    [
      [known.id, `Read the reply from ${p.full_name} at Sample ${p.full_name!.match(/\d+/)![0]}`],
      [shared.id, "Read the reply from Someone at Six"],
      [nobody.id, "Read the reply from Someone at ***@six.example"],
    ],
  );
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
  assert.deepEqual(DEFAULT_SETTINGS.retention, {
    neverContactedDays: 30,
    noResponseDays: 365,
    answeredDays: 730,
    traceDays: 90,
  });
  for (const said of [
    "erase your details 30 days after we recorded them",
    "erase them 12 months after our last message",
    "erase them 2 years after the last message between us",
    "erase your details 12 months after the last message between us, or sooner",
    "work records of our AI system are deleted after 90 days",
    "even with “not interested”: we erase them 2 years after",
    "erase your other details 12 months after the last message between us",
    "reports our AI system writes for us can also mention people. We keep their text for 2 years, and the date and figures",
    "so we erase their text 2 years after we sent them, or 12 months after that if somebody there asked",
    "we erase both 2 years after the message, or 12 months after it if it asked us to stop",
    "We delete what it says about your work 90 days after we made it",
    "we delete it 12 months after we made the note",
  ]) {
    assert.ok(text.includes(said), said);
  }
  const urls = (await sitemap()).map((entry) => entry.url);
  assert.ok(urls.includes("https://linwerk.com/privacy/prospects"));
});

test("the notice says what is looked at before a message, and what becomes of the note", async () => {
  const { PROSPECT_NOTICE } = await import("@/app/(site)/privacy/prospects/notice");
  const { body } = PROSPECT_NOTICE;
  const at = (heading: string) =>
    body.findIndex((part) => typeof part === "object" && "h" in part && part.h === heading);
  const looked = body.indexOf(
    "Before we decide whether to write to you, we may look at your company’s website, recent public news and public registers, and, where we would write to you by name, at public pages about your work, such as your company’s team page, a conference programme or an article. We keep a short note of what we found and where, also when we then do not write.",
  );
  assert.ok(at("What we hold") < looked && looked < at("Where we found your details"));
  assert.match(
    JSON.stringify(body),
    /we delete the notes made for messages to you, and take your name out of our other notes/,
  );
});

test("the notice names the exceptions, the address finder, colleagues and the list that stays", async () => {
  const { PROSPECT_NOTICE } = await import("@/app/(site)/privacy/prospects/notice");
  const text = JSON.stringify(PROSPECT_NOTICE.body);
  for (const said of [
    /still waiting for one of us/,
    /your company is our client/,
    /come back to you later\. We can then keep your details until 30 days after that date/,
    /an unusual automatic reply, we count it as one/,
    /we count from the day we mark that as done/,
    /What stays is an entry without them: your company, your country, the dates/,
    /What stays are its figures, the web addresses of the companies it looked at/,
    /and the date and figures for longer/,
    /or from an address we have no record of/,
    /Our answers to messages that came from there can greet somebody by name, so we erase/,
    /draft messages and read the answers/,
    /address stays on a list of people we must not contact, also after/,
    /address finder, it receives your name/,
    /A colleague of yours may have given us your name/,
    /shared address of a company, such as info@, is not erased unless we recorded it with a person’s name/,
    /any backups of our database, or the copies of messages and reports in our own mailboxes/,
    /until when you are away or when you asked us to come back to you/,
    /your address does not work: we stop writing to it, and it can go on the same list\. One of us can take it off/,
    /If we decide ourselves not to write to you any more: your address/,
  ]) {
    assert.match(text, said);
  }
  assert.doesNotMatch(
    text,
    /we keep the text of the emails we sent/,
    "their text is erased as well",
  );
});

test("what the notice says about the periods is what the clean-up does", async () => {
  const { db, crm, emails } = await load();
  const { stopPerson } = await import("@/lib/server/growth/admin/pipeline");
  const written = async (days: number, status: ContactStatus = "in_sequence") => {
    const p = await person({ age: 900, status });
    await email(p, { sent: days });
    return p;
  };
  const cases: [what: string, p: Contact, erased: boolean][] = [];

  // An unusual automatic reply marks its sender as somebody who replied, and is stored as no answer.
  for (const days of [729, 731]) {
    const p = await written(days, "replied");
    await received(p, "auto", days);
    cases.push([`counted as an answer, ${days} days`, p, days > 730]);
  }

  // A conversation that a person took over counts from the day it was marked as done.
  for (const days of [729, 731]) {
    const p = await written(900, "replied");
    await received(p, "inbound", 890);
    const { id } = await emails.createHandoff({
      kind: "reply_needed",
      contact_id: p.id,
      title: "Answer them",
      brief: "",
    });
    await emails.closeHandoff(id, "done");
    await db.q("update growth.handoffs set closed_at = $2 where id = $1", [id, ago(days)]);
    cases.push([`taken over, done ${days} days ago`, p, days > 730]);
  }

  // Our own decision, about somebody who had answered.
  for (const days of [364, 366]) {
    const p = await written(days, "replied");
    await received(p, "inbound", days);
    await stopPerson(p.id, "ours");
    cases.push([`our own decision, ${days} days`, p, days > 365]);
  }

  // The date to come back to them has passed.
  for (const days of [29, 31]) {
    const p = await written(800, "replied");
    await received(p, "inbound", 800);
    await db.q("update growth.contacts set next_step_at = $2 where id = $1", [p.id, ago(days)]);
    cases.push([`to come back to ${days} days ago`, p, days > 30]);
  }

  await purge();
  for (const [what, p, erased] of cases) assert.equal(await isErased(p), erased, what);
  for (const [what, p, erased] of cases.filter(([what]) => what.startsWith("our own"))) {
    assert.equal(await crm.isSuppressed(p.email!), "manual", what);
    const [left] = await db.q<Contact>("select * from growth.contacts where id = $1", [p.id]);
    assert.deepEqual(
      [left.company_id, left.country, left.status, left.email],
      [p.company_id, "GB", "do_not_contact", erased ? null : p.email],
    );
  }
});
