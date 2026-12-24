"use server";

import { z } from "zod";
import { id, optionalText, text } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  approveClean,
  approveDraft,
  approveEdited,
  cancelScheduled,
  rejectDraft,
  reopenFailed,
} from "@/lib/server/growth/admin/emails";

// Approving puts an email in the queue and starts nothing: the sender itself holds it back while the kill switch is
// on, and never takes one of the demo data. So these do not refuse while the system is stopped; they say so instead.

/** A print of the text that was on the screen: see textKey. */
const seen = z.string().regex(/^[0-9a-f]{12}$/, "Reload the page and try again");

export const approveDraftAction = adminAction({
  input: z.object({ id, seen }),
  run: (input) => approveDraft(input.id, input.seen),
});

export const approveEditedAction = adminAction({
  input: z.object({ id, seen, subject: text(200, "a subject"), body: text(10_000, "the email") }),
  run: ({ id, seen, subject, body }) => approveEdited(id, seen, { subject, body }),
});

export const rejectDraftAction = adminAction({
  input: z.object({ id, reason: text(500, "a reason") }),
  run: ({ id, reason }) => rejectDraft(id, reason),
});

export const approveCleanAction = adminAction({
  // "12:ab34...,13:cd56...": one hidden field, because the number of drafts varies.
  input: z.object({
    drafts: z
      .string()
      .max(5000)
      .regex(/^\d{1,10}:[0-9a-f]{12}(,\d{1,10}:[0-9a-f]{12})*$/, "Reload the page and try again")
      .transform((v) =>
        v.split(",").map((pair) => {
          const [draft, key] = pair.split(":");
          return { id: Number(draft), key };
        }),
      ),
  }),
  run: ({ drafts }) => approveClean(drafts),
});

export const cancelScheduledAction = adminAction({
  input: z.object({ id, reason: optionalText(500) }),
  run: ({ id, reason }) => cancelScheduled(id, reason),
});

export const reopenFailedAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => reopenFailed(id),
});
