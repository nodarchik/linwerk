import "server-only";
import { tx, one, q } from "./growth/db";
import { logEvent } from "./growth/store/runs";

/*
 * What slows password guessing down. Every attempt is counted before the password is looked at, per address, and after
 * a few of them the next one has to wait, longer each time. The wait ends after minutes at the latest, and other
 * addresses are never refused, only answered later: a stranger must not be able to lock the owners out.
 *
 * The counts are in Postgres, because the site runs as several functions at once. Each function also keeps a copy, which
 * refuses a flood without asking the database and takes over while the database does not answer.
 */

/** Attempts from one address before it has to wait. */
const FREE_ATTEMPTS = 5;
const FIRST_WAIT_MS = 5_000;
export const LONGEST_WAIT_MS = 5 * 60_000;
/** After this long without an attempt an address, or everybody together, starts from zero. */
const FORGET_MS = 15 * 60_000;

/** Wrong passwords from all addresses together from which on every attempt is answered later. */
const SLOW_FROM = 20;
const LONGEST_DELAY_MS = 8_000;
/** The wrong password of a series that is written to the activity list. */
const TOLD_AT = 10;

const DATABASE_WAIT_MS = 2_000;
/** Without the shared counts each attempt takes at least this long. */
const WITHOUT_DATABASE_MS = 2_000;

const ADDRESS = "signin:from:";
const EVERYBODY = "signin:all";

export interface Series {
  n: number;
  /** Until when the next attempt is refused, and when the last one was made: milliseconds since 1970. */
  until: number;
  at: number;
}

/** The next attempt of a series: counted, or refused with the wait that is left. */
export function nextAttempt(before: Series | null | undefined, now: number) {
  if (before && before.until > now) return { series: before, waitMs: before.until - now };
  const n = before && now - before.at < FORGET_MS ? before.n + 1 : 1;
  const wait =
    n < FREE_ATTEMPTS
      ? 0
      : // The power is capped as well, or a long series would grow past any number.
        Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(n - FREE_ATTEMPTS, 20));
  return { series: { n, until: now + wait, at: now }, waitMs: 0 };
}

const here = new Map<string, Series>();

function remember(id: string, series: Series) {
  if (here.size >= 5000) here.clear();
  here.set(id, series);
}

async function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), DATABASE_WAIT_MS);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Counts in the database. The row is locked, so attempts sent side by side are counted one after another. */
const countAttempt = (id: string) =>
  tx(async (db) => {
    const key = ADDRESS + id;
    await db.query(
      `insert into growth.kv (key, value) values ($1, 'null') on conflict (key) do nothing`,
      [key],
    );
    const { rows } = await db.query<{ value: Series | null }>(
      `select value from growth.kv where key = $1 for update`,
      [key],
    );
    const next = nextAttempt(rows[0]?.value, Date.now());
    if (!next.waitMs)
      await db.query(`update growth.kv set value = $2::jsonb, updated_at = now() where key = $1`, [
        key,
        JSON.stringify(next.series),
      ]);
    return next;
  });

/** Wrong passwords of the present series, from all addresses together. */
async function wrongSoFar(): Promise<number> {
  const row = await one<{ value: Series }>(`select value from growth.kv where key = $1`, [
    EVERYBODY,
  ]);
  return row && Date.now() - row.value.at < FORGET_MS ? row.value.n : 0;
}

export interface Admission {
  /** How long this address has to wait before its next attempt; 0 when this one may go on. */
  waitMs: number;
  /** How much later this attempt is to be answered. */
  delayMs: number;
}

/** Asks whether an attempt from this address may go on, and counts it. `id` is the address in a form nobody can read. */
export async function admitAttempt(id: string): Promise<Admission> {
  const known = here.get(id);
  if (known && known.until > Date.now()) return { waitMs: known.until - Date.now(), delayMs: 0 };
  try {
    const { series, waitMs } = await inTime(countAttempt(id));
    remember(id, series);
    if (waitMs) return { waitMs, delayMs: 0 };
    const wrong = await inTime(wrongSoFar());
    return { waitMs: 0, delayMs: wrong < SLOW_FROM ? 0 : Math.min(LONGEST_DELAY_MS, wrong * 100) };
  } catch {
    // The panel must open without the database: it is where the owners read that the database is the problem.
    const { series, waitMs } = nextAttempt(here.get(id), Date.now());
    remember(id, series);
    return { waitMs, delayMs: waitMs ? 0 : WITHOUT_DATABASE_MS };
  }
}

/** Notes a wrong password. A series leaves one line in the activity list, however long it is. */
export async function noteWrongPassword(): Promise<void> {
  try {
    await inTime(
      (async () => {
        const now = Date.now();
        const row = await one<{ n: number }>(
          `insert into growth.kv (key, value) values ($1, jsonb_build_object('n', 1, 'at', $2::bigint, 'until', 0))
           on conflict (key) do update set updated_at = now(), value = jsonb_build_object('at', $2::bigint, 'until', 0,
             'n', case when (growth.kv.value->>'at')::bigint < $3::bigint then 1
                       else (growth.kv.value->>'n')::int + 1 end)
           returning (value->>'n')::int as n`,
          [EVERYBODY, now, now - FORGET_MS],
        );
        if (row?.n === TOLD_AT)
          await logEvent(
            "signin.failed",
            `${TOLD_AT} wrong passwords in a row at the sign-in to this panel. If it was none of you, somebody is guessing: make sure the password is long`,
          );
        await forgetAddresses();
      })(),
    );
  } catch (err) {
    console.error(`Sign-in: a wrong password could not be counted: ${(err as Error).message}`);
  }
}

/** The right password was given: the address starts from zero. */
export async function forgetAttempts(id: string): Promise<void> {
  here.delete(id);
  await inTime(q(`delete from growth.kv where key = $1`, [ADDRESS + id])).catch(() => {});
}

/** Deletes what is kept of addresses whose series is over. The daily clean-up calls it as well. */
export async function forgetAddresses(): Promise<void> {
  await q(
    `delete from growth.kv where key like $1 and updated_at < now() - make_interval(secs => $2)`,
    [`${ADDRESS}%`, FORGET_MS / 1000],
  );
}
