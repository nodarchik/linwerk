import "server-only";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import type { Mailbox } from "./mailboxes";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  /** The Message-ID to send it under. The sender stores it before the send, so that a bounce or an answer matches. */
  messageId?: string;
  /** The Message-ID of the first email of the thread, for a follow-up or a reply. */
  inReplyTo?: string | null;
  /** The https link that unsubscribes in one click (RFC 8058). */
  unsubscribeUrl?: string;
}

export interface SentMail {
  messageId: string;
  response: string;
}

/** What a failed send says about itself. `command` is the step of the conversation, `responseCode` the answer to it. */
export interface SendError extends Error {
  code?: string;
  command?: string;
  response?: string;
  responseCode?: number;
  /** The content was handed over and no answer to it came: the message may have been delivered. */
  mayHaveLeft?: boolean;
  /** The mailbox had signed in by then, so the next sign-in that works does not show that the trouble is over. */
  signedIn?: boolean;
}

/** To connect, sign in and name the recipient. Nothing has been handed over by then, so giving up costs nothing. */
const BEFORE_CONTENT_MS = 60_000;

/**
 * For the answer to the content. A server may check a message for minutes before it confirms (RFC 5321 allows it ten),
 * and giving up here leaves an email of which nobody knows whether it arrived. The sender's lease (SEND_LEASE_SECONDS
 * in sender.ts) and the time of a tick are set by the sum of the two.
 */
const ANSWER_MS = 240_000;

/** The longest one call of sendSmtp can take. */
export const MAX_SEND_MS = BEFORE_CONTENT_MS + ANSWER_MS;

/** A Message-ID on the sending domain, made here so the reply can be matched to it later. */
export const newMessageId = (address: string) => `<${randomUUID()}@${address.split("@")[1]}>`;

const isLoopback = (host: string) => ["127.0.0.1", "::1", "localhost"].includes(host);

/**
 * How a mailbox's server is spoken to. Port 465 is encrypted from the start; on any other port the connection must be
 * upgraded, because without requireTLS a server (or someone in between) that does not offer STARTTLS would be sent
 * the password in the clear. A server on this same machine is the one exception. Certificates are always checked,
 * whatever NODE_TLS_REJECT_UNAUTHORIZED says.
 */
export function smtpOptions(box: Pick<Mailbox, "smtp">, answerMs = ANSWER_MS) {
  const { host, port } = box.smtp;
  const secure = port === 465;
  return {
    host,
    port,
    secure,
    requireTLS: !secure && !isLoopback(host),
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" as const },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: answerMs,
  };
}

/**
 * The two ways a mail program can unsubscribe by itself: one click on our address, or an email to the mailbox. The email
 * names the person by the token of their link, because it may come from another address than the one we wrote to.
 */
function unsubscribeHeaders(box: Mailbox, link: string) {
  const token = new URL(link).searchParams.get("t") ?? "";
  const subject = encodeURIComponent(`unsubscribe ${token}`.trim());
  return {
    "List-Unsubscribe": `<${link.replace("/unsubscribe?", "/api/growth/unsubscribe?")}>, <mailto:${box.address}?subject=${subject}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** The message as it goes over the wire, and who it is from and to. */
async function build(box: Mailbox, mail: OutgoingMail, messageId: string) {
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  });
  const { message, envelope } = await composer.sendMail({
    from: { name: box.name, address: box.address },
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    messageId,
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo, references: [mail.inReplyTo] } : {}),
    headers: mail.unsubscribeUrl ? unsubscribeHeaders(box, mail.unsubscribeUrl) : {},
  });
  return { content: message as Buffer, envelope };
}

/**
 * Sends one plain-text email through the mailbox's own SMTP server. Plain text only: no HTML, no images and no
 * tracking pixels or rewritten links, which the site's privacy policy rules out and spam filters punish.
 *
 * The connection is driven step by step and not through nodemailer's transport, which reports a connection lost after
 * the content was handed over exactly like one that was never made. The first may have delivered the message and must
 * not be repeated (`mayHaveLeft`); the second is safe to try again.
 */
export async function sendSmtp(
  box: Mailbox,
  mail: OutgoingMail,
  /** How long to wait for the answer to the content, for the tests. */
  answerMs = ANSWER_MS,
): Promise<SentMail> {
  const messageId = mail.messageId ?? newMessageId(box.address);
  const { content, envelope } = await build(box, mail, messageId);
  const connection = new SMTPConnection(smtpOptions(box, answerMs));

  let offered = false;
  // Read only once the server has said that it will take the content, which is what makes `offered` exact.
  const message = new Readable({
    read() {
      offered = true;
      clearTimeout(slow);
      this.push(content);
      this.push(null);
    },
  });
  let slow: NodeJS.Timeout | undefined;
  let signedIn = false;

  try {
    const info = await new Promise<SMTPConnection.SentMessageInfo>((resolve, reject) => {
      slow = setTimeout(() => {
        const late: SendError = new Error("The mail server did not answer in time");
        reject(Object.assign(late, { code: "ETIMEDOUT", command: "CONN" }));
      }, BEFORE_CONTENT_MS);
      connection.on("error", reject); // stays for good, so that a late error is never an unhandled one
      connection.connect((failed) => {
        if (failed) return reject(failed);
        connection.login({ user: box.user, pass: box.pass }, (refused) => {
          if (refused) return reject(refused);
          signedIn = true;
          connection.send(envelope, message, (err, sent) => (err ? reject(err) : resolve(sent)));
        });
      });
    });
    return { messageId, response: String(info.response ?? "") };
  } catch (err) {
    const error = err as SendError;
    // An answer of 4xx or 5xx is a refusal, and the server keeps nothing of the message. Anything else is silence.
    if (offered && !((error.responseCode ?? 0) >= 400)) error.mayHaveLeft = true;
    if (signedIn) error.signedIn = true;
    throw error;
  } finally {
    clearTimeout(slow);
    connection.close();
  }
}

/**
 * Whether a mailbox can sign in: connects, signs in and takes its leave without naming a recipient. Throws what
 * sendSmtp would. The sender asks this of a mailbox that failed, because the next email may be days away.
 */
export async function verifySmtp(box: Mailbox, limitMs = 30_000): Promise<void> {
  const connection = new SMTPConnection(smtpOptions(box, limitMs));
  let slow: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      slow = setTimeout(() => {
        const late: SendError = new Error("The mail server did not answer in time");
        reject(Object.assign(late, { code: "ETIMEDOUT", command: "CONN" }));
      }, limitMs);
      connection.on("error", reject);
      connection.connect((failed) => {
        if (failed) return reject(failed);
        connection.login({ user: box.user, pass: box.pass }, (refused) =>
          refused ? reject(refused) : resolve(),
        );
      });
    });
    connection.quit();
  } finally {
    clearTimeout(slow);
    connection.close();
  }
}
