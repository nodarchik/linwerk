import "server-only";
import { z } from "zod";
import {
  type Channel,
  closedReason,
  countryCode,
  countryName,
  legalFormProblem,
  usableChannel,
} from "@/lib/growth/compliance";
import {
  COUNTRIES_BY_REGION,
  FREE_MAIL,
  mailboxKind,
  recipientRule,
} from "@/lib/growth/compliance-rules";
import type { Segment, Settings } from "@/lib/growth/settings";
import type { Company, Contact, Region } from "@/lib/growth/types";
import { kvGet, kvSet, one, q } from "../db";
import { acceptsMail, findEmail, hasEmailFinder } from "../enrich";
import { defineTool, type RunCtx, ToolError, type ToolDef } from "../llm/tools";
import {
  companiesToResearchAgain,
  emailDomain,
  getCompany,
  getContactByEmail,
  isSuppressed,
  knownDomains,
  lacksAddress,
  listContacts,
  markResearchedAgain,
  normalizeDomain,
  profileKey,
  relatedToStopped,
  setCompanyStage,
  stoppedCompanyFor,
  upsertCompany,
  upsertContact,
} from "../store/crm";
import { logEvent } from "../store/runs";
import { isKilled } from "../store/settings";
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
    const asked = domains.slice(0, 40);
    const [{ known, suppressed }, related] = await Promise.all([
      knownDomains(asked),
      relatedToStopped(asked),
    ]);
    return {
      already_in_pipeline: known,
      do_not_contact: [...new Set([...suppressed, ...related])],
    };
  },
});

/** What contact details are of use at a company, once it is known how people there may be approached. */
function lookFor(channel: Channel | null, email: Approach["email"], named: boolean): string {
  if (!channel) return "Nothing. Nobody at this company can be written to, so save no contact.";
  if (!named)
    return "The company's general mailbox, such as info@ or hello@, as published on its own site. Record no person.";
  if (email === "named")
    return "One or two decision-makers, with a business address if one is published.";
  if (email === "role_only") {
    return "The company's published general mailbox (save it as a contact with no name), and one or two decision-makers by name and LinkedIn URL without an address.";
  }
  return "One or two decision-makers by name, title and LinkedIn URL. Do not look for email addresses.";
}

const isPage = (url: string | null | undefined) => /^https?:\/\/\S+\.\S+/.test(url?.trim() ?? "");

// ---------------------------------------------------------------------------------------------------------------------
// Personal data in a company's record. A company is kept for good and has no erasure of its own, so what is written
// about a person there would outlive the person's own record and any objection.

const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PROFILE = /linkedin\.com\/(?:in|pub)\//i;

const TITLE =
  "(?:C[A-Z]{1,2}O|[Cc]hief\\s[\\p{L}\\s]{2,30}?[Oo]fficer|(?:[SE]?VP|[Vv]ice [Pp]resident|[Hh]ead|[Dd]irector)(?:\\s(?:of\\s)?(?:[Ee]ngineering|[Tt]echnology|[Pp]roduct|[Dd]ata|[Dd]igital|IT|[Oo]perations|[Dd]elivery))?|[Mm]anaging [Dd]irector|(?:[Cc]o-?)?[Ff]ounder|[Pp]resident)";
const PERSON =
  "\\p{Lu}[\\p{Ll}'’-]+\\p{L}*(?:\\s\\p{Lu}\\.)?(?:\\s(?:van|von|de|der|den|di|da|la|al|el|bin))*\\s\\p{Lu}[\\p{L}'’-]+";
/** "J. Miller". Only behind a title: elsewhere a letter with a full stop is as often no name. */
const INITIALS = "(?:\\p{Lu}\\.\\s){1,2}\\p{Lu}[\\p{L}'’-]+";
const PERSON_BY_TITLE = [
  `(?<![\\p{L}])(?:${TITLE}(?:\\s\\(?|,\\s|:\\s)|[Ff]ounded by\\s)(?<who>${PERSON}|${INITIALS})`,
  `(?<![\\p{L}])(?<who>${PERSON})(?:\\s\\(|,\\s|\\s(?:joins|joined|starts|started|named|appointed|promoted|hired|takes|took|was|is|has|been|as|becomes|became|to|will)\\s)(?:(?:join|joins|joined|become|be|named|appointed|promoted|hired|been|over|as|to|the|a|its|their|new|first|former|interim)\\s)*${TITLE}(?![\\p{L}])`,
  // "Named Omar Al Farsi Chief Digital Officer": nothing but the verb in front tells the name from the title.
  `(?<![\\p{L}])(?:[Nn]amed|[Aa]ppointed|[Pp]romoted|[Hh]ired)\\s(?<who>${PERSON}(?:\\s\\p{Lu}[\\p{L}'’-]+)??)\\s${TITLE}(?![\\p{L}])`,
].map((re) => new RegExp(re, "gu"));

