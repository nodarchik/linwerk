import "server-only";
import type { PoolClient, QueryResultRow } from "pg";
import { getPool } from "../db";
import { MIGRATIONS } from "./schema";

let ready: Promise<void> | undefined;

/** Runs the migrations that have not run yet. Concurrent callers (two cold functions) queue on one advisory lock. */
async function migrate() {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.migrate'))");
    await client.query("create schema if not exists growth");
    await client.query(
      "create table if not exists growth.migrations (id integer primary key, applied_at timestamptz not null default now())",
    );
    const { rows } = await client.query<{ id: number }>("select id from growth.migrations");
    const done = new Set(rows.map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query(m.sql);
      await client.query("insert into growth.migrations (id) values ($1)", [m.id]);
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Makes the growth tables on first use. A failure is not remembered, so the next call tries again. */
export function ensureSchema(): Promise<void> {
  ready ??= migrate().catch((err) => {
    ready = undefined;
    throw err;
  });
  return ready;
}

/** Runs a query and returns its rows. */
export async function q<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  await ensureSchema();
  const { rows } = await getPool().query<T>(text, params);
  return rows;
}

/** Runs a query and returns its first row, or null. */
export async function one<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T | null> {
  return (await q<T>(text, params))[0] ?? null;
}

/** Runs `fn` in a transaction on one connection. */
export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** A value kept between ticks, or null. */
export async function kvGet<T>(key: string): Promise<T | null> {
  const row = await one<{ value: T }>("select value from growth.kv where key = $1", [key]);
  return row ? row.value : null;
}

export async function kvSet(key: string, value: unknown) {
  await q(
    `insert into growth.kv (key, value) values ($1, $2::jsonb)
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}
