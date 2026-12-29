import "server-only";
import { z } from "zod";
import { count, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { statusOf } from "@/lib/admin/status";
import { parseView, type SearchParams, type View } from "@/lib/admin/view";
import {
  closedReason,
  countryCode,
  countryName,
  legalFormProblem,
  usableChannel,
} from "@/lib/growth/compliance";
import { isSharedDomain, recipientRule } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import {
  COMPANY_STAGES,
  type Company,
  type CompanyStage,
  type Contact,
  type ContactStatus,
  type Email,
  type GrowthEvent,
  type Handoff,
  type ResearchBrief,
  type Signal,
} from "@/lib/growth/types";
import {
  recordCompany,
  recordContact,
  type CompanyEntry,
  type ContactEntry,
} from "../agents/scout";
import { one, q } from "../db";
import { clearDemoData, hasDemoData, loadDemoData } from "../demo";
import { ToolError } from "../llm/tools";
import { companyOptOut, masked, stopCompany, stopContact } from "../mail/unsubscribe";
import { requestRun, whyNot } from "../orchestrator/api";
import { erasePerson } from "../retention";
import { importStarterProspects } from "../seed";
import { latestBrief } from "../store/briefs";
import {
  clearCompanyStop,
  CompanyChanged,
  domainCovered,
  getCompany,
  getContact,
  getContactByEmail,
  listContacts,
  normalizeDomain,
  normalizeEmail,
  relaxesCountry,
  relaxesForm,
  requestResearch,
  setContactStatus,
  stopCompanyOutreach,
  stoppedCompanyFor,
  type StoppedCompany,
  suppress,
  unsuppress,
  upsertCompany,
  type Suppression,
} from "../store/crm";
import { cancelUnsentForDomain, companyEmails, earliestFollowUp } from "../store/emails";
import { byCountry, bySegment, dryRunSent, funnel, type Breakdown } from "../store/metrics";
import {
  logEvent,
  preparesMessageTo,
  spendToday,
  UNDER_WAY,
  underWay,
  type UnderWay,
} from "../store/runs";
import { getSettings } from "../store/settings";
import { wayTo, type Way } from "../targets";
import { toActivity, type Activity } from "./activity";
import { Refusal, refuseWhileStopped } from "./perform";

/* The companies, the people at them and the do-not-contact list, for the Pipeline pages: the queries no store offers,
   and what a person can do to a record there. */

/** `ilike` reads % and _ as wildcards; a person searching for them means the characters. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** Email that has not left and still can be withdrawn. */
const UNSENT = `('draft', 'blocked', 'pending_approval', 'approved')`;

// ---------------------------------------------------------------------------------------------------------------------
// The list of companies

export const DNC_VIEW = "do-not-contact";

export type CompanyView = View<"view" | "stage" | "segment" | "country" | "demo">;

export function parseCompanyView(searchParams: SearchParams): CompanyView {
  return parseView(searchParams, {
    filters: {
      view: [DNC_VIEW],
      stage: COMPANY_STAGES,
      segment: null,
      country: null,
      demo: ["hide", "only"],
    },
    sorts: ["name", "country", "stage", "fit", "contacts", "signal", "activity"],
    defaultSort: "-fit",
  });
}

export interface CompanyLine extends Company {
  contacts: number;
  /** The newest dated thing research found. */
  signal: Signal | null;
  /** The last time anything was recorded about the company: research, an email or something for a person. */
  last_activity: Date;
}

// A fixed table: what is typed into the URL never reaches the SQL.
const SORT_SQL: Record<string, string> = {
  name: "lower(c.name)",
  country: "c.country",
  stage: `array_position(array[${COMPANY_STAGES.map((s) => `'${s}'`).join(", ")}], c.stage)`,
  fit: "c.fit_score",
  contacts: "c.contacts",
  signal: "nullif(c.signal->>'date', '')",
  activity: "c.last_activity",
};

const WHERE = `where ($1 = '' or c.name ilike $2 or c.domain ilike $2)
  and ($3::text is null or c.stage = $3) and ($4::text is null or c.segment = $4)
  and ($5::text is null or c.country = $5) and ($6::text is null or c.is_demo = ($6 = 'only'))`;

const whereParams = (view: CompanyView) => [
  view.q,
  like(view.q),
  view.filters.stage ?? null,
  view.filters.segment ?? null,
  view.filters.country?.toUpperCase() ?? null,
  view.filters.demo ?? null,
];

/** One page of companies and how many match in all. */
export async function findCompanies(
  view: CompanyView,
): Promise<{ rows: CompanyLine[]; total: number }> {
  const order = SORT_SQL[view.sort] ?? SORT_SQL.fit;
  const [rows, total] = await Promise.all([
    q<CompanyLine>(
      `with c as (
         select c.*,
           (select count(*)::int from growth.contacts k where k.company_id = c.id) as contacts,
           greatest(c.updated_at,
             (select max(coalesce(e.sent_at, e.received_at, e.created_at))
                from growth.emails e where e.company_id = c.id),
             (select max(h.created_at) from growth.handoffs h where h.company_id = c.id)) as last_activity,
           (select s from jsonb_array_elements(
                case when jsonb_typeof(c.signals) = 'array' then c.signals else '[]'::jsonb end) s
              order by nullif(s->>'date', '') desc nulls last limit 1) as signal
         from growth.companies c ${WHERE})
       select * from c
       order by ${order} ${view.desc ? "desc" : "asc"} nulls last, c.id desc limit $7 offset $8`,
      [...whereParams(view), view.perPage, view.offset],
    ),
    one<{ n: number }>(
      `select count(*)::int as n from growth.companies c ${WHERE}`,
      whereParams(view),
    ),
  ]);
  return { rows, total: total?.n ?? 0 };
}

/** A company the scout has saved and scored that waits for a person's yes, or for a person's no. */
export interface AwaitingCompany extends Company {
  /** Why it cannot be qualified as things stand, or null. */
  problem: string | null;
}

/** SQL: the companies that wait for a decision, by the same measure as companiesAwaitingDecision in settings.ts. */
const AWAITING = `c.stage = 'new' and c.fit_score >= $1 and c.outreach_stopped_at is null`;

/** The companies waiting for a decision, best fit first, and how many there are in all. */
export async function awaitingDecision(
  settings: Settings,
  limit = 10,
): Promise<{ rows: AwaitingCompany[]; total: number }> {
  const { minFitScore } = settings.scout;
  const [rows, total] = await Promise.all([
    q<Company & { listed: string | null }>(
      `select c.*, ${LISTED_AS} as listed from growth.companies c where ${AWAITING}
       order by c.fit_score desc, c.created_at, c.id limit $2`,
      [minFitScore, limit],
    ),
    one<{ n: number }>(`select count(*)::int as n from growth.companies c where ${AWAITING}`, [
      minFitScore,
    ]),
  ]);
  return {
    rows: rows.map(({ listed, ...c }) => ({ ...c, problem: qualifyProblem(c, listed, settings) })),
    total: total?.n ?? 0,
  };
}

export interface PipelineFacts {
  /** How many companies stand at each stage, demo companies hidden or alone when the list shows them so. */
  stages: Partial<Record<CompanyStage, number>>;
  companies: number;
  demoCompanies: number;
  /** A demo is loaded, or was cut off half way and still has to be cleared. */
  demo: boolean;
  countries: string[];
  segments: string[];
  blocked: number;
}

/** What the page shows around the list: counts, what can be filtered by, and whether there is a demo. */
export async function pipelineFacts(demoFilter?: string): Promise<PipelineFacts> {
  const stages = demoFilter
    ? q<{ stage: string; n: number }>(
        `select stage, count(*)::int as n from growth.companies where is_demo = $1 group by stage`,
        [demoFilter === "only"],
      )
    : funnel();
  const [rows, totals, demo, countries, segments] = await Promise.all([
    stages,
    one<{ companies: number; demo: number; blocked: number }>(
      `select (select count(*)::int from growth.companies) as companies,
         (select count(*)::int from growth.companies where is_demo) as demo,
         (select count(*)::int from growth.suppressions) as blocked`,
    ),
    hasDemoData(),
    q<{ country: string }>(
      `select distinct country from growth.companies where country is not null order by country`,
    ),
    q<{ segment: string }>(
      `select distinct segment from growth.companies where segment is not null order by segment`,
    ),
  ]);
  return {
    stages: Object.fromEntries(rows.map((r) => [r.stage, r.n])),
    companies: totals!.companies,
    demoCompanies: totals!.demo,
    demo,
    countries: countries.map((r) => r.country),
    segments: segments.map((r) => r.segment),
    blocked: totals!.blocked,
  };
}

export interface Results {
  segments: Breakdown[];
  countries: Breakdown[];
  /** How many of the emails behind the numbers were a dry run and never left. */
  rehearsed: number;
}

/** Replies by segment and by country, over everything ever sent. */
export async function results(): Promise<Results> {
  const from = new Date(0);
  const to = new Date(Date.now() + 86_400_000);
  const [segments, countries, rehearsed] = await Promise.all([
    bySegment(from, to),
    byCountry(from, to),
    dryRunSent(from, to),
  ]);
  return { segments, countries, rehearsed };
}

// ---------------------------------------------------------------------------------------------------------------------
// One company

export interface StageChange {
  stage: string;
  /** Put back into the pipeline, as against marked won or lost. */
  reopened: boolean;
  reason: string;
  at: Date;
}

export interface CompanyDetail {
  company: Company;
  contacts: Contact[];
  emails: Email[];
  handoffs: Handoff[];
  activity: Activity[];
  /** The do-not-contact entry that covers the company's domain, or null. */
  domainBlock: Suppression | null;
  /** Why nothing may be sent to an address, by address. */
  blocked: Record<string, string>;
  /** The last time a person decided about the stage: won, lost, qualified, not a fit, or put back. */
  stageChange: StageChange | null;
  /** The people there who are not to be contacted, by what the page calls them. Asked, or decided by us. */
  objectors: Objector[];
  /** Another record of the same company, by its domain, whose stop holds here as well. Null when there is none. */
  relatedStop: Awaited<ReturnType<typeof stoppedCompanyFor>>;
  /** The newest research done before a message. */
  brief: ResearchBrief | null;
  /** Whom a message could be prepared for, and how. */
  targets: MessageTarget[];
  /** What a person has asked for and is still to come. */
  requests: RequestState;
  /** Why no agent may be asked to research it, or null: see researchProblem. */
  researchProblem: string | null;
}

/** One person a message could go to, as if a person had chosen the company. */
export interface MessageTarget extends Way {
  contactId: number;
  name: string;
  /** For a follow-up: the time before which it is not sent, however early it is written (earliestFollowUp). */
  notBefore: Date | null;
}

/** The people on record at a company, each with the way they would be written to now and what stands against it. */
export async function messageTargets(companyId: number): Promise<MessageTarget[]> {
  const company = await getCompany(companyId);
  if (!company) return [];
  const [contacts, settings] = await Promise.all([listContacts(companyId), getSettings()]);
  return Promise.all(
    contacts
      .filter((k) => !k.purged_at)
      .map(async (contact) => {
        const way = await wayTo({ contact, company }, settings, { chosen: true });
        const days = settings.outreach.sequenceDays;
        return {
          contactId: contact.id,
          name: contact.full_name ?? "General mailbox",
          notBefore:
            way.channel === "email" && way.step > 0
              ? await earliestFollowUp(contact.id, way.step, days)
              : null,
          ...way,
        };
      }),
  );
}

/** Work a person asked for that is waiting or being done. */
export interface RequestState {
  /** Messages that are being prepared, one for each person. */
  messages: ({ jobId: number; contactId: number; name: string } & UnderWay)[];
  /** Research on the company that writes nothing. */
  research: ({ jobId: number } & UnderWay) | null;
}

/** Whether a message to somebody at this company, or research on it, is waiting or being done. */
export async function requestState(companyId: number): Promise<RequestState> {
  const rows = await q<{
    id: number;
    kind: string;
    running: boolean;
    tried: boolean;
    contact_id: number | null;
    name: string | null;
  }>(
    `select j.id, j.kind, ${UNDER_WAY}, k.id as contact_id, k.full_name as name
     from growth.jobs j
     left join growth.contacts k on k.company_id = $1::int and ${preparesMessageTo("k.id")}
     where j.agent = 'outreach' and j.status in ('queued', 'running')
       and (k.id is not null or (j.kind = 'brief' and j.payload->>'companyId' = ($1::int)::text))
     order by running desc, j.id`,
    [companyId],
  );
  const research = rows.find((r) => r.kind === "brief");
  return {
    messages: rows.flatMap((r) =>
      r.contact_id === null
        ? []
        : [
            {
              jobId: r.id,
              contactId: r.contact_id,
              name: r.name ?? "General mailbox",
              ...underWay(r),
            },
          ],
    ),
    research: research ? { jobId: research.id, ...underWay(research) } : null,
  };
}

export interface Objector {
  id: number;
  name: string;
  /** They asked for it themselves, as against a decision of ours. */
  asked: boolean;
}

export async function companyDetail(id: number): Promise<CompanyDetail | null> {
  const company = await getCompany(id);
  if (!company) return null;
  const [contacts, emails] = await Promise.all([listContacts(id), companyEmails(id)]);
  const addresses = contacts.flatMap((k) => (k.email ? [k.email] : []));
  const [handoffs, events, domainBlock, blocked, change, relatedStop, brief, targets, requests] =
    await Promise.all([
      q<Handoff>(
        `select * from growth.handoffs
       where company_id = $1 or contact_id in (select id from growth.contacts where company_id = $1)
       order by (status = 'open') desc, created_at desc, id desc limit 50`,
        [id],
      ),
      q<GrowthEvent>(
        `select * from growth.events
       where (ref_type = 'company' and ref_id = $1)
         or (ref_type = 'contact' and ref_id in (select id from growth.contacts where company_id = $1))
         or (ref_type = 'email' and ref_id in (select id from growth.emails where company_id = $1))
         or (ref_type = 'handoff' and ref_id in (select id from growth.handoffs where company_id = $1))
       order by created_at desc, id desc limit 30`,
        [id],
      ),
      one<Suppression>(
        `select * from growth.suppressions s
       where s.kind = 'domain' and ${domainCovered("s.value", "$1::text")} order by s.id limit 1`,
        [company.domain],
      ),
      q<{ email: string; reason: string }>(
        `select distinct on (a.email) a.email, s.reason
       from unnest($1::text[]) a(email)
       join growth.suppressions s on (s.kind = 'email' and s.value = a.email)
         or (s.kind = 'domain' and ${domainCovered("s.value", "split_part(a.email, '@', 2)")})
       order by a.email, s.id`,
        [addresses],
      ),
      one<StageChange>(
        `select data->>'stage' as stage, type = 'company.reopened' as reopened,
         coalesce(data->>'reason', '') as reason, created_at as at
       from growth.events
       where ref_type = 'company' and ref_id = $1
         and type in ('company.stage', 'company.reopened', 'company.qualified', 'company.disqualified')
         and data ? 'reason'
       order by created_at desc, id desc limit 1`,
        [id],
      ),
      stoppedCompanyFor([company.domain], id),
      latestBrief(id),
      messageTargets(id),
      requestState(id),
    ]);
  const here = links.company(id);
  return {
    company,
    contacts,
    emails,
    handoffs,
    // An event about this company would otherwise link to the page it is on.
    activity: (await toActivity(events)).map((a) => ({
      ...a,
      href: a.href === here ? null : a.href,
    })),
    domainBlock,
    blocked: Object.fromEntries(blocked.map((r) => [r.email, r.reason])),
    stageChange: change,
    objectors: objectorsAmong(contacts),
    relatedStop,
    brief,
    targets,
    requests,
    researchProblem: await researchProblem(company, await getSettings()),
  };
}

const objectorsAmong = (contacts: Contact[]): Objector[] =>
  contacts
    .filter((k) => k.status === "unsubscribed" || k.status === "do_not_contact")
    .map((k) => ({
      id: k.id,
      name:
        k.full_name ?? k.email ?? (k.purged_at ? "Someone whose details were erased" : "Someone"),
      asked: k.status === "unsubscribed",
    }));

// ---------------------------------------------------------------------------------------------------------------------
// Qualified, not a fit, won, lost and back

export const STAGE_MOVES = ["qualify", "disqualify", "won", "lost", "back"] as const;
export type StageMove = (typeof STAGE_MOVES)[number];

/** The stages a company can be put back from, and those it can be put back to. */
export const CLOSED_STAGES: CompanyStage[] = ["won", "lost", "disqualified"];
const OPEN_STAGES: CompanyStage[] = ["new", "qualified", "contacted", "engaged", "meeting"];

/** Where a closed company belongs again: where it was, or as far as the record shows it got. */
async function stageBefore(company: Company): Promise<CompanyStage> {
  const recorded = await one<{ from: CompanyStage }>(
    `select data->>'from' as "from" from growth.events
     where type in ('company.stage', 'company.disqualified') and ref_type = 'company' and ref_id = $1
       and data->>'stage' = $2
     order by created_at desc, id desc limit 1`,
    [company.id, company.stage],
  );
  if (recorded && OPEN_STAGES.includes(recorded.from)) return recorded.from;
  const seen = await one<{ replied: boolean; written: boolean }>(
    `select
       exists (select 1 from growth.emails where company_id = $1 and direction = 'in' and kind = 'inbound') as replied,
       exists (select 1 from growth.emails where company_id = $1 and direction = 'out' and status = 'sent') as written`,
    [company.id],
  );
  if (seen!.replied) return "engaged";
  if (seen!.written) return "contacted";
  return company.fit_score === null ? "new" : "qualified";
}

/** Runs a statement and returns its rows: q, or the client of a transaction that the work belongs to. */
export type Runner = (sql: string, params: unknown[]) => Promise<unknown[]>;

/** Ends the outreach to a company that is decided: follow-ups nobody should write, and notes nobody should send. */
export async function endOutreach(
  companyId: number,
  why: string,
  run: Runner = q,
): Promise<number> {
  await run(
    `update growth.contacts set status = 'finished', next_step_at = null, updated_at = now()
     where company_id = $1 and status in ('queued', 'in_sequence')`,
    [companyId],
  );
  // An answer to someone who wrote to us is not outreach and stays.
  const cancelled = await run(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
     where company_id = $1 and direction = 'out' and kind = 'sequence' and status in ${UNSENT}
     returning id`,
    [companyId, why],
  );
  await run(
    `update growth.handoffs set status = 'dismissed', closed_at = now()
     where company_id = $1 and kind = 'linkedin_touch' and status = 'open'`,
    [companyId],
  );
  return cancelled.length;
}

/**
 * Clears the dates to come back to people at a company that a person has closed. On its date each would be put in
 * To do, although nobody there is to be written to any more. Returns how many there were.
 */
export async function clearComeBacks(companyId: number, run: Runner = q): Promise<number> {
  const cleared = await run(
    `update growth.contacts set next_step_at = null, updated_at = now()
     where company_id = $1 and status = 'replied' and next_step_at is not null returning id`,
    [companyId],
  );
  return cleared.length;
}

/** SQL: the entry on the do-not-contact list that covers the domain of the company `c`. */
const LISTED_AS = `(select s.value from growth.suppressions s
  where s.kind = 'domain' and ${domainCovered("s.value", "c.domain")} order by s.id limit 1)`;

/**
 * Why a company cannot be made ready for outreach, or null. The checks before an email is written and sent stay as
 * they are; this one keeps a person from saying yes to something that could never lead to a message.
 */
export function qualifyProblem(
  company: Company,
  listed: string | null,
  settings: Settings,
): string | null {
  if (listed) return `${listed} is on the do-not-contact list`;
  if (company.outreach_stopped_at) return `Outreach to ${company.name} is stopped`;
  return usableChannel(company.country, settings) ? null : closedReason(company.country, settings);
}

/** The same for a stop on another record of the company, which holds for this one until it is lifted there. */
export const relatedProblem = (stopped: StoppedCompany) =>
  stopped.id === null
    ? `${stopped.domain}, which shares its website address, is on the do-not-contact list`
    : `outreach to ${stopped.name} (${stopped.domain}), which shares its website address, is stopped`;

/** What still keeps the outreach agent from writing to a company that was qualified, as a sentence, or "". */
function notYet(company: Company, settings: Settings): string {
  const { minFitScore } = settings.scout;
  if (company.fit_score === null) {
    return ". It has no fit score yet, so nobody is written to until the scout has researched it, unless you ask for a message";
  }
  return company.fit_score < minFitScore
    ? `. Its fit of ${company.fit_score} is below the ${minFitScore} set in Settings, so nobody is written to until that changes, unless you ask for a message`
    : "";
}

/** The stages a move is possible from, where it is not possible from every other stage. */
const FROM: Partial<Record<StageMove, { stages: CompanyStage[]; otherwise: string }>> = {
  qualify: {
    stages: ["new", "disqualified"],
    otherwise: "This company is past that decision already.",
  },
  disqualify: {
    stages: ["new", "qualified"],
    otherwise: "This company has been written to or is closed. Mark it lost instead.",
  },
  back: {
    stages: CLOSED_STAGES,
    otherwise: "This company is still in the pipeline, so there is nothing to put back.",
  },
};

const MOVED = "This company has changed in the meantime. Look again.";

/**
 * Moves a company by a person's decision, with their reason on record. `seen` is the stage the person was looking at:
 * with another one on record they decided about something else, and nothing is changed.
 */
export async function moveStage(
  id: number,
  move: StageMove,
  reason: string,
  seen?: string,
): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  const from = company.stage;
  if (seen !== undefined && seen !== from) throw new Refusal(MOVED);
  if (move === from) throw new Refusal(`This company is marked ${move} already.`);
  const rule = FROM[move];
  if (rule && !rule.stages.includes(from)) throw new Refusal(rule.otherwise);
  const settings = await getSettings();
  if (move === "qualify") {
    const listed = await coveringDomain(company.domain);
    const problem = qualifyProblem(company, listed?.value ?? null, settings);
    if (problem) throw new Refusal(`${company.name} cannot be qualified: ${problem}.`);
    const related = await stoppedCompanyFor([company.domain], id);
    if (related) {
      throw new Refusal(`${company.name} cannot be qualified: ${relatedProblem(related)}.`);
    }
  }
  const to: CompanyStage =
    move === "back"
      ? await stageBefore(company)
      : move === "qualify"
        ? "qualified"
        : move === "disqualify"
          ? "disqualified"
          : move;
  const moved = await one(
    `update growth.companies set stage = $2, updated_at = now() where id = $1 and stage = $3 returning id`,
    [id, to, from],
  );
  if (!moved) throw new Refusal(MOVED);

  const label = statusOf("company", to).label.toLowerCase();
  const because = reason ? `: ${reason}` : "";
  const record = (type: string, what: string) =>
    logEvent(type, `${company.name} ${what}${because}`, {
      refType: "company",
      refId: id,
      data: { stage: to, from, reason },
    });
  // Leaving won or lost corrects the record: a deal marked by mistake must not stay in the figures.
  if (from === "won" || from === "lost") {
    await q(
      `update growth.events set type = 'company.stage.undone'
       where type = 'company.stage' and ref_type = 'company' and ref_id = $1 and data->>'stage' = $2`,
      [id, from],
    );
  }
  if (move === "back") {
    // The stage it returns to was counted when it was first reached, so this is another type than "company.stage".
    await record("company.reopened", `put back to ${label}`);
    return `${company.name} is back in the pipeline as ${label}`;
  }
  if (move === "qualify") {
    await record("company.qualified", "is ready for outreach");
    return `${company.name} is ready for outreach${notYet(company, settings)}`;
  }
  const cancelled = await endOutreach(id, `The company is marked ${to}`);
  if (move === "disqualify") {
    const dates = datesCleared(await clearComeBacks(id));
    await record("company.disqualified", "is not a fit");
    return `${company.name} is set aside as not a fit${withdrawn(cancelled)}${dates}`;
  }
  // A customer's people stay worth coming back to.
  const dates = move === "lost" ? datesCleared(await clearComeBacks(id)) : "";
  await record("company.stage", `marked ${label}`);
  return `Marked ${label}${withdrawn(cancelled)}${dates}`;
}

const withdrawn = (n: number) =>
  n ? `. ${plural(n, "unsent email", "unsent emails")} cancelled` : "";

export const datesCleared = (n: number) =>
  n ? `. ${plural(n, "date", "dates")} to come back to someone there cleared` : "";

// ---------------------------------------------------------------------------------------------------------------------
// Not to be contacted

async function unsentCount(where: string, params: unknown[]): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.emails
     where direction = 'out' and status in ${UNSENT} and ${where}`,
    params,
  );
  return row?.n ?? 0;
}

/** LinkedIn notes waiting for a person to send them to someone who must not be written to. */
async function dismissNotes(contactIds: number[], companyIds: number[] = []) {
  await q(
    `update growth.handoffs set status = 'dismissed', closed_at = now()
     where kind = 'linkedin_touch' and status = 'open' and (contact_id = any($1) or company_id = any($2))`,
    [contactIds, companyIds],
  );
}

/**
 * Why someone is not to be contacted, as a person says it. "asked": they objected, and only they can take that back,
 * so the entry stays for good. "ours": a decision of the team, which the team can undo.
 */
export const STOP_REASONS = ["asked", "ours"] as const;
export type StopReason = (typeof STOP_REASONS)[number];
const LISTED_FOR = { asked: "unsubscribed", ours: "manual" } as const;

/** How an objection reached us when nobody but a person here knows. */
export const TOLD = "told to a person on the team";

/** An entry says all there is to say, unless it holds our decision and the person has now asked for it themselves. */
const final = (entry: Suppression | null, why: StopReason) =>
  entry !== null && (entry.reason !== "manual" || why === "ours");

/**
 * Whether somebody we stopped ourselves can still be noted as having asked for it. `listed` is why their address is on
 * the list, or null: a bounce there is no objection, and gives way to one as our own decision does.
 */
export const mayStillObject = (status: ContactStatus, listed: string | null) =>
  status === "do_not_contact" && listed !== "unsubscribed" && listed !== "complaint";

/**
 * Stops everything to one person: no email, no follow-up, no LinkedIn note. When they asked for it, the company gets
 * nothing more either, as with an opt-out that arrives by email.
 */
export async function stopPerson(contactId: number, why: StopReason): Promise<string> {
  const contact = await getContact(contactId);
  if (!contact) throw new Refusal("This person is not on record any more.");
  const name = contact.full_name ?? contact.email ?? "This person";
  const { status, email } = contact;
  if (status === "unsubscribed" || (status === "do_not_contact" && why === "ours")) {
    if (!email || final(await exactSuppression("email", email), why))
      throw new Refusal(`Nothing more is sent to ${name} already.`);
  }
  const cancelled = await unsentCount("contact_id = $1", [contactId]);
  if (email && why === "asked") {
    await companyOptOut(contact, TOLD);
  } else if (email) {
    await stopContact(contactId, email, "manual", "stopped by a person in the panel");
  } else {
    await setContactStatus(contactId, why === "asked" ? "unsubscribed" : "do_not_contact");
    await logEvent(
      `contact.${LISTED_FOR[why]}`,
      why === "asked"
        ? "A person without an email address asked not to be contacted"
        : "A person without an email address is not to be contacted",
      { refType: "contact", refId: contactId },
    );
    if (why === "asked") await stopCompany(contact.company_id, contactId, TOLD);
  }
  await dismissNotes([contactId], why === "asked" ? [contact.company_id] : []);
  return `${name} will not be contacted${withdrawn(cancelled)}`;
}

/**
 * Puts a domain on the do-not-contact list and ends everything under way there: unsent email, sequences and LinkedIn
 * notes, at this domain and its subdomains and at any company recorded under them.
 */
async function blockDomain(domain: string, note: string, why: StopReason): Promise<number> {
  const reason = LISTED_FOR[why];
  await suppress("domain", domain, reason, note);
  const companies = await q<{ id: number }>(
    `select id from growth.companies where ${domainCovered("$1::text", "domain")}`,
    [domain],
  );
  const companyIds = companies.map((c) => c.id);
  // An objection speaks for the company on its other records too, the parent's among them, as an opt-out by email does.
  // A decision of our own is about this domain only.
  if (why === "asked") {
    for (const id of companyIds)
      await stopCompanyOutreach(id, `Someone there asked not to be contacted (${TOLD})`);
  }
  const people = await q<{ id: number; email: string | null }>(
    `select id, email from growth.contacts
     where company_id = any($1) or ${domainCovered("$2::text", "split_part(email, '@', 2)")}`,
    [companyIds, domain],
  );
  const ids = people.map((k) => k.id);
  let cancelled = await cancelUnsentForDomain(domain, "Do not contact: added by a person");
  // Someone at the company may have an address elsewhere (a parent company's, another country's ending).
  const rest = await q(
    `update growth.emails set status = 'cancelled', reject_reason = $3, updated_at = now()
     where direction = 'out' and status in ${UNSENT} and (company_id = any($1) or contact_id = any($2))
     returning id`,
    [companyIds, ids, "Do not contact: added by a person"],
  );
  cancelled += rest.length;
  for (const k of people) {
    const host = k.email?.split("@")[1];
    if (k.email && host !== domain && !host?.endsWith(`.${domain}`))
      await suppress("email", k.email, reason, note);
  }
  await q(
    `update growth.contacts set status = 'do_not_contact', next_step_at = null, updated_at = now()
     where id = any($1) and status not in ('unsubscribed', 'bounced', 'do_not_contact')`,
    [ids],
  );
  await dismissNotes(ids, companyIds);
  return cancelled;
}

/** "Never contact this company again": the whole domain goes on the do-not-contact list. */
export async function blockCompany(id: number, why: StopReason): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  if (isSharedDomain(company.domain)) {
    throw new Refusal(
      `${company.domain} is shared by many companies or people, so it cannot go on the list. Stop the people here, or the outreach to the company.`,
    );
  }
  if (final(await coveringDomain(company.domain), why)) {
    throw new Refusal(`${company.domain} is on the do-not-contact list already.`);
  }
  const cancelled = await blockDomain(
    company.domain,
    why === "asked" ? TOLD : "added by a person in the panel",
    why,
  );
  await logEvent(
    "company.do_not_contact",
    why === "asked"
      ? `${company.name} asked not to be contacted again`
      : `${company.name} is not to be contacted again`,
    { refType: "company", refId: id, data: { domain: company.domain, cancelled } },
  );
  return `${company.domain} added to the do-not-contact list${withdrawn(cancelled)}`;
}

