"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { id, text } from "@/lib/admin/fields";
import { links } from "@/lib/admin/links";
import { adminAction } from "@/lib/server/growth/admin/action";
import { askQuestion, emailToTeam, requestTodaysReport } from "@/lib/server/growth/admin/reports";
import { runQueuedJob } from "@/lib/server/growth/orchestrator/api";

// Both pages here have a maxDuration of 300 seconds: this leaves the run time to be settled inside it, and it is above
// the four minutes a report needs to be started at all.
const BUDGET_MS = 270_000;

export const askAction = adminAction("asked for a report", {
  input: z.object({ question: text(1000, "a question") }),
  run: async ({ question }) => {
    const { reportId, jobId } = await askQuestion(question);
    // The person goes on to the answer's page while the chief works.
    after(() => runQueuedJob(jobId, BUDGET_MS));
    redirect(links.report(reportId));
  },
});

export const writeTodayAction = adminAction("asked for a report", {
  input: z.object({}),
  run: async () => {
    const job = await requestTodaysReport();
    after(() => runQueuedJob(job.id, BUDGET_MS));
    // The list shows that it is being written, and then the report itself.
    redirect(links.reports);
  },
});

export const emailReportAction = adminAction("asked for a report", {
  input: z.object({ id }),
  run: ({ id }) => emailToTeam(id),
});
