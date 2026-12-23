import "server-only";
import { Client, Pool, type ClientConfig } from "pg";

let pool: Pool | undefined;

/** How long opening a connection may take, so that an unreachable database cannot hold a request open. */
const CONNECT_TIMEOUT_MS = 5000;

/* The limit is set on each client and not on the pool: the pool's own connectionTimeoutMillis would also fail a query
   that is only waiting for one of the busy connections to come free. */
class TimedClient extends Client {
  constructor(config?: ClientConfig) {
    super({ ...config, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  }
}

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
