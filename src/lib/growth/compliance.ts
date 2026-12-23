import {
  COUNTRY_RULES,
  FREE_MAIL,
  isCorporateBody,
  mailboxKind,
  recipientRule,
  regionOf,
} from "./compliance-rules";
import type { Settings } from "./settings";
import type { Company, Contact, GuardVerdict } from "./types";

/** What must be known about a recipient before a message to them is allowed. */
export interface RecipientFacts {
  contact: Pick<Contact, "email" | "email_kind" | "email_status" | "status" | "country">;
  company: Pick<Company, "country" | "fit_score" | "stage" | "legal_form" | "legal_form_source">;
  /** The touch being written: 0 is the first email. */
  step: number;
  /** Why the address or its domain is on the suppression list, or null. */
  suppressed: string | null;
  /** How many other people at the company have been written to or have a message waiting. */
  othersContacted: number;
  /** A reply to someone who wrote to us is not unsolicited: country rules and touch limits do not apply. */
  isReply?: boolean;
}

const STOPPED: Record<string, string> = {
  unsubscribed: "They asked not to be contacted",
  bounced: "Their address bounced",
  do_not_contact: "Marked do-not-contact",
  not_interested: "They said they are not interested",
  replied: "They replied; a person or the inbox agent takes it from here",
  interested: "They are in a conversation; no automated sequence",
  finished: "The sequence is finished",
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

/**
 * Decides whether one recipient may be emailed. Rules that cannot be argued with (suppression, the country's law,
 * a personal address) are blocks; the verdict also says when a person must approve the message whatever the
 * agent's autonomy.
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

  const regions = [f.contact.country || f.company.country, f.company.country].map(regionOf);
  for (const region of new Set(regions)) {
    if (!settings.regions[region]) blocks.push(`The region ${region} is switched off in settings`);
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
      "Not a general mailbox such as info@, so it counts as a named person's address, and the setting outreach.namedContacts is off: Georgia's data protection law (art. 12) may require their consent wherever they live",
    );
  } else if (email && kind === "named" && rule.policy === "role_only") {
    blocks.push(
      `${place}: only a company's published general address may be emailed, not a named person (${rule.law})`,
    );
  }

  const touches = settings.outreach.sequenceDays.length;
  if (f.step >= touches)
    blocks.push(`The sequence allows ${touches} emails; this would be number ${f.step + 1}`);
  if (f.step === 0 && f.othersContacted >= settings.outreach.maxContactsPerCompany) {
    blocks.push(
      `${f.othersContacted} people at this company have already been contacted (the limit is ${settings.outreach.maxContactsPerCompany})`,
    );
  }
  if ((f.company.fit_score ?? 0) < settings.scout.minFitScore) {
    blocks.push(
      `The fit score ${f.company.fit_score ?? "is missing"} is below the bar of ${settings.scout.minFitScore}`,
    );
  }
  if (["won", "lost", "disqualified", "meeting"].includes(f.company.stage)) {
    blocks.push(`The company is marked "${f.company.stage}"`);
  }

  return {
    ok: blocks.length === 0,
    blocks,
    warnings,
    policy: `${place}: ${rule.policy.replace("_", " ")} (${rule.law})`,
    needsReview: rule.review,
  };
}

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
