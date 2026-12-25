"use server";

import { z } from "zod";
import { choice, id, optionalText, text } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  approveDraft,
  approveEdited,
  approveTogetherSpec,
  cancelScheduled,
  rejectDraft,
  rejectSelectedSpec,
  reopenFailed,
  setAnswerAddress,
  setAside,
  STOPS,
} from "@/lib/server/growth/admin/emails";

// Approving puts an email in the queue and starts nothing: the sender itself holds it back while the kill switch is
// on, and never takes one of the demo data. So these do not refuse while the system is stopped; they say so instead.

/** A print of the text and the address that were on the screen: see textKey. */
const seen = z.string().regex(/^[0-9a-f]{12}$/, "Reload the page and try again");

/** Whether they are to be left alone from now on; a form without the choice turns down the one email only. */
const stop = choice(STOPS).default("none");

export const approveDraftAction = adminAction("approved an email", {
  input: z.object({ id, seen }),
  run: (input) => approveDraft(input.id, input.seen),
});

export const approveEditedAction = adminAction("approved an email", {
  input: z.object({ id, seen, subject: text(200, "a subject"), body: text(10_000, "the email") }),
  run: ({ id, seen, subject, body }) => approveEdited(id, seen, { subject, body }),
});

export const setAnswerAddressAction = adminAction("changed an email", {
  input: z.object({ id, seen, address: text(320, "an address") }),
  run: ({ id, seen, address }) => setAnswerAddress(id, seen, address),
});

export const rejectDraftAction = adminAction("changed an email", {
  input: z.object({ id, reason: text(500, "a reason"), stop }),
  run: ({ id, reason, stop }) => rejectDraft(id, reason, stop),
});

export const approveCleanAction = adminAction("approved an email", approveTogetherSpec);
export const rejectSelectedAction = adminAction("changed an email", rejectSelectedSpec);

export const cancelScheduledAction = adminAction("changed an email", {
  input: z.object({ id, reason: optionalText(500), stop }),
  run: ({ id, reason, stop }) => cancelScheduled(id, reason, stop),
});

export const reopenFailedAction = adminAction("changed an email", {
  input: z.object({ id }),
  run: ({ id }) => reopenFailed(id),
});

export const setAsideAction = adminAction("changed an email", {
  input: z.object({ id }),
  run: ({ id }) => setAside(id),
});