/**
 * Stops the outreach to a company for the time being. The lighter step next to blockCompany: nothing goes on the
 * do-not-contact list, answers to people there who wrote to us still go out, and a person can lift it.
 */
export async function stopOutreach(id: number, reason: string): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  if (company.outreach_stopped_at) {
    throw new Refusal(`Outreach to ${company.name} is stopped already.`);
  }
  await stopCompanyOutreach(id, reason);
  const cancelled = await endOutreach(id, "Outreach to the company was stopped by a person");
  await logEvent("company.outreach_stopped", `Outreach to ${company.name} stopped: ${reason}`, {
    refType: "company",
    refId: id,
    data: { cancelled },
  });
  return `Outreach to ${company.name} is stopped${withdrawn(cancelled)}`;
}

/** What a person has seen before they lift a stop: when it was made, and who there is not to be contacted. */
export const stopKey = (company: Company, objectors: Objector[]) =>
  `${company.outreach_stopped_at?.getTime() ?? 0}:${objectors.map((o) => o.id).join(",")}`;

/** Lifts the stop. Whoever objected stays on the do-not-contact list, and sequences that ended do not start again. */
export async function resumeOutreach(id: number, seen: string): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  if (!company.outreach_stopped_at) {
    throw new Refusal(`Outreach to ${company.name} is not stopped any more.`);
  }
  // Somebody else may have objected since the page was drawn, and the confirmation did not name them.
  if (stopKey(company, objectorsAmong(await listContacts(id))) !== seen) {
    throw new Refusal("Something about this stop has changed in the meantime. Look again.");
  }
  await clearCompanyStop(id);
  await logEvent("company.outreach_resumed", `The stop on ${company.name} was lifted`, {
    refType: "company",
    refId: id,
    data: { reason: company.outreach_stopped_reason },
  });
  const listed = await coveringDomain(company.domain);
  return listed
    ? `The stop on ${company.name} is lifted. ${listed.value} is still on the do-not-contact list, so nothing is sent there`
    : `${company.name} may be written to again. Anyone who objected is still left alone`;
}

