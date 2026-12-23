import "server-only";
import type { Settings } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId, type Job } from "@/lib/growth/types";
import type { sendTeamEmail } from "@/lib/server/mail";
import { companiesLeftToEnrich } from "../store/crm";
import { addFirstPlaybook, agentsWithPlaybook } from "../store/learning";
import * as chief from "./chief";
import * as coach from "./coach";
import * as inbox from "./inbox";
import * as marketing from "./marketing";
import * as outreach from "./outreach";
import * as scout from "./scout";
import { enabledSegments, type RunPlan } from "./shared";

/** The jobs each agent knows. Payloads: scout/prospect { segment }, inbox/triage { email_id }, chief/ask { report_id }. */
export const JOB_KINDS = {
  scout: ["prospect", "enrich"],
  outreach: ["draft"],
  inbox: ["triage"],
  marketing: ["plan", "blog", "linkedin"],
  coach: ["nightly"],
  chief: ["daily", "ask"],
} as const satisfies Record<AgentId, readonly string[]>;

export type JobKind<A extends AgentId = AgentId> = (typeof JOB_KINDS)[A][number];

/** Kinds that concern one reply or one question each, so that several may run next to each other. */
export const PARALLEL_KINDS: string[] = ["triage", "ask"];

export interface PlanOptions {
  /** The moment the morning report and the nightly review look back from. */
  now?: Date;
  /** Sends the morning report; tests pass their own. */
  sendTeam?: typeof sendTeamEmail;
}

const idIn = (job: Job, key: string): number => {
  const id = Number(job.payload[key]);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
};

/** What a job runs, or why there is nothing for it to do. Throws for a job no agent knows. */
export async function planFor(
  job: Job,
  settings: Settings,
  o: PlanOptions = {},
): Promise<RunPlan | { skip: string }> {
  const or = (plan: RunPlan | null, skip: string) => plan ?? { skip };
  switch (`${job.agent}/${job.kind}`) {
    case "scout/prospect": {
      const { segment: key } = job.payload;
      const segment = enabledSegments(settings).find((s) => s.key === key);
      if (!segment) return { skip: `The segment "${key}" does not exist or is switched off` };
      return scout.prospectRun(settings, segment);
    }
    case "scout/enrich": {
      const companies = await companiesLeftToEnrich(settings.scout.companiesPerRun);
      if (!companies.length) return { skip: "No imported company is waiting for research" };
      return scout.enrichRun(settings, companies);
    }
    case "outreach/draft":
      return or(await outreach.outreachRun(settings), "Nobody is due for a message");
    case "inbox/triage":
      return or(
        await inbox.triageRun(settings, idIn(job, "email_id")),
        "The reply has been handled already, or no longer exists",
      );
    case "marketing/plan":
      return or(await marketing.planRun(settings), "Enough ideas are open for the week");
    case "marketing/blog":
      return or(await marketing.blogRun(settings), "The week's articles are written");
    case "marketing/linkedin":
      return or(await marketing.linkedinRun(settings), "The week's posts are written");
    case "coach/nightly":
      return or(
        await coach.coachRun(settings, o.now),
        "Nothing was sent, answered or corrected since the last review",
      );
    case "chief/daily":
      return or(
        await chief.dailyReportRun(settings, o.now, o.sendTeam),
        "The report for that day is already written",
      );
    case "chief/ask":
      return or(
        await chief.askRun(settings, idIn(job, "report_id")),
        "The question has its answer already, or no longer exists",
      );
    default:
      throw new Error(`No agent knows the job ${job.agent}/${job.kind}`);
  }
}

const SEEDS: Record<AgentId, string> = {
  scout: scout.seedPlaybook,
  outreach: outreach.seedPlaybook,
  inbox: inbox.seedPlaybook,
  marketing: marketing.seedPlaybook,
  coach: coach.seedPlaybook,
  chief: chief.seedPlaybook,
};

/** Gives every agent without a playbook its first version, and returns the agents that got one. */
export async function ensureSeedPlaybooks(): Promise<AgentId[]> {
  const have = new Set(await agentsWithPlaybook());
  const seeded: AgentId[] = [];
  for (const agent of AGENT_IDS) {
    if (!have.has(agent) && (await addFirstPlaybook(agent, SEEDS[agent]))) seeded.push(agent);
  }
  return seeded;
}
