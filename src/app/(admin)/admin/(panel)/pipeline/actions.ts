"use server";

import { z } from "zod";
import { choice, id, optionalText, text } from "@/lib/admin/fields";
import { adminAction } from "@/lib/server/growth/admin/action";
import {
  addSuppression,
  blockCompany,
  clearDemo,
  importStarter,
  loadDemo,
  moveStage,
  removeSuppression,
  stopPerson,
} from "@/lib/server/growth/admin/pipeline";

/* None of these sends, publishes or starts an agent, so they work with the kill switch on: stopping someone from being
   contacted must always be possible. */

export const importStarterAction = adminAction({
  input: z.object({}),
  run: () => importStarter(),
});

export const loadDemoAction = adminAction({ input: z.object({}), run: () => loadDemo() });

export const clearDemoAction = adminAction({ input: z.object({}), run: () => clearDemo() });

export const moveStageAction = adminAction({
  input: z.object({ id, move: choice(["won", "lost", "back"]), reason: text(500, "a reason") }),
  run: ({ id, move, reason }) => moveStage(id, move, reason),
});

export const stopContactAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => stopPerson(id),
});

export const blockCompanyAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => blockCompany(id),
});

export const addSuppressionAction = adminAction({
  input: z.object({
    value: text(254, "an email address or a domain"),
    note: optionalText(300),
  }),
  run: ({ value, note }) => addSuppression(value, note),
});

export const removeSuppressionAction = adminAction({
  input: z.object({ id }),
  run: ({ id }) => removeSuppression(id),
});
