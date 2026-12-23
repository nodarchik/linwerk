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
  | "marked a message";

/**
 * Records what was done in the panel. `session` is the start of the session's hash: it ties one session's actions
 * together. Never a name, an email address or what was searched for: the log outlives the data it is about.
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

export interface LogEntry {
  at: Date;
  event: string;
  session: string | null;
  messageId: string | null;
}

export async function recentLog(): Promise<LogEntry[]> {
  const { rows } = await (
    await db()
  ).query(
    `select at, event, session, message_id as "messageId" from admin_log order by id desc limit 100`,
  );
  return rows;
}
