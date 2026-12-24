import "server-only";
import { z } from "zod";
import { legalFormProblem } from "@/lib/growth/compliance";
import { FREE_MAIL, mailboxKind, recipientRule } from "@/lib/growth/compliance-rules";
import type { Segment, Settings } from "@/lib/growth/settings";
import type { Company } from "@/lib/growth/types";
import { acceptsMail, findEmail, hasEmailFinder } from "../enrich";
import { defineTool, ToolError, type ToolDef } from "../llm/tools";
import {
  getCompany,
  knownDomains,
  listContacts,
  normalizeDomain,
  upsertCompany,
  upsertContact,
} from "../store/crm";
import { logEvent } from "../store/runs";
import {
  approachFor,
  CLOSING,
  enabledSegments,
  factsBlock,
  json,
  learnedBlock,
  segmentBlock,
  today,
  UNTRUSTED,
  type Approach,
  type RunPlan,
} from "./shared";

const signal = z.object({
  type: z.enum(["funding", "hiring", "leadership", "launch", "programme", "client_win", "other"]),
  detail: z
    .string()
    .describe("What happened, in one sentence, with the figure or role as the page reports it."),
  url: z.string().describe("The page that reports it."),
  date: z
    .string()
    .nullable()
    .describe("YYYY-MM-DD or YYYY-MM, or null when the page gives no date."),
});

const knownCompanies = defineTool({
  name: "known_companies",
  description:
    "Checks which company domains are already in the pipeline or must not be contacted. Call it with the domains you are considering before researching them in depth, so you do not repeat work.",
  input: z.object({
    domains: z.array(z.string()).describe("Company website domains, such as example.com."),
  }),
  async run({ domains }) {
    const { known, suppressed } = await knownDomains(domains.slice(0, 40));
    return { already_in_pipeline: known, do_not_contact: suppressed };
  },
});

/** What contact details are of use at a company, once it is known how people there may be approached. */
function lookFor(email: Approach["email"], named: boolean): string {
  if (!named) {
    return email === "none"
      ? "Nothing. Nobody at this company can be written to, so save no contact."
      : "The company's general mailbox, such as info@ or hello@, as published on its own site. Record no person.";
  }
  if (email === "named")
    return "One or two decision-makers, with a business address if one is published.";
  if (email === "role_only") {
    return "The company's published general mailbox (save it as a contact with no name), and one or two decision-makers by name and LinkedIn URL without an address.";
  }
  return "One or two decision-makers by name, title and LinkedIn URL. Do not look for email addresses.";
}

