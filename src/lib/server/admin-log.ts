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
  | "corrected an opt-out"
  | "approved content"
  | "changed content"
  | "changed the pipeline"
  | "changed who may be written to"
  | "erased a contact"
  | "decided on what the agents learned"
  | "asked for a report"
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
