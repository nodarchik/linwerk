import "server-only";
import { judgeRecipient } from "@/lib/growth/compliance";
import { mailboxKind } from "@/lib/growth/compliance-rules";
import { lintEmail } from "@/lib/growth/quality";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, GuardVerdict } from "@/lib/growth/types";
import { contactedAtCompany, isSuppressed } from "./store/crm";

/**
 * The guards as an agent or an admin screen calls them: the rules live in src/lib/growth (compliance.ts and
 * quality.ts); this file looks up what they need to know.
 */

/** Whether this person may be emailed now, for the touch being written (0 is the first email). */
export async function checkRecipient(
  target: { contact: Contact; company: Company },
  step: number,
  settings: Settings,
  o: { isReply?: boolean } = {},
): Promise<GuardVerdict> {
  const { contact, company } = target;
  const [suppressed, othersContacted] = await Promise.all([
    contact.email ? isSuppressed(contact.email) : null,
    // Only a first email opens a new conversation at the company, so only that one counts against the limit. Drafts
    // that wait for approval count too, or a run would write to more people there than may be written to.
    step === 0 && !o.isReply ? contactedAtCompany(company.id, contact.id, { drafts: true }) : 0,
  ]);
  return judgeRecipient(
    { contact, company, step, suppressed, othersContacted, isReply: o.isReply },
    settings,
  );
}

/**
 * Whether an address is read by whoever is on duty and not by one known person, so that it is greeted without a name.
 * This is about the words of a message only: whether it may be sent at all never rests on the "role" label.
 */
export const isSharedMailbox = (c: Pick<Contact, "email" | "email_kind" | "full_name">) =>
  c.email !== null && (c.email_kind === "role" || !c.full_name || mailboxKind(c.email) !== "named");

/**
 * What is known about a company in words, for the claim check: a figure found here is theirs and may be quoted.
 * Dates, links and the size band are left out on purpose. They are full of digits, and each one would let a made-up
 * figure about Linwerk pass as something the research says.
 */
export function researchContext(
  c: Pick<Company, "name" | "industry" | "summary" | "signals" | "fit_reason">,
): string {
  return [c.name, c.industry, c.summary, c.fit_reason, ...c.signals.map((s) => s.detail)]
    .filter(Boolean)
    .join("\n");
}

/**
 * Checks the words of an email against the copy rules and the fact sheet (lintEmail runs claimProblems itself, so
 * one call covers both). Use the same function for an agent's draft and for a person's edit. `step` is null for a
 * reply to a message they sent.
 */
export function checkEmailCopy(
  draft: { subject: string; body: string; step: number | null },
  target: { contact: Contact; company: Company },
  settings: Settings,
): GuardVerdict {
  const { blocks, warnings } = lintEmail(
    {
      ...draft,
      // Whoever reads a shared mailbox is not the person on record, so it is never greeted by a name.
      firstName: isSharedMailbox(target.contact) ? null : target.contact.first_name,
      senderName: settings.sender.name,
      context: researchContext(target.company),
    },
    settings.facts,
  );
  return { ok: blocks.length === 0, blocks, warnings };
}