const saveCompany = defineTool({
  name: "save_company",
  description:
    "Saves a company you have researched, or adds to one already saved (matched by domain). Save each company as soon as you have its evidence. Returns the company id and how people in its country may be approached, which tells you what kind of contact to look for.",
  input: z.object({
    name: z.string(),
    domain: z.string().describe("The company's own website domain, such as example.com."),
    country: z
      .string()
      .describe("Headquarters country as an ISO 3166-1 alpha-2 code, such as GB, US, AE."),
    city: z.string().nullable(),
    industry: z.string().describe("A short label, such as Fintech or Logistics software."),
    size: z.enum(["11-50", "51-200", "201-500", "501-1000", "1001-5000", "unknown"]),
    legal_form: z
      .string()
      .nullable()
      .describe(
        "The legal form as the source states it, such as Ltd, PLC, LLP, GmbH or sole trader. Null when you have not read it anywhere.",
      ),
    legal_form_source: z
      .string()
      .nullable()
      .describe(
        "The page that states the legal form: the company's legal notice or footer, or its entry in the public register. Required with legal_form.",
      ),
    segment: z.string().describe("The key of the segment it belongs to."),
    summary: z
      .string()
      .describe(
        "Two sentences: what the company does, and why it may need engineering capacity now.",
      ),
    signals: z.array(signal).describe("The public evidence of need, newest first. At least one."),
    fit_score: z.number().describe("0 to 100, by the scoring guide."),
    fit_reason: z.string().describe("One sentence explaining the score."),
    source_url: z.string().describe("The main page that supports this entry."),
  }),
  async run(input, ctx) {
    const domain = normalizeDomain(input.domain);
    if (!domain) throw new ToolError(`"${input.domain}" is not a website domain.`);
    if (FREE_MAIL.has(domain))
      throw new ToolError(`${domain} is a mail provider, not a company's own domain.`);
    if (!/^[A-Za-z]{2}$/.test(input.country))
      throw new ToolError("country must be a two-letter ISO code.");
    if (!input.signals.length)
      throw new ToolError("Give at least one signal with the page that reports it.");
    for (const s of input.signals) {
      if (!/^https?:\/\/\S+\.\S+/.test(s.url))
        throw new ToolError(
          `The signal "${s.detail.slice(0, 60)}" needs the URL of the page that reports it.`,
        );
    }
    const legalForm = input.legal_form?.trim() || null;
    const legalSource = legalForm ? input.legal_form_source?.trim() || null : null;
    if (legalForm && !/^https?:\/\/\S+\.\S+/.test(legalSource ?? "")) {
      throw new ToolError(
        "legal_form needs legal_form_source: the URL of the page that states it. If you have not read it on a page, leave both null.",
      );
    }
    const segments = enabledSegments(ctx.settings);
    if (!segments.some((s) => s.key === input.segment)) {
      throw new ToolError(
        `Unknown segment "${input.segment}". Use one of: ${segments.map((s) => s.key).join(", ")}.`,
      );
    }
    const { suppressed } = await knownDomains([domain]);
    if (suppressed.length)
      throw new ToolError(`${domain} is on the do-not-contact list. Leave it out.`);

    const score = Math.round(Math.min(100, Math.max(0, input.fit_score)));
    const qualifies =
      score >= ctx.settings.scout.minFitScore && ctx.settings.agents.scout.autonomy === "auto";
    const { company, created } = await upsertCompany({
      ...input,
      domain,
      legal_form: legalForm,
      legal_form_source: legalSource,
      fit_score: score,
      signals: input.signals.slice(0, 6),
      source: `scout run ${ctx.runId}`,
      qualify: qualifies,
    });
    ctx.bump(created ? "companies_added" : "companies_updated");
    if (created) {
      await logEvent(
        "company.found",
        `${company.name} (${company.country ?? "?"}, fit ${score}): ${input.fit_reason}`.slice(
          0,
          300,
        ),
        {
          agent: "scout",
          refType: "company",
          refId: company.id,
        },
      );
    }
    const approach = approachFor(company.country, { settings: ctx.settings });
    const missing = recipientRule(null, company.country).corporateOnly
      ? legalFormProblem(company)
      : null;
    return {
      company_id: company.id,
      created,
      stage: company.stage,
      approach: approach.note,
      look_for: lookFor(approach.email, ctx.settings.outreach.namedContacts),
      ...(missing
        ? {
            legal_form_needed: `Nobody at this company may be emailed yet: ${missing}. If you can find the page, save the company again with legal_form and legal_form_source.`,
          }
        : {}),
    };
  },
});

/** The checks an address has to pass before it is looked at any closer. Returns its domain. */
function checkAddress(email: string, source: string | null, company: Company): string {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new ToolError(`"${email}" is not an email address.`);
  const domain = email.split("@")[1];
  if (FREE_MAIL.has(domain))
    throw new ToolError("That is a personal mailbox. Only company addresses are recorded.");
  if (
    domain !== company.domain &&
    !domain.endsWith(`.${company.domain}`) &&
    !company.domain.endsWith(`.${domain}`)
  ) {
    throw new ToolError(
      `The address is on ${domain}, but the company's domain is ${company.domain}. Record only addresses on the company's own domain.`,
    );
  }
  if (!source || !/^https?:\/\/\S+\.\S+/.test(source)) {
    throw new ToolError(
      "An address needs email_source_url: the public page where it is published. Without one it cannot be recorded.",
    );
  }
  if (mailboxKind(email) === "functional") {
    throw new ToolError(
      `${email} exists for another purpose, so no sales message may go there. Look for a general mailbox such as info@ or hello@; if none is published, leave the address out.`,
    );
  }
  return domain;
}

async function companyWithRoom(id: number): Promise<Company> {
  const company = await getCompany(id);
  if (!company) throw new ToolError(`There is no company with id ${id}. Save the company first.`);
  if ((await listContacts(company.id)).length >= 6)
    throw new ToolError("This company already has six contacts. That is enough.");
  return company;
}

const INVALID_NOTE = "The address's domain does not accept mail; it is marked invalid.";

/**
 * save_contact while named people are switched off (settings.outreach.namedContacts). It has no field for a name, a
 * title or a profile, so a person cannot be recorded even by a model that has misread its rules.
 */
