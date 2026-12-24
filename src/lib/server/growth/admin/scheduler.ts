import "server-only";

/** It calls every five minutes; after three missed calls something is wrong. */
const TICK_LATE_MS = 15 * 60_000;

/** Whether the scheduler should have called by now and has not, or never has: one rule for every page that says so. */
export const tickIsLate = (tick: { finishedAt: string } | null | undefined, now = new Date()) =>
  !tick || now.getTime() - Date.parse(tick.finishedAt) > TICK_LATE_MS;
