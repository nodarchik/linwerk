"use server";

import { z } from "zod";
import { flag, id } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import { markMessage, removeMessage } from "@/lib/server/growth/admin/messages";

export const markMessageAction = adminAction({
  input: z.object({ id, read: flag }),
  run: ({ id, read }) => markMessage(id, read),
});

export const deleteMessageAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => removeMessage(id),
});
