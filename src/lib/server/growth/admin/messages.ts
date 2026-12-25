import "server-only";
import type { View } from "@/lib/admin/view";
import {
  deleteMessage,
  listMessages,
  messageExists,
  messageTopics,
  setRead,
  type Message,
} from "../../messages";
import { Refusal } from "./perform";

/* The messages from the website's forms, for the panel. Everything is read through src/lib/server/messages.ts and
   nothing through ../db, which brings the growth system's tables up to date first: when that fails, the messages still
   have to be answered. */

export const MESSAGE_FILTERS = { view: ["unread"], topic: null } as const;

/**
 * One page of messages, newest first, and how many there are in all. `q` is a part of a name or an email address; it is
 * not in `view`, because it must not come from the address of the page. `id` picks one message instead.
 */
export async function findMessages(
  view: Pick<View<"view" | "topic">, "filters" | "page" | "perPage">,
  q = "",
  id = 0,
): Promise<{ rows: Message[]; total: number; unread: number; topics: string[] }> {
  const { topic, view: only } = view.filters;
  const [{ messages, total, unread }, topics] = await Promise.all([
    listMessages(q, view.page, id, { topic, unread: only === "unread", perPage: view.perPage }),
    messageTopics(),
  ]);
  return { rows: messages, total, unread, topics };
}

async function mustExist(id: number) {
  if (!(await messageExists(id))) throw new Refusal("This message has been deleted already.");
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
