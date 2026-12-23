import "server-only";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import type { RawMail } from "@/lib/growth/inbound";
import type { Mailbox } from "./mailboxes";

/** Where reading stopped in one mailbox. A changed uidValidity means the server renumbered: start again from now. */
export interface Cursor {
  uidValidity: string;
  lastUid: number;
}

/** A message with its number in the mailbox, by which a person can find it there. */
export type FetchedMail = RawMail & { uid?: number };

const HEADERS = [
  "auto-submitted",
  "precedence",
  "x-autoreply",
  "x-autorespond",
  "x-failed-recipients",
  "content-type",
];

const refs = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/\s+/) : [];

/** A header as text. The parser splits Content-Type and its kin into a value and parameters. */
function headerText(v: unknown): string {
  if (typeof v === "string") return v;
  const s = v as { value?: unknown; params?: Record<string, string> };
  if (typeof s?.value !== "string") return JSON.stringify(v);
  return [s.value, ...Object.entries(s.params ?? {}).map(([k, p]) => `${k}=${p}`)].join("; ");
}

/** One message as the rules read it, or null when it names no sender. */
export async function toRawMail(
  source: Buffer | string,
  to: string,
  received?: Date,
): Promise<RawMail | null> {
  const mail = await simpleParser(source, { skipHtmlToText: false, skipImageLinks: true });
  const from = mail.from?.value[0];
  if (!from?.address) return null;
  const headers: Record<string, string> = {};
  for (const name of HEADERS) {
    const v = mail.headers.get(name);
    if (v !== undefined) headers[name] = headerText(v);
  }
  return {
    messageId: mail.messageId ?? null,
    inReplyTo: mail.inReplyTo ?? null,
    references: refs(mail.references),
    from: from.address.toLowerCase(),
    fromName: from.name ?? "",
    to,
    subject: mail.subject ?? "",
    text: (mail.text ?? "").slice(0, 40_000),
    headers,
    // A nonsense Date header parses to an invalid date, which the database would refuse on every read.
    date: mail.date && !Number.isNaN(mail.date.getTime()) ? mail.date : (received ?? new Date()),
  };
}

/**
 * Reads the messages that arrived in a mailbox's inbox since the cursor, oldest first. The first read of a mailbox
 * takes nothing and only notes where the inbox ends, so mail that was there before outreach began is never read.
 */
export async function fetchNew(
  box: Mailbox,
  cursor: Cursor | null,
  limit = 40,
): Promise<{ mails: FetchedMail[]; cursor: Cursor }> {
  if (!box.imap) throw new Error(`${box.address} has no IMAP server configured`);
  const client = new ImapFlow({
    host: box.imap.host,
    port: box.imap.port,
    secure: box.imap.port === 993,
    auth: { user: box.user, pass: box.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 45_000,
  });
  // Without a listener a dropped connection would be an unhandled error and take the function down.
  client.on("error", () => {});
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      const inbox = client.mailbox;
      if (!inbox) throw new Error("The inbox could not be opened");
      const uidValidity = String(inbox.uidValidity);
      const end = Number(inbox.uidNext) - 1;
      if (!cursor || cursor.uidValidity !== uidValidity)
        return { mails: [], cursor: { uidValidity, lastUid: end } };
      if (end <= cursor.lastUid) return { mails: [], cursor };

      const mails: FetchedMail[] = [];
      let lastUid = cursor.lastUid;
      const to = Math.min(end, cursor.lastUid + limit);
      for await (const msg of client.fetch(
        `${cursor.lastUid + 1}:${to}`,
        { uid: true, internalDate: true, source: { maxLength: 400_000 } },
        { uid: true },
      )) {
        if (msg.uid <= cursor.lastUid) continue;
        lastUid = Math.max(lastUid, msg.uid);
        if (!msg.source) continue;
        const received = msg.internalDate instanceof Date ? msg.internalDate : undefined;
        try {
          const mail = await toRawMail(msg.source, box.address, received);
          if (mail) mails.push({ ...mail, uid: msg.uid });
        } catch (err) {
          // A message that cannot be parsed never will be; stopping here would hide everything after it.
          console.error(`[growth] message ${msg.uid} in ${box.address} could not be read`, err);
        }
      }
      // UIDs in the range that no longer exist (deleted mail) leave lastUid behind; the range itself was read.
      return { mails, cursor: { uidValidity, lastUid: Math.max(lastUid, to) } };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}
