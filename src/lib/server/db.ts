import "server-only";
import { Client, Pool, type ClientConfig } from "pg";

let pool: Pool | undefined;

/** How long opening a connection may take, so that an unreachable database cannot hold a request open. */
const CONNECT_TIMEOUT_MS = 5000;

/** How long the server may work on one statement, unless the caller asks for more. */
export const STATEMENT_TIMEOUT_MS = 30_000;

/** Added on the client's side, so that the server's own limit, which leaves the connection usable, comes first. */
const CLIENT_GRACE_MS = 5000;

/* The limits are set on each client and not on the pool: the pool's own connectionTimeoutMillis would also fail a query
   that is only waiting for one of the busy connections to come free. */
export class TimedClient extends Client {
  constructor(config?: ClientConfig) {
    super({
      ...config,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      // Counted by the driver. The server's statement_timeout is not set here: the driver sends it while connecting, and
      // a connection pooler in front of the database may refuse a connection that asks for it. tx() sets it instead.
      query_timeout: STATEMENT_TIMEOUT_MS + CLIENT_GRACE_MS,
    });
    // The pool listens for errors only while a connection is idle. Without this, one that drops while it is in use ends
    // the process. Nothing is lost: the query under way, or the next one, fails with the error.
    this.on("error", () => {});
  }

  /** Changes how long the driver waits for the answers to the queries that follow on this connection. */
  limitQueries(statementMs: number) {
    const { connectionParameters } = this as unknown as {
      connectionParameters: { query_timeout: number };
    };
    connectionParameters.query_timeout = statementMs + CLIENT_GRACE_MS;
  }
}

/** Whether the driver gave up waiting. The statement may still be running, so its connection cannot be used again. */
export const isClientTimeout = (err: unknown) =>
  err instanceof Error && err.message === "Query read timeout";

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

/** The one Postgres pool of the app. Throws when DATABASE_URL is not set. */
export function getPool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!pool) {
    pool = new Pool({ connectionString: url, max: 5, Client: TimedClient });
    // Without a listener an error on an idle connection (a database restart, a dropped link) ends the process. The pool
    // has already discarded that connection. Only the message is logged: the error object carries the client, and with
    // it the password.
    pool.on("error", (err) => console.error(`Database: an idle connection failed: ${err.message}`));
  }
  return pool;
}
