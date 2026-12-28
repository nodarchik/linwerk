import type { Company, Contact, Email } from "@/lib/growth/types";
import type { StopChoice } from "./reason-fields";

export { countryName } from "@/lib/admin/words";

/** Which of our emails to this person it is, or that it answers someone. */
export function touchLabel({ kind, step }: Pick<Email, "kind" | "step">, touches: number): string {
  if (kind === "reply") return "Answer to a reply";
  if (!step) return "First email";
  return `Follow-up, email ${step + 1} of ${Math.max(touches, step + 1)}`;
}

/** Whom an email is for. A company's general mailbox has no name, and an erased person has none any more. */
export function nameOf(contact: Contact | null): string {
  if (!contact) return "Someone no longer on record";
  if (contact.purged_at) return "Details erased";
  return contact.full_name ?? "General mailbox";
}

/** The person and the company an email was for, for the choice not to contact them again. */
export const stopChoice = (contact: Contact | null, company: Company | null): StopChoice => ({
  person: contact && !contact.purged_at ? (contact.full_name ?? contact.email) : null,
  company: company?.name ?? null,
});
