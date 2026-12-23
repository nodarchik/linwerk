import "server-only";
import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import type { Mailbox } from "./mailboxes";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  /** The Message-ID of the first email of the thread, for a follow-up or a reply. */
  inReplyTo?: string | null;
  /** The https link that unsubscribes in one click (RFC 8058). */
  unsubscribeUrl?: string;
}

export interface SentMail {
  messageId: string;
  response: string;
}

/** A Message-ID on the sending domain, made here so the reply can be matched to it later. */
export const newMessageId = (address: string) => `<${randomUUID()}@${address.split("@")[1]}>`;

/**
 * Sends one plain-text email through the mailbox's own SMTP server. Plain text only: no HTML, no images and no
 * tracking pixels or rewritten links, which the site's privacy policy rules out and spam filters punish.
 */
export async function sendSmtp(box: Mailbox, mail: OutgoingMail): Promise<SentMail> {
  const transport = nodemailer.createTransport({
    host: box.smtp.host,
    port: box.smtp.port,
    secure: box.smtp.port === 465,
    // Without this a server that does not offer STARTTLS would be sent the password in the clear.
    requireTLS: box.smtp.port === 587,
    auth: { user: box.user, pass: box.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  const messageId = newMessageId(box.address);
  try {
    const info = await transport.sendMail({
      from: { name: box.name, address: box.address },
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      messageId,
      ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo, references: [mail.inReplyTo] } : {}),
      headers: mail.unsubscribeUrl
        ? {
            "List-Unsubscribe": `<${mail.unsubscribeUrl.replace("/unsubscribe?", "/api/growth/unsubscribe?")}>, <mailto:${box.address}?subject=unsubscribe>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }
        : {},
    });
    return { messageId: info.messageId || messageId, response: String(info.response ?? "") };
  } finally {
    transport.close();
  }
}
