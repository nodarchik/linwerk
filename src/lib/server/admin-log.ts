import "server-only";
import { db } from "@/lib/server/db";

export type AdminEvent =
  | "signed in"
  | "sign-in refused"
  | "signed out"
  | "searched"
  | "opened a CV"
  | "exported a person's data"
  | "erased a person's data"
  | "deleted a message"
  | "marked a message"
  // the growth system
  | "started an agent"
  | "approved an email"
  | "changed an email"
  | "handled a reply"
  | "handled a to-do"
  | "corrected an opt-out"
  | "approved content"
  | "changed content"
  | "left a text as it is"
  | "changed the pipeline"
  | "changed who may be written to"
  | "erased a contact"
  | "decided on what the agents learned"
  | "wrote a playbook"
  | "asked for a report"
  | "emailed a report"
  | "used the kill switch"
  | "changed the sending mode"
  | "changed what the agents may say"
  | "changed the settings";

/**
 * Records what was done in the panel. `session` is the start of the session's hash: it ties one session's actions
 * together. Never a name, an email address or what was searched for: the log outlives the data it is about. `messageId`
 * is only ever the id of a message from the website's forms, not of a row of the growth system.
 */
export async function record(event: AdminEvent, session: string | null, messageId?: number) {
  await (
    await db()
  ).query("insert into admin_log (event, session, message_id) values ($1, $2, $3)", [
    event,
    session,
    messageId ?? null,
  ]);
}

/** What a person asks about after a data breach: who came in, and whose data was opened, taken out or removed. */
export const PERSONAL_DATA_EVENTS: AdminEvent[] = [
  "signed in",
  "sign-in refused",
  "signed out",
  "searched",
  "opened a CV",
  "exported a person's data",
  "erased a person's data",
  "deleted a message",
  "marked a message",
  "erased a contact",
];

export const LOG_PAGE_SIZE = 100;

export interface LogEntry {
  id: string;
  at: Date;
  event: string;
  session: string | null;
  messageId: string | null;
}

/** One page of the log, newest first, and how many entries there are in all; `events` limits both to those texts. */
export async function readLog({
  page = 1,
  events,
}: { page?: number; events?: AdminEvent[] } = {}): Promise<{ entries: LogEntry[]; total: number }> {
  const where = "where $1::text[] is null or event = any($1)";
  const pool = await db();
  const [list, count] = await Promise.all([
    pool.query(
      `select id, at, event, session, message_id as "messageId" from admin_log ${where}
       order by id desc limit $2 offset $3`,
      [events ?? null, LOG_PAGE_SIZE, (page - 1) * LOG_PAGE_SIZE],
    ),
    pool.query(`select count(*)::int as total from admin_log ${where}`, [events ?? null]),
  ]);
  return { entries: list.rows, total: count.rows[0].total };
}
