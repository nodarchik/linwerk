"use server";

import { z } from "zod";
import { flag, id } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import { markMessage, removeMessage } from "@/lib/server/growth/admin/messages";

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
