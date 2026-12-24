"use server";

import { z } from "zod";
import { choice, id, optionalText } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  comeBackIn,
  dismissHandoff,
  finishHandoff,
  markNoteSent,
  markNotInterested,
  OUTCOME_KEYS,
  raiseComeBack,
  stopWriting,
} from "@/lib/server/growth/admin/inbox";

/* None of these sends anything or starts an agent, so they work while the kill switch is on or demo data is loaded. */

const days = z.coerce
  .number({ error: "Write a number of days" })
  .int("Write a whole number of days")
  .min(1, "At least 1 day")
  .max(730, "At most 730 days");

export const finishHandoffAction = adminAction({
  input: z.object({ id, outcome: choice(OUTCOME_KEYS), note: optionalText(300) }),
  run: ({ id, outcome, note }) => finishHandoff(id, outcome, note),
});

export const dismissHandoffAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => dismissHandoff(id),
});

export const markNoteSentAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => markNoteSent(id),
});

export const notInterestedAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => markNotInterested(id),
});

export const comeBackAction = adminAction({
  input: z.object({ id, days }),
  run: ({ id, days }) => comeBackIn(id, days),
});

export const stopWritingAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => stopWriting(id),
});

export const raiseComeBackAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => raiseComeBack(id),
});
