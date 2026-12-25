"use server";

import { z } from "zod";
import { choice, id, optionalText } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  comeBackIn,
  correctOptOut,
  dismissHandoff,
  finishHandoff,
  markInterested,
  markNoteSent,
  markNotInterested,
  NO_OPT_OUT_PHRASE,
  OUTCOME_KEYS,
  raiseComeBack,
  reopenHandoff,
  stopWriting,
} from "@/lib/server/growth/admin/inbox";
import { STOP_REASONS } from "@/lib/server/growth/admin/pipeline";

/* None of these sends anything or starts an agent, so they work while the kill switch is on or demo data is loaded. */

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
  input: z.object({ id }),
  run: ({ id }) => markNoteSent(id),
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
