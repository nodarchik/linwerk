import "server-only";
import { z } from "zod";
import { count, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { statusOf } from "@/lib/admin/status";
import { parseView, type SearchParams, type View } from "@/lib/admin/view";
import {
  COMPANY_STAGES,
  type Company,
  type CompanyStage,
  type Contact,
  type Email,
  type GrowthEvent,
  type Handoff,
  type Signal,
} from "@/lib/growth/types";
import { one, q } from "../db";
import { clearDemoData, hasDemoData, loadDemoData } from "../demo";
import { stopContact } from "../mail/unsubscribe";
import { importStarterProspects } from "../seed";
import {
  domainCovered,
  getCompany,
  getContact,
  getContactByEmail,
  listContacts,
  normalizeDomain,
  normalizeEmail,
  setContactStatus,
  suppress,
  unsuppress,
  type Suppression,
} from "../store/crm";
import { cancelUnsentForDomain, companyEmails } from "../store/emails";
import { byCountry, bySegment, dryRunSent, funnel, type Breakdown } from "../store/metrics";
import { logEvent } from "../store/runs";
import { toActivity, type Activity } from "./activity";
import { Refusal } from "./perform";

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
  /** The last time a person marked the company won or lost or put it back. */
  stageChange: StageChange | null;
}

export async function companyDetail(id: number): Promise<CompanyDetail | null> {
  const company = await getCompany(id);
  if (!company) return null;
  const [contacts, emails] = await Promise.all([listContacts(id), companyEmails(id)]);
  const addresses = contacts.flatMap((k) => (k.email ? [k.email] : []));
  const [handoffs, events, domainBlock, blocked, change] = await Promise.all([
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
       where ref_type = 'company' and ref_id = $1 and type in ('company.stage', 'company.reopened')
         and data ? 'reason'
       order by created_at desc, id desc limit 1`,
      [id],
    ),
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
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Won, lost and back

export type StageMove = "won" | "lost" | "back";

/** The stages a company can be put back from, and those it can be put back to. */
export const CLOSED_STAGES: CompanyStage[] = ["won", "lost", "disqualified"];
const OPEN_STAGES: CompanyStage[] = ["new", "qualified", "contacted", "engaged", "meeting"];

/** Where a closed company belongs again: where it was, or as far as the record shows it got. */
async function stageBefore(company: Company): Promise<CompanyStage> {
  const recorded = await one<{ from: CompanyStage }>(
    `select data->>'from' as "from" from growth.events
     where type = 'company.stage' and ref_type = 'company' and ref_id = $1 and data->>'stage' = $2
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

/** Ends the outreach to a company that is decided: follow-ups nobody should write, and notes nobody should send. */
async function endOutreach(companyId: number, why: string): Promise<number> {
  await q(
    `update growth.contacts set status = 'finished', next_step_at = null, updated_at = now()
     where company_id = $1 and status in ('queued', 'in_sequence')`,
    [companyId],
  );
  // An answer to someone who wrote to us is not outreach and stays.
  const cancelled = await q(
    `update growth.emails set status = 'cancelled', reject_reason = $2, updated_at = now()
     where company_id = $1 and direction = 'out' and kind = 'sequence' and status in ${UNSENT}
     returning id`,
    [companyId, why],
  );
  await q(
    `update growth.handoffs set status = 'dismissed', closed_at = now()
     where company_id = $1 and kind = 'linkedin_touch' and status = 'open'`,
    [companyId],
  );
  return cancelled.length;
}

/** Marks a company won or lost, or puts it back into the pipeline, with the person's reason on record. */
export async function moveStage(id: number, move: StageMove, reason: string): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  const from = company.stage;
  if (move === from) throw new Refusal(`This company is marked ${move} already.`);
  if (move === "back" && !CLOSED_STAGES.includes(from)) {
    throw new Refusal("This company is still in the pipeline, so there is nothing to put back.");
  }
  const to = move === "back" ? await stageBefore(company) : move;
  const moved = await one(
    `update growth.companies set stage = $2, updated_at = now() where id = $1 and stage = $3 returning id`,
    [id, to, from],
  );
  if (!moved) throw new Refusal("This company has changed in the meantime. Look again.");

  const label = statusOf("company", to).label.toLowerCase();
  const data = { stage: to, from, reason };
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
    await logEvent("company.reopened", `${company.name} put back to ${label}: ${reason}`, {
      refType: "company",
      refId: id,
      data,
    });
    return `${company.name} is back in the pipeline as ${label}`;
  }
  const cancelled = await endOutreach(id, `The company is marked ${to}`);
  await logEvent("company.stage", `${company.name} marked ${label}: ${reason}`, {
    refType: "company",
    refId: id,
    data,
  });
  return `Marked ${label}${withdrawn(cancelled)}`;
}

const withdrawn = (n: number) =>
  n ? `. ${plural(n, "unsent email", "unsent emails")} cancelled` : "";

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

/** Stops everything to one person: no email, no follow-up, no LinkedIn note. */
export async function stopPerson(contactId: number): Promise<string> {
  const contact = await getContact(contactId);
  if (!contact) throw new Refusal("This person is not on record any more.");
  const name = contact.full_name ?? contact.email ?? "This person";
  if (contact.status === "do_not_contact" || contact.status === "unsubscribed") {
    const listed = !contact.email || (await exactSuppression("email", contact.email));
    if (listed) throw new Refusal(`Nothing more is sent to ${name} already.`);
  }
  let cancelled = 0;
  if (contact.email) {
    cancelled = await unsentCount("contact_id = $1", [contactId]);
    await stopContact(contactId, contact.email, "manual", "stopped by a person in the panel");
  } else {
    await setContactStatus(contactId, "do_not_contact");
    await logEvent("contact.manual", "A person without an email address is not to be contacted", {
      refType: "contact",
      refId: contactId,
    });
  }
  await dismissNotes([contactId]);
  return `${name} will not be contacted${withdrawn(cancelled)}`;
}

/**
 * Puts a domain on the do-not-contact list and ends everything under way there: unsent email, sequences and LinkedIn
 * notes, at this domain and its subdomains and at any company recorded under them.
 */
async function blockDomain(domain: string, note: string): Promise<number> {
  await suppress("domain", domain, "manual", note);
  const companies = await q<{ id: number }>(
    `select id from growth.companies where ${domainCovered("$1::text", "domain")}`,
    [domain],
  );
  const companyIds = companies.map((c) => c.id);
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
      await suppress("email", k.email, "manual", note);
  }
  await q(
    `update growth.contacts set status = 'do_not_contact', next_step_at = null, updated_at = now()
     where id = any($1) and status not in ('unsubscribed', 'bounced', 'do_not_contact')`,
    [ids],
  );
  await dismissNotes(ids, companyIds);
  return cancelled;
}

