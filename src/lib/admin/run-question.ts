import type { Confirmation } from "@/components/admin/action-form";
import type { AgentId, Autonomy } from "@/lib/growth/types";

/** Asked wherever the morning report is started by hand, because it leaves by email without anybody approving it. */
export const WRITE_REPORT: Confirmation = {
  title: "Write today's report now?",
  description:
    "The chief of staff writes the report on yesterday, which takes a few minutes and model budget. Where report email is set up, it is also emailed to the team.",
  label: "Write the report",
};

/** What is asked before a run is started: only where its result may leave the system without anyone looking at it. */
export function runQuestion(
  agent: AgentId,
  kind: string,
  autonomy: Autonomy,
): Confirmation | undefined {
  if (agent === "chief" && kind === "daily") return WRITE_REPORT;
  if (autonomy !== "auto") return undefined;
  if (agent === "outreach")
    return {
      title: "Write drafts now?",
      description:
        "Outreach is set to act on its own: drafts that pass the checks are sent without your approval.",
      label: "Write drafts",
    };
  if (agent === "marketing" && kind === "blog")
    return {
      title: "Write an article now?",
      description:
        "Marketing is set to act on its own: an article that passes the checks is published without your approval.",
      label: "Write an article",
    };
  return undefined;
}