/** Words in capitals that stand next to a job title without being anybody's name. */
const NOT_A_NAME = new Set(
  "ai api app apps architect bank banking business capital chief cloud commerce company corp corporation cto ceo customer data delivery design developer digital director engineer engineering europe experience finance financial founder germany global group gulf head health holding holdings inc india international it kingdom labs lead learning limited logistics london ltd machine manager managing middle ml mobile network officer open operations partner partners payments platform president product project role roles saas sales scientist security senior services software solutions staff states success studio systems team tech technologies technology the united university ventures vice vp".split(
    " ",
  ),
);

/** A job advert puts the city next to the role. Places whose first word is on the list are no person either. */
const PLACE =
  /^(?:(?:new|san|santa|los|las|salt|hong|north|south|east|west|el)\s|(?:abu dhabi|tel aviv|kuala lumpur|cape town|ras al)\b|[nsew]\.\s(?:america|africa|asia|europe|ireland|korea|coast)\b)/;

/** Towns and firms that are written like a first and a last name, and are nobody's. */
const NOBODY = new Set(
  `ann arbor|baton rouge|boca raton|cedar rapids|colorado springs|costa mesa|des moines|fort collins|fort lauderdale|
   fort wayne|fort worth|grand rapids|green bay|jersey city|kansas city|little rock|long beach|menlo park|miami beach|
   mountain view|oklahoma city|orange county|overland park|palo alto|redwood city|silicon valley|sioux falls|
   st. louis|virginia beach|winston-salem|greater manchester|greater london|milton keynes|canary wharf|tunbridge wells|
   buenos aires|costa rica|den haag|the hague|mexico city|petah tikva|quebec city|rio de janeiro|saudi arabia|
   sri lanka|best buy|goldman sachs|morgan stanley|red hat|whole foods`
    .split("|")
    .map((s) => s.trim()),
);
/**
 * An advert in front of "Head of Data, Sample Heights": what follows the role there is where it is. Not when somebody
 * speaks or acts in the same sentence, nor when it tells of a role that is filled: "Four open roles since the new CTO,".
 */
const OPEN_ROLE =
  /(?<!\bno )\b(?:open (?:roles?|positions?|posts?|jobs?)|vacanc(?:y|ies)|careers page lists|job (?:ads?|adverts?|postings?|openings?))\b(?:(?!\b(?:says?|said|by|led|under|to|told|from|with|contact|asks?|the(?! (?:careers?|company|jobs?|web|site|page|us|uk)\b)|new|since|after|is|was|are|hired|hires|names?|filled|closed)\b)[^.!?\n])*$/i;
const ENDS_THERE = /^(?:$|[.;]|,?\s(?:and|or|posted|since|open)\b|,\s[\p{Lu}\d])/u;

/**
 * The first person named by their job in a text, or null. Two words of the company's own name are no person, and neither
 * is its city.
 */
