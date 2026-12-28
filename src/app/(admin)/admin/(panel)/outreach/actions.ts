"use server";

import { after } from "next/server";
import { z } from "zod";
import { choice, id, optionalText, text } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import { runNow } from "@/lib/server/growth/admin/agents";
import {
  approveDraft,
  approveEdited,
  cancelScheduled,
  rejectDraft,
  rejectSelectedSpec,
  reopenFailed,
  setAnswerAddress,
  setAside,
  STOPS,
} from "@/lib/server/growth/admin/emails";
import { AGAIN, askAgain, researchCompany } from "@/lib/server/growth/admin/prepare";

// Approving puts an email in the queue and starts nothing: the sender itself holds it back while the kill switch is
// on, and never takes one of the demo data. So these do not refuse while the system is stopped; they say so instead.
// The last two start an agent and do refuse. The run takes minutes, so it goes on after the answer, within the
// maxDuration of the page; when it cannot start yet, the job stays in the queue for the scheduler.

/** A print of the text, the address and the research that were on the screen: see textKey. */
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

export const askAgainAction = adminAction("changed an email", {
  // An answer has no choice of what to do again, so its form sends none.
  input: z.object({ id, seen, again: choice(AGAIN).default("research"), wish: optionalText(1000) }),
  run: async (input) => {
    const { jobId, message } = await askAgain({ kind: "email", ...input });
    after(() => runNow(jobId));
    return message;
  },
});

export const researchCompanyAction = adminAction("started an agent", {
  input: z.object({ id }),
  run: async ({ id }) => {
    const { jobId, message } = await researchCompany(id);
    after(() => runNow(jobId));
    return message;
  },
});
