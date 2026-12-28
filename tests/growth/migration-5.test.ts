import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetDatabase } from "./helpers";

// A file of its own: ensureSchema remembers that it ran, so the older database has to exist before its first call.
before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("migration 5 holds whoever is away or was refused, and nobody who was only skipped", async () => {
  const { MIGRATIONS } = await import("@/lib/server/growth/schema");
  const { getPool } = await import("@/lib/server/db");
  const pool = getPool();
  await pool.query("create schema growth");
  await pool.query(
    "create table growth.migrations (id integer primary key, applied_at timestamptz not null default now())",
  );
  for (const m of MIGRATIONS.slice(0, 4)) {
    await pool.query(m.sql);
    await pool.query("insert into growth.migrations (id) values ($1)", [m.id]);
  }
  await pool.query(
    "insert into growth.companies (name, domain) values ('Old Co', 'old-co.example')",
  );
  await pool.query(
    `insert into growth.contacts (company_id, status, sequence_step, last_contacted_at, next_step_at)
     select 1, 'in_sequence', 1, now() - interval '5 days', now() + interval '9 days' from generate_series(1, 5)`,
  );
  // 1 is away, 2 was refused, 3 was skipped, 4 was away before the last email. 5 was refused before the last email, and
  // what came in since is an automatic answer that is no absence.
  await pool.query(
    `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, classification, received_at)
     select id, 1, 'in', 'auto', 'Away', 'Away', 'received', what, at
     from (values (1, 'out_of_office', now() - interval '1 day'), (4, 'out_of_office', now() - interval '30 days'),
                  (5, 'other', now() - interval '1 day')) v (id, what, at)`,
  );
  await pool.query(
    `insert into growth.events (type, agent, summary, ref_type, ref_id)
     values ('contact.refused', 'system', 'Came back', 'contact', 2), ('contact.skipped', 'outreach', 'Skipped', 'contact', 3)`,
  );
  await pool.query(
    `insert into growth.events (type, agent, summary, ref_type, ref_id, created_at)
     values ('contact.refused', 'system', 'Came back', 'contact', 5, now() - interval '30 days')`,
  );

  const { q } = await import("@/lib/server/growth/db");
  const rows = await q<{ id: number; held: boolean }>(
    "select id, coalesce(hold_until = next_step_at, false) as held from growth.contacts order by id",
  );
  assert.deepEqual(
    rows.map((r) => r.held),
    [true, true, false, false, false],
  );
});
