import "server-only";
import { regionOf } from "@/lib/growth/compliance-rules";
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

/**
 * Adds a company, or fills in what is new on one already known by its domain. A known company keeps its stage and
 * notes; research fields are replaced only by non-empty values, and signals are added to the ones already held.
 */
export async function upsertCompany(
  c: CompanyInput,
): Promise<{ company: Company; created: boolean }> {
  const domain = normalizeDomain(c.domain);
  if (!domain) throw new Error(`"${c.domain}" is not a domain`);
  const country = c.country ? c.country.toUpperCase().slice(0, 2) : null;
  const row = await one<Company & { created: boolean }>(
    `insert into growth.companies
       (name, domain, website, country, region, city, industry, size, summary, segment, signals, fit_score,
        fit_reason, source, source_url, is_demo, legal_form, legal_form_source, stage)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16,
        $18, $19, case when $17::boolean then 'qualified' else 'new' end)
     on conflict (domain) do update set
       name = excluded.name,
       website = coalesce(excluded.website, growth.companies.website),
       country = coalesce(excluded.country, growth.companies.country),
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
     returning *, (xmax = 0) as created`,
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
      c.legal_form?.trim() || null,
      c.legal_form_source?.trim() || null,
    ],
  );
  const { created, ...company } = row!;
  return { company: company as Company, created };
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

/**
 * The same, without the companies that enough research runs have been given and left unsaved. They would otherwise
 * come first in every run, and the scout would never get back to looking for new companies.
 */
export function companiesLeftToEnrich(limit: number, tries = 3) {
  return q<Company>(
    `select * from growth.companies c
     where c.stage = 'new' and c.fit_score is null
       and (select count(*) from growth.runs r where r.agent = 'scout' and r.kind = 'enrich'
              and r.status in ('ok', 'stopped') and r.input->'companies' ? c.domain) < $2
     order by c.created_at, c.id limit $1`,
    [limit, tries],
  );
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

/** Adds a person or a shared mailbox to a company. A known address is updated, not duplicated. */
export async function upsertContact(
  c: ContactInput,
): Promise<{ contact: Contact; created: boolean }> {
  const email = c.email ? normalizeEmail(c.email) : null;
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
  if (!email) {
    const existing = await one<Contact>(
      `select * from growth.contacts where company_id = $1 and email is null and lower(full_name) = lower($2)`,
      [c.company_id, c.full_name ?? ""],
    );
    if (existing) return { contact: existing, created: false };
    const row = await one<Contact>(
      `insert into growth.contacts
         (company_id, full_name, first_name, title, email, email_kind, email_source, email_status, linkedin_url, country)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      params,
    );
    return { contact: row!, created: true };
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
         and not exists (select 1 from growth.emails e where e.contact_id = k.id and e.direction = 'out'
                           and e.status not in ('rejected', 'cancelled'))
       order by c.fit_score desc nulls last, k.id limit $2`,
      [minFit, limit],
    ),
  );
}

/** People whose next follow-up is due and who have no message drafted or waiting for it. */
export async function contactsForFollowUp(limit: number): Promise<Target[]> {
  return withCompanies(
    await q<Contact>(
      `select k.* from growth.contacts k
       where k.status = 'in_sequence' and k.next_step_at is not null and k.next_step_at <= now()
         and not exists (select 1 from growth.emails e where e.contact_id = k.id and e.direction = 'out'
                           and e.status in ('draft', 'blocked', 'pending_approval', 'approved', 'sending'))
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
     on conflict (kind, value) do nothing`,
    [kind, v, reason, note ?? null],
  );
}

export async function unsuppress(id: number) {
  await q(`delete from growth.suppressions where id = $1`, [id]);
}

export async function isSuppressed(email: string): Promise<string | null> {
  const e = normalizeEmail(email);
  const row = await one<{ reason: string }>(
    `select reason from growth.suppressions
     where (kind = 'email' and value = $1) or (kind = 'domain' and ${domainCovered("value", "$2::text")})
     order by id limit 1`,
    [e, emailDomain(e)],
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
