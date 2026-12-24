import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetDatabase } from "./helpers";

// A file of its own: ensureSchema remembers that it ran, so the older database has to exist before its first call.
before(resetDatabase);

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

test("a database that stopped at migration 1 gets the later ones and keeps its rows", async () => {
  const { MIGRATIONS } = await import("@/lib/server/growth/schema");
  const { getPool } = await import("@/lib/server/db");
  const pool = getPool();
  await pool.query("create schema growth");
  await pool.query(
    "create table growth.migrations (id integer primary key, applied_at timestamptz not null default now())",
  );
  await pool.query(MIGRATIONS[0].sql);
  await pool.query("insert into growth.migrations (id) values (1)");
  await pool.query(
    "insert into growth.companies (name, domain) values ('Old Co', 'old-co.example')",
  );
  await pool.query("insert into growth.contacts (company_id) select id from growth.companies");
  await pool.query("insert into growth.emails (direction, status) values ('out', 'approved')");

  const { ensureSchema, q } = await import("@/lib/server/growth/db");
  await ensureSchema();

  const applied = await q<{ id: number }>("select id from growth.migrations order by id");
  assert.deepEqual(
    applied.map((r) => r.id),
    [1, 2, 3],
  );
  assert.deepEqual(await q("select approved_by, attempts from growth.emails"), [
    { approved_by: null, attempts: 0 },
  ]);
  assert.deepEqual(await q("select legal_form, legal_form_source from growth.companies"), [
    { legal_form: null, legal_form_source: null },
  ]);
  assert.deepEqual(await q("select purged_at from growth.contacts"), [{ purged_at: null }]);
});
