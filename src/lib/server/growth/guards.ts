import "server-only";
import { judgeRecipient } from "@/lib/growth/compliance";
import { mailboxKind } from "@/lib/growth/compliance-rules";
import { apart, isEchoable, isGreeting, type Known, lintEmail } from "@/lib/growth/quality";
import type { Settings } from "@/lib/growth/settings";
import { signedName } from "@/lib/growth/sign-off";
import type { Company, Contact, Email, GuardVerdict, ResearchBrief } from "@/lib/growth/types";
import { briefForEmail } from "./store/briefs";
import { contactedAtCompany, isSuppressed, normalizeEmail, stoppedCompanyFor } from "./store/crm";
import { findByMessageId } from "./store/emails";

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
  const [suppressed, othersContacted, related] = await Promise.all([
    // The company's domain too: "never write to acme.com" covers an address that acme.com publishes on another domain.
    contact.email ? isSuppressed(contact.email, company.domain) : null,
    // Only a first email opens a new conversation at the company, so only that one counts against the limit. Drafts
    // that wait for approval count too, or a run would write to more people there than may be written to. So do
    // LinkedIn notes: whoever had one has been written to.
    step === 0 && !o.isReply
      ? contactedAtCompany(company.id, contact.id, { drafts: true, notes: true })
      : 0,
    // Their other record may be the one that was stopped: acme.com after eu.acme.com asked to be left alone.
    o.isReply ? null : stoppedFamily(contact, company),
  ]);
  return judgeRecipient(
    {
      contact,
      company,
      step,
      suppressed,
      othersContacted,
      relatedStop: related?.name ?? null,
      isReply: o.isReply,
    },
    settings,
  );
}

/**
 * The other record of the same company, by its web address or that of the person, to which outreach has been stopped.
 * A stop on the company's own record is on `company` itself.
 */
export const stoppedFamily = (contact: Contact, company: Company) =>
  stoppedCompanyFor([company.domain, contact.email?.split("@")[1]], company.id);

/**
 * Whether an address is read by whoever is on duty and not by one known person, so that it is greeted without a name.
 * This is about the words of a message only: whether it may be sent at all never rests on the "role" label.
 */
export const isSharedMailbox = (c: Pick<Contact, "email" | "email_kind" | "full_name">) =>
  c.email !== null && (c.email_kind === "role" || !c.full_name || mailboxKind(c.email) !== "named");

/**
 * The first names an answer may greet someone with: the one their message is signed with, and the one on record when
 * the message came from that person's own address. None means a greeting without a name. Whoever answers for info@ is
 * not on record, and their colleague's name would be the wrong one.
 */
export function namesToGreet(
  contact: Contact,
  theirs: Pick<Email, "from_addr" | "body_text">,
): string[] {
  const own =
    !theirs.from_addr ||
    (contact.email !== null && normalizeEmail(theirs.from_addr) === normalizeEmail(contact.email));
  const onRecord = own && !isSharedMailbox(contact) ? contact.first_name : null;
  return [signedName(theirs.body_text), onRecord].filter((name) => name !== null);
}

/**
 * What is known about a company in words, for the claim check: a figure found here is theirs and may be quoted.
 * Dates, links and the size band are left out on purpose. They are full of digits, and each one would let a made-up
 * figure about Linwerk pass as something the research says.
 *
 * Of a brief, only what was read on a page counts: not why they fit, the angle, the reason to write or the wish of
 * whoever asked. Those are opinions, and a figure in them would pass as a fact. A finding that could not be compared with
 * its page counts as little: its quote may be made up. So does one whose page does not name the company: it may be about
 * anybody. The brief is kept apart from the record, because the check is stricter with it (see Known).
 */
export function researchContext(
  c: Pick<Company, "name" | "industry" | "summary" | "signals" | "fit_reason">,
  brief?: Pick<ResearchBrief, "what_they_do" | "findings" | "person"> | null,
): Known {
  const read = brief
    ? [
        brief.what_they_do,
        ...[...brief.findings, ...(brief.person ?? [])]
          .filter((f) => f.checked && !f.unnamed)
          .map((f) => f.fact),
      ]
    : [];
  const record = [c.name, c.industry, c.summary, c.fit_reason, ...c.signals.map((s) => s.detail)];
  return {
    record: apart(...record.filter((s): s is string => !!s)),
    research: apart(...read.filter(Boolean)),
  };
}

