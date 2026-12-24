import { Pool } from "pg";

/**
 * The tests need a Postgres database they may wipe. TEST_DATABASE_URL names it; nothing here ever touches
 * DATABASE_URL as it was set outside, so a run can never reach a real database by accident.
 */
export const TEST_DB = process.env.TEST_DATABASE_URL ?? "";

export function connectTestDatabase() {
  if (!TEST_DB)
    throw new Error("Set TEST_DATABASE_URL to a disposable Postgres database to run these tests");
  process.env.DATABASE_URL = TEST_DB;
}

/** Drops the growth schema so each test file starts from nothing. */
export async function resetDatabase() {
  connectTestDatabase();
  const pool = new Pool({ connectionString: TEST_DB, max: 1 });
  try {
    await pool.query("drop schema if exists growth cascade");
    // The website's own table: the messages another file left in it wait for a person too.
    await pool.query("drop table if exists contact_messages");
  } finally {
    await pool.end();
  }
}