/** What a person types before someone's details are erased. */
export const ERASE_PHRASE = "erase";

/**
 * Erases what is stored about a person, because they asked for it. The event about it is erasePerson's own. With `stop`
 * they object as well, which speaks for their company as in stopPerson: the notes for LinkedIn go first, while it is
 * still on record whom they are about.
 */
export async function eraseContact(contactId: number, stop: boolean): Promise<string> {
  const contact = stop ? await getContact(contactId) : null;
  if (contact && !contact.purged_at) await dismissNotes([contactId], [contact.company_id]);
  const { erased, why } = await erasePerson(contactId, { suppress: stop });
  if (!erased) throw new Refusal(why ?? "Their details could not be erased. Try again.");
  return stop
    ? "Their details are erased, and nobody at their company is written to any more"
    : "Their details are erased";
}

const exactSuppression = (kind: Suppression["kind"], value: string) =>
  one<Suppression>(`select * from growth.suppressions where kind = $1 and value = $2`, [
    kind,
    value,
  ]);

const coveringDomain = (domain: string) =>
  one<Suppression>(
    `select * from growth.suppressions s
     where s.kind = 'domain' and ${domainCovered("s.value", "$1::text")} order by s.id limit 1`,
    [domain],
  );

const address = z.email();

/** Adds what a person typed, an address or a domain, to the do-not-contact list. */
export async function addSuppression(
  typed: string,
  note: string,
  why: StopReason,
): Promise<string> {
  const value = typed.trim().toLowerCase();
  const words = note.trim() || (why === "asked" ? TOLD : "added by a person in the panel");
  if (value.includes("@") && !value.startsWith("@")) {
    const email = normalizeEmail(value);
    if (!address.safeParse(email).success) {
      throw new Refusal(`"${typed}" is not an email address.`);
    }
    if (final(await exactSuppression("email", email), why)) {
      throw new Refusal(`${email} is on the list already.`);
    }
    const covering = await coveringDomain(email.split("@")[1]);
    if (final(covering, why)) {
      throw new Refusal(`${email} is covered by the entry for ${covering!.value} already.`);
    }
    const cancelled = await unsentCount("lower(to_addr) = $1", [email]);
    // The entry first, with the person's own words. What is logged below says only how it came in: a note may name
    // somebody, and the feed is also read by agents.
    await suppress("email", email, LISTED_FOR[why], words);
    const contact = await getContactByEmail(email);
    if (contact) {
      if (why === "asked") await companyOptOut(contact, TOLD);
      else await stopContact(contact.id, email, "manual", "added by a person in the panel");
      await dismissNotes([contact.id], why === "asked" ? [contact.company_id] : []);
    } else {
      await logEvent(
        "suppression.added",
        `${masked(email)} added to the do-not-contact list by a person`,
        { data: { kind: "email", value: masked(email), cancelled } },
      );
    }
    // Also what was drafted to the address for a record that is gone.
    await q(
      `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
       where direction = 'out' and status in ${UNSENT} and lower(to_addr) = $1`,
      [email, "Do not contact: added by a person"],
    );
    return `${email} added to the list${withdrawn(cancelled)}`;
  }
  const domain = normalizeDomain(value.replace(/^@/, ""));
  if (!domain) throw new Refusal(`"${typed}" is not an email address or a domain.`);
  // Every entry covers what is below it. Of one like this, that is people who have nothing to do with each other.
  if (isSharedDomain(domain)) {
    throw new Refusal(
      `${domain} is shared by many companies or people. Enter one address, or one company's own domain.`,
    );
  }
  const covered = await coveringDomain(domain);
  if (final(covered, why)) {
    throw new Refusal(
      covered!.value === domain
        ? `${domain} is on the list already.`
        : `${domain} is covered by the entry for ${covered!.value} already.`,
    );
  }
  const cancelled = await blockDomain(domain, words, why);
  await logEvent("suppression.added", `${domain} added to the do-not-contact list`, {
    data: { domain, cancelled },
  });
  return `${domain} added to the list${withdrawn(cancelled)}`;
}