/**
 * Checks the words of an email against the copy rules and the fact sheet (lintEmail looks for claims itself, so
 * one call covers both). Use the same function for an agent's draft and for a person's edit. `step` is null for a
 * reply to a message they sent; `names` then holds whom it may greet (see namesToGreet). `byPerson` is for a text that a
 * person has written or read (see EmailDraft).
 */
export function checkEmailCopy(
  draft: { subject: string; body: string; step: number | null },
  target: { contact: Contact; company: Company; brief?: ResearchBrief | null },
  settings: Settings,
  names?: string[],
  byPerson = false,
): GuardVerdict {
  // Whoever reads a shared mailbox is not the person on record, so it is never greeted by a name.
  const onRecord = isSharedMailbox(target.contact) ? null : target.contact.first_name;
  const start = draft.body.trimStart().slice(0, 80).toLowerCase();
  const firstName = names
    ? (names.find((name) => start.includes(name.toLowerCase())) ?? names[0] ?? null)
    : onRecord;
  const { blocks, warnings, needsReview } = lintEmail(
    {
      ...draft,
      firstName,
      senderName: settings.sender.name,
      context: researchContext(target.company, target.brief),
      sites: [settings.sender.website, settings.sending.publicBaseUrl],
      companyName: target.company.name,
      companySite: target.company.domain,
      byPerson,
    },
    settings.facts,
  );
  return { ok: blocks.length === 0, blocks, warnings, ...(needsReview ? { needsReview } : {}) };
}

/**
 * Checks the words of an email that is already stored against the rules in force now: a claim may have been withdrawn
 * or a word forbidden since it was written or approved. `body_text` is the text without the footer, as it is held
 * until the email is sent. For a person's edit, pass the email with the edited subject and body_text. The research it
 * was written with is looked up here. What comes here a person has written or will read, so a head count, a year or a
 * percentage from that research is a warning, whatever the agent was refused.
 *
 * An answer may repeat a figure from the message it answers. The inbox agent lets that through with a warning
 * (judgeReply in agents/inbox.ts), so neither correcting a word next to it nor approving it may be refused here.
 *
 * The same goes for the name in the greeting of an answer. The agent is held to the name their message is signed with;
 * what comes here a person has written or read, and they can see who signed it where signedName cannot.
 */
export async function judgeStoredCopy(
  email: Email,
  recipient: { contact: Contact; company: Company },
  settings: Settings,
): Promise<GuardVerdict> {
  const target = { ...recipient, brief: await briefForEmail(email) };
  const draft = {
    subject: email.subject,
    body: email.body_text,
    step: email.kind === "reply" ? null : (email.step ?? 0),
  };
  const theirs =
    draft.step === null && email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  const names = theirs ? namesToGreet(target.contact, theirs) : undefined;
  const copy = checkEmailCopy(draft, target, settings, names, true);
  if (copy.ok || draft.step !== null) return copy;
  let echoed: string[] = [];
  if (theirs) {
    const { company } = target;
    const summary = apart(company.summary ?? "", theirs.subject, theirs.body_text);
    const known = checkEmailCopy(
      draft,
      { ...target, company: { ...company, summary } },
      settings,
      names,
      true,
    ).blocks;
    echoed = copy.blocks.filter((b) => isEchoable(b) && !known.includes(b));
  }
  const greeting = copy.blocks.filter(isGreeting);
  const blocks = copy.blocks.filter((b) => !echoed.includes(b) && !greeting.includes(b));
  return {
    ok: !blocks.length,
    blocks,
    warnings: [
      ...greeting.map((b) => `${b}. Make sure that it is the name of whoever wrote to us`),
      ...echoed.map(
        (b) =>
          `${b}; it repeats a figure from their message, check that it is not a claim about us`,
      ),
      ...copy.warnings,
    ],
    needsReview: copy.needsReview,
  };
}
