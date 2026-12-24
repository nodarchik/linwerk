import "server-only";
import type { PoolClient } from "pg";
import { legalFormProblem, usableChannel } from "@/lib/growth/compliance";
import {
  isCorporateBody,
  recipientRule,
  regionOf,
  type CountryRule,
} from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type {
  Campaign,
  Company,
  CompanyStage,
  Contact,
  ContactStatus,
  Offer,
  Signal,
} from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { getSettings } from "./settings";

/** "https://www.Example.com/path" becomes "example.com". Returns "" when the input holds no usable host. */
export function normalizeDomain(input: string): string {
  const s = input.trim().toLowerCase();
  const host = s
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^[^@/]*@/, "")
    .split(/[/?#:]/)[0]
    .replace(/^www\./, "")
    .replace(/\.$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : "";
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const emailDomain = (email: string) => normalizeEmail(email).split("@")[1] ?? "";

// ---------------------------------------------------------------------------------------------------------------------
// Companies

export interface CompanyInput {
  name: string;
  domain: string;
  website?: string | null;
  country?: string | null;
  /** Where the country was found: a page's address. Without it the record names `source`. */
  country_source?: string | null;
  city?: string | null;
  industry?: string | null;
  size?: string | null;
  legal_form?: string | null;
  /** The page the legal form was read on. */
  legal_form_source?: string | null;
  summary?: string | null;
  segment?: string | null;
  signals?: Signal[];
  fit_score?: number | null;
  fit_reason?: string | null;
  source?: string | null;
  source_url?: string | null;
  is_demo?: boolean;
  /** Moves the company to "qualified" (ready for outreach). Without it the company waits as "new". */
  qualify?: boolean;
}

/** How much a country's rule forbids, as one number: the policy first, then its conditions. */
const POLICY_RANK = { allow: 0, role_only: 1, block: 2 } as const;
const severity = (rule: CountryRule) =>
  POLICY_RANK[rule.policy] * 4 + (rule.corporateOnly ? 2 : 0) + (rule.review ? 1 : 0);

const relaxesCountry = (stored: string, found: string) =>
  severity(recipientRule(null, found)) < severity(recipientRule(null, stored));

/** What research writes when it has not found the legal form: there is nothing on record to hold on to. */
const NOT_FOUND = /\b(?:unknown|unclear|unconfirmed|probably|likely|presum\w+|assumed)\b|\?/i;

const relaxesForm = (stored: string, found: string) =>
  !NOT_FOUND.test(stored) && !isCorporateBody(stored) && isCorporateBody(found);

export interface UpsertedCompany {
  company: Company;
  created: boolean;
  /** The stored values that were held on to, because the new ones would have allowed more than they do. */
  kept?: { country?: string; legal_form?: string };
}

/**
 * Adds a company, or fills in what is new on one already known by its domain. A known company keeps its stage and
 * notes; research fields are replaced only by non-empty values, and signals are added to the ones already held.
 *
 * The country and the legal form decide whether email there is lawful, and research reads both from pages that anyone
 * can write. So a value on record gives way only to one that is as strict or stricter, and `kept` names what was held
 * on to. With `byPerson` the change is a person's own edit, and it stands.
 */
export function upsertCompany(
  c: CompanyInput,
  o: { byPerson?: boolean } = {},
): Promise<UpsertedCompany> {
  const domain = normalizeDomain(c.domain);
  if (!domain) return Promise.reject(new Error(`"${c.domain}" is not a domain`));
  return tx((client) => writeCompany(client, domain, c, o.byPerson ?? false));
}

async function writeCompany(
  client: PoolClient,
  domain: string,
  c: CompanyInput,
  byPerson: boolean,
): Promise<UpsertedCompany> {
  // What is stored has to stay as it is read here until the new values are written.
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [
    `linwerk.growth.company.${domain}`,
  ]);
  const { rows: known } = await client.query<Pick<Company, "country" | "legal_form">>(
    "select country, legal_form from growth.companies where domain = $1 for update",
    [domain],
  );
  const stored = known[0];
  let country = c.country ? c.country.toUpperCase().slice(0, 2) : null;
  let form = c.legal_form?.trim() || null;
  let formSource = c.legal_form_source?.trim() || null;
  const kept: NonNullable<UpsertedCompany["kept"]> = {};
  if (stored && !byPerson) {
    if (stored.country && country && relaxesCountry(stored.country, country)) {
      kept.country = stored.country;
      country = null;
      // Whoever was taken for a company in another country may be another company, so its legal form is not used either.
      if (form && stored.legal_form && form !== stored.legal_form)
        kept.legal_form = stored.legal_form;
      form = formSource = null;
    } else if (stored.legal_form && form && relaxesForm(stored.legal_form, form)) {
      kept.legal_form = stored.legal_form;
      form = formSource = null;
    }
  }
  const { rows } = await client.query<Company>(
    `insert into growth.companies
       (name, domain, website, country, region, city, industry, size, summary, segment, signals, fit_score,
        fit_reason, source, source_url, is_demo, legal_form, legal_form_source, country_source, stage)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16,
        $18, $19, $20, case when $17::boolean then 'qualified' else 'new' end)
     on conflict (domain) do update set
       name = excluded.name,
       website = coalesce(excluded.website, growth.companies.website),
       country = coalesce(excluded.country, growth.companies.country),
       -- The source belongs to the country it states: a new country does not keep the old one's.
       country_source = case
         when excluded.country is null then growth.companies.country_source
         when excluded.country = growth.companies.country
           then coalesce(growth.companies.country_source, excluded.country_source)
         else excluded.country_source end,
       region = coalesce(excluded.region, growth.companies.region),
       city = coalesce(excluded.city, growth.companies.city),
       industry = coalesce(excluded.industry, growth.companies.industry),
       size = coalesce(excluded.size, growth.companies.size),
       legal_form = coalesce(excluded.legal_form, growth.companies.legal_form),
       -- The page belongs to the form it states: a new form does not keep the old one's page.
       legal_form_source = case
         when excluded.legal_form is null then growth.companies.legal_form_source
         when excluded.legal_form = growth.companies.legal_form
           then coalesce(excluded.legal_form_source, growth.companies.legal_form_source)
         else excluded.legal_form_source end,
       summary = coalesce(excluded.summary, growth.companies.summary),
       segment = coalesce(excluded.segment, growth.companies.segment),
       signals = (
         select coalesce(jsonb_agg(s), '[]'::jsonb) from (
           select distinct on (s->>'detail') s
           from jsonb_array_elements(growth.companies.signals || excluded.signals) s
         ) d),
       fit_score = coalesce(excluded.fit_score, growth.companies.fit_score),
       fit_reason = coalesce(excluded.fit_reason, growth.companies.fit_reason),
       source_url = coalesce(growth.companies.source_url, excluded.source_url),
       stage = case when growth.companies.stage = 'new' and $17::boolean
                    then 'qualified' else growth.companies.stage end,
       updated_at = now()
     returning *`,
    [
      c.name.trim().slice(0, 200),
      domain,
      c.website ?? `https://${domain}`,
      country,
      country ? regionOf(country) : null,
      c.city || null,
      c.industry || null,
      c.size || null,
      c.summary || null,
      c.segment || null,
      JSON.stringify(c.signals ?? []),
      c.fit_score ?? null,
      c.fit_reason || null,
      c.source ?? null,
      c.source_url || null,
      c.is_demo ?? false,
      c.qualify ?? false,
      form,
      formSource,
      country ? c.country_source?.trim() || (byPerson ? "person" : c.source) || null : null,
    ],
  );
  return {
    company: rows[0],
    created: !stored,
    ...(Object.keys(kept).length ? { kept } : {}),
  };
}

export function getCompany(id: number) {
  return one<Company>(`select * from growth.companies where id = $1`, [id]);
}

export interface CompanyRow extends Company {
  contacts: number;
  emails_sent: number;
  last_touch: Date | null;
}

export interface CompanyFilter {
  stage?: string;
  segment?: string;
  region?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

const COMPANY_WHERE = `($1::text is null or c.stage = $1) and ($2::text is null or c.segment = $2)
  and ($3::text is null or c.region = $3)
  and ($4::text is null or c.name ilike '%' || $4 || '%' or c.domain ilike '%' || $4 || '%')`;

const companyParams = (f: CompanyFilter) => [
  f.stage || null,
  f.segment || null,
  f.region || null,
  f.search?.trim() || null,
];

export function listCompanies(f: CompanyFilter = {}) {
  return q<CompanyRow>(
    `select c.*,
       (select count(*)::int from growth.contacts k where k.company_id = c.id) as contacts,
       (select count(*)::int from growth.emails e where e.company_id = c.id and e.direction = 'out'
          and e.status = 'sent') as emails_sent,
       (select max(e.sent_at) from growth.emails e where e.company_id = c.id and e.direction = 'out') as last_touch
     from growth.companies c where ${COMPANY_WHERE}
     order by c.fit_score desc nulls last, c.updated_at desc, c.id desc limit $5 offset $6`,
    [...companyParams(f), f.limit ?? 50, f.offset ?? 0],
  );
}

export async function countCompanies(f: CompanyFilter = {}): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.companies c where ${COMPANY_WHERE}`,
    companyParams(f),
  );
  return row?.n ?? 0;
}

export async function setCompanyStage(id: number, stage: CompanyStage) {
  await q(`update growth.companies set stage = $2, updated_at = now() where id = $1`, [id, stage]);
}

/** Moves a company forward only: a company that is in a meeting is not set back to "contacted" by a follow-up. */
export async function advanceCompanyStage(id: number, stage: CompanyStage) {
  await q(
    `update growth.companies set stage = $2, updated_at = now()
     where id = $1 and array_position($3::text[], stage) < array_position($3::text[], $2)`,
    [id, stage, ["new", "qualified", "contacted", "engaged", "meeting", "won"]],
  );
}

/**
 * Ends outreach to a whole company, because someone who speaks for it asked for that. Unlike an entry on the
 * do-not-contact list this is about the company and not about a domain: the address the request came from may be at a
 * mail provider that many companies use. An earlier stop keeps its date and reason.
 */
export async function stopCompanyOutreach(companyId: number, reason: string): Promise<void> {
  await q(
    `update growth.companies set outreach_stopped_at = now(), outreach_stopped_reason = $2, updated_at = now()
     where id = $1 and outreach_stopped_at is null`,
    [companyId, reason],
  );
}

/** Takes the stop back. Whoever opted out, and every address on the do-not-contact list, stays stopped. */
export async function clearCompanyStop(companyId: number): Promise<void> {
  await q(
    `update growth.companies set outreach_stopped_at = null, outreach_stopped_reason = null, updated_at = now()
     where id = $1`,
    [companyId],
  );
}

export async function setCompanyNotes(id: number, notes: string) {
  await q(`update growth.companies set notes = $2, updated_at = now() where id = $1`, [id, notes]);
}

/**
 * SQL: whether the suppressed domain in `value` covers a domain. It covers its subdomains too (mail.example.com under
 * example.com), but not the domain above it, nor one that only ends in the same letters (notexample.com).
 */
export const domainCovered = (value: string, domain: string) =>
  `(${domain} = ${value} or right(${domain}, length(${value}) + 1) = '.' || ${value})`;

/** Which of these domains are already in the pipeline, and which the suppression list covers. */
export async function knownDomains(
  domains: string[],
): Promise<{ known: string[]; suppressed: string[] }> {
  const list = [...new Set(domains.map(normalizeDomain).filter(Boolean))];
  if (!list.length) return { known: [], suppressed: [] };
  const [known, suppressed] = await Promise.all([
    q<{ domain: string }>(`select domain from growth.companies where domain = any($1)`, [list]),
    q<{ value: string }>(
      `select d as value from unnest($1::text[]) d where exists (
         select 1 from growth.suppressions s where s.kind = 'domain' and ${domainCovered("s.value", "d")})`,
      [list],
    ),
  ]);
  return { known: known.map((r) => r.domain), suppressed: suppressed.map((r) => r.value) };
}

/** Companies the scout has saved without research yet (imported lists), oldest first. */
export function companiesToEnrich(limit: number) {
  return q<Company>(
    `select * from growth.companies c
     where c.stage = 'new' and c.fit_score is null
     order by c.created_at, c.id limit $1`,
    [limit],
  );
}

/** SQL: whether the do-not-contact list covers the domain of the company `c`. */
const COMPANY_LISTED = `exists (
  select 1 from growth.suppressions s where s.kind = 'domain' and ${domainCovered("s.value", "c.domain")})`;

/**
 * SQL: how often research on the company `c` ended without saving it, or without a result at all. A run that a fault
 * ended before the model answered says nothing about the companies in it.
 */
const TRIES = `(select count(*)::int from growth.runs r where r.agent = 'scout' and r.kind = 'enrich'
  and (r.status in ('ok', 'stopped', 'refused') or (r.status = 'error' and r.turns > 0))
  and r.input->'companies' ? c.domain)`;

/** SQL: whether the company `c` was part of a run that the model refused or an error ended. */
const FAILED_BEFORE = `exists (select 1 from growth.runs r where r.agent = 'scout' and r.kind = 'enrich'
  and (r.status = 'refused' or (r.status = 'error' and r.turns > 0)) and r.input->'companies' ? c.domain)`;

export interface EnrichOptions {
  /** How many runs a company is given. Default 3. */
  tries?: number;
  /** The settings in force, which decide what countries are closed. Read from the database when left out. */
  settings?: Settings;
  /**
   * For the list of one run. A company from a run that failed is then handed out by itself, so that the one company
   * the model refuses does not take those down that were in the same run.
   */
  forRun?: boolean;
}

/**
 * The same, without the companies that enough research runs have been given and left unsaved, whatever the run ended
 * with. They would otherwise come first in every run, and the scout would never get back to looking for new companies.
 * Left out as well is every company nobody may write to: on the do-not-contact list, stopped, or in a country that is
 * closed with the present settings.
 */
export async function companiesLeftToEnrich(
  limit: number,
  o: number | EnrichOptions = {},
): Promise<Company[]> {
  const { tries = 3, settings, forRun = false } = typeof o === "number" ? { tries: o } : o;
  await reportGivenUp(tries);
  const inForce = settings ?? (await getSettings());
  const countries = await q<{ country: string }>(
    `select distinct country from growth.companies
     where stage = 'new' and fit_score is null and country is not null`,
  );
  const closed = countries.map((r) => r.country).filter((code) => !usableChannel(code, inForce));
  const rows = await q<Company & { failed_before: boolean }>(
    `select c.*, ${FAILED_BEFORE} as failed_before from growth.companies c
     where c.stage = 'new' and c.fit_score is null and c.outreach_stopped_at is null
       and not ${COMPANY_LISTED} and (c.country is null or c.country <> all($3)) and ${TRIES} < $2
     order by failed_before, c.created_at, c.id limit $1`,
    [limit, tries, closed],
  );
  if (!forRun) return rows.map((c) => without(c, "failed_before"));
  // Those without a failed run come first, so when the first has one, all of them do.
  const batch = rows[0]?.failed_before ? rows.slice(0, 1) : rows.filter((c) => !c.failed_before);
  return batch.map((c) => without(c, "failed_before"));
}

/** A row without the columns that a query added only to sort or choose by. */
function without<T extends object, K extends keyof T>(row: T, ...keys: K[]): Omit<T, K> {
  const out = { ...row };
  for (const key of keys) delete out[key];
  return out;
}

/** Notes once, for the owners, each company that research has been given up on. */
async function reportGivenUp(tries: number) {
  const given = `c.stage = 'new' and c.fit_score is null and ${TRIES} >= $1
    and not exists (select 1 from growth.events e where e.type = 'company.given_up' and e.ref_type = 'company'
                      and e.ref_id = c.id)`;
  if (!(await one(`select 1 from growth.companies c where ${given} limit 1`, [tries]))) return;
  await tx(async (client) => {
    // Looked at again under a lock: the panel and a tick may both have found the same companies.
    await client.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.given_up'))");
    await client.query(
      `insert into growth.events (type, agent, summary, ref_type, ref_id, data)
       select 'company.given_up', 'scout',
         left(c.name, 200) || ' is left out of research from now on: ' || ${TRIES} || ' runs ended without a result for it',
         'company', c.id, jsonb_build_object('domain', c.domain, 'tries', ${TRIES})
       from growth.companies c where ${given}`,
      [tries],
    );
  });
}

/** How long a company that was researched again is left alone, unless a person asks. */
const RESEARCH_AGAIN_DAYS = 30;

/**
 * Researched companies that are worth another look, those a person asked for first. By itself the system looks again
 * only where the present settings ask for something the record does not hold, or no longer hold what set the company
 * aside:
 *
 * - named contacts are on, the country allows a person to be written to, and nobody is on record;
 * - the country's rule asks for a legal form, and none is on record or its page is missing;
 * - the company was below the bar for the fit score, which has been lowered since. While the scout waits for approval
 *   such a company may just as well be waiting for a person, so it is left to them.
 *
 * Whoever may not be written to, or has been, is never on the list, not even on request.
 */
export async function companiesToResearchAgain(
  settings: Settings,
  limit: number,
): Promise<Company[]> {
  const rows = await q<Company & { requested: boolean; people: number }>(
    `select * from (
       select c.*,
         coalesce(c.research_requested_at > coalesce(c.researched_again_at, '-infinity'), false) as requested,
         (select count(*)::int from growth.contacts k where k.company_id = c.id
           -- Somebody whose details were erased counts too, or research would look them up again.
           and (k.full_name is not null or k.purged_at is not null)) as people
       from growth.companies c
       where not c.is_demo and c.outreach_stopped_at is null and not ${COMPANY_LISTED}
         and not exists (
           select 1 from growth.emails e where e.company_id = c.id and e.direction = 'out'
             and (e.status in ('approved', 'sending', 'sent', 'bounced') or e.sent_at is not null))
     ) c
     where c.requested or (c.stage in ('new', 'qualified') and c.fit_score is not null
       and (c.researched_again_at is null or c.researched_again_at < now() - make_interval(days => $1)))
     order by c.requested desc, c.research_requested_at, c.fit_score desc nulls last, c.id`,
    [RESEARCH_AGAIN_DAYS],
  );
  const due = rows.filter((c) => {
    if (c.country && !usableChannel(c.country, settings)) return false;
    return c.requested || lacksSomething(c, c.people, settings);
  });
  return due.slice(0, limit).map((c) => without(c, "requested", "people"));
}

function lacksSomething(c: Company, people: number, settings: Settings): boolean {
  if ((c.fit_score ?? 0) < settings.scout.minFitScore) return false;
  if (c.stage === "new") return settings.agents.scout.autonomy === "auto";
  const rule = recipientRule(null, c.country);
  // Where only a general mailbox may be emailed, a person adds nothing that is needed.
  if (settings.outreach.namedContacts && rule.policy !== "role_only" && people === 0) return true;
  // A form that is on record and is no company's is an answer, and looking again would not change it.
  return Boolean(
    rule.corporateOnly &&
    legalFormProblem(c) &&
    (!c.legal_form?.trim() || isCorporateBody(c.legal_form)),
  );
}

/** A person asks for a company to be researched again; the scout takes it up in its next research run. */
export async function requestResearch(companyId: number): Promise<void> {
  await q(`update growth.companies set research_requested_at = now() where id = $1`, [companyId]);
}

/** Notes that the company has had its second look, whatever came of it. */
export async function markResearchedAgain(companyId: number): Promise<void> {
  await q(`update growth.companies set researched_again_at = now() where id = $1`, [companyId]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Contacts

export interface ContactInput {
  company_id: number;
  full_name?: string | null;
  first_name?: string | null;
  title?: string | null;
  email?: string | null;
  email_kind?: "named" | "role" | null;
  email_source?: string | null;
  email_status?: Contact["email_status"];
  linkedin_url?: string | null;
  country?: string | null;
}

/** What someone who objected is told apart by, and the words for it. A bounce is about an address, not a person. */
const OBJECTED: Partial<Record<ContactStatus, string>> = {
  unsubscribed: "they asked not to be contacted",
  do_not_contact: "they are marked do-not-contact",
  not_interested: "they said they are not interested",
};
const STOPPED: Partial<Record<ContactStatus, string>> = {
  ...OBJECTED,
  bounced: "the address bounced",
};

/** "Zoë  O'Neil" and "zoe o neil" are the same person. Empty when there is no name. */
const personKey = (name: string | null | undefined) =>
  (name ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The part of a LinkedIn address that names the profile, whatever the country's subdomain or the ending. */
const profileKey = (url: string | null | undefined) =>
  url?.match(/linkedin\.com\/(?:in|pub)\/([^/?#]+)/i)?.[1].toLowerCase() ?? "";

export interface UpsertedContact {
  contact: Contact;
  created: boolean;
  /**
   * Why this person or address is not to be contacted, when that is already known. The record then stays as it was and
   * nothing of what was passed in is stored about the person.
   */
  stopped?: string;
}

/**
 * Adds a person or a shared mailbox to a company. A known address is updated, not duplicated, and so is a person who
 * is on record at the company without an address.
 *
 * An objection belongs to the person and not to the fields they were first saved with, so someone who objected is
 * recognised by name or profile at the same company as well, and is not added a second time.
 */
export async function upsertContact(c: ContactInput): Promise<UpsertedContact> {
  const email = c.email ? normalizeEmail(c.email) : null;
  const name = personKey(c.full_name);
  const profile = profileKey(c.linkedin_url);
  const [colleagues, holder, listed] = await Promise.all([
    listContacts(c.company_id),
    email ? getContactByEmail(email) : null,
    email ? isSuppressed(email) : null,
  ]);
  const same = colleagues.filter(
    (k) =>
      (name && personKey(k.full_name) === name) ||
      (profile && profileKey(k.linkedin_url) === profile),
  );

  const objector = same.find((k) => OBJECTED[k.status]);
  if (objector) {
    const stopped = OBJECTED[objector.status]!;
    // An address on record under another name is that colleague's, whatever research says now: they did not object.
    if (holder?.full_name && !same.some((k) => k.id === holder.id) && !STOPPED[holder.status])
      return { contact: objector, created: false, stopped };
    // Their other address, saved earlier without the name, is theirs all the same.
    if (holder && holder.id !== objector.id && !STOPPED[holder.status]) {
      await setContactStatus(holder.id, objector.status);
      return { contact: (await getContact(holder.id))!, created: false, stopped };
    }
    return { contact: holder ?? objector, created: false, stopped };
  }
  if (holder && STOPPED[holder.status])
    return { contact: holder, created: false, stopped: STOPPED[holder.status] };
  if (listed) {
    const stopped = `the address is on the do-not-contact list (${listed})`;
    if (holder) return { contact: holder, created: false, stopped };
    // The list may be all that is left of someone who was erased: only the address is stored again, not the person.
    const row = await one<Contact>(
      `insert into growth.contacts (company_id, email, email_kind, email_status, status)
       values ($1, $2, $3, $4, $5) on conflict (email) do update set updated_at = now() returning *`,
      [
        c.company_id,
        email,
        c.email_kind ?? null,
        listed === "bounced" ? "bounced" : (c.email_status ?? "unverified"),
        listed === "bounced" || listed === "unsubscribed" ? listed : "do_not_contact",
      ],
    );
    return { contact: row!, created: true, stopped };
  }

  const first = c.first_name?.trim() || c.full_name?.trim().split(/\s+/)[0] || null;
  const params = [
    c.company_id,
    c.full_name?.trim() || null,
    first,
    c.title?.trim() || null,
    email,
    c.email_kind ?? null,
    c.email_source || null,
    c.email_status ?? "unverified",
    c.linkedin_url || null,
    c.country ? c.country.toUpperCase().slice(0, 2) : null,
  ];
  // Someone known without an address gets the one that was found now; without a new address, any record of theirs will do.
  // The same profile under two different names is taken for a slip of research, and the two stay apart.
  const alike = same.filter((k) => !name || !k.full_name || personKey(k.full_name) === name);
  const known = holder
    ? undefined
    : (alike.find((k) => !k.email) ?? (email ? undefined : alike[0]));
  if (known) {
    const row = await one<Contact>(
      `update growth.contacts set
         full_name = coalesce(full_name, $2), first_name = coalesce(first_name, $3), title = coalesce($4, title),
         email = coalesce(email, $5), email_kind = coalesce(email_kind, $6), email_source = coalesce(email_source, $7),
         email_status = case when email is null and $5::text is not null then $8 else email_status end,
         linkedin_url = coalesce(linkedin_url, $9), country = coalesce($10, country), updated_at = now()
       where id = $1 returning *`,
      [known.id, ...params.slice(1)],
    );
    return { contact: row!, created: false };
  }
  const row = await one<Contact & { created: boolean }>(
    `insert into growth.contacts
       (company_id, full_name, first_name, title, email, email_kind, email_source, email_status, linkedin_url, country)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (email) do update set
       full_name = coalesce(excluded.full_name, growth.contacts.full_name),
       first_name = coalesce(excluded.first_name, growth.contacts.first_name),
       title = coalesce(excluded.title, growth.contacts.title),
       email_source = coalesce(excluded.email_source, growth.contacts.email_source),
       linkedin_url = coalesce(excluded.linkedin_url, growth.contacts.linkedin_url),
       country = coalesce(excluded.country, growth.contacts.country),
       updated_at = now()
     returning *, (xmax = 0) as created`,
    params,
  );
  const { created, ...contact } = row!;
  return { contact: contact as Contact, created };
}

export function getContact(id: number) {
  return one<Contact>(`select * from growth.contacts where id = $1`, [id]);
}

export function getContactByEmail(email: string) {
  return one<Contact>(`select * from growth.contacts where email = $1`, [normalizeEmail(email)]);
}

export function listContacts(companyId: number) {
  return q<Contact>(`select * from growth.contacts where company_id = $1 order by id`, [companyId]);
}

export async function setContactStatus(id: number, status: ContactStatus) {
  await q(
    `update growth.contacts set status = $2, updated_at = now(),
       next_step_at = case when $2 in ('new', 'in_sequence') then next_step_at else null end
     where id = $1`,
    [id, status],
  );
}

export async function setEmailStatus(id: number, status: Contact["email_status"]) {
  await q(`update growth.contacts set email_status = $2, updated_at = now() where id = $1`, [
    id,
    status,
  ]);
}

export async function postponeContact(id: number, days: number) {
  await q(
    `update growth.contacts set next_step_at = greatest(coalesce(next_step_at, now()), now()) + make_interval(days => $2),
       updated_at = now() where id = $1 and status = 'in_sequence'`,
    [id, days],
  );
}

/** The same for someone never written to: next_step_at then says when they may be offered to the outreach agent again. */
export async function postponeNewContact(id: number, days: number) {
  await q(
    `update growth.contacts set next_step_at = now() + make_interval(days => $2), updated_at = now()
     where id = $1 and status = 'new'`,
    [id, days],
  );
}

/**
 * How many people at a company have been written to, or have an approved message waiting to go. A draft nobody has
 * approved does not count: it may never go, and at send time it would cancel a colleague's approved first email. Nor
 * does a bounce, which reached nobody. With `drafts`, people with a message waiting for approval count as well: that
 * is the number to go by when deciding whether to write one more draft.
 */
export async function contactedAtCompany(
  companyId: number,
  exceptContactId?: number,
  o: { drafts?: boolean } = {},
): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(distinct e.contact_id)::int as n from growth.emails e
     where e.company_id = $1 and e.direction = 'out' and ($2::int is null or e.contact_id <> $2)
       -- A failed email with a time of sending was interrupted, and may have arrived: see sender.ts.
       and (e.status in ('approved', 'sending', 'sent') or (e.status = 'failed' and e.sent_at is not null)
         or ($3::boolean and e.status = 'pending_approval'))`,
    [companyId, exceptContactId ?? null, o.drafts ?? false],
  );
  return row?.n ?? 0;
}

export interface Target {
  contact: Contact;
  company: Company;
}

/** Pairs each person with their company. */
async function withCompanies(contacts: Contact[]): Promise<Target[]> {
  if (!contacts.length) return [];
  const companies = await q<Company>(`select * from growth.companies where id = any($1)`, [
    [...new Set(contacts.map((k) => k.company_id))],
  ]);
  const byId = new Map(companies.map((c) => [c.id, c]));
  return contacts.flatMap((contact) => {
    const company = byId.get(contact.company_id);
    return company ? [{ contact, company }] : [];
  });
}

/** People who have never been written to, at companies that passed the fit bar, best fit first. */
export async function contactsForFirstTouch(minFit: number, limit: number): Promise<Target[]> {
  return withCompanies(
    await q<Contact>(
      `select k.* from growth.contacts k join growth.companies c on c.id = k.company_id
       where k.status = 'new' and k.email is not null and k.email_status not in ('invalid', 'bounced')
         and c.stage in ('qualified', 'contacted') and coalesce(c.fit_score, 0) >= $1
         and c.outreach_stopped_at is null
         and not exists (select 1 from growth.emails e where e.contact_id = k.id and e.direction = 'out'
                           and e.status not in ('rejected', 'cancelled'))
       order by c.fit_score desc nulls last, k.id limit $2`,
      [minFit, limit],
    ),
  );
}

/**
 * People whose next follow-up is due and who have no message drafted or waiting. Nor is anyone listed who has an email
 * for this very step, such as one that failed: createOutbound refuses a second, so the draft would be paid for in vain.
 */
export async function contactsForFollowUp(limit: number): Promise<Target[]> {
  return withCompanies(
    await q<Contact>(
      `select k.* from growth.contacts k join growth.companies c on c.id = k.company_id
       where k.status = 'in_sequence' and c.outreach_stopped_at is null
         and k.next_step_at is not null and k.next_step_at <= now()
         and not exists (select 1 from growth.emails e where e.contact_id = k.id and e.direction = 'out'
                           and (e.status in ('draft', 'blocked', 'pending_approval', 'approved', 'sending')
                             or (e.kind = 'sequence' and e.step = k.sequence_step
                               and e.status not in ('rejected', 'cancelled'))))
       order by k.next_step_at, k.id limit $1`,
      [limit],
    ),
  );
}

/** People with no usable address but a LinkedIn profile: a person sends them a note by hand. */
export async function contactsForLinkedIn(minFit: number, limit: number): Promise<Target[]> {
  return withCompanies(
    await q<Contact>(
      `select k.* from growth.contacts k join growth.companies c on c.id = k.company_id
       where k.status = 'new' and k.email is null and k.linkedin_url is not null
         and c.stage in ('qualified', 'contacted') and coalesce(c.fit_score, 0) >= $1
         and c.outreach_stopped_at is null
         and not exists (select 1 from growth.handoffs h where h.contact_id = k.id)
       order by c.fit_score desc nulls last, k.id limit $2`,
      [minFit, limit],
    ),
  );
}

/**
 * Ends the sequences of everyone else at a company, because one person there has answered. Their unsent emails are
 * withdrawn; an answer drafted to someone who wrote to us is not part of a sequence and stays. Returns who was
 * stopped, with the status they had, so that a person can see what to take up again.
 */
export async function stopColleagues(
  companyId: number,
  exceptContactId: number,
  reason: string,
): Promise<{ contacts: { id: number; was: ContactStatus }[]; emails: number }> {
  return tx(async (client) => {
    const { rows } = await client.query<{ id: number; was: ContactStatus }>(
      `with before as (
         select id, status from growth.contacts
         where company_id = $1 and id <> $2 and status in ('new', 'queued', 'in_sequence') for update)
       update growth.contacts k set status = 'finished', next_step_at = null, updated_at = now()
       from before where k.id = before.id returning k.id, before.status as was`,
      [companyId, exceptContactId],
    );
    const { rowCount } = await client.query(
      `update growth.emails set status = 'cancelled', reject_reason = $3, updated_at = now()
       where company_id = $1 and contact_id <> $2 and direction = 'out' and kind = 'sequence'
         and status in ('draft', 'blocked', 'pending_approval', 'approved')`,
      [companyId, exceptContactId, reason],
    );
    return { contacts: rows.sort((a, b) => a.id - b.id), emails: rowCount ?? 0 };
  });
}

/** Puts a person back into their sequence after a pause (an out-of-office note read as a reply). */
export async function resumeSequence(id: number, days: number) {
  await q(
    `update growth.contacts set status = 'in_sequence', next_step_at = now() + make_interval(days => $2),
       updated_at = now() where id = $1 and status = 'replied'`,
    [id, days],
  );
}

/**
 * Notes when a person who asked for "later" may be written to again. The sequence stays stopped: the date is for a
 * person to act on, and postponeContact does not apply because it only moves someone who is still in a sequence.
 * Someone who was interested and now says "later" is no longer counted as interested. After a no, no date is noted.
 */
export async function setComeBackDate(id: number, days: number): Promise<Date | null> {
  const row = await one<{ next_step_at: Date }>(
    `update growth.contacts set status = 'replied', next_step_at = now() + make_interval(days => $2),
       updated_at = now()
     where id = $1 and status in ('replied', 'interested') returning next_step_at`,
    [id, days],
  );
  return row?.next_step_at ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Suppressions: addresses and domains that must never be written to again.

/**
 * Adds an entry. The list keeps the first reason, with one exception: an entry a person made can be taken off again,
 * so when the address opts out, bounces or complains afterwards, that reason takes its place and the entry stays. It
 * then carries the date of the opt-out, by which opt-outs are counted.
 */
export async function suppress(
  kind: "email" | "domain",
  value: string,
  reason: string,
  note?: string,
) {
  const v = kind === "email" ? normalizeEmail(value) : normalizeDomain(value);
  if (!v) return;
  await q(
    `insert into growth.suppressions (kind, value, reason, note) values ($1, $2, $3, $4)
     on conflict (kind, value) do update set reason = excluded.reason, note = excluded.note, created_at = now()
       where growth.suppressions.reason = 'manual' and excluded.reason <> 'manual'`,
    [kind, v, reason, note ?? null],
  );
}

/** Takes an entry off the list. Only one that a person made; false when it is another kind, or gone already. */
export async function unsuppress(id: number): Promise<boolean> {
  const rows = await q(
    `delete from growth.suppressions where id = $1 and reason = 'manual' returning id`,
    [id],
  );
  return rows.length > 0;
}

/**
 * Why an address must not be written to, or null. An entry for a domain covers the domains below it. With the domain
 * of the company the address belongs to, an entry for that covers the address too: a company on record as
 * eu.example.com may publish an address at example.com.
 */
export async function isSuppressed(email: string, companyDomain?: string): Promise<string | null> {
  const e = normalizeEmail(email);
  const row = await one<{ reason: string }>(
    `select reason from growth.suppressions
     where (kind = 'email' and value = $1)
       or (kind = 'domain' and (${domainCovered("value", "$2::text")} or ${domainCovered("value", "$3::text")}))
     order by id limit 1`,
    [e, emailDomain(e), companyDomain ? normalizeDomain(companyDomain) : ""],
  );
  return row?.reason ?? null;
}

export interface Suppression {
  id: number;
  kind: "email" | "domain";
  value: string;
  reason: string;
  note: string | null;
  created_at: Date;
}

export function listSuppressions(limit = 200) {
  return q<Suppression>(
    `select * from growth.suppressions order by created_at desc, id desc limit $1`,
    [limit],
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Campaigns: one per segment and offer, so results can be compared.

export async function ensureCampaign(
  segment: string,
  offer: Offer,
  name: string,
): Promise<Campaign> {
  const row = await one<Campaign>(
    `insert into growth.campaigns (name, segment, offer) values ($1, $2, $3)
     on conflict (segment, offer) do update set updated_at = growth.campaigns.updated_at returning *`,
    [name, segment, offer],
  );
  return row!;
}