/**
 * SQL: whether the entry `s` may be taken off the list by a person. A decision of ours, and a bounce, which is a mail
 * server's word and can be wrong; not an unsubscribe, a complaint, or an objection a person was told about. The list
 * keeps the first reason, so an objection that came after it is told apart by the person's record, and one that the
 * inbox agent noted when someone wrote from another address by the note it left. For a bounce our own no counts as
 * well, because the entry is then all that holds it.
 */
const REMOVABLE = `(s.reason in ('manual', 'bounced')
  and coalesce(s.note, '') <> 'asked from this address not to be contacted'
  and not exists (
    select 1 from growth.contacts k
    where s.kind = 'email' and k.email = s.value
      and (k.status = 'unsubscribed' or (s.reason = 'bounced' and k.status = 'do_not_contact'))))`;

const STAYS =
  "This entry stays: it comes from an unsubscribe, a complaint or a request to be left alone, or the person is marked Do not contact.";

export async function removeSuppression(id: number): Promise<string> {
  const entry = await one<Suppression & { removable: boolean }>(
    `select s.*, ${REMOVABLE} as removable from growth.suppressions s where s.id = $1`,
    [id],
  );
  if (!entry) throw new Refusal("This entry has been removed already.");
  if (!entry.removable) throw new Refusal(STAYS);
  if (!(await unsuppress(id))) {
    // Between the two statements a colleague took it off, or the person objected.
    const still = await one(`select 1 from growth.suppressions where id = $1`, [id]);
    throw new Refusal(still ? STAYS : "This entry has been removed already.");
  }
  const value = entry.kind === "email" ? masked(entry.value) : entry.value;
  await logEvent("suppression.removed", `${value} was taken off the do-not-contact list`, {
    data: { entry: id, kind: entry.kind, value },
  });
  return `${entry.value} removed from the list`;
}

