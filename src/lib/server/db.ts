import "server-only";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { Client, Pool, type ClientConfig, type PoolClient } from "pg";
import { MIGRATIONS } from "@/lib/server/migrations";

/* The one connection module of the app: the pool, transactions, and the runner for both lists of migrations. */

let pool: Pool | undefined;
let ready: Promise<void> | undefined;

/** How long opening one connection may take: a hosted database that has gone to sleep needs several seconds to wake. */
const CONNECT_TIMEOUT_MS = 10_000;
/** How long a caller may wait for a connection, busy pool included: a database that hangs must not hold requests open. */
const WAIT_TIMEOUT_MS = 10_000;
/** How long the driver waits for one answer, unless the caller asks for more. */
const QUERY_TIMEOUT_MS = 15_000;

/** How long the server may work on one statement of a transaction, unless the caller asks for more. */
export const STATEMENT_TIMEOUT_MS = 30_000;
/** For work that may take minutes: a growth migration that waits for another one, or a clean-up of many rows. */
export const LONG_TIMEOUT_MS = 300_000;
/** Added on the client's side, so that the server's own limit, which leaves the connection usable, comes first. */
export const CLIENT_GRACE_MS = 5000;

/* The pool's own connectionTimeoutMillis covers the wait for a free connection. The limits here are those of the connection
   itself: opening it, and each query on it. */
export class TimedClient extends Client {
  constructor(config?: ClientConfig) {
    super({
      ...config,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      // Counted by the driver. The server's statement_timeout is not set here: the driver sends it while connecting, and
      // a connection pooler in front of the database may refuse a connection that asks for it. transaction() sets it
      // instead.
      query_timeout: QUERY_TIMEOUT_MS,
    });
    // The pool listens for errors only while a connection is idle. Without this, one that drops while it is in use ends
    // the process. Nothing is lost: the query under way, or the next one, fails with the error.
    this.on("error", () => {});
  }

  /** Changes how long the driver waits for the answers to the queries that follow on this connection. */
  limitQueries(ms: number = QUERY_TIMEOUT_MS) {
    const { connectionParameters } = this as unknown as {
      connectionParameters: { query_timeout: number };
    };
    connectionParameters.query_timeout = ms;
  }
}

/** Whether the driver gave up waiting. The statement may still be running, so its connection cannot be used again. */
const isClientTimeout = (err: unknown) =>
  err instanceof Error && err.message === "Query read timeout";

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

/** The one Postgres pool of the app, without a look at the schema. Throws when DATABASE_URL is not set. */
export function getPool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!pool) {
    pool = new Pool({
      connectionString: url,
      max: 5,
      connectionTimeoutMillis: WAIT_TIMEOUT_MS,
      Client: TimedClient,
    });
    // Without a listener an error on an idle connection (a database restart, a dropped link) ends the process. The pool
    // has already discarded that connection. Only the message is logged: the error object carries the client, and with
    // it the password.
    pool.on("error", (err) => console.error(`Database: an idle connection failed: ${err.message}`));
  }
  return pool;
}

/**
 * Runs `fn` in a transaction on one connection, with a limit on each of its statements. Looks at no schema. After a
 * failure the connection goes back to the pool only when the rollback has shown that it still works.
 */
export async function transaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const client = await getPool().connect();
  const timed = client as unknown as TimedClient;
  let broken = false;
  try {
    timed.limitQueries(timeoutMs + CLIENT_GRACE_MS);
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
    timed.limitQueries();
    client.release(broken);
  }
}

export interface MigrationList {
  /** The table that notes which steps ran. A fixed name from the code, never input. */
  ledger: string;
  /** One statement that takes the list's advisory lock. */
  lock: string;
  /** Run before the ledger is made, such as the making of its schema. */
  prepare?: string;
  steps: { id: number; sql: string }[];
  /** How long one statement may take, the wait for the lock included. */
  timeoutMs: number;
}

/** Runs the steps of one list that have not run yet, all in one transaction, one instance at a time. */
export async function runMigrations({ ledger, lock, prepare, steps, timeoutMs }: MigrationList) {
  // A build is not a release: it must not change a database that the running site uses.
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) return;
  await transaction(async (client) => {
    await client.query(lock);
    if (prepare) await client.query(prepare);
    await client.query(`create table if not exists ${ledger} (id int primary key)`);
    const { rows } = await client.query<{ id: number }>(`select id from ${ledger}`);
    const done = new Set(rows.map((r) => r.id));
    for (const step of steps) {
      if (done.has(step.id)) continue;
      await client.query(step.sql);
      await client.query(`insert into ${ledger} (id) values ($1)`, [step.id]);
    }
  }, timeoutMs);
}

/** The database with the website's own tables brought up to date. Throws when DATABASE_URL is not set. */
export async function db(): Promise<Pool> {
  const p = getPool();
  ready ??= runMigrations({
    ledger: "schema_migrations",
    // The number the releases before this one used, so that an old and a new instance still take turns.
    lock: "select pg_advisory_xact_lock(7204118)",
    steps: MIGRATIONS,
    // Forms, the sign-in and /api/health wait for this. They have to fail while there is still time to answer and to
    // raise the alarm, before the platform ends the function after 60 seconds.
    timeoutMs: QUERY_TIMEOUT_MS,
  }).catch((err) => {
    ready = undefined; // try again on the next request
    throw err;
  });
  await ready;
  return p;
}