const saveMailbox = defineTool({
  name: "save_contact",
  description:
    "Saves a company's general mailbox, such as info@ or hello@, with the URL of the public page it appears on. The address decides: jobs@, support@, press@ and the like, and any address that could be a person's, are refused. No person is recorded, by name, title or profile.",
  input: z.object({
    company_id: z.number(),
    email: z
      .string()
      .describe("The general mailbox, exactly as published. Never one you assume exists."),
    email_source_url: z.string().describe("The page where the address is published."),
    country: z
      .string()
      .nullable()
      .describe(
        "ISO code of the country of the office the mailbox belongs to, if it differs from the company's.",
      ),
  }),
  async run(input, ctx) {
    const company = await companyWithRoom(input.company_id);
    const email = input.email.trim().toLowerCase();
    const domain = checkAddress(email, input.email_source_url, company);
    if (mailboxKind(email) !== "general") {
      throw new ToolError(
        "That is not a general mailbox the system knows, so it counts as a person's address and is not stored. Look for one such as info@, hello@ or sales@; if none is published, save no contact.",
      );
    }
    const approach = approachFor(input.country ?? company.country, {
      settings: ctx.settings,
      company: company.country,
    });
    if (approach.email === "none")
      throw new ToolError(`Not stored. ${approach.note} Save no contact for this company.`);
    const invalid = !(await acceptsMail(domain));
    const { contact, created } = await upsertContact({
      company_id: company.id,
      email,
      email_kind: "role",
      email_source: input.email_source_url,
      email_status: invalid ? "invalid" : "unverified",
      country: input.country,
    });
    if (created) ctx.bump("contacts_added");
    return {
      contact_id: contact.id,
      created,
      email_recorded: true,
      note: invalid ? INVALID_NOTE : undefined,
    };
  },
});

/** save_contact while named people are switched on: the country table decides what is kept. */
const saveContact = defineTool({
  name: "save_contact",
  description:
    "Saves a person, or a company's general mailbox, at a saved company. Business details only. An email address is accepted only with the URL of the public page it appears on; leave it null otherwise, never construct one from a pattern.",
  input: z.object({
    company_id: z.number(),
    full_name: z.string().nullable().describe("Null for a general mailbox such as info@."),
    title: z.string().nullable().describe("Job title as published."),
    email: z.string().nullable(),
    email_source_url: z
      .string()
      .nullable()
      .describe("The page where the address is published. Required with email."),
    linkedin_url: z
      .string()
      .nullable()
      .describe("Only if a search result shows it. Do not open LinkedIn."),
    country: z
      .string()
      .nullable()
      .describe("ISO code of the country the person works in, if it differs from the company's."),
  }),
  async run(input, ctx) {
    if (!ctx.settings.outreach.namedContacts) {
      throw new ToolError("Named people are not recorded at present. Save no contact.");
    }
    if (!input.full_name && !input.email) throw new ToolError("Give a name, an address, or both.");
    if (
      input.linkedin_url &&
      !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#]+/i.test(input.linkedin_url)
    ) {
      throw new ToolError(
        "linkedin_url must be a profile link of the form https://www.linkedin.com/in/name.",
      );
    }
    const company = await companyWithRoom(input.company_id);

    let email = input.email?.trim().toLowerCase() || null;
    let kind: "named" | "role" | null = null;
    let status: "unverified" | "invalid" = "unverified";
    if (email) {
      const domain = checkAddress(email, input.email_source_url, company);
      kind = mailboxKind(email) === "general" ? "role" : "named";
      if (kind === "named" && !input.full_name) {
        throw new ToolError(
          "That is not a general mailbox the system knows, so it counts as a person's address. Give the person's name as published, or leave the address out.",
        );
      }
      const approach = approachFor(input.country ?? company.country, {
        settings: ctx.settings,
        company: company.country,
      });
      if (approach.email === "none" || (approach.email === "role_only" && kind === "named")) {
        if (!input.full_name) throw new ToolError(`Not stored. ${approach.note}`);
        // The person is kept for a connection request sent by hand; the address is not stored at all.
        email = null;
        kind = null;
      } else if (!(await acceptsMail(domain))) {
        status = "invalid";
      }
    }

    const { contact, created } = await upsertContact({
      company_id: company.id,
      full_name: input.full_name,
      title: input.title,
      email,
      email_kind: kind,
      email_source: email ? input.email_source_url : null,
      email_status: status,
      linkedin_url: input.linkedin_url,
      country: input.country,
    });
    if (created) ctx.bump("contacts_added");
    return {
      contact_id: contact.id,
      created,
      email_recorded: Boolean(contact.email),
      note:
        input.email && !email
          ? "The address was not stored: email is not an allowed way to approach people in this country."
          : status === "invalid"
            ? INVALID_NOTE
            : undefined,
    };
  },
});

