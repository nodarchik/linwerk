"use server";

import { after } from "next/server";
import { z } from "zod";
import { choice, optionalText } from "@/lib/admin/fields";
import { AGENT_IDS } from "@/lib/growth/types";
import { adminAction } from "@/lib/server/growth/admin/action";
import { runNow, startRun } from "@/lib/server/growth/admin/agents";

export const runNowAction = adminAction("started an agent", {
  input: z.object({
    agent: choice(AGENT_IDS),
    kind: z.string().max(40),
    segment: optionalText(80),
  }),
  run: async (input) => {
    const started = await startRun(input);
    // The work takes minutes: it goes on after the answer, within the maxDuration of the page that asked.
    if (started.runNow) after(() => runNow(started.jobId));
    return started.message;
  },
});
