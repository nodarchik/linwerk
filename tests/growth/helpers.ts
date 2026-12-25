import { Pool } from "pg";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";

/** The kill switch as the system is shipped: on, so that nothing runs before a person releases it. */
export const SHIPPED_KILL_SWITCH = DEFAULT_SETTINGS.killSwitch;

// The tests describe a system that has been released.
DEFAULT_SETTINGS.killSwitch = false;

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

/** "test" has to stand as a word of its own: "latest" and "contest" are ordinary names of real databases. */
export const isForTests = (name: string) => /(?:^|[_-])test(?:[_-]|$)/.test(name);

/**
 * Empties the whole database, so that a test file starts from nothing. Refuses one whose name does not say that it is
 * for tests: a wrong TEST_DATABASE_URL must not cost anybody their data.
 */
export async function resetDatabase() {
  connectTestDatabase();
  const pool = new Pool({ connectionString: TEST_DB, max: 1 });
  try {
    // Asked of the server, because an address can name its database in more than one way.
    const { rows } = await pool.query<{ name: string }>("select current_database() as name");
    if (!isForTests(rows[0].name))
      throw new Error(
        `These tests empty their database, and "${rows[0].name}" does not have "test" as a word of its name, as in linwerk_test`,
      );
    // The website's tables go together with schema_migrations, the list of the steps that made them: a table dropped
    // alone would never be made again.
    await pool.query("drop schema if exists growth, public cascade; create schema public");
  } finally {
    await pool.end();
  }
}