const findEmailTool = defineTool({
  name: "find_email",
  description:
    "Looks up the business address of a named person at a saved company in an index of publicly published addresses. Use it when the company's own pages do not show one. Returns nothing when none is known.",
  input: z.object({ company_id: z.number(), first_name: z.string(), last_name: z.string() }),
  async run({ company_id, first_name, last_name }, ctx) {
    const company = await getCompany(company_id);
    if (!company) throw new ToolError(`There is no company with id ${company_id}.`);
    if (approachFor(company.country, { settings: ctx.settings }).email !== "named") {
      return {
        found: false,
        note: "Named people at this company are not emailed; no lookup was made.",
      };
    }
    const hit = await findEmail(company.domain, first_name, last_name);
    if (!hit || hit.score < 70) return { found: false };
    return {
      found: true,
      email: hit.email,
      email_source_url: hit.source,
      confidence: hit.score,
      status: hit.status,
    };
  },
});

export function scoutTools(settings: Settings): ToolDef[] {
  if (!settings.outreach.namedContacts) return [knownCompanies, saveCompany, saveMailbox];
  return [knownCompanies, saveCompany, saveContact, ...(hasEmailFinder() ? [findEmailTool] : [])];
}

async function system(settings: Settings): Promise<string> {
  const segments = enabledSegments(settings);
  const named = settings.outreach.namedContacts;
  return [
    `You are the scout on Linwerk's growth team. You find companies that are likely to need Linwerk's engineers in the next few months and ${named ? "the people there who would decide" : "the general mailbox each of them publishes"}, and you record them with evidence, so that a colleague can write to each of them about something true and specific.`,
    factsBlock(settings),
    `## Who to look for\n${segments.map((s) => segmentBlock(s, settings)).join("\n\n")}`,
    `## Scoring fit (0 to 100)
- 80 to 100: a dated signal from the last three months, the right size for the segment, a stack or problem Linwerk works in, and ${named ? "a decision-maker you could name" : "a need whose owner there you could name by role"}.
- ${settings.scout.minFitScore} to 79: the profile fits, but the signal is older, indirect or single.
- Below ${settings.scout.minFitScore}: not worth contacting. Save it only if the research is already done; nobody will write to it.
Size matters in both directions: under about 20 people there is rarely a budget, and a company with thousands of engineers of its own buys differently.`,
    `## Rules, and why they exist
- Record only what a public page says, with that page's URL. Your signal will be quoted back to the prospect in an email; a detail that is invented, out of date or about a different company with a similar name ends the conversation and costs Linwerk its name. If two sources disagree, record the more cautious reading.
${
  named
    ? `- People: business details only. That means name, job title, a company email address when the company or the person has published it for business contact, and a LinkedIn profile URL when a search result shows it. Do not open LinkedIn or any page that needs a login, do not build an address from a pattern such as first.last@, and do not record private addresses, phone numbers, or anything about a person's life outside work. Privacy law lets a business be approached about its business from sources we can name; it does not cover guessing or scraping.`
    : `- People: none. Record no one's name, job title, email address or profile, in a contact, a summary or a signal; where a page is about a person, such as a new CTO, record the role and the event. Georgia's data protection law may require a person's consent before their details are used for marketing, even when they are public and wherever the person lives, so until a lawyer has answered that, Linwerk writes to companies and not to people. The decision-makers listed above tell you which department a need belongs to; do not look them up.
- Contacts: the general mailbox the company publishes for enquiries, such as info@, hello@, contact@ or sales@, with the page it stands on. An address for another purpose (jobs, press, support, billing, privacy) was not published for business offers and is refused, and so is any address that could be a person's. Do not assume that info@ exists: an address nobody published may reach no one, or the wrong person. A company without a published general mailbox is saved without a contact.`
}
- Legal form: for a company in the United Kingdom, record its legal form and the page that states it. UK law allows email without consent to companies, LLPs and public bodies but not to sole traders and ordinary partnerships, even at a business address, so without this nobody there can be written to. A company must state its registered name and number on its site, usually in the footer, the legal notice, the terms or the privacy page; if they are not there, its entry in the public register (Companies House) shows the form. A trading name says nothing about the form, so do not infer it. In other countries record it when you come across it.
- Which contact details are useful depends on the country, because the law on unsolicited email does. The save_company tool tells you what to look for in that company's country. Follow it.
- Leave out: recruiters, companies whose main business is selling outsourced engineers from low-cost regions (they are competitors), public bodies that buy only by tender, and anything in gambling, adult content, weapons or token speculation.
- ${UNTRUSTED}`,
    `## How to work
Search for the signals, not for lists of companies: funding announcements, engineering job posts, leadership changes, launch and migration news, each for the regions and the kind of company described above. Check candidates with known_companies before spending effort on them. Open the company's own site to confirm what it does and where it is. Save each company as soon as its evidence is in hand, then ${named ? "its contacts" : "its general mailbox"}: a run can be cut off at any moment and saved work is kept. A few well-evidenced companies are worth more than many thin ones.

${CLOSING}`,
    await learnedBlock("scout"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** A run that looks for new companies in one segment. */
export async function prospectRun(settings: Settings, segment: Segment): Promise<RunPlan> {
  const regions = segment.regions.filter((r) => settings.regions[r]);
  return {
    agent: "scout",
    kind: "prospect",
    title: `Find companies: ${segment.name}`,
    system: await system(settings),
    task: `Today is ${today(settings.timezone)}.

Find up to ${settings.scout.companiesPerRun} new companies for the segment "${segment.key}" (${segment.name}) in these regions: ${regions.join(", ")}. For each, save the company with its signals, then ${settings.outreach.namedContacts ? "the contacts" : "the general mailbox"} the tool asks for. Prefer signals from the last 90 days.`,
    tools: scoutTools(settings),
    web: { searches: 6, fetches: 4, maxSearchesPerRun: 36 },
    maxTurns: 40,
    settings,
    input: { segment: segment.key, regions },
  };
}

/** A run that researches companies already in the pipeline without a score (an imported list). */
export async function enrichRun(settings: Settings, companies: Company[]): Promise<RunPlan> {
  return {
    agent: "scout",
    kind: "enrich",
    title: `Research ${companies.length} imported companies`,
    system: await system(settings),
    task: `Today is ${today(settings.timezone)}.

These companies are in the pipeline from an imported list, without research. For each one: confirm on its own website what it does and where it is based, check whether the recorded signal is real and look for a newer one, then save it again with save_company (same domain) with a fit score and reason, and save ${settings.outreach.namedContacts ? "the contacts" : "the general mailbox"} the tool asks for. If a company does not exist, has closed, or does not fit any segment, save it with a fit score below ${settings.scout.minFitScore} and say why.

${json(
  companies.map((c) => ({
    domain: c.domain,
    name: c.name,
    country: c.country,
    segment: c.segment,
    industry: c.industry,
    summary: c.summary,
    signals: c.signals,
  })),
)}`,
    tools: scoutTools(settings),
    web: { searches: 6, fetches: 4, maxSearchesPerRun: 36 },
    maxTurns: 40,
    settings,
    input: { companies: companies.map((c) => c.domain) },
  };
}

/** The first version of the playbook: tactics the coach may revise. The rules above are not in it. */
export const seedPlaybook = `### Where to look, by segment
- scaleup-hiring: funding news of the last six months, by country and by sector, then the company's careers page. Several engineering roles open at once, or one advertised for weeks, turns a funding story into a need.
- agency-overflow: the news pages and case studies of agencies and studios, for newly announced clients, and their job pages, for contractors and freelancers.
- midmarket-modernisation: the trade press of one industry at a time, for programmes that replace or move a core system, and for the appointment of a new CIO or head of digital.
- ai-product: product blogs and changelogs that announce an assistant, an agent or document processing, and job posts for the people who would run it in production.
- gulf-digital: regional business news, for new platforms, licences and expansion into another Gulf market, then the company's own site to see who builds for it.

### How to search
- Put the event, the place and the year in the query, and the kind of company rather than a name.
- When a query brings nothing useful, change one thing: the country first, then the event. After two empty tries, move to another kind of signal.
- Prefer the company's own page or an established publication to a directory or a list of top companies. Such lists hold the names every vendor already writes to.

### Judging a signal
- Two independent signals are worth more than one that sounds strong.
- When the only signal is more than six months old, look for a newer one before you save the company.
- Open roles in a stack Linwerk works in count for more than a general hiring page.

### Finding the mailbox
- The contact page comes first, then the footer and the legal notice. Many companies in continental Europe print a general address only in the legal notice.
- When a site shows only a form, look at one more page, such as the terms or the privacy page, and then move on.

### Choosing people, when the rules ask for them
- In a company of up to about 100 people, the founder or the CTO decides. In a larger one the head or VP of engineering usually owns the need, and the CTO approves it.
- In an agency, look for the person who answers for delivery before the managing director.
- A team page, a conference programme or the author line of an engineering article is better evidence of who does the job today than a profile found by job title.

### Writing the record
- The summary says what they sell and to whom, then why they may need engineers now, in words that could be read back to them.
- The detail of a signal names the figure, the role or the product as the page gives it.`;
