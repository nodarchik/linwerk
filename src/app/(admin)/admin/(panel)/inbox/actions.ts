"use server";

import { after } from "next/server";
import { z } from "zod";
import { choice, flag, id, optionalText, text } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import { runNow } from "@/lib/server/growth/admin/agents";
import {
  comeBackIn,
  correctOptOut,
  dismissHandoff,
  editNote,
  finishHandoff,
  markInterested,
  markNoteSent,
  markNotInterested,
  NO_OPT_OUT_PHRASE,
  OUTCOME_KEYS,
  raiseComeBack,
  rejectNote,
  reopenHandoff,
  stopWriting,
} from "@/lib/server/growth/admin/inbox";
import { STOP_REASONS } from "@/lib/server/growth/admin/pipeline";
import { AGAIN, askAgain, askForAnother } from "@/lib/server/growth/admin/prepare";

/* None of these sends anything, and only the two that ask again start an agent, so all but those work while the kill
   switch is on or demo data is loaded. */

/** A print of the note and the research that were on the screen: see noteKey. */
const seen = z.string().regex(/^[0-9a-f]{12}$/, "Reload the page and try again");

const days = z.coerce
  .number({ error: "Write a number of days" })
  .int("Write a whole number of days")
  .min(1, "At least 1 day")
  .max(730, "At most 730 days");

export const finishHandoffAction = adminAction("handled a to-do", {
  input: z.object({ id, outcome: choice(OUTCOME_KEYS), note: optionalText(300) }),
  run: ({ id, outcome, note }) => finishHandoff(id, outcome, note),
});

export const dismissHandoffAction = adminAction("handled a to-do", {
  input: z.object({ id }),
  run: ({ id }) => dismissHandoff(id),
});

export const reopenHandoffAction = adminAction("handled a to-do", {
  input: z.object({ id }),
  run: ({ id }) => reopenHandoff(id),
});

export const markNoteSentAction = adminAction("handled a to-do", {
  input: z.object({ id, seen, alreadySent: flag }),
  run: ({ id, seen, alreadySent }) => markNoteSent(id, seen, { alreadySent }),
});

export const editNoteAction = adminAction("handled a to-do", {
  input: z.object({ id, seen, text: text(1000, "the note") }),
  run: ({ id, seen, text }) => editNote(id, seen, text),
});

export const rejectNoteAction = adminAction("handled a to-do", {
  input: z.object({ id, seen, reason: text(500, "a reason") }),
  run: ({ id, seen, reason }) => rejectNote(id, seen, reason),
});

export const askNoteAgainAction = adminAction("handled a to-do", {
  input: z.object({ id, seen, again: choice(AGAIN).default("research"), wish: optionalText(1000) }),
  run: async (input) => {
    const { jobId, message } = await askAgain({ kind: "note", ...input });
    // The work takes minutes: it goes on after the answer, within the maxDuration of the page.
    after(() => runNow(jobId));
    return message;
  },
});

export const askForAnotherAction = adminAction("handled a to-do", {
  // The id of their message: the answer to it was turned down, so there is no draft to name.
  input: z.object({ id, wish: optionalText(1000) }),
  run: async ({ id, wish }) => {
    const { jobId, message } = await askForAnother(id, wish);
    after(() => runNow(jobId));
    return message;
  },
});

export const notInterestedAction = adminAction("handled a reply", {
  input: z.object({ id }),
  run: ({ id }) => markNotInterested(id),
});

export const interestedAction = adminAction("handled a reply", {
  input: z.object({ id }),
  run: ({ id }) => markInterested(id),
});

export const correctOptOutAction = adminAction("corrected an opt-out", {
  input: z.object({
    id,
    typed: z
      .string({ error: `Type "${NO_OPT_OUT_PHRASE}" to confirm` })
      .refine(
        (v) => v.trim().replace(/\s+/g, " ").toLowerCase() === NO_OPT_OUT_PHRASE,
        `Type "${NO_OPT_OUT_PHRASE}" to confirm`,
      ),
  }),
  run: ({ id }) => correctOptOut(id),
});

export const comeBackAction = adminAction("handled a reply", {
  input: z.object({ id, days }),
  run: ({ id, days }) => comeBackIn(id, days),
});

export const stopWritingAction = adminAction("changed who may be written to", {
  input: z.object({ id, why: choice(STOP_REASONS) }),
  run: ({ id, why }) => stopWriting(id, why),
});

export const raiseComeBackAction = adminAction("handled a to-do", {
  input: z.object({ id }),
  run: ({ id }) => raiseComeBack(id),
});