export const SUPPRESSION_REASONS = ["manual", "unsubscribed", "bounced", "complaint"] as const;
export type SuppressionView = View<"view" | "kind" | "reason">;

export function parseSuppressionView(searchParams: SearchParams): SuppressionView {
  return parseView(searchParams, {
    filters: { view: [DNC_VIEW], kind: ["email", "domain"], reason: SUPPRESSION_REASONS },
    sorts: ["value", "added"],
    defaultSort: "-added",
  });
}

export interface SuppressionLine extends Suppression {
  removable: boolean;
}

export async function findSuppressions(
  view: SuppressionView,
): Promise<{ rows: SuppressionLine[]; total: number }> {
  const where = `where ($1 = '' or s.value ilike $2 or s.note ilike $2)
    and ($3::text is null or s.kind = $3) and ($4::text is null or s.reason = $4)`;
  const params = [view.q, like(view.q), view.filters.kind ?? null, view.filters.reason ?? null];
  const column = view.sort === "value" ? "s.value" : "s.created_at";
  const [rows, total] = await Promise.all([
    q<SuppressionLine>(
      `select s.*, ${REMOVABLE} as removable from growth.suppressions s ${where}
       order by ${column} ${view.desc ? "desc" : "asc"}, s.id desc limit $5 offset $6`,
      [...params, view.perPage, view.offset],
    ),
    one<{ n: number }>(`select count(*)::int as n from growth.suppressions s ${where}`, params),
  ]);
  return { rows, total: total?.n ?? 0 };
}

