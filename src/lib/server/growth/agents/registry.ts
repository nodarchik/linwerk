import "server-only";
import { closedReason, usableChannel } from "@/lib/growth/compliance";
import { AGENT_LABELS, type Settings } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId, type Company, type Job } from "@/lib/growth/types";
import type { sendTeamEmail } from "@/lib/server/mail";
import { one } from "../db";
import { dayIn, momentAt } from "../orchestrator/planner";
import {
  companiesLeftToEnrich,
  companiesToResearchAgain,
  getCompany,
  knownDomains,
  stoppedCompanyFor,
} from "../store/crm";
import { MAX_UNDECIDED, waitingForDecision } from "../store/emails";
import { addFirstPlaybook, agentsWithPlaybook, renewFirstPlaybook } from "../store/learning";
import { hasWritten, logEvent } from "../store/runs";
import * as chief from "./chief";
import * as coach from "./coach";
import { FORMER_PLAYBOOKS } from "./former-playbooks";
import * as inbox from "./inbox";
import * as marketing from "./marketing";
import * as outreach from "./outreach";
import type { DraftRequest } from "./outreach";
import * as scout from "./scout";
import { enabledSegments, type RunPlan } from "./shared";

/**
 * The jobs each agent knows. Payloads: scout/prospect { segment }, scout/enrich { companyId } when a person asks for one
 * company and nothing otherwise, outreach/draft nothing for whoever is next or a DraftRequest when a person asks for one
 * message { contactId, note, again, briefId }, outreach/brief { companyId }, inbox/triage { email_id }, inbox/answer
 * { email_id, note } when a person asks for another answer, marketing/linkedin { slot } (the number of the post in the
 * week, for the trace: a run writes one post, whichever it is), chief/ask { report_id }.
 */
export const JOB_KINDS = {
  scout: ["prospect", "enrich"],
  outreach: ["draft", "brief"],
  inbox: ["triage", "answer"],
  marketing: ["plan", "blog", "linkedin"],
  coach: ["nightly"],
  chief: ["daily", "ask"],
} as const satisfies Record<AgentId, readonly string[]>;

export type JobKind<A extends AgentId = AgentId> = (typeof JOB_KINDS)[A][number];

/** Kinds that concern one reply or one question each, so that several may run next to each other. */
export const PARALLEL_KINDS: string[] = ["triage", "answer", "ask"];

export interface PlanOptions {
  /** The moment the morning report and the nightly review look back from, and the week the content counts in. */
  now?: Date;
  /** Sends the morning report; tests pass their own. */
  sendTeam?: typeof sendTeamEmail;
}

const idIn = (job: Job, key: string): number => {
  const id = Number(job.payload[key]);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
};

/** What a person wrote with their request, or nothing. */
const noteIn = (job: Job): { note?: string } =>
  typeof job.payload.note === "string" && job.payload.note.trim()
    ? { note: job.payload.note.trim() }
    : {};

/** The message a person asked for, or undefined when the job is for whoever is next. */
function requestIn(job: Job): DraftRequest | undefined {
  if (job.payload.contactId === undefined) return undefined;
  const { again } = job.payload;
  const briefId = idIn(job, "briefId");
  return {
    contactId: idIn(job, "contactId"),
    ...noteIn(job),
    ...(again === "research" || again === "draft" ? { again } : {}),
    ...(briefId ? { briefId } : {}),
  };
}

/**
 * Whether a research run with this company was declined by the model or ended by an error after the model had answered:
 * the same condition as in companiesLeftToEnrich.
 */
const failedBefore = async (c: Company) =>
  Boolean(
    await one(
      `select 1 from growth.runs where agent = 'scout' and kind = 'enrich'
         and (status = 'refused' or (status = 'error' and turns > 0)) and input->'companies' ? $1 limit 1`,
      [c.domain],
    ),
  );

/** The companies of a research run that nobody asked for: imported ones first, then those worth another look. */
async function companiesToResearch(settings: Settings): Promise<Company[]> {
  const size = settings.scout.companiesPerRun;
  const imported = await companiesLeftToEnrich(size, { settings, forRun: true });
  // One that may have ended an earlier run is researched by itself, so that it cannot take others down with it.
  if (imported.length === 1 && (await failedBefore(imported[0]))) return imported;
  const room = size - imported.length;
  const again = room > 0 ? await companiesToResearchAgain(settings, room) : [];
  return [...imported, ...again.filter((c) => !imported.some((i) => i.id === c.id))];
}

