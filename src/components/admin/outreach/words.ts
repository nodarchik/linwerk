import type { Contact, Email } from "@/lib/growth/types";

export { countryName } from "@/lib/admin/words";

/** Which email of the sequence this is, or that it answers someone. */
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