// ---------------------------------------------------------------------------------------------------------------------
// Where the data comes from

/** "Germany 12, France 3": what keeps companies out, by name, the most first. */
const tallyList = (tally: Record<string, number>, named: (key: string) => string): string =>
  Object.entries(tally)
    .sort(([a, n], [b, m]) => m - n || named(a).localeCompare(named(b)))
    .map(([key, n]) => `${named(key)} ${count(n)}`)
    .join(", ");

/** The companies a closed country keeps out, by country code. */
export const closedList = (closed: Record<string, number>) => tallyList(closed, countryName);

/** The companies a switched-off segment keeps out, by the segment's name. */
export const segmentList = (segmentsOff: Record<string, number>) =>
  tallyList(segmentsOff, (name) => name);

export const tallyCount = (tally: Record<string, number>) =>
  Object.values(tally).reduce((sum, n) => sum + n, 0);

async function refuseDuringDemo(): Promise<void> {
  if (await hasDemoData()) {
    throw new Refusal("Clear the demo data first, so that real companies are not mixed with it.");
  }
}

export async function importStarter(): Promise<string> {
  await refuseDuringDemo();
  const r = await importStarterProspects();
  const out = tallyCount(r.closed);
  const off = tallyCount(r.segmentsOff);
  return [
    `Starter list: ${count(r.added)} added, ${count(r.updated)} updated, ${count(r.skipped)} skipped`,
    out && `${count(out)} left out because their country is closed (${closedList(r.closed)})`,
    off &&
      `${count(off)} left out because their segment is switched off (${segmentList(r.segmentsOff)})`,
  ]
    .filter(Boolean)
    .join("; ");
}

