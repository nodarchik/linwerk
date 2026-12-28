import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { Client } from "pg";
import { resetDatabase, TEST_DB } from "./helpers";

/* A file of its own: ensureSchema remembers that it ran, so the older database has to exist before its first call. Every
   test but the first starts the app's database code in a process of its own for the same reason. */
beforeEach(() => resetDatabase());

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
    [1, 2, 3, 4, 5],
  );
  // Nothing says that a person approved it, so it waits for one.
  assert.deepEqual(await q("select status, approved_by, attempts from growth.emails"), [
    { status: "pending_approval", approved_by: null, attempts: 0 },
  ]);
  assert.deepEqual(await q("select legal_form, legal_form_source from growth.companies"), [
    { legal_form: null, legal_form_source: null },
  ]);
  assert.deepEqual(await q("select purged_at from growth.contacts"), [{ purged_at: null }]);
});

/** What a new instance of the app makes of the database: "ok" or the error, for each half. See schema-probe.ts. */
async function newInstance(env: Record<string, string> = {}) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", "tests/growth/schema-probe.ts"],
    { env: { ...process.env, NODE_OPTIONS: "", ...env }, timeout: 60_000 },
  );
  return JSON.parse(stdout) as { growth: string; website: string };
}

/** Runs `fn` with a connection that is not the app's. */
async function outside<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: TEST_DB });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const ids = async (client: Client, ledger: string) =>
  (await client.query<{ id: number }>(`select id from ${ledger} order by id`)).rows.map(
    (r) => r.id,
  );

test("two instances that start at once on a database of the first releases bring it up to date, each step once", async () => {
  await outside(async (client) => {
    // The table as the releases before the lists of migrations made it.
    await client.query(`
      create table contact_messages (
        id bigint generated always as identity primary key,
        name text not null,
        email text not null,
        topic text not null,
        message text not null,
        created_at timestamptz not null default now(),
        read boolean not null default false,
        emailed boolean not null default false
      );
      alter table contact_messages add column cv_name text;
      alter table contact_messages add column cv bytea;
      insert into contact_messages (name, email, topic, message)
        values ('Old Visitor', 'old@visitor.example', 'project', 'Still here')`);

    // Both are held at the first lock until the other has arrived.
    await client.query("select pg_advisory_lock(7204118)");
    const both = Promise.all([newInstance(), newInstance()]);
    // Awaited below; until then a failure must not end the process.
    both.catch(() => {});
    let waiting = 0;
    for (const end = Date.now() + 12_000; waiting < 2 && Date.now() < end;) {
      await new Promise((done) => setTimeout(done, 50));
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_locks
         where locktype = 'advisory' and objid = 7204118 and not granted
           and database = (select oid from pg_database where datname = current_database())`,
      );
      waiting = rows[0].n;
    }
    await client.query("select pg_advisory_unlock(7204118)");
    const ok = { growth: "ok", website: "ok" };
    assert.deepEqual(await both, [ok, ok]);
    assert.equal(waiting, 2, "both wanted to run the steps");

    assert.deepEqual(await ids(client, "schema_migrations"), [1, 2, 3, 4]);
    assert.deepEqual(await ids(client, "growth.migrations"), [1, 2, 3, 4, 5]);
    const { rows } = await client.query(
      `select name, message, next_attempt_at, delete_after = created_at + interval '2 years' as dated
       from contact_messages where email = 'old@visitor.example'`,
    );
    assert.deepEqual(rows, [
      { name: "Old Visitor", message: "Still here", next_attempt_at: null, dated: true },
    ]);
  });
});

test("a build changes nothing in the database", async () => {
  const built = await newInstance({ NEXT_PHASE: "phase-production-build" });
  assert.equal(built.growth, "ok");
  assert.match(built.website, /"contact_messages" does not exist/);
  await outside(async (client) => {
    const { rows } = await client.query(
      `select nspname || '.' || relname as made from pg_class join pg_namespace n on n.oid = relnamespace
       where nspname in ('growth', 'public')
       union all select nspname from pg_namespace where nspname = 'growth'`,
    );
    assert.deepEqual(rows, []);
  });
});

test("a growth migration that fails leaves the website's database usable", async () => {
  await outside(async (client) => {
    // A table that is in the way of the first step.
    await client.query("create schema growth; create table growth.companies (x int)");
    const { growth, website } = await newInstance();
    assert.match(growth, /"companies" already exists/);
    assert.equal(website, "ok");
    assert.deepEqual(await ids(client, "schema_migrations"), [1, 2, 3, 4]);
    const { rows } = await client.query(
      "select to_regclass('growth.migrations') as ledger, to_regclass('growth.settings') as settings",
    );
    assert.deepEqual(
      rows,
      [{ ledger: null, settings: null }],
      "the growth list left nothing half done",
    );
  });
});
