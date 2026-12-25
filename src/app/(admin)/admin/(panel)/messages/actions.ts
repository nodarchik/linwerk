"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { flag, id, text } from "@/lib/admin/fields";
import { links } from "@/lib/admin/links";
import { currentSession } from "@/lib/server/admin-auth";
import { record } from "@/lib/server/admin-log";
import { adminAction } from "@/lib/server/growth/admin/action";
import { markMessage, removeMessage } from "@/lib/server/growth/admin/messages";
import { eraseAllFrom } from "@/lib/server/messages";

export const markMessageAction = adminAction("marked a message", {
  input: z.object({ id, read: flag }),
  messageId: ({ id }) => id,
  run: ({ id, read }) => markMessage(id, read),
});

export const deleteMessageAction = adminAction("deleted a message", {
  input: z.object({ id }),
  messageId: ({ id }) => id,
  run: ({ id }) => removeMessage(id),
});

/** Erases everything from one address, for a person who asks for it. The search goes too: it is that address. */
export const eraseMessagesAction = adminAction("erased a person's data", {
  input: z.object({ email: text(320, "an email address") }),
  run: async ({ email }) => {
    await eraseAllFrom(email);
    (await cookies()).delete({ name: "lw_q", path: "/admin" });
    return "Everything from this address is erased";
  },
});

/**
 * The search is kept in a cookie, not the address: an email address in a URL ends up in logs and history. Not made with
 * adminAction, because it leads to another page and has nothing to confirm; it checks the session and writes the log
 * itself. An empty search shows everything again.
 */
export async function searchMessages(form: FormData) {
  const session = await currentSession();
  if (!session) redirect(`${links.login}?to=${encodeURIComponent(links.messages)}`);
  await record("searched", session);
  const jar = await cookies();
  const q = String(form.get("q") ?? "")
    .trim()
    .slice(0, 320);
  if (q)
    jar.set("lw_q", q, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      path: "/admin",
    });
  else jar.delete({ name: "lw_q", path: "/admin" });
  redirect(links.messages);
}
