import "server-only";
import { Pool } from "pg";
import { MIGRATIONS } from "@/lib/server/migrations";

let pool: Pool | undefined;
let ready: Promise<void> | undefined;

/** Any number: it only has to be the same in every instance, so that one at a time changes the schema. */
const LOCK = 7_204_118;

async function migrate(p: Pool) {
  const client = await p.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [LOCK]);
    await client.query("create table if not exists schema_migrations (id int primary key)");
    const { rows } = await client.query("select id from schema_migrations");
    const done = new Set(rows.map((r) => r.id));
    for (const step of MIGRATIONS) {
      if (done.has(step.id)) continue;
      await client.query(step.sql);
      await client.query("insert into schema_migrations (id) values ($1)", [step.id]);
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** The database, with its schema brought up to date on first use. Throws when DATABASE_URL is not set. */
export async function db(): Promise<Pool> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  pool ??= new Pool({
    connectionString: url,
    max: 3,
    // a database that hangs must not hold requests open
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
  });
  ready ??= migrate(pool).catch((err) => {
    ready = undefined; // try again on the next request
    throw err;
  });
  await ready;
  return pool;
}

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);
