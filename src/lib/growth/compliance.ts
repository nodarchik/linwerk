import { FREE_MAIL, isRoleAddress, looksPersonal, regionOf, ruleFor } from "./compliance-rules";
import type { Settings } from "./settings";
import type { Company, Contact, GuardVerdict } from "./types";

/** What must be known about a recipient before a message to them is allowed. */
export interface RecipientFacts {
  contact: Pick<Contact, "email" | "email_kind" | "email_status" | "status" | "country">;
  company: Pick<Company, "country" | "fit_score" | "stage">;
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
 * Decides whether one recipient may be emailed. Rules that cannot be argued with (suppression, the country's law,
 * a personal address) are blocks; the verdict also says when a person must approve the message whatever the
 * agent's autonomy.
 */
export function judgeRecipient(f: RecipientFacts, settings: Settings): GuardVerdict {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const email = f.contact.email?.toLowerCase() ?? "";
  const domain = email.split("@")[1] ?? "";
  const country = f.contact.country ?? f.company.country;
  const rule = ruleFor(country);
  // "role" on the record is what an agent concluded, so it is not taken for an address shaped like a person's name.
  const generalMailbox =
    isRoleAddress(email) || (f.contact.email_kind === "role" && !looksPersonal(email));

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

  if (!settings.regions[regionOf(country)])
    blocks.push(`The region ${regionOf(country)} is switched off in settings`);
  if (rule.policy === "block") {
    blocks.push(
      `${country ?? "Unknown country"}: unsolicited email needs prior consent (${rule.law})`,
    );
  } else if (rule.policy === "role_only" && email && !generalMailbox) {
    blocks.push(
      `${country ?? "Unknown country"}: only a company's published general address may be emailed, not a named person (${rule.law})`,
    );
  }
  if (!country) warnings.push("The country is unknown, so the most careful rule was applied");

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
    policy: `${country ?? "Unknown country"}: ${rule.policy.replace("_", " ")} (${rule.law})`,
    needsReview: rule.review,
  };
}

/** What is missing before any outreach email may leave. */
export function senderProblems(settings: Settings): string[] {
  const out: string[] = [];
  if (!settings.sender.name.trim()) out.push("Settings: the sender's name is empty");
  if (!settings.sender.postalAddress.trim()) {
    out.push(
      "Settings: the postal address is empty (CAN-SPAM and UK and EU rules require one in every email)",
    );
  }
  return out;
}
