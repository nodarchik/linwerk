import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Email, Handoff } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

// A file of its own: ensureSchema remembers that it ran, so the older database has to exist before its first call.
before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const NOTE =
  "It had been approved without research, or without a person reading it, so it waits for you again";

test("a database at version 3 gets migration 4: what nobody read, or nobody researched, waits again", async () => {
  const { MIGRATIONS } = await import("@/lib/server/growth/schema");
  const { getPool } = await import("@/lib/server/db");
  const pool = getPool();
  await pool.query("create schema growth");
  await pool.query(
    "create table growth.migrations (id integer primary key, applied_at timestamptz not null default now())",
  );
  for (const m of MIGRATIONS.slice(0, 3)) {
    await pool.query(m.sql);
    await pool.query("insert into growth.migrations (id) values ($1)", [m.id]);
  }
  await pool.query(
    "insert into growth.companies (name, domain) values ('Old Co', 'old-co.example')",
  );
  await pool.query("insert into growth.contacts (company_id) values (1)");
  await pool.query("insert into growth.settings (key, value) values ('main', $1)", [
    {
      agents: {
        outreach: { enabled: true, autonomy: "auto", model: null, effort: "high" },
        inbox: { enabled: true, autonomy: "auto", model: null, effort: null },
        marketing: { enabled: true, autonomy: "auto", model: null, effort: null },
      },
      outreach: { draftsPerRun: 20, namedContacts: true },
      dailyBudgetUsd: 17,
    },
  ]);

  const guard = { ok: true, blocks: [], warnings: ["Long subject"], policy: "GB: allow" };
  const add = async (
    subject: string,
    o: { kind: "sequence" | "reply"; step?: number; by: string | null; status?: string },
    verdict: object | null = guard,
  ) =>
    pool.query(
      `insert into growth.emails (contact_id, company_id, direction, kind, step, subject, body_text, status,
         approved_by, approved_body, send_after, guard)
       values (1, 1, 'out', $1, $2, $3, 'Hello', $4, $5, 'Hello', '2026-12-01T09:00:00Z', $6)`,
      [o.kind, o.step ?? null, subject, o.status ?? "approved", o.by, verdict],
    );
  let step = 0;
  for (const by of ["auto", "bulk", null, "person"])
    await add(`first by ${by}`, { kind: "sequence", step: step++, by });
  await add("follow-up by person", { kind: "sequence", step: step++, by: "person" }, null);
  await add("answer by auto", { kind: "reply", by: "auto" });
  await add("answer by person", { kind: "reply", by: "person" });
  await add("on its way", { kind: "sequence", step: step++, by: "auto", status: "sending" });

  // Messages whose answer the inbox agent approved by itself, and one that a person answered.
  const answered = async (
    title: string,
    o: { by: string; status?: string; brief?: string; closedByPerson?: boolean; kind?: string },
  ) => {
    const id = `<${title}@old-co.example>`;
    const { rows } = await pool.query(
      `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, message_id)
       values (1, 1, 'in', 'inbound', $1, 'A question', 'received', $2) returning id`,
      [`message ${title}`, id],
    );
    await pool.query(
      `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, approved_by,
         in_reply_to) values (1, 1, 'out', 'reply', $1, $2, 'approved', $3, $4)`,
      [`to ${title}`, `Answer to ${title}`, o.by, id],
    );
    const status = o.status ?? "done";
    const task = await pool.query(
      `insert into growth.handoffs (kind, contact_id, company_id, email_id, title, brief, status, closed_at)
       values ($1, 1, 1, $2, $3, $4, $5, case when $5 = 'open' then null else now() end) returning id`,
      [o.kind ?? "reply_needed", rows[0].id, title, o.brief ?? "They ask.", status],
    );
    if (o.closedByPerson)
      await pool.query(
        `insert into growth.events (type, summary, ref_type, ref_id) values ('handoff.closed', 'x', 'handoff', $1)`,
        [task.rows[0].id],
      );
  };
  await answered("closed by the agent", { by: "auto" });
  await answered("a call", { by: "auto", kind: "meeting" });
  await answered("closed by a person", { by: "auto", closedByPerson: true });
  await answered("dismissed", { by: "auto", status: "dismissed" });
  await answered("a complaint", { by: "auto", kind: "review" });
  await answered("answered by a person", { by: "person" });
  const partly =
    "They ask.\n\nAn answer goes out on its own; what is left for you is below.\n\nLeft";
  await answered("partly answered", { by: "auto", status: "open", brief: partly });
  await answered("another matter", { by: "auto", status: "open" });

  const { ensureSchema, q } = await import("@/lib/server/growth/db");
  await ensureSchema();
  assert.deepEqual(
    (await q<{ id: number }>("select id from growth.migrations order by id")).map((r) => r.id),
    [1, 2, 3, 4, 5],
  );

  const emails = new Map(
    (await q<Email>("select * from growth.emails")).map((e) => [e.subject, e]),
  );
  for (const subject of [
    "first by auto",
    "first by bulk",
    "first by null",
    "first by person",
    "follow-up by person",
    "answer by auto",
  ]) {
    const e = emails.get(subject)!;
    assert.deepEqual(
      [e.status, e.approved_by, e.approved_body, e.send_after, e.research_brief_id],
      ["pending_approval", null, null, null, null],
      subject,
    );
    const before = subject === "follow-up by person" ? [] : ["Long subject"];
    assert.deepEqual(e.guard!.warnings, [...before, NOTE], subject);
    assert.equal(e.guard!.ok, true, subject);
    assert.equal(e.body_text, "Hello", subject);
  }

  // Whoever got no answer after all is in the Inbox again, with the answer that waits.
  const tasks = await q<Handoff>("select * from growth.handoffs order by id");
  assert.deepEqual(
    tasks.map((h) => [h.title, h.status, h.closed_at === null, h.draft]),
    [
      ["closed by the agent", "open", true, "Answer to closed by the agent"],
      ["a call", "open", true, "Answer to a call"],
      ["closed by a person", "done", false, null],
      ["dismissed", "dismissed", false, null],
      ["a complaint", "done", false, null],
      ["answered by a person", "done", false, null],
      ["partly answered", "open", true, "Answer to partly answered"],
      ["another matter", "open", true, null],
    ],
  );
  assert.equal(
    tasks[6].brief,
    "They ask.\n\nAn answer waits for your approval under Outreach; what it leaves open is below.\n\nLeft",
  );
  assert.deepEqual(
    await q("select ref_id, summary from growth.events where type = 'handoff.reopened' order by 1"),
    tasks.slice(0, 2).map((h) => ({
      ref_id: h.id,
      summary: `Open again, because the answer waits for you: ${h.title}`,
    })),
  );
  const { rejectDraft } = await import("@/lib/server/growth/admin/emails");
  await rejectDraft(emails.get("to closed by the agent")!.id, "Not like this");
  const [{ status }] = await q("select status from growth.handoffs where id = $1", [tasks[0].id]);
  assert.equal(status, "open", "rejecting the answer leaves the person in the Inbox");

  const answer = emails.get("answer by person")!;
  assert.deepEqual(
    [answer.status, answer.approved_by, answer.approved_body, answer.guard],
    ["approved", "person", "Hello", guard],
  );
  const leaving = emails.get("on its way")!;
  assert.deepEqual([leaving.status, leaving.approved_by], ["sending", "auto"]);

  const [{ value }] = await q("select value from growth.settings where key = 'main'");
  assert.deepEqual(value, {
    agents: {
      outreach: { enabled: true, model: null, effort: "high" },
      inbox: { enabled: true, model: null, effort: null },
      marketing: { enabled: true, autonomy: "auto", model: null, effort: null },
    },
    outreach: { namedContacts: true },
    dailyBudgetUsd: 17,
  });

  for (const by of ["auto", "bulk", null])
    await assert.rejects(
      q("update growth.emails set status = 'approved', approved_by = $1 where subject = $2", [
        by,
        "first by auto",
      ]),
      /emails_person_approval/,
      `approved by ${by}`,
    );
  await q("update growth.emails set status = 'approved', approved_by = 'person' where id = 1");

  const added = {
    companies: ["chosen_at"],
    jobs: ["settled_at"],
    handoffs: ["research_brief_id", "reject_reason"],
  };
  for (const [table, columns] of Object.entries(added))
    await q(`select ${columns.join(", ")} from growth.${table}`);
});