// ---------------------------------------------------------------------------------------------------------------------
// By hand: a company, a mailbox or a person, corrections of the record, and research on request

/** Runs a check of the scout's. What it refuses is worded for a person too, so it is shown as it is. */
async function asPerson<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof ToolError) throw new Refusal(err.message);
    throw err;
  }
}

const COUNTRIES = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
/** Codes that have a name and are no country: groups of countries, and "unknown". */
const NO_COUNTRY = ["EU", "EZ", "QO", "UN", "XA", "XB", "ZZ"];

/** A country as a person typed it, as its code; null when nothing was typed. Any other two letters are a slip. */
function typedCountry(typed: string | null | undefined): string | null {
  const code = countryCode(typed);
  if (!code) return null;
  if (!/^[A-Z]{2}$/.test(code)) {
    throw new Refusal("The country must be a two-letter code, such as GB, US or AE.");
  }
  if (NO_COUNTRY.includes(code) || !COUNTRIES.of(code)) {
    throw new Refusal(`"${code}" is not the code of a country. Write one such as GB, US or AE.`);
  }
  return code;
}

/**
 * What an entry by hand would relax on a company that is on record already, in words, or null. Whoever fills in "Add a
 * company" does not know of the record, so nothing that keeps us from writing to somebody may give way to it unseen.
 */
function relaxed(known: Company, entry: CompanyEntry, settings: Settings): string | null {
  const country = countryCode(entry.country);
  if (
    known.country &&
    country &&
    (relaxesCountry(known.country, country) ||
      (!usableChannel(known.country, settings) && usableChannel(country, settings)))
  ) {
    return `the country is ${countryName(known.country)} there and not ${countryName(country)}`;
  }
  const form = entry.legal_form?.trim();
  return known.legal_form && form && relaxesForm(known.legal_form, form)
    ? `the legal form is "${known.legal_form}" there and not "${form}"`
    : null;
}

/** Adds a company a person has found, or adds to the one with that domain, and returns its id for the page to open. */
export async function addCompany(entry: CompanyEntry): Promise<number> {
  await refuseDuringDemo();
  typedCountry(entry.country);
  const settings = await getSettings();
  const known = await one<Company>(`select * from growth.companies where domain = $1`, [
    normalizeDomain(entry.domain),
  ]);
  const stricter = known && relaxed(known, entry, settings);
  if (stricter) {
    throw new Refusal(
      `Nothing is saved: ${known.name} is on record with this website, and ${stricter}, which is stricter about who may be written to. If the record is wrong, find the company in Pipeline and correct it on its page, under "Correct the country or the legal form".`,
    );
  }
  const { company, created } = await asPerson(recordCompany(entry, settings));
  await logEvent(
    created ? "company.added" : "company.edited",
    created
      ? `${company.name} added by hand`
      : `${company.name} was on record already; what was entered by hand replaces what stood there`,
    {
      refType: "company",
      refId: company.id,
      ...(known ? { data: whatChanged(known, company) } : {}),
    },
  );
  return company.id;
}

/** The country and the legal form that a person has changed, each with what it was, for the event. */
const whatChanged = (was: Company, now: Company) => ({
  ...(now.country !== was.country ? { country: now.country, country_was: was.country } : {}),
  ...(now.legal_form !== was.legal_form
    ? { legal_form: now.legal_form, legal_form_was: was.legal_form }
    : {}),
});

/** Adds a general mailbox, or a person while named people are switched on. */
export async function addContact(entry: ContactEntry): Promise<string> {
  typedCountry(entry.country);
  const settings = await getSettings();
  const { contact, created, note } = await asPerson(recordContact(entry, settings));
  await logEvent(
    "contact.added",
    created ? "A contact was added by hand" : "A contact was completed by hand",
    { refType: "contact", refId: contact.id },
  );
  return `${created ? "Added" : "On record already; what was new is added"}${note ? `. ${note}` : ""}`;
}

