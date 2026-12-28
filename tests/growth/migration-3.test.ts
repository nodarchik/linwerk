import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetDatabase } from "./helpers";

// A file of its own: ensureSchema remembers that it ran, so the older database has to exist before its first call.
before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("a database at version 2 gets the later ones, keeps its rows and takes the new values", async () => {
  const { MIGRATIONS } = await import("@/lib/server/growth/schema");
  const { getPool } = await import("@/lib/server/db");
  const pool = getPool();
  await pool.query("create schema growth");
  await pool.query(
    "create table growth.migrations (id integer primary key, applied_at timestamptz not null default now())",
  );
  for (const m of MIGRATIONS.slice(0, 2)) {
    await pool.query(m.sql);
    await pool.query("insert into growth.migrations (id) values ($1)", [m.id]);
  }
  await pool.query(`
    insert into growth.companies (name, domain) values ('Old Co', 'old-co.example');
    insert into growth.runs (agent, kind) values ('scout', 'prospect');
    insert into growth.emails (direction, status, subject, original_body) values ('out', 'failed', 'Hi', 'Text');
    insert into growth.lessons (agent, scope, lesson, status) values ('outreach', 'x', 'Ask once.', 'active');
    insert into growth.playbooks (agent, version, body, status) values ('outreach', 1, 'One', 'retired');
    insert into growth.experiments (name, hypothesis) values ('Opening', 'Better')`);

  const { ensureSchema, q } = await import("@/lib/server/growth/db");
  await ensureSchema();
  assert.deepEqual(await q("select id from growth.migrations order by id"), [
    { id: 1 },
    { id: 2 },
    { id: 3 },
    { id: 4 },
    { id: 5 },
  ]);

  const added = {
    emails: ["original_subject", "approved_body", "settled_at"],
    companies: [
      "outreach_stopped_at",
      "outreach_stopped_reason",
      "researched_again_at",
      "research_requested_at",
      "country_source",
    ],
    runs: ["effort"],
    lessons: ["retire_proposed"],
    experiments: ["proposed_result"],
  };
  for (const [table, columns] of Object.entries(added)) {
    assert.deepEqual(
      await q(`select ${columns.join(", ")} from growth.${table}`),
      [Object.fromEntries(columns.map((c) => [c, null]))],
      table,
    );
  }

  await q("update growth.playbooks set status = 'rejected'");
  for (const status of ["proposed", "rejected", "running", "concluded"])
    await q("update growth.experiments set status = $1", [status]);
  await assert.rejects(q("update growth.playbooks set status = 'other'"), /playbooks_status_check/);
  await assert.rejects(q("update growth.experiments set status = 'other'"), /experiments_status/);
});
