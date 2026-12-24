import "server-only";
import type { PoolClient, QueryResultRow } from "pg";
import { getPool, isClientTimeout, STATEMENT_TIMEOUT_MS, type TimedClient } from "../db";
import { MIGRATIONS } from "./schema";

let ready: Promise<void> | undefined;

/** For work that may take minutes: a migration that waits for another one, or a clean-up of many rows. */
export const LONG_TIMEOUT_MS = 300_000;

/**
 * Runs `fn` in a transaction on one connection, with a limit on each of its statements. After a failure the connection
 * goes back to the pool only when the rollback has shown that it still works.
 */
async function transaction<T>(fn: (client: PoolClient) => Promise<T>, timeoutMs: number) {
  const client = await getPool().connect();
  const timed = client as unknown as TimedClient;
  let broken = false;
  try {
    timed.limitQueries(timeoutMs);
    // "set local" ends with the transaction, so the limit never stays behind on a connection that a pooler shares.
    await client.query(`begin; set local statement_timeout = ${Math.round(timeoutMs)}`);
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    // After the driver gave up on an answer, a rollback would only wait behind the same statement.
    if (isClientTimeout(err)) broken = true;
    else {
      await client.query("rollback").catch(() => {
        broken = true;
      });
    }
    throw err;
  } finally {
    timed.limitQueries(STATEMENT_TIMEOUT_MS);
    client.release(broken);
  }
}

/** Runs the migrations that have not run yet. Concurrent callers (two cold functions) queue on one advisory lock. */
const migrate = () =>
  transaction(async (client) => {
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
  }, LONG_TIMEOUT_MS);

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

/**
 * Runs `fn` in a transaction on one connection. A statement in it may take 30 seconds; pass LONG_TIMEOUT_MS for work on
 * many rows.
 */
export async function tx<T>(
  fn: (client: PoolClient) => Promise<T>,
  o: { timeoutMs?: number } = {},
): Promise<T> {
  await ensureSchema();
  return transaction(fn, o.timeoutMs ?? STATEMENT_TIMEOUT_MS);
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
