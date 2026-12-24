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
  const [{ step }] = await db.q<{ step: number }>(
    "select count(*)::int as step from growth.emails where contact_id = $1 and direction = 'out'",
    [to.id],
  );
  const mail = await emails.createOutbound({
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
  ]) {
    assert.ok(text.includes(said), said);
  }
  const urls = (await sitemap()).map((entry) => entry.url);
  assert.ok(urls.includes("https://linwerk.com/privacy/prospects"));
});

test("the notice names the exceptions, the address finder, colleagues and the list that stays", async () => {
  const { PROSPECT_NOTICE } = await import("@/app/(site)/privacy/prospects/notice");
  const text = JSON.stringify(PROSPECT_NOTICE.body);
  for (const said of [
    /still waiting for one of us/,
    /your company is our client/,
    /come back to you later/,
    /address stays on a list of people we must not contact, also after/,
    /address finder, it receives your name/,
    /A colleague of yours may have given us your name/,
    /shared address of a company, such as info@, is not erased/,
    /copies of messages in our own mailboxes/,
  ]) {
    assert.match(text, said);
  }
  assert.doesNotMatch(
    text,
    /we keep the text of the emails we sent/,
    "their text is erased as well",
  );
});
