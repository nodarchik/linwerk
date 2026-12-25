import "server-only";
import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import { capText, isBlank, type RawMail } from "@/lib/growth/inbound";
import type { Mailbox } from "./mailboxes";
import { logFailure } from "../redact";

/** Where reading stopped in one mailbox. */
export interface Cursor {
  uidValidity: string;
  lastUid: number;
  /** When that was. After a renumbering it is all that says which messages were read. */
  at?: string;
}

/** A message with its number in the mailbox, by which a person can find it there. */
export type FetchedMail = RawMail & { uid?: number };

export interface Fetched {
  mails: FetchedMail[];
  cursor: Cursor;
  /** More messages wait behind these. */
  more?: boolean;
  /**
   * Messages the server did not hand over, that no parser can take apart, or that name no sender, by UID. A person has
   * to read them.
   */
  unreadable?: number[];
  /** The spam folder, and the number its next message will get. */
  junk?: { path: string; uidNext: number };
}

const HEADERS = [
  "auto-submitted",
  "precedence",
  "x-autoreply",
  "x-autorespond",
  "x-failed-recipients",
  "content-type",
];

/** Headers the parser groups under another name; that they are there is all the rules ask. */
const LIST_HEADERS = ["list-id", "list-unsubscribe"];

/** Longer messages are cut. What a person writes stands at the start, before the attachments. */
const MAX_SOURCE = 400_000;

const DAY = 86_400_000;

const refs = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/\s+/) : [];

/** A header as text. The parser splits Content-Type and its kin into a value and parameters. */
function headerText(v: unknown): string {
  if (typeof v === "string") return v;
  const s = v as { value?: unknown; params?: Record<string, string> };
  if (typeof s?.value !== "string") return JSON.stringify(v);
  return [s.value, ...Object.entries(s.params ?? {}).map(([k, p]) => `${k}=${p}`)].join("; ");
}

/** The HTML part as text, by the same parser that reads the message. */
async function textOfHtml(html: string): Promise<string> {
  const mail = await simpleParser(
    `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(html).toString("base64")}`,
    { skipImageLinks: true, skipTextToHtml: true },
  );
  return mail.text ?? "";
}

/**
 * What the message says. Some programs send an empty text part next to the HTML one that holds the words. Where the
 * text was made from the HTML it is made again with a space between the cells of a table, which the parser joins: in a
 * signature "Test Person" and "example.com" would become one word.
 */
async function textOf(mail: ParsedMail): Promise<string> {
  const text = mail.text ?? "";
  if (!mail.html) return capText(text);
  const cells = mail.html.replace(/<\/t[dh]>/gi, " $&");
  const madeOfHtml =
    isBlank(text) || (cells !== mail.html && text.trim() === (await textOfHtml(mail.html)).trim());
  return capText(madeOfHtml ? await textOfHtml(cells) : text);
}

/** The headers of the messages that came back inside this one: a failure notice returns the email it is about. */
function returnedHeaders(mail: ParsedMail): string | undefined {
  const copies = mail.attachments
    .filter((a) => /^(?:message\/(?:rfc822|global)|text\/rfc822-headers)/i.test(a.contentType))
    .slice(0, 5)
    .map((a) => a.content.subarray(0, 40_000).toString("utf8"))
    // A header may be folded over several lines; the empty line ends them all.
    .map((copy) => copy.split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, " "));
  return copies.length ? copies.join("\n") : undefined;
}

/**
 * When a message arrived. Our server's own clock counts: the Date header is the sender's to choose, and a wrong one
 * would put a refusal before the message it follows. It is used only when the server gives no time.
 */
function arrival(mail: ParsedMail, received?: Date): Date {
  const valid = (d?: Date): d is Date => d !== undefined && !Number.isNaN(d.getTime());
  if (valid(received)) return received;
  return valid(mail.date) ? new Date(Math.min(mail.date.getTime(), Date.now())) : new Date();
}

