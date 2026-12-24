import "server-only";
import type { View } from "@/lib/admin/view";
import { deleteMessage, setRead, type Message } from "../../messages";
import { one, q } from "../db";
import { Refusal } from "./perform";

/* The messages from the website's forms, for the panel. The table belongs to src/lib/server/messages.ts, which makes it
   when the first message arrives: until then it does not exist, and that means "none". */

const noTable = (err: unknown) =>
  typeof err === "object" && err !== null && "code" in err && err.code === "42P01";

async function orNone<T>(query: Promise<T>, none: T): Promise<T> {
  try {
    return await query;
  } catch (err) {
    if (noTable(err)) return none;
    throw err;
  }
}

export async function countUnread(): Promise<number> {
  const row = await orNone(
    one<{ n: number }>("select count(*)::int as n from contact_messages where not read"),
    null,
  );
  return row?.n ?? 0;
}

export const MESSAGE_FILTERS = { view: ["unread"], topic: null } as const;

const WHERE = `where ($1 = '' or name ilike $2 or email ilike $2 or message ilike $2)
  and ($3::text is null or topic = $3) and (not $4::boolean or not read)`;

/** One page of messages, newest first, and how many there are in all. */
export async function findMessages(
  view: View<"view" | "topic">,
): Promise<{ rows: Message[]; total: number; topics: string[] }> {
  const params = [
    view.q,
    `%${view.q.replace(/[\\%_]/g, "\\$&")}%`,
    view.filters.topic ?? null,
    view.filters.view === "unread",
  ];
  const [rows, total, topics] = await Promise.all([
    orNone(
      q<Message>(
        `select id::int as id, name, email, topic, message, created_at as "createdAt", read, emailed,
           cv_name as "cvName"
         from contact_messages ${WHERE} order by created_at desc, id desc limit $5 offset $6`,
        [...params, view.perPage, view.offset],
      ),
      [],
    ),
    orNone(
      one<{ n: number }>(`select count(*)::int as n from contact_messages ${WHERE}`, params),
      null,
    ),
    orNone(q<{ topic: string }>("select distinct topic from contact_messages order by topic"), []),
  ]);
  return { rows, total: total?.n ?? 0, topics: topics.map((t) => t.topic) };
}

async function mustExist(id: number) {
  const row = await orNone(one("select 1 from contact_messages where id = $1", [id]), null);
  if (!row) throw new Refusal("This message has been deleted already.");
}

export async function markMessage(id: number, read: boolean): Promise<string> {
  await mustExist(id);
  await setRead(id, read);
  return read ? "Marked as read" : "Marked as unread";
}

export async function removeMessage(id: number): Promise<string> {
  await mustExist(id);
  await deleteMessage(id);
  return "Message deleted";
}