/** The one company a person asked for, or why research on it leads nowhere. */
async function companyToResearch(id: number, settings: Settings): Promise<Company | string> {
  const company = await getCompany(id);
  if (!company) return "The company no longer exists";
  const { suppressed } = await knownDomains([company.domain]);
  if (company.outreach_stopped_at || suppressed.length) {
    return `Outreach to ${company.name} has been stopped, so there is nothing to research it for`;
  }
  // The stop may have come after the job was queued, on another record of the same company.
  const related = await stoppedCompanyFor([company.domain], company.id);
  if (related) {
    return `Outreach to ${related.name} has been stopped, and by its web address ${company.name} is the same company, so there is nothing to research it for`;
  }
  if (company.country && !usableChannel(company.country, settings)) {
    return closedReason(company.country, settings);
  }
  return company;
}

/**
 * The moment the morning report looks back from: the present, unless the job gets its turn after midnight. Its slot says
 * which day it is for, and the report is still the one on the day before that. A job without a slot is from a person
 * who wants the report now.
 */
function reportMoment(job: Job, { timezone, report }: Settings, now = new Date()): Date {
  const day = /^slot:chief:daily:(\d{4}-\d{2}-\d{2}):/.exec(job.dedupe_key ?? "")?.[1];
  if (!day || day === dayIn(timezone, now)) return now;
  return momentAt(day, report.hour * 60, timezone);
}

/** What a job runs, or why there is nothing for it to do. Throws for a job no agent knows. */
export async function planFor(
  job: Job,
  settings: Settings,
  o: PlanOptions = {},
): Promise<RunPlan | { skip: string }> {
  const or = (plan: RunPlan | { skip: string } | null, skip: string) => plan ?? { skip };
  switch (`${job.agent}/${job.kind}`) {
    case "scout/prospect": {
      const { segment: key } = job.payload;
      const segment = enabledSegments(settings).find((s) => s.key === key);
      if (!segment) return { skip: `The segment "${key}" does not exist or is switched off` };
      return scout.prospectRun(settings, segment);
    }
    case "scout/enrich": {
      if (job.payload.companyId !== undefined) {
        const company = await companyToResearch(idIn(job, "companyId"), settings);
        return typeof company === "string"
          ? { skip: company }
          : scout.enrichRun(settings, [company]);
      }
      const companies = await companiesToResearch(settings);
      if (!companies.length) return { skip: "No company is waiting for research" };
      return scout.enrichRun(settings, companies);
    }
    case "outreach/draft": {
      if (job.trigger === "schedule") {
        const { emails, notes } = await waitingForDecision();
        if (emails + notes >= MAX_UNDECIDED) {
          return {
            skip: `${MAX_UNDECIDED} messages already wait for a decision, so no new one is prepared by itself`,
          };
        }
      }
      const request = requestIn(job);
      return or(await outreach.outreachRun(settings, { request }), "Nobody is due for a message");
    }
    case "outreach/brief": {
      const company = await companyToResearch(idIn(job, "companyId"), settings);
      if (typeof company === "string") return { skip: company };
      return outreach.briefRun(settings, company);
    }
    case "inbox/triage":
      return or(
        await inbox.triageRun(settings, idIn(job, "email_id")),
        "The reply has been handled already, was left to a person, or no longer exists",
      );
    case "inbox/answer":
      // The try before this one failed after that. What became of the answer is for a person, and so is asking again.
      if (await hasWritten(job.id))
        return { skip: "The answer that was asked for has been written" };
      return or(
        await inbox.answerRun(settings, idIn(job, "email_id"), noteIn(job).note),
        "This reply no longer needs an answer",
      );
    case "marketing/plan":
      return or(await marketing.planRun(settings, o.now), "Enough ideas are open for the week");
    case "marketing/blog":
      return or(await marketing.blogRun(settings, o.now), "The week's articles are written");
    case "marketing/linkedin":
      return or(await marketing.linkedinRun(settings, o.now), "The week's posts are written");
    case "coach/nightly":
      return or(
        await coach.coachRun(settings, o.now),
        "Nothing was sent, answered or corrected since the last review",
      );
    case "chief/daily":
      return or(
        await chief.dailyReportRun(settings, reportMoment(job, settings, o.now), o.sendTeam),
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

/**
 * Gives every agent without a playbook its first version, and returns the agents that got one. An agent whose playbook
 * still is, word for word, the starting text of an older version of the code gets the present one as its next version;
 * the activity feed tells of that. A text that anybody changed stays.
 */
export async function ensureSeedPlaybooks(): Promise<AgentId[]> {
  const have = new Set(await agentsWithPlaybook());
  const seeded: AgentId[] = [];
  for (const agent of AGENT_IDS) {
    if (!have.has(agent)) {
      if (await addFirstPlaybook(agent, SEEDS[agent])) seeded.push(agent);
      continue;
    }
    const former = FORMER_PLAYBOOKS[agent];
    const renewed = former && (await renewFirstPlaybook(agent, SEEDS[agent], former));
    if (renewed) {
      await logEvent(
        "playbook.renewed",
        `Replaced by the new starting text: ${AGENT_LABELS[agent].name} playbook version ${renewed.version}`,
        { refType: "playbook", refId: renewed.id },
      );
    }
  }
  return seeded;
}