/** "Never contact this company again". */
export async function blockCompany(id: number): Promise<string> {
  const company = await getCompany(id);
  if (!company) throw new Refusal("This company is not on record any more.");
  if (await coveringDomain(company.domain)) {
    throw new Refusal(`${company.domain} is on the do-not-contact list already.`);
  }
  const cancelled = await blockDomain(company.domain, "added by a person in the panel");
  await logEvent("company.do_not_contact", `${company.name} is not to be contacted again`, {
    refType: "company",
    refId: id,
    data: { domain: company.domain, cancelled },
  });
  return `${company.domain} added to the do-not-contact list${withdrawn(cancelled)}`;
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

/** "co.uk", "com.au": an ending under which unrelated companies register, not one company's domain. */
const SHARED_ENDING = /^(?:ac|co|com|edu|gov|net|org)\.[a-z]{2}$/;

const address = z.email();

/** Adds what a person typed, an address or a domain, to the do-not-contact list. */
export async function addSuppression(typed: string, note: string): Promise<string> {
  const value = typed.trim().toLowerCase();
  const why = note.trim() || "added by a person in the panel";
  if (value.includes("@") && !value.startsWith("@")) {
    const email = normalizeEmail(value);
    if (!address.safeParse(email).success) {
      throw new Refusal(`"${typed}" is not an email address.`);
    }
    if (await exactSuppression("email", email)) {
      throw new Refusal(`${email} is on the list already.`);
    }
    const covering = await coveringDomain(email.split("@")[1]);
    if (covering) {
      throw new Refusal(`${email} is covered by the entry for ${covering.value} already.`);
    }
    const cancelled = await unsentCount("lower(to_addr) = $1", [email]);
    const contact = await getContactByEmail(email);
    if (contact) {
      await stopContact(contact.id, email, "manual", why);
      await dismissNotes([contact.id]);
    } else {
      await suppress("email", email, "manual", why);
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
  if (SHARED_ENDING.test(domain)) {
    throw new Refusal(
      `${domain} is an ending shared by many companies. Enter one company's domain.`,
    );
  }
  const covered = await coveringDomain(domain);
  if (covered) {
    throw new Refusal(
      covered.value === domain
        ? `${domain} is on the list already.`
        : `${domain} is covered by the entry for ${covered.value} already.`,
    );
  }
  const cancelled = await blockDomain(domain, why);
  await logEvent("suppression.added", `${domain} added to the do-not-contact list`, {
    data: { domain, cancelled },
  });
  return `${domain} added to the list${withdrawn(cancelled)}`;
}

/**
 * SQL: whether the entry `s` may be taken off the list by a person. Only one a person put there: not an unsubscribe,
 * a bounce or a complaint. The list keeps the first reason an address was added for, so someone added by hand who
 * unsubscribed or bounced afterwards is told apart by their record. The note is the one the inbox agent writes when
 * someone asks to be left alone from another address.
 */
const REMOVABLE = `(s.reason = 'manual'
  and coalesce(s.note, '') <> 'asked from this address not to be contacted'
  and not exists (
    select 1 from growth.contacts k
    where s.kind = 'email' and k.email = s.value and k.status in ('unsubscribed', 'bounced')))`;

export async function removeSuppression(id: number): Promise<string> {
  const entry = await one<Suppression & { removable: boolean }>(
    `select s.*, ${REMOVABLE} as removable from growth.suppressions s where s.id = $1`,
    [id],
  );
  if (!entry) throw new Refusal("This entry has been removed already.");
  if (!entry.removable) {
    throw new Refusal(
      "This entry stays: it comes from an unsubscribe, a bounce, a complaint or a request to be left alone.",
    );
  }
  await unsuppress(id);
  await logEvent("suppression.removed", `An entry was taken off the do-not-contact list`, {
    data: { kind: entry.kind, value: entry.value },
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

export async function importStarter(): Promise<string> {
  if (await hasDemoData()) {
    throw new Refusal("Clear the demo data first, so that real companies are not mixed with it.");
  }
  const r = await importStarterProspects();
  return `Starter list: ${count(r.added)} added, ${count(r.updated)} updated, ${count(r.skipped)} skipped`;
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