/** What the form for corrections was filled from. The form sends it back, and is filled anew when it changes. */
export const recordKey = (c: Pick<Company, "country" | "legal_form" | "legal_form_source">) =>
  JSON.stringify([c.country, c.legal_form, c.legal_form_source]);

/**
 * Corrects the country and the legal form, which decide whether anyone there may be emailed. An empty field keeps what
 * is on record. Both stand as entered, also where they allow more than before: a person has read the page. `seen` is
 * what the form was filled from: with another record by now, its other fields would write old values back.
 */
export async function correctRecord(
  id: number,
  o: { country: string; legalForm: string; legalFormSource: string; seen: string },
): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  if (o.seen !== recordKey(company)) throw new Refusal(MOVED);
  // "UK" is what most people type, and stored as it is it would escape the rule about legal forms.
  const country = typedCountry(o.country) ?? "";
  const form = o.legalForm.trim();
  const source = o.legalFormSource.trim();
  if (source && !form) throw new Refusal("Write the legal form that this page states.");
  if (form && !/^https?:\/\/\S+\.\S+$/.test(source)) {
    throw new Refusal("The legal form needs the address of the page that states it (https://...).");
  }
  // Only what is changed is written, so saving one of the two never touches the other.
  const moved = country !== "" && country !== company.country;
  const formChanged =
    form !== "" && (form !== company.legal_form || source !== company.legal_form_source);
  if (!moved && !formChanged) throw new Refusal("Nothing is changed from what is on record.");
  const { country: stored, legal_form, legal_form_source } = company;
  const { company: saved } = await upsertCompany(
    {
      name: company.name,
      domain: company.domain,
      country: moved ? country : null,
      legal_form: formChanged ? form : null,
      legal_form_source: formChanged ? source : null,
    },
    // Compared once more under the lock of the write: the scout may be saving the same company right now.
    { byPerson: true, expected: { country: stored, legal_form, legal_form_source } },
  ).catch((err: unknown) => {
    throw err instanceof CompanyChanged ? new Refusal(MOVED) : err;
  });
  if (formChanged && saved.legal_form_source !== source) {
    // The same legal form read on a better page: the page is what is corrected.
    await q(
      `update growth.companies set legal_form_source = $2 where id = $1 and legal_form = $3`,
      [id, source, form],
    );
  }
  await logEvent("company.edited", `The record of ${company.name} was corrected by hand`, {
    refType: "company",
    refId: id,
    data: whatChanged(company, saved),
  });
  const done = moved
    ? `Saved. Country changed from ${stored ? countryName(stored) : "unknown"} to ${countryName(country)}`
    : "Saved";
  const settings = await getSettings();
  if (!usableChannel(saved.country, settings)) {
    return `${done}. Nobody there may be written to: ${closedReason(saved.country, settings)}`;
  }
  const missing = recipientRule(null, saved.country).corporateOnly && legalFormProblem(saved);
  return missing ? `${done}. Nobody there may be emailed yet: ${missing}` : done;
}

export interface ResearchRequest {
  jobId: number;
  message: string;
}

/**
 * Why a company may not be researched, as a sentence, or null. The action and every page that offers research ask here,
 * so no button leads to a refusal. Unlike in qualifyProblem an unknown country is no reason: research may find it.
 */
export async function researchProblem(
  company: Company,
  settings: Settings,
): Promise<string | null> {
  const because = (why: string) => `${company.name} cannot be researched: ${why}.`;
  if (company.is_demo) return because("it is demo data");
  const listed = await coveringDomain(company.domain);
  if (listed) return because(`${listed.value} is on the do-not-contact list`);
  if (company.outreach_stopped_at) return because("outreach to it is stopped");
  const related = await stoppedCompanyFor([company.domain], company.id);
  if (related) return because(relatedProblem(related));
  return company.country && !usableChannel(company.country, settings)
    ? because(closedReason(company.country, settings))
    : null;
}

/**
 * The company, when an agent may be asked to research it now. Throws a Refusal otherwise: the run would skip it, and the
 * person would wait for nothing.
 */
export async function mayResearch(id: number, agent: "scout" | "outreach"): Promise<Company> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  // What stands against this company comes first: it is still there when the agents run again.
  const problem = await researchProblem(company, await getSettings());
  if (problem) throw new Refusal(problem);
  await refuseWhileStopped();
  const why = await whyNot(agent);
  if (why) throw new Refusal(`${why}.`);
  return company;
}

/** Why work that was just queued for an agent does not start at once, as a sentence, or null when nothing holds it up. */
export async function whyItWaits(agent: "scout" | "outreach" | "inbox"): Promise<string | null> {
  const it = agent === "scout" ? "the scout" : "it";
  if ((await spendToday()) >= (await getSettings()).dailyBudgetUsd) {
    return `Today's model budget is used up, so ${it} starts after 00:00 UTC.`;
  }
  // Answers run next to each other; the other two agents do one thing at a time.
  if (agent === "inbox") return null;
  const busy = await one(
    `select 1 from growth.jobs where agent = $1 and status = 'running' limit 1`,
    [agent],
  );
  // Which may be this very company: a request does not join a run that is under way.
  const who = agent === "scout" ? "The scout" : "The outreach agent";
  return busy ? `${who} is at work on an earlier task and starts on this after it.` : null;
}

/**
 * What to say after a request: that it was made, and where the result will be. Nothing here says that somebody is at
 * work on it. That can take a moment or, while every place for a run is taken, until the next tick, and the page beside
 * it says how far it is.
 */
export async function requested(
  agent: "scout" | "outreach" | "inbox",
  asked: string,
  appears: string,
): Promise<string> {
  const why = await whyItWaits(agent);
  return [asked, why, appears].filter(Boolean).join(" ");
}

/** Asks the scout to research a company once more. It queues the run; the page starts it after the answer has gone out. */
export async function researchAgain(id: number): Promise<ResearchRequest> {
  const company = await mayResearch(id, "scout");
  await requestResearch(id);
  const job = await requestRun("scout", "enrich", { companyId: id });
  const message = await requested(
    "scout",
    `Research on ${company.name} was asked for.`,
    "What the scout finds appears here when it is ready.",
  );
  return { jobId: job.id, message };
}

export async function loadDemo(): Promise<string> {
  const { companies } = await loadDemoData();
  return `Demo data loaded: ${plural(companies, "fictional company", "fictional companies")}`;
}

export async function clearDemo(): Promise<string> {
  if (!(await hasDemoData())) throw new Refusal("There is no demo data to clear.");
  await clearDemoData();
  return "Demo data cleared";
}
