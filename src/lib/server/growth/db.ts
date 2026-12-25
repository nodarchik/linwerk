import "server-only";
import type { PoolClient, QueryConfig, QueryResultRow } from "pg";
import {
  CLIENT_GRACE_MS,
  db,
  getPool,
  LONG_TIMEOUT_MS,
  runMigrations,
  STATEMENT_TIMEOUT_MS,
  transaction,
} from "../db";
import { MIGRATIONS } from "./schema";

let ready: Promise<void> | undefined;

export { LONG_TIMEOUT_MS };

/** The website's own tables first, because the panel and the reports read them; then the growth schema. */
const migrate = async () => {
  await db();
  await runMigrations({
    ledger: "growth.migrations",
    lock: "select pg_advisory_xact_lock(hashtext('linwerk.growth.migrate'))",
    prepare: `create schema if not exists growth;
      create table if not exists growth.migrations
        (id integer primary key, applied_at timestamptz not null default now())`,
    steps: MIGRATIONS,
    timeoutMs: LONG_TIMEOUT_MS,
  });
};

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
  const { rows } = await getPool().query<T>({
    text,
    values: params,
    // more than a page's query gets; the types of pg do not know this option of a single query
    query_timeout: STATEMENT_TIMEOUT_MS + CLIENT_GRACE_MS,
  } as QueryConfig);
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
