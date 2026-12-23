import "server-only";
import { createHash } from "node:crypto";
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
  suppress,
} from "../store/crm";
import {
  cancelUnsent,
  findByMessageId,
  markBounced,
  postponeUnsent,
  saveInbound,
  thread,
} from "../store/emails";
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

/** Postgres refuses the NUL character, and one message holding it would stop its mailbox for good. */
const clean = (s: string) => s.split("\u0000").join("");

/**
 * The message as it is filed. One without a Message-ID gets one made from its own content, so that a second read
 * is still recognised as the same message.
 */
function filable(m: RawMail): RawMail & { messageId: string } {
  const made = () =>
    createHash("sha256")
      .update([m.from, m.date.toISOString(), m.subject, m.text].join("\n"))
      .digest("hex");
  return {
    ...m,
    messageId: clean(m.messageId ?? "") || `<missing-${made().slice(0, 32)}@linwerk.invalid>`,
    fromName: clean(m.fromName),
    subject: clean(m.subject),
    text: clean(m.text),
  };
}

const queueTriage = (emailId: number) =>
  enqueueJob({
    agent: "inbox",
    kind: "triage",
    payload: { email_id: emailId },
    trigger: "reply",
    priority: 10,
    dedupeKey: `triage:${emailId}`,
  });

/** Someone opted out, perhaps from another address than the one we wrote to. Both are stopped. */
async function optOut(contact: Contact & { email: string }, from: string) {
  await stopContact(contact.id, contact.email, "unsubscribed", "reply");
  if (from === contact.email.toLowerCase()) return;
  const other = await getContactByEmail(from);
  if (other?.email) await stopContact(other.id, other.email, "unsubscribed", "reply");
  else await suppress("email", from, "unsubscribed", "reply");
}

/**
 * Files one received message and applies what follows from it. A reply stops the sequence at once and is queued
 * for the inbox agent; a bounce, an out-of-office note and an opt-out are settled here by rule.
 *
 * What follows is applied before the message is filed, so a failure in between is repaired by the next read: a
 * filed message is never acted on again, and an opt-out must not be lost.
 */
export async function ingest(raw: RawMail, report: InboundReport): Promise<void> {
  const m = filable(raw);
  const filed = await findByMessageId(m.messageId);
  if (filed) {
    // Only the job can be missing after a cut-off read; its key keeps it from being added twice.
    if (filed.direction === "in" && filed.kind === "inbound" && !filed.classification) {
      await queueTriage(filed.id);
    }
    return;
  }

  const kind = rawKind(m);
  const bounce = kind === "bounce" ? bounceDetails(m) : null;
  const found = await matchContact(m, bounce?.addresses ?? []);
  if (!found?.email) {
    report.unmatched += 1;
    return;
  }
  const contact = { ...found, email: found.email };

  if (bounce) {
    if (bounce.permanent) {
      const sent = (await thread(contact.id)).filter(
        (e) => e.direction === "out" && e.status === "sent",
      );
      const named = [m.inReplyTo, ...m.references];
      const failed = sent.find((e) => e.message_id && named.includes(e.message_id)) ?? sent.pop();
      if (failed) await markBounced(failed.id);
      await setEmailStatus(contact.id, "bounced");
      await stopContact(contact.id, contact.email, "bounced", "delivery failure notice");
    } else if (!["bounced", "invalid"].includes(contact.email_status)) {
      await setEmailStatus(contact.id, "risky");
    }
  } else if (kind === "auto") {
    await postponeContact(contact.id, 5);
    await postponeUnsent(contact.id, new Date(Date.now() + 5 * 86_400_000));
  } else if (kind === "unsubscribe") {
    await optOut(contact, m.from);
  } else {
    await cancelUnsent(contact.id, "They replied");
    if (!["unsubscribed", "do_not_contact"].includes(contact.status))
      await setContactStatus(contact.id, "replied");
    await advanceCompanyStage(contact.company_id, "engaged");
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
      kind === "bounce"
        ? "bounce"
        : kind === "auto"
          ? "out_of_office"
          : kind === "unsubscribe"
            ? "unsubscribe"
            : null,
    received_at: m.date,
  });
  if (!saved) return; // another read filed it in the meantime

  if (bounce) {
    report.bounces += 1;
    if (!bounce.permanent) {
      await logEvent(
        "contact.soft_bounce",
        `A message to ${contact.email.replace(/^[^@]*/, "***")} was delayed`,
        {
          refType: "contact",
          refId: contact.id,
        },
      );
    }
  } else if (kind === "auto") {
    report.autoReplies += 1;
  } else if (kind === "unsubscribe") {
    report.unsubscribes += 1;
  } else {
    report.replies += 1;
    await logEvent(
      "email.reply",
      `Reply from ${contact.full_name ?? contact.email}: ${m.subject.slice(0, 120)}`,
      {
        agent: "inbox",
        refType: "email",
        refId: saved.id,
      },
    );
    await queueTriage(saved.id);
  }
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
  if (!(await acquireLease("inbound", 180)))
    return { ...report, skipped: "Another tick is reading the mailboxes" };
  try {
    for (const box of boxes) {
      const key = `imap:${box.address}`;
      try {
        const { mails, cursor } = await (o.fetch ?? fetchNew)(box, await kvGet<Cursor>(key));
        let failure: unknown;
        for (const mail of mails) {
          report.read += 1;
          // The messages after a failed one are still filed: one of them may be an opt-out.
          await ingest(mail, report).catch((err: unknown) => (failure ??= err));
        }
        if (failure) throw failure;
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
    await logEvent(
      "mailbox.error",
      `Could not read ${report.errors.length} mailbox(es): ${report.errors[0]}`.slice(0, 300),
    );
  }
  return report;
}
