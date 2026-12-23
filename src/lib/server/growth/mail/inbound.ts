import "server-only";
import { bounceDetails, rawKind, stripQuoted, type RawMail } from "@/lib/growth/inbound";
import type { Contact } from "@/lib/growth/types";
import { kvGet, kvSet } from "../db";
import {
  advanceCompanyStage,
  getContact,
  getContactByEmail,
  postponeContact,
  setContactStatus,
  setEmailStatus,
} from "../store/crm";
import { cancelUnsent, findByMessageId, markBounced, saveInbound, thread } from "../store/emails";
import { acquireLease, enqueueJob, logEvent, releaseLease } from "../store/runs";
import { fetchNew, type Cursor } from "./imap";
import { readMailboxes, type Mailbox } from "./mailboxes";
import { stopContact } from "./unsubscribe";

export interface InboundReport {
  read: number;
  replies: number;
  bounces: number;
  autoReplies: number;
  unsubscribes: number;
  /** Mail that belongs to no one in the pipeline. It is not stored. */
  unmatched: number;
  errors: string[];
  skipped?: string;
}

/** Who a message is about: the person it answers, or the person whose address bounced. */
async function matchContact(m: RawMail, bounced: string[]): Promise<Contact | null> {
  for (const id of [m.inReplyTo, ...m.references].filter(Boolean) as string[]) {
    const original = await findByMessageId(id);
    if (original?.contact_id) return getContact(original.contact_id);
  }
  for (const address of [...bounced, m.from]) {
    const contact = await getContactByEmail(address);
    if (contact) return contact;
  }
  return null;
}

/**
 * Files one received message and applies what follows from it. A reply stops the sequence at once and is queued
 * for the inbox agent; a bounce, an out-of-office note and an opt-out are settled here by rule.
 */
export async function ingest(m: RawMail, report: InboundReport): Promise<void> {
  const kind = rawKind(m);
  const bounce = kind === "bounce" ? bounceDetails(m) : null;
  const contact = await matchContact(m, bounce?.addresses ?? []);
  if (!contact?.email) {
    report.unmatched += 1;
    return;
  }

  const saved = await saveInbound({
    contact_id: contact.id,
    company_id: contact.company_id,
    kind: kind === "bounce" ? "bounce" : kind === "auto" ? "auto" : "inbound",
    subject: m.subject,
    body_text: kind === "bounce" ? m.text.slice(0, 3000) : stripQuoted(m.text) || m.text,
    from_addr: m.from,
    to_addr: m.to,
    message_id: m.messageId,
    in_reply_to: m.inReplyTo,
    classification:
      kind === "bounce" ? "bounce" : kind === "auto" ? "out_of_office" : kind === "unsubscribe" ? "unsubscribe" : null,
    received_at: m.date,
  });
  if (!saved) return; // this message was filed by an earlier read

  if (kind === "bounce") {
    report.bounces += 1;
    const last = (await thread(contact.id)).filter((e) => e.direction === "out" && e.status === "sent").pop();
    if (bounce!.permanent) {
      if (last) await markBounced(last.id);
      await setEmailStatus(contact.id, "bounced");
      await stopContact(contact.id, contact.email, "bounced", "delivery failure notice");
    } else {
      await setEmailStatus(contact.id, "risky");
      await logEvent("contact.soft_bounce", `A message to ${contact.email.replace(/^[^@]*/, "***")} was delayed`, {
        refType: "contact",
        refId: contact.id,
      });
    }
    return;
  }
  if (kind === "auto") {
    report.autoReplies += 1;
    await postponeContact(contact.id, 5);
    return;
  }
  if (kind === "unsubscribe") {
    report.unsubscribes += 1;
    await stopContact(contact.id, contact.email, "unsubscribed", "reply");
    return;
  }

  report.replies += 1;
  await cancelUnsent(contact.id, "They replied");
  if (!["unsubscribed", "do_not_contact"].includes(contact.status)) await setContactStatus(contact.id, "replied");
  await advanceCompanyStage(contact.company_id, "engaged");
  await logEvent("email.reply", `Reply from ${contact.full_name ?? contact.email}: ${m.subject.slice(0, 120)}`, {
    agent: "inbox",
    refType: "email",
    refId: saved.id,
  });
  await enqueueJob({
    agent: "inbox",
    kind: "triage",
    payload: { email_id: saved.id },
    trigger: "reply",
    priority: 10,
    dedupeKey: `triage:${saved.id}`,
  });
}

const emptyReport = (): InboundReport => ({
  read: 0,
  replies: 0,
  bounces: 0,
  autoReplies: 0,
  unsubscribes: 0,
  unmatched: 0,
  errors: [],
});

/** Reads every outreach mailbox for new mail. One mailbox failing does not stop the others. */
export async function pollInboxes(
  o: { mailboxes?: Mailbox[]; fetch?: typeof fetchNew } = {},
): Promise<InboundReport> {
  const report = emptyReport();
  const boxes = (o.mailboxes ?? readMailboxes().mailboxes).filter((b) => b.imap);
  if (!boxes.length) return { ...report, skipped: "No mailbox with IMAP is configured" };
  if (!(await acquireLease("inbound", 180))) return { ...report, skipped: "Another tick is reading the mailboxes" };
  try {
    for (const box of boxes) {
      const key = `imap:${box.address}`;
      try {
        const { mails, cursor } = await (o.fetch ?? fetchNew)(box, await kvGet<Cursor>(key));
        for (const mail of mails) {
          report.read += 1;
          await ingest(mail, report);
        }
        // Saved after the messages are filed: a crash in between re-reads them, and filing is idempotent.
        await kvSet(key, cursor);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        report.errors.push(`${box.address}: ${message}`);
        console.error(`[growth] reading ${box.address} failed`, err);
      }
    }
  } finally {
    await releaseLease("inbound");
  }
  if (report.errors.length) {
    await logEvent("mailbox.error", `Could not read ${report.errors.length} mailbox(es): ${report.errors[0]}`.slice(0, 300));
  }
  return report;
}
