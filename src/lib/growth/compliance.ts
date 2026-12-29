import {
  COUNTRY_RULES,
  FREE_MAIL,
  isCorporateBody,
  mailboxKind,
  recipientRule,
  regionOf,
  ruleFor,
} from "./compliance-rules";
import type { Settings } from "./settings";
import type { Company, Contact, GuardVerdict, Region } from "./types";

/**
 * How far a country is open with the settings as they are.
 *
 * email            a named business contact may be emailed, and a general mailbox as well
 * general_mailbox  only a mailbox the company publishes for enquiries, such as info@
 * linkedin         no email; a person of the team may send a plain connection request by hand
 */
export type Channel = "email" | "general_mailbox" | "linkedin";

/**
 * The widest way in which anyone at a company in this country may be approached, or null when there is none: then
 * nothing about a company there is worth the research. A country nobody has checked follows the table's cautious
 * default. This is about the country alone; judgeRecipient decides about one recipient.
 */
export function usableChannel(country: string | null, settings: Settings): Channel | null {
  if (!settings.regions[regionOf(country)]) return null;
  const named = settings.outreach.namedContacts;
  const { policy } = ruleFor(country);
  if (policy === "block") return named ? "linkedin" : null;
  return policy === "allow" && named ? "email" : "general_mailbox";
}

/** Why usableChannel says null, in a sentence for a person or an agent. */
export function closedReason(country: string | null, settings: Settings): string {
  const place = countryName(country);
  const region = regionOf(country);
  if (!settings.regions[region]) {
    return `${place} is in a region that is switched off in Settings (${regionLabel(region)})`;
  }
  const { law } = ruleFor(country);
  return `${place} is closed: no unsolicited email may go to a company there, its general mailbox included (${law})`;
}

/**
 * A country as research or a person writes it, as the code the table knows. "UK" and "EL" are in common use for GB and
 * GR; left alone they would count as countries nobody has checked, and a British company would be turned away.
 */
export function countryCode(country: string | null | undefined): string | null {
  const code = country?.trim().toUpperCase() ?? "";
  return { UK: "GB", EL: "GR" }[code] ?? (code || null);
}

const NAMES = new Intl.DisplayNames(["en"], { type: "region" });

/** "Germany" for "DE". A code that is none comes back as it is. */
export function countryName(country: string | null | undefined): string {
  const code = country?.trim().toUpperCase() ?? "";
  if (!code) return "An unknown country";
  return /^[A-Z]{2}$/.test(code) ? (NAMES.of(code) ?? code) : code;
}

/** A region in the words of the settings page. */
export const regionLabel = (r: Region) => (r === "OTHER" ? "Everywhere else" : r);

/** What must be known about a recipient before a message to them is allowed. */
export interface RecipientFacts {
  contact: Pick<Contact, "email" | "email_kind" | "email_status" | "status" | "country">;
  company: Pick<Company, "country" | "fit_score" | "stage" | "legal_form" | "legal_form_source"> & {
    /** When somebody there, or a person of the team, ended all outreach to the company. */
    outreach_stopped_at?: Date | string | null;
    /** When a person asked for a message to it. */
    chosen_at?: Date | string | null;
  };
  /** The name of a company on record under the same domain, one above or one below, to which outreach was stopped. */
  relatedStop?: string | null;
  /** The touch being written: 0 is the first email. */
  step: number;
  /** Why the address or its domain is on the suppression list, or null. */
  suppressed: string | null;
  /** How many other people at the company have been written to or have a message waiting. */
  othersContacted: number;
  /** A reply to someone who wrote to us is not unsolicited: country rules and touch limits do not apply. */
  isReply?: boolean;
}

/** Why nothing is written to a person of this status, for a first email, a follow-up or a LinkedIn note. */
export const STOPPED: Record<string, string> = {
  unsubscribed: "They asked not to be contacted",
  bounced: "Their address bounced",
  do_not_contact: "Marked do-not-contact",
  not_interested: "They said they are not interested",
  replied: "They replied; a person or the inbox agent takes it from here",
  interested: "They are in a conversation with us, so only an answer can be written to them",
  finished: "Nothing more is planned for this person",
};

/**
 * What the UK rule still needs to know about a company, or null. Email without consent is allowed to companies, LLPs
 * and public bodies and not to sole traders or ordinary partnerships, so silence on the record does not pass.
 */
export function legalFormProblem(
  company: Pick<Company, "legal_form" | "legal_form_source">,
): string | null {
  if (!company.legal_form?.trim()) {
    return "the company's legal form is not on record. Only companies, LLPs and public bodies may be emailed without consent, so research has to record the form and the page that states it";
  }
  if (!isCorporateBody(company.legal_form)) {
    return `the recorded legal form "${company.legal_form}" is not known to be a company, an LLP or a public body, and others may be emailed only with consent`;
  }
  if (!/^https?:\/\/\S+\.\S+/.test(company.legal_form_source ?? "")) {
    return `the page that states the legal form "${company.legal_form}" is not on record`;
  }
  return null;
}

