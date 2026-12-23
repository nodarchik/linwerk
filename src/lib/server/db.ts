import "server-only";
import { Pool } from "pg";

let pool: Pool | undefined;

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

/** The one Postgres pool of the app. Throws when DATABASE_URL is not set. */
export function getPool(): Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  pool ??= new Pool({ connectionString: url, max: 5 });
  return pool;
}