function personIn(text: string, company: string, city: string | null): string | null {
  const own = new Set(company.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  for (const re of PERSON_BY_TITLE) {
    for (const m of text.matchAll(re)) {
      const who = m.groups?.who ?? "";
      const words = who.toLowerCase().split(/[^\p{L}\p{N}]+/u);
      const lower = who.toLowerCase();
      if (PLACE.test(lower) || NOBODY.has(lower) || lower === city?.trim().toLowerCase()) continue;
      const at = m.index + m[0].indexOf(who);
      if (
        /\p{L},\s$/u.test(text.slice(m.index, at)) &&
        OPEN_ROLE.test(text.slice(Math.max(0, m.index - 200), m.index)) &&
        ENDS_THERE.test(text.slice(at + who.length))
      )
        continue;
      if (words.some((w) => NOT_A_NAME.has(w)) || words.every((w) => own.has(w))) continue;
      return who;
    }
  }
  return null;
}

/** Refuses a company's record that says something about a person. */
function noPersonalData(input: CompanyEntry) {
  const texts = [
    input.summary,
    input.fit_reason,
    input.industry,
    ...input.signals.map((s) => s.detail),
  ];
  const links = [
    input.source_url,
    input.legal_form_source ?? "",
    ...input.signals.map((s) => s.url),
  ];
  for (const text of [...texts, ...links]) {
    if (PROFILE.test(text)) {
      throw new ToolError(
        "A company's record may not link to a person's LinkedIn profile. Give the company's own page or a news page that reports the same, or leave it out.",
      );
    }
    const personal = text.match(ADDRESS)?.find((a) => mailboxKind(a) !== "general");
    if (personal && !links.includes(text)) {
      throw new ToolError(
        `A company's record may not hold a person's email address, and "${personal}" is not a general mailbox such as info@. Leave it out.`,
      );
    }
  }
  for (const text of texts) {
    const person = personIn(text, input.name, input.city);
    if (!person) continue;
    throw new ToolError(
      `"${person}" reads like a person's name, and a company's record names nobody: it is kept when the person's own record is erased. Write the role and the event instead, such as "a new CTO started in March". If it is no person, word the sentence so that it does not stand next to a job title.`,
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Recording a company or a contact. The agent's tools and the panel's forms both end here, so that what a person
// enters by hand has passed the same checks. A ToolError is worded for either of them.

export const companyInput = z.object({
  name: z.string(),
  domain: z.string().describe("The company's own website domain, such as example.com."),
  country: z
    .string()
    .nullable()
    .describe(
      "Headquarters country as an ISO 3166-1 alpha-2 code, such as GB, US, AE. Null only for a company already on record whose country you could not confirm: the one on record then stays.",
    ),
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
  segment: z
    .string()
    .nullable()
    .describe(
      "The key of the segment it belongs to. Null only for a company already on record that turned out to fit none and is saved with a low score.",
    ),
  summary: z
    .string()
    .describe(
      "Two sentences: what the company does, and why it may need engineering capacity now.",
    ),
  signals: z
    .array(signal)
    .describe(
      "The public evidence of need, newest first. At least one, except for a company already on record that is saved with a low score.",
    ),
  fit_score: z.number().describe("0 to 100, by the scoring guide."),
  fit_reason: z.string().describe("One sentence explaining the score."),
  source_url: z.string().describe("The main page that supports this entry."),
});
export type CompanyEntry = z.infer<typeof companyInput>;

/** Why a stop on one record holds for another domain. The company said no, and not one of its websites. */
const sameCompany = (domain: string, stopped: { name: string; domain: string }) =>
  `Outreach to ${stopped.name} (${stopped.domain}) has been stopped, and ${domain} belongs to the same company.`;

/**
 * Stores a company after the checks every company has to pass, or adds to one known by its domain. `note` says what
 * still stands in the way of writing to it.
 *
 * Without `run` the entry is a person's own: it is ready for outreach when its score reaches the bar, and its country
 * and legal form stand even where they allow more than the record did.
 */
export async function recordCompany(
  input: CompanyEntry,
  settings: Settings,
  o: { run?: number } = {},
): Promise<{ company: Company; created: boolean; note?: string }> {
  if (!input.name.trim()) throw new ToolError("The company needs a name.");
  const domain = normalizeDomain(input.domain);
  if (!domain) throw new ToolError(`"${input.domain}" is not a website domain.`);
  if (FREE_MAIL.has(domain))
    throw new ToolError(`${domain} is a mail provider, not a company's own domain.`);
  const [{ suppressed }, known] = await Promise.all([
    knownDomains([domain]),
    one<Company>("select * from growth.companies where domain = $1", [domain]),
  ]);
  if (suppressed.length)
    throw new ToolError(`${domain} is on the do-not-contact list. Leave it out.`);
  if (known?.outreach_stopped_at)
    throw new ToolError(`Outreach to ${known.name} has been stopped. Leave it out.`);
  const relative = await stoppedCompanyFor([domain], known?.id);
  if (relative) throw new ToolError(`${sameCompany(domain, relative)} Leave it out.`);

  if (!Number.isFinite(input.fit_score))
    throw new ToolError("The fit score must be a number from 0 to 100.");
  const score = Math.round(Math.min(100, Math.max(0, input.fit_score)));
  const { minFitScore } = settings.scout;
  // A company on record that has closed or fits nothing has no signal and no segment to give. It is still saved, with
  // the reason: otherwise it would come back in every research run.
  const setAside = Boolean(known) && score < minFitScore;
  if (!input.fit_reason.trim())
    throw new ToolError("Say in one sentence why the company has this score.");

  const stated = countryCode(input.country);
  const country = stated ?? known?.country ?? null;
  if (country ? !/^[A-Z]{2}$/.test(country) : !setAside)
    throw new ToolError("The country must be a two-letter code, such as GB, US or AE.");
  if (!known && !usableChannel(country, settings)) {
    throw new ToolError(
      `Not stored. ${closedReason(country, settings)}. Leave this company and go on with the next.`,
    );
  }

  if (!input.signals.length && !setAside) {
    throw new ToolError(
      known
        ? `Give at least one signal with the page that reports it. Without any, the company may only be saved with a fit score below ${minFitScore}.`
        : "Give at least one signal with the page that reports it.",
    );
  }
  for (const s of input.signals) {
    if (!isPage(s.url))
      throw new ToolError(
        `The signal "${s.detail.slice(0, 60)}" needs the URL of the page that reports it.`,
      );
  }
  if (!isPage(input.source_url) && !(setAside && !input.source_url.trim()))
    throw new ToolError("The entry needs the URL of the main page that supports it.");
  const legalForm = input.legal_form?.trim() || null;
  const legalSource = legalForm ? input.legal_form_source?.trim() || null : null;
  if (legalForm && !isPage(legalSource)) {
    throw new ToolError(
      "The legal form needs the URL of the page that states it. If you have not read it on a page, leave both empty.",
    );
  }
  const segments = enabledSegments(settings);
  const segment = segments.find((s) => s.key === input.segment)?.key ?? null;
  if (!segment && !setAside) {
    throw new ToolError(
      `Unknown segment "${input.segment ?? ""}". Use one of: ${segments.map((s) => s.key).join(", ")}.`,
    );
  }
  noPersonalData(input);

  const byPerson = o.run === undefined;
  // Of two countries the record keeps the stricter one, unless a person changes it.
  const countries = byPerson ? [country] : [country, known?.country ?? country];
  const open = countries.every((c) => usableChannel(c, settings));
  const { company, created, kept } = await upsertCompany(
    {
      ...input,
      domain,
      country: stated,
      country_source: stated && !byPerson ? input.source_url || null : null,
      legal_form: legalForm,
      legal_form_source: legalSource,
      segment,
      fit_score: score,
      signals: input.signals.slice(0, 6),
      source: byPerson ? "added by hand" : `scout run ${o.run}`,
      qualify:
        open && score >= minFitScore && (byPerson || settings.agents.scout.autonomy === "auto"),
    },
    { byPerson },
  );

  const notes: string[] = [];
  if (kept?.country) {
    notes.push(
      `The country on record stays ${countryName(kept.country)}, because the new one would allow more than it does; only a person can change that.`,
    );
  }
  if (kept?.legal_form) {
    notes.push(
      `The legal form on record stays "${kept.legal_form}", because the new one would allow more than it does; only a person can change that.`,
    );
  }
  if (!usableChannel(company.country, settings)) {
    notes.push(
      `Nobody at this company may be written to: ${closedReason(company.country, settings)}.`,
    );
  } else if (score >= minFitScore && recipientRule(null, company.country).corporateOnly) {
    const missing = legalFormProblem(company);
    if (missing) notes.push(`Nobody at this company may be emailed yet: ${missing}.`);
  }
  return { company, created, ...(notes.length ? { note: notes.join(" ") } : {}) };
}

/** The companies of a research run and how far it has got with them, by company id. */
interface Batch {
  companies: Company[];
  saved: Set<number>;
  /** Those whose second look is over. */
  done: Set<number>;
}
const batchOf = (companies: Company[]): Batch => ({
  companies,
  saved: new Set(),
  done: new Set(),
});

/**
 * save_company. `batch` holds the companies of a research run. They have had their second look once they are saved,
 * except where the mailbox is still to come: the run may be cut off before it, so that look ends with the contact or
 * with the run.
 */
const saveCompany = (batch: Batch) =>
  defineTool({
    name: "save_company",
    description:
      "Saves a company you have researched, or adds to one already saved (matched by domain). Save each company as soon as you have its evidence. A company in a closed country is refused. Returns the company id and how people in its country may be approached, which tells you what kind of contact to look for.",
    input: companyInput,
    async run(input, ctx) {
      const { company, created, note } = await recordCompany(input, ctx.settings, {
        run: ctx.runId,
      });
      ctx.bump(created ? "companies_added" : "companies_updated");
      if (created) {
        await logEvent(
          "company.found",
          `${company.name} (${company.country ?? "?"}, fit ${company.fit_score}): ${input.fit_reason}`.slice(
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
      const again = batch.companies.find((c) => c.id === company.id);
      const stage = again ? await reconsider(company, ctx.settings) : company.stage;
      const { minFitScore } = ctx.settings.scout;
      const setAside = (company.fit_score ?? 0) < minFitScore;
      if (again && wasSecondLook(again)) {
        if (setAside || !(await lacksAddress(company.id, ctx.settings)))
          await endSecondLook(company.id, batch);
        // Counted here and not at the end, which a run that is killed does not reach.
        else if (!batch.saved.has(company.id)) await countLook(company.id, batch);
      }
      batch.saved.add(company.id);
      const channel = usableChannel(company.country, ctx.settings);
      const approach = approachFor(company.country, { settings: ctx.settings });
      return {
        company_id: company.id,
        created,
        stage,
        ...(setAside
          ? { next: `Set aside: the score is below ${minFitScore}. Save no contact; go on.` }
          : {
              approach: channel ? approach.note : closedReason(company.country, ctx.settings),
              look_for: lookFor(channel, approach.email, ctx.settings.outreach.namedContacts),
            }),
        ...(note ? { note } : {}),
      };
    },
  });

/**
 * Whether a company in a research run had been researched before, or was asked for. The first research on an imported
 * company is no second look: it must not keep the company from getting one when the settings change next week.
 */
const wasSecondLook = (c: Company) => c.fit_score !== null || c.research_requested_at !== null;

/** In how many runs a second look may be begun before it counts as done, although none of them came to its end. */
const SECOND_LOOK_TRIES = 3;
const triesKey = (companyId: number) => `scout:tries:${companyId}`;

async function endSecondLook(companyId: number, batch: Batch): Promise<void> {
  batch.done.add(companyId);
  await markResearchedAgain(companyId);
  await q("delete from growth.kv where key = $1", [triesKey(companyId)]);
}

/** A run that is cut off does not use up the second look, but it cannot be tried for ever either. */
async function countLook(companyId: number, batch: Batch): Promise<void> {
  const tries = ((await kvGet<number>(triesKey(companyId))) ?? 0) + 1;
  if (tries >= SECOND_LOOK_TRIES) await endSecondLook(companyId, batch);
  else await kvSet(triesKey(companyId), tries);
}

/**
 * A company that a person has set aside gets into a research run only because a person asked for it. When the new
 * verdict reaches the bar, it is back in play: ready for outreach, or waiting for a person's yes when the scout works
 * under review.
 */
async function reconsider(company: Company, settings: Settings): Promise<Company["stage"]> {
  const fits =
    (company.fit_score ?? 0) >= settings.scout.minFitScore &&
    usableChannel(company.country, settings);
  if (company.stage !== "disqualified" || !fits) return company.stage;
  const stage = settings.agents.scout.autonomy === "auto" ? "qualified" : "new";
  await setCompanyStage(company.id, stage);
  await logEvent(
    "company.reconsidered",
    `${company.name} is back in play: new research gives it a fit of ${company.fit_score}`,
    { agent: "scout", refType: "company", refId: company.id },
  );
  return stage;
}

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
  if (!isPage(source)) {
    throw new ToolError(
      "An address needs the URL of the public page where it is published. Without one it cannot be recorded.",
    );
  }
  // The person has a right to know where the address comes from, and a paid index is no such place.
  if (/^https?:\/\/(?:[\w-]+\.)*hunter\.io(?:[/:?#]|$)/i.test(source!.trim())) {
    throw new ToolError(
      "The email finder is not a source. An address needs the public page where the company or the person published it; if there is none, leave the address out.",
    );
  }
  if (mailboxKind(email) === "functional") {
    throw new ToolError(
      `${email} exists for another purpose, so no sales message may go there. Look for a general mailbox such as info@ or hello@; if none is published, leave the address out.`,
    );
  }
  return domain;
}

const BOUNCED = "Mail to this address came back before. Leave the address out.";
/** Says no more than that: the answer must not tell what is on the list about somebody. */
const OBJECTED =
  "This person or address is not to be contacted, because that was asked for or decided earlier. Do not store them again, not even without the address, and go on.";

const OBJECTIONS = ["unsubscribed", "do_not_contact", "not_interested"];

/** Why an address must not be stored again, or null: it is on the do-not-contact list or belongs to who objected. */
async function stoppedAddress(email: string, company: Company): Promise<string | null> {
  const listed = await isSuppressed(email, company.domain);
  if (listed) return listed === "bounced" ? BOUNCED : OBJECTED;
  if (await stoppedCompanyFor([company.domain, emailDomain(email)], company.id)) return OBJECTED;
  const status = (await getContactByEmail(email))?.status;
  if (status === "bounced") return BOUNCED;
  return status && OBJECTIONS.includes(status) ? OBJECTED : null;
}

const INVALID_NOTE = "The address's domain does not accept mail; it is marked invalid.";

/** A general mailbox: all there is to record while named people are switched off. */
export const mailboxInput = z.object({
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
});

/** A person or a general mailbox: what may be recorded while named people are switched on. */
export const contactInput = z.object({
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
});
export type ContactEntry = z.infer<typeof mailboxInput> | z.infer<typeof contactInput>;

/**
 * Stores a person or a general mailbox at a company after the checks every contact has to pass. The settings and the
 * country table decide what is kept; `note` says what was left out and why.
 */
export async function recordContact(
  input: ContactEntry,
  settings: Settings,
): Promise<{ contact: Contact; created: boolean; note?: string }> {
  const { full_name, title, linkedin_url } = {
    full_name: null,
    title: null,
    linkedin_url: null,
    ...input,
  };
  const named = settings.outreach.namedContacts;
  if (!named && (full_name?.trim() || title?.trim() || linkedin_url?.trim())) {
    throw new ToolError(
      `People are not recorded while "Contacting named people" is switched off in Settings. Give only the company's general mailbox, such as info@, and the page it stands on.`,
    );
  }
  let email = input.email?.trim().toLowerCase() || null;
  if (!full_name?.trim() && !email)
    throw new ToolError(named ? "Give a name, an address, or both." : "Give the mailbox.");
  if (linkedin_url && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^/?#]+/i.test(linkedin_url)) {
    throw new ToolError(
      "The LinkedIn link must be a profile of the form https://www.linkedin.com/in/name.",
    );
  }
  const own = countryCode(input.country);
  if (own && !/^[A-Z]{2}$/.test(own))
    throw new ToolError("The country must be a two-letter code, such as GB, US or AE.");

  const company = await getCompany(input.company_id);
  if (!company) {
    throw new ToolError(`There is no company with id ${input.company_id}. Save the company first.`);
  }
  if (company.outreach_stopped_at || (await knownDomains([company.domain])).suppressed.length) {
    throw new ToolError(`Outreach to ${company.name} has been stopped. Save no contact for it.`);
  }
  const relative = await stoppedCompanyFor([company.domain], company.id);
  if (relative) {
    throw new ToolError(`${sameCompany(company.domain, relative)} Save no contact for it.`);
  }
  for (const country of new Set([own ?? company.country, company.country])) {
    if (!usableChannel(country, settings))
      throw new ToolError(`Not stored. ${closedReason(country, settings)}.`);
  }
  // A record that was erased is empty and stands for nobody, and completing one that is there adds nobody.
  const colleagues = (await listContacts(company.id)).filter((k) => !k.purged_at);
  const profile = profileKey(linkedin_url);
  const onRecord = colleagues.some(
    (k) => (email && k.email === email) || (profile && profileKey(k.linkedin_url) === profile),
  );
  if (colleagues.length >= 6 && !onRecord)
    throw new ToolError("This company already has six contacts. That is enough.");

  let kind: "named" | "role" | null = null;
  let status: "unverified" | "invalid" = "unverified";
  let note: string | undefined;
  if (email) {
    const domain = checkAddress(email, input.email_source_url, company);
    kind = mailboxKind(email) === "general" ? "role" : "named";
    if (kind === "named" && !full_name?.trim()) {
      throw new ToolError(
        named
          ? "That is not a general mailbox the system knows, so it counts as a person's address. Give the person's name as published, or leave the address out."
          : "That is not a general mailbox the system knows, so it counts as a person's address and is not stored. Look for one such as info@, hello@ or sales@; if none is published, save no contact.",
      );
    }
    // Asked before the country's rule may drop the address: without it nothing would show that this person objected.
    const stopped = await stoppedAddress(email, company);
    if (stopped) throw new ToolError(stopped);
    const approach = approachFor(own ?? company.country, { settings, company: company.country });
    if (approach.email === "none" || (approach.email === "role_only" && kind === "named")) {
      if (!full_name?.trim()) throw new ToolError(`Not stored. ${approach.note}`);
      // The person is kept for a connection request sent by hand; the address is not stored at all.
      email = null;
      kind = null;
      note =
        "The address was not stored: email is not an allowed way to approach people in this country.";
    } else if (!(await acceptsMail(domain))) {
      status = "invalid";
      note = INVALID_NOTE;
    }
  }

  const { contact, created, stopped } = await upsertContact({
    company_id: company.id,
    full_name,
    title,
    email,
    email_kind: kind,
    email_source: email ? input.email_source_url : null,
    email_status: status,
    linkedin_url,
    country: own,
  });
  if (stopped) throw new ToolError(contact.status === "bounced" ? BOUNCED : OBJECTED);
  return { contact, created, ...(note ? { note } : {}) };
}

/** What the agent is told about a contact it has saved. In a research run this ends the second look at its company. */
const contactResult = (batch: Batch) => async (input: ContactEntry, ctx: RunCtx) => {
  const { contact, created, note } = await recordContact(input, ctx.settings);
  if (created) ctx.bump("contacts_added");
  const again = batch.companies.find((c) => c.id === contact.company_id);
  if (again && wasSecondLook(again)) await endSecondLook(again.id, batch);
  return { contact_id: contact.id, created, email_recorded: Boolean(contact.email), note };
};

/**
 * save_contact while named people are switched off (settings.outreach.namedContacts). It has no field for a name, a
 * title or a profile, so a person cannot be recorded even by a model that has misread its rules.
 */
const saveMailbox = (batch: Batch) =>
  defineTool({
    name: "save_contact",
    description:
      "Saves a company's general mailbox, such as info@ or hello@, with the URL of the public page it appears on. The address decides: jobs@, support@, press@ and the like, and any address that could be a person's, are refused. No person is recorded, by name, title or profile.",
    input: mailboxInput,
    run: contactResult(batch),
  });

/** save_contact while named people are switched on: the country table decides what is kept. */
const saveContact = (batch: Batch) =>
  defineTool({
    name: "save_contact",
    description:
      "Saves a person, or a company's general mailbox, at a saved company. Business details only. An email address is accepted only with the URL of the public page it appears on; leave it null otherwise, never construct one from a pattern.",
    input: contactInput,
    run: contactResult(batch),
  });

const findEmailTool = defineTool({
  name: "find_email",
  description:
    "Looks up the business address of a named person at a saved company in an index of publicly published addresses. Use it when the company's own pages do not show one. Returns nothing when none is known, or when the index does not name the page where the address was published.",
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
    // Each lookup costs money and hands a name to the finder.
    if (await isKilled()) throw new ToolError("Everything is stopped; no lookup was made.");
    const hit = await findEmail(company.domain, first_name, last_name);
    // "risky" is the finder's word for an address nobody could confirm: a guess with a source.
    if (!hit || hit.score < 70 || hit.status === "risky") return { found: false };
    const stopped = await stoppedAddress(hit.email, company);
    if (stopped) return { found: false, note: stopped };
    return {
      found: true,
      email: hit.email,
      email_source_url: hit.source,
      confidence: hit.score,
      status: hit.status,
    };
  },
});

/** The scout's tools. `batch` holds the companies of a research run. */
export function scoutTools(settings: Settings, batch: Batch = batchOf([])): ToolDef[] {
  const company = saveCompany(batch);
  if (!settings.outreach.namedContacts) return [knownCompanies, company, saveMailbox(batch)];
  return [
    knownCompanies,
    company,
    saveContact(batch),
    ...(hasEmailFinder() ? [findEmailTool] : []),
  ];
}

/** Which countries are worth looking in with the settings as they are: the same answer the save tool gives. */
function countriesBlock(settings: Settings): string {
  const lists: Record<Channel | "closed", string[]> = {
    email: [],
    general_mailbox: [],
    linkedin: [],
    closed: [],
  };
  for (const country of Object.values(COUNTRIES_BY_REGION).flat())
    lists[usableChannel(country, settings) ?? "closed"].push(countryName(country));
  const line = (label: string, names: string[]) =>
    names.length ? `- ${label}: ${names.sort((a, b) => a.localeCompare(b)).join(", ")}.` : "";
  // "ZZ" stands for a country the table does not know.
  const others = usableChannel("ZZ", settings);
  return [
    `## Which countries are open`,
    `Whether anyone at a company may be written to depends on where it is. Research and save only companies in open countries. save_company refuses the closed ones, and searching for them costs money that brings nothing.`,
    line("Open, a named business contact or a general mailbox may be emailed", lists.email),
    line("Open, but only to the general mailbox a company publishes", lists.general_mailbox),
    line(
      "No email. A teammate can send a decision-maker a connection request on LinkedIn, so take a company here only when its signal is strong",
      lists.linkedin,
    ),
    line("Closed", lists.closed),
    others === "linkedin"
      ? "- Any country not named here: no email, as in the countries where only LinkedIn is left."
      : others
        ? "- Any country not named here: only the general mailbox a company publishes."
        : "- Any country not named here: closed.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function system(settings: Settings): Promise<string> {
  const segments = enabledSegments(settings);
  const named = settings.outreach.namedContacts;
  return [
    `You are the scout on Linwerk's growth team. You find companies that are likely to need Linwerk's engineers in the next few months and ${named ? "the people there who would decide" : "the general mailbox each of them publishes"}, and you record them with evidence, so that a colleague can write to each of them about something true and specific.`,
    // Before the facts and the rules, so that those have the last word.
    await learnedBlock("scout"),
    factsBlock(settings),
    `## Who to look for\n${segments.map((s) => segmentBlock(s, settings)).join("\n\n")}`,
    countriesBlock(settings),
    `## Scoring fit (0 to 100)
- 80 to 100: a dated signal from the last three months, the right size for the segment, a stack or problem Linwerk works in, and ${named ? "a decision-maker you could name" : "a need whose owner there you could name by role"}.
- ${settings.scout.minFitScore} to 79: the profile fits, but the signal is older, indirect or single.
- Below ${settings.scout.minFitScore}: not worth contacting. Leave a new company of this kind out. One that is already on record is saved with the low score and the reason, so that nobody researches it again.
Size matters in both directions: under about 20 people there is rarely a budget, and a company with thousands of engineers of its own buys differently.`,
    `## Rules, and why they exist
- Record only what a public page says, with that page's URL. Your signal will be quoted back to the prospect in an email; a detail that is invented, out of date or about a different company with a similar name ends the conversation and costs Linwerk its name. If two sources disagree, record the more cautious reading.
${
  named
    ? `- People: business details only. That means name, job title, a company email address when the company or the person has published it for business contact, and a LinkedIn profile URL when a search result shows it. Do not open LinkedIn or any page that needs a login, do not build an address from a pattern such as first.last@, and do not record private addresses, phone numbers, or anything about a person's life outside work. Privacy law lets a business be approached about its business from sources we can name; it does not cover guessing or scraping. People belong in contacts and not in a company's summary, signals or fit reason: no name, no email address and no link to a person's profile there. Write the role and the event instead.`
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
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The countries of a segment's regions that are open, as a sentence for the task. */
function openCountries(regions: Region[], settings: Settings): string {
  const open = regions
    .flatMap((r) => COUNTRIES_BY_REGION[r])
    .filter((c) => usableChannel(c, settings))
    .map(countryName);
  return open.length ? ` The countries open there are ${open.join(", ")}.` : "";
}

/** A run that looks for new companies in one segment. */
export async function prospectRun(settings: Settings, segment: Segment): Promise<RunPlan> {
  const regions = segment.regions.filter((r) => settings.regions[r]);
  const open = openCountries(regions, settings);
  return {
    agent: "scout",
    kind: "prospect",
    title: `Find companies: ${segment.name}`,
    system: await system(settings),
    task: `Today is ${today(settings.timezone)}.

Find up to ${settings.scout.companiesPerRun} new companies for the segment "${segment.key}" (${segment.name}) in these regions: ${regions.join(", ")}.${open} For each, save the company with its signals, then ${settings.outreach.namedContacts ? "the contacts" : "the general mailbox"} the tool asks for. Prefer signals from the last 90 days.`,
    tools: scoutTools(settings),
    web: { searches: 6, fetches: 4, maxSearchesPerRun: 36 },
    maxTurns: 40,
    settings,
    input: { segment: segment.key, regions },
  };
}

/** Why a company that has been researched is looked at again, for the task. */
function whyAgain(c: Company, contacts: Contact[], settings: Settings): string[] {
  const why: string[] = [];
  const asked = c.research_requested_at;
  if (asked && (!c.researched_again_at || asked > c.researched_again_at))
    why.push("A person of the team asked for it to be researched again.");
  if (c.stage === "disqualified") why.push("It had been set aside as no fit.");
  else if ((c.fit_score ?? 0) < settings.scout.minFitScore)
    why.push(`It scored ${c.fit_score}, below the ${settings.scout.minFitScore} that is needed.`);
  const rule = recipientRule(null, c.country);
  const missing = rule.corporateOnly && legalFormProblem(c);
  if (missing) why.push(`Nobody there may be emailed yet: ${missing}.`);
  const channel = usableChannel(c.country, settings);
  const reachable = contacts.some(
    (k) => k.email && k.email_status !== "invalid" && k.email_status !== "bounced",
  );
  if (settings.outreach.namedContacts && channel !== "general_mailbox") {
    if (!contacts.some((k) => k.full_name))
      why.push("People may be recorded now, and nobody is on record.");
    else if (channel === "email" && !reachable)
      why.push("No address that takes mail is on record.");
  } else if (!reachable) {
    why.push(
      contacts.some((k) => k.email)
        ? "The general mailbox on record does not take mail."
        : "No general mailbox is on record.",
    );
  }
  return why;
}

/**
 * A run that researches companies already in the pipeline: imported ones, which have no score yet, and researched ones
 * that are worth another look (companiesToResearchAgain).
 */
export async function enrichRun(settings: Settings, companies: Company[]): Promise<RunPlan> {
  const { minFitScore } = settings.scout;
  const batch = batchOf(companies);
  const fresh = companies.filter((c) => c.fit_score === null);
  const again = companies.filter((c) => c.fit_score !== null);
  const contacts = settings.outreach.namedContacts ? "the contacts" : "the general mailbox";
  const stored = (c: Company) => ({
    domain: c.domain,
    name: c.name,
    country: c.country,
    segment: c.segment,
    industry: c.industry,
    summary: c.summary,
    signals: c.signals,
  });
  const seenAgain = await Promise.all(
    again.map(async (c) => {
      const people = await listContacts(c.id);
      return {
        company_id: c.id,
        ...stored(c),
        legal_form: c.legal_form,
        legal_form_source: c.legal_form_source,
        fit_score: c.fit_score,
        fit_reason: c.fit_reason,
        contacts_on_record: people.length,
        why_again: whyAgain(c, people, settings),
      };
    }),
  );
  return {
    agent: "scout",
    kind: "enrich",
    title: `Research ${companies.length} ${companies.length === 1 ? "company" : "companies"} on record`,
    system: await system(settings),
    task: [
      `Today is ${today(settings.timezone)}.`,
      `Research the companies below, which are on record already, and save each of them again with save_company under the same domain, whatever you find: a company that is not saved comes back in the next run. For each one, confirm on its own website what it does and where it is based, check whether the recorded signal is real and look for a newer one, give it a fit score and the reason, then save ${contacts} the tool asks for.`,
      `If a company does not exist, has closed or fits no segment, save it with a fit score below ${minFitScore} and say why in fit_reason. In that case signals may be empty, segment may be null, and country may be null when you could not confirm it. Save no contact for it.`,
      fresh.length
        ? `From an imported list, without research so far:\n\n${json(fresh.map(stored))}`
        : "",
      again.length
        ? `Researched before. why_again says what is missing or what set the company aside. Look for that first, judge the company afresh by what is public today, and keep what is still right. You need not repeat a signal that is on record; name one that still holds, or a newer one:\n\n${json(seenAgain)}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    tools: scoutTools(settings, batch),
    web: { searches: 6, fetches: 4, maxSearchesPerRun: 36 },
    maxTurns: 40,
    settings,
    input: { companies: companies.map((c) => c.domain) },
    async onDone(result) {
      // The tools have marked what was finished. A second look that still waits for a mailbox is over when the run ended
      // as it should, and is tried again otherwise. A run that saved nothing counts as a try for all of them, unless it
      // was an outage before the first answer, which says nothing about the companies.
      const waiting = new Set<number>();
      if (result.status !== "ok") {
        const inVain = !batch.saved.size && (result.costUsd > 0 || result.status === "refused");
        for (const c of companies) {
          if (!wasSecondLook(c) || batch.done.has(c.id) || !(await lacksAddress(c.id, settings)))
            continue;
          waiting.add(c.id);
          if (inVain) await countLook(c.id, batch);
        }
      }
      // A run that a fault or the clock cut short leaves the others for the next one, unless it saved nothing at all:
      // then they would take up every run after it as well.
      const cut = result.status === "stopped" || result.status === "error";
      if (cut && (result.stats.companies_updated || !result.costUsd)) return;
      // What the present settings would have looked at again at once has just been looked at. An address that was not
      // found is the exception: an imported company gets its one second look for that too.
      const again = await companiesToResearchAgain(settings, 1000, { withoutAddress: false });
      const due = new Set(again.map((c) => c.id));
      for (const c of companies) {
        if (waiting.has(c.id)) continue;
        if (wasSecondLook(c) || due.has(c.id)) await endSecondLook(c.id, batch);
      }
    },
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