/** Why nothing unasked is written to a company at this stage, or null. */
export const stageProblem = (stage: Company["stage"]): string | null =>
  ["won", "lost", "disqualified", "meeting"].includes(stage)
    ? `The company is marked "${stage}"`
    : null;

/**
 * Decides whether one recipient may be emailed. Rules that cannot be argued with (suppression, the country's law,
 * a personal address) are blocks. A person approves every email; the verdict also says when the country's rule asks
 * them for special care.
 */
export function judgeRecipient(f: RecipientFacts, settings: Settings): GuardVerdict {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const email = f.contact.email?.toLowerCase() ?? "";
  const domain = email.split("@")[1] ?? "";
  const rule = recipientRule(f.contact.country, f.company.country);
  const place = rule.country ?? "Unknown country";

  if (!email || !domain) blocks.push("No email address");
  if (f.suppressed) blocks.push(`On the suppression list (${f.suppressed})`);
  if (f.contact.email_status === "invalid" || f.contact.email_status === "bounced") {
    blocks.push("The address is known to be invalid");
  }
  if (f.contact.email_status === "risky")
    warnings.push("The address could not be verified (risky)");

  if (f.isReply) {
    if (f.contact.status === "unsubscribed" || f.contact.status === "do_not_contact") {
      blocks.push(STOPPED[f.contact.status]);
    }
    return {
      ok: blocks.length === 0,
      blocks,
      warnings,
      policy: "Reply to a message they sent",
      needsReview: false,
    };
  }

  if (domain && FREE_MAIL.has(domain)) {
    blocks.push("A personal mailbox (free-mail domain), not a company address");
  }
  if (STOPPED[f.contact.status]) blocks.push(STOPPED[f.contact.status]);
  // Someone there who writes to us still gets an answer, which is why this stands below the case of a reply.
  if (f.company.outreach_stopped_at) blocks.push("Outreach to this company has been stopped");
  if (f.relatedStop) {
    blocks.push(
      `Outreach to ${f.relatedStop} has been stopped, and by its web address this is the same company`,
    );
  }

  const regions = [f.contact.country || f.company.country, f.company.country].map(regionOf);
  for (const region of new Set(regions)) {
    if (!settings.regions[region])
      blocks.push(`The region ${regionLabel(region)} is switched off in settings`);
  }
  if (rule.policy === "block") {
    blocks.push(`${place}: no unsolicited email (${rule.law}). ${rule.note}`);
  } else if (rule.corporateOnly) {
    const missing = legalFormProblem(f.company);
    if (missing) blocks.push(`United Kingdom: ${missing} (${COUNTRY_RULES.GB.law})`);
  }

  const kind = mailboxKind(email);
  if (email && kind === "functional") {
    blocks.push(
      `${email.split("@")[0]}@ is a mailbox for another purpose, not one a sales message may go to`,
    );
  } else if (email && kind === "named" && !settings.outreach.namedContacts) {
    blocks.push(
      `Not a general mailbox such as info@, so it counts as a named person's address, and "Contacting named people" is switched off in Settings: Georgia's data protection law (art. 12) may require their consent wherever they live`,
    );
  } else if (email && kind === "named" && rule.policy === "role_only") {
    blocks.push(
      `${place}: only a company's published general address may be emailed, not a named person (${rule.law})`,
    );
  }

  const touches = settings.outreach.sequenceDays.length;
  if (f.step >= touches)
    blocks.push(`At most ${touches} emails go to one person; this would be number ${f.step + 1}`);
  if (f.step === 0 && f.othersContacted >= settings.outreach.maxContactsPerCompany) {
    blocks.push(
      `${f.othersContacted} people at this company have already been contacted (the limit is ${settings.outreach.maxContactsPerCompany})`,
    );
  }
  // The score decides what the system picks by itself, so it does not hold up a company a person chose.
  if (!f.company.chosen_at && (f.company.fit_score ?? 0) < settings.scout.minFitScore) {
    const bar = settings.scout.minFitScore;
    blocks.push(
      f.company.fit_score === null
        ? `This company has no fit score yet (the bar is ${bar})`
        : `The fit score ${f.company.fit_score} is below the bar of ${bar}`,
    );
  }
  const stage = stageProblem(f.company.stage);
  if (stage) blocks.push(stage);

  return {
    ok: blocks.length === 0,
    blocks,
    warnings,
    policy: `${place}: ${rule.policy.replace("_", " ")} (${rule.law})`,
    needsReview: rule.review,
  };
}

/** Whether a block of judgeRecipient is about the fit score. It reads the wording there: change both together. */
export const isAboutScore = (block: string): boolean =>
  /^(?:The fit score \d|This company has no fit score )/.test(block);

/** What is missing before any outreach email may leave. */
export function senderProblems(settings: Settings): string[] {
  const out: string[] = [];
  if (!settings.sender.name.trim()) out.push("Settings: the sender's name is empty");
  if (!settings.sender.postalAddress.trim()) {
    out.push(
      "Settings: the postal address is empty (every email carries one, and US law requires it)",
    );
  }
  return out;
}
