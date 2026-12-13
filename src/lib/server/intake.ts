import "server-only";
import { sendNotice, type Notice } from "@/lib/server/mail";
import { addMessage, markEmailed, recentCount, type NewMessage } from "@/lib/server/messages";

/** All forms together take at most this many messages an hour. */
const MAX_PER_HOUR = 40;

export const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * What every form does with a valid message: it is saved for the admin panel, then emailed to the team.
 * Saved is sent: the panel has the message even when the email does not go out, and marks it.
 */
export async function accept(kind: string, m: NewMessage, notice: Notice): Promise<Response> {
  let id: number;
  try {
    if ((await recentCount()) >= MAX_PER_HOUR)
      return Response.json({ error: "busy" }, { status: 429 });
    id = await addMessage(m);
  } catch (err) {
    console.error(`${kind}: the message was not saved`, err);
    return Response.json({ error: "server" }, { status: 500 });
  }
  try {
    await sendNotice(notice);
    await markEmailed(id);
  } catch (err) {
    console.error(`${kind}: message ${id} was saved but not emailed`, err);
  }
  return Response.json({ ok: true });
}