/** One message as the rules read it, or null when it names no sender. */
export async function toRawMail(
  source: Buffer | string,
  to: string,
  received?: Date,
): Promise<RawMail | null> {
  const mail = await simpleParser(source, {
    skipHtmlToText: false,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  const from = mail.from?.value[0];
  if (!from?.address) return null;
  const headers: Record<string, string> = {};
  for (const name of HEADERS) {
    const v = mail.headers.get(name);
    if (v !== undefined) headers[name] = headerText(v);
  }
  for (const { key, line } of mail.headerLines) {
    if (LIST_HEADERS.includes(key)) headers[key] = line.slice(key.length + 1).trim() || "yes";
  }
  const returned = returnedHeaders(mail);
  const replyTo = mail.replyTo?.value[0]?.address?.trim().toLowerCase();
  return {
    messageId: mail.messageId ?? null,
    inReplyTo: mail.inReplyTo ?? null,
    references: refs(mail.references),
    from: from.address.toLowerCase(),
    fromName: from.name ?? "",
    to,
    subject: mail.subject ?? "",
    text: await textOf(mail),
    headers,
    date: arrival(mail, received),
    ...(returned ? { returned } : {}),
    ...(replyTo ? { replyTo } : {}),
  };
}

/** What a failed connection says about itself. The client's own message for most refusals is "Command failed". */
function explained(err: unknown): Error {
  const e = err as Error & { responseText?: string; authenticationFailed?: boolean };
  const said = e.responseText?.trim();
  if (e.authenticationFailed)
    return new Error(`The mail server refused the sign-in${said ? `: ${said}` : ""}`, {
      cause: err,
    });
  if (said && !e.message.includes(said)) return new Error(`${e.message}: ${said}`, { cause: err });
  return err instanceof Error ? err : new Error(String(err));
}

const isLoopback = (host: string) => ["127.0.0.1", "::1", "localhost"].includes(host);

/** The numbers of messages in the open mailbox. An unanswered search must not pass for an empty mailbox. */
async function search(client: ImapFlow, query: { uid: string } | { since: Date }) {
  const found = await client.search(query, { uid: true });
  if (!found) throw new Error("The mail server did not answer a search");
  return found.sort((a, b) => a - b);
}

/** The spam folder, if the server names one. It is not read, so failing to find it is no failure. */
async function junkFolder(client: ImapFlow): Promise<Fetched["junk"]> {
  try {
    const junk = (await client.list()).find((f) => f.specialUse === "\\Junk");
    if (!junk) return undefined;
    const status = await client.status(junk.path, { uidNext: true });
    return status && status.uidNext
      ? { path: junk.path, uidNext: Number(status.uidNext) }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the next messages of a mailbox's inbox since the cursor, oldest first. The first read of a mailbox takes
 * nothing and only notes where the inbox ends, so mail that was there before outreach began is never read.
 *
 * Fails as a whole when the connection breaks: the caller then keeps its cursor and nothing is passed over.
 */
export async function fetchNew(box: Mailbox, cursor: Cursor | null, limit = 40): Promise<Fetched> {
  if (!box.imap) throw new Error(`${box.address} has no IMAP server configured`);
  const at = new Date().toISOString();
  const client = new ImapFlow({
    host: box.imap.host,
    port: box.imap.port,
    secure: box.imap.port === 993,
    // On any other port the connection must be upgraded, or the password would go over it in the clear.
    ...(box.imap.port !== 993 && !isLoopback(box.imap.host) ? { doSTARTTLS: true } : {}),
    auth: { user: box.user, pass: box.pass },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 45_000,
  });
  // Without a listener a dropped connection would be an unhandled error and take the function down.
  client.on("error", () => {});
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const inbox = client.mailbox;
      if (!inbox) throw new Error("The inbox could not be opened");
      const uidValidity = String(inbox.uidValidity);
      const end = Number(inbox.uidNext) - 1;
      const renumbered = cursor !== null && cursor.uidValidity !== uidValidity;

      let lastUid = cursor?.lastUid ?? end;
      if (renumbered) {
        // Every message has a new number. Those since the day before the last read are read again, because one that
        // came in between may be an opt-out; what was filed already is recognised by its Message-ID. The day before,
        // because the server compares dates by its own time zone, where it may still have been yesterday.
        const from = cursor.at ? new Date(Date.parse(cursor.at) - DAY) : null;
        const since = from ? await search(client, { since: from }) : [];
        lastUid = since.length ? since[0] - 1 : end;
      }
      const waiting =
        end > lastUid
          ? // "n:*" always names the last message, also when its number is below n.
            (await search(client, { uid: `${lastUid + 1}:*` })).filter((uid) => uid > lastUid)
          : [];
      const batch = waiting.slice(0, limit);
      const more = waiting.length > batch.length;

      const mails: FetchedMail[] = [];
      const unreadable: number[] = [];
      const left = new Set(batch);
      if (batch.length) {
        for await (const msg of client.fetch(
          batch.join(","),
          { uid: true, internalDate: true, source: { maxLength: MAX_SOURCE } },
          { uid: true },
        )) {
          if (!msg.source || !left.delete(msg.uid)) continue;
          const received = msg.internalDate ? new Date(msg.internalDate) : undefined;
          try {
            const mail = await toRawMail(msg.source, box.address, received);
            if (mail) mails.push({ ...mail, uid: msg.uid });
            else unreadable.push(msg.uid);
          } catch (err) {
            // A message that cannot be parsed never will be; stopping here would hide everything after it.
            unreadable.push(msg.uid);
            logFailure(`[growth] message ${msg.uid} in ${box.address} could not be read`, err);
          }
        }
      }
      if (left.size) {
        // Deleted since the search, or withheld by the server. A lost connection fails here, on the second question.
        const still = await search(client, { uid: [...left].join(",") });
        unreadable.push(...still.filter((uid) => left.has(uid)));
      }
      const read = batch.at(-1) ?? lastUid;
      const junk = more ? undefined : await junkFolder(client);
      return {
        mails,
        cursor: { uidValidity, lastUid: more ? read : Math.max(end, read), at },
        ...(more ? { more } : {}),
        ...(unreadable.length ? { unreadable } : {}),
        ...(junk ? { junk } : {}),
      };
    } finally {
      lock.release();
    }
  } catch (err) {
    throw explained(err);
  } finally {
    await client.logout().catch(() => client.close());
  }
}
