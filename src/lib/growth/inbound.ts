/**
 * What kind of message arrived in an outreach mailbox, decided from its headers and first lines alone. Bounces,
 * out-of-office notes and "unsubscribe" are handled by rule: they must work even when no model is available, and
 * an opt-out must never depend on a model's reading.
 */

export interface RawMail {
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  /** The sender's address, lower case. */
  from: string;
  fromName: string;
  /** The mailbox it arrived in. */
  to: string;
  subject: string;
  text: string;
  /** Header names in lower case. */
  headers: Record<string, string>;
  date: Date;
}

export type RawKind = "bounce" | "auto" | "unsubscribe" | "reply";

const BOUNCE_FROM = /^(?:mailer-daemon|postmaster|mail-daemon|bounces?)(?:[+-][^@]*)?@/i;
const BOUNCE_SUBJECT =
  /undeliver(?:able|ed)|delivery status notification|delivery (?:has )?fail|returned mail|failure notice|mail delivery (?:failed|subsystem)|could not be delivered|non remis|unzustellbar/i;
const AUTO_SUBJECT =
  /^\s*(?:auto(?:matic)?[ -]?(?:reply|response)|autoreply|out of (?:the )?office|ooo\b|on (?:annual |parental )?leave|abwesenheit|automatische antwort|r[ée]ponse automatique|respuesta autom[aá]tica|risposta automatica|automatisch antwoord|autosvar)/i;
const STOP = /^\W*(?:unsubscribe|stop\b|remove me|opt[ -]?out|take me off|do not (?:contact|email)|don'?t (?:contact|email) me)/i;

/** Cuts the quoted earlier message and the signature off a reply, leaving what the person wrote. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .{5,200}wrote:\s*$/i.test(line)) break;
    if (/^\s*(?:Am|Le|El|Il|Op) .{5,200}(?:schrieb|a écrit|escribió|ha scritto|schreef).*:?\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && out.length > 0) break;
    if (/^-- ?$/.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

export function rawKind(m: RawMail): RawKind {
  const h = m.headers;
  const type = h["content-type"] ?? "";
  if (
    BOUNCE_FROM.test(m.from) ||
    /report-type="?delivery-status/i.test(type) ||
    h["x-failed-recipients"] ||
    (BOUNCE_SUBJECT.test(m.subject) && /daemon|postmaster|delivery/i.test(`${m.from} ${m.fromName}`))
  ) {
    return "bounce";
  }
  const auto = (h["auto-submitted"] ?? "").toLowerCase();
  if (
    (auto && auto !== "no") ||
    h["x-autoreply"] ||
    h["x-autorespond"] ||
    h["x-auto-response-suppress"] ||
    /auto_reply|auto-reply/i.test(h["precedence"] ?? "") ||
    AUTO_SUBJECT.test(m.subject)
  ) {
    return "auto";
  }
  const said = stripQuoted(m.text).slice(0, 240);
  if (STOP.test(said) || /^\s*unsubscribe\s*$/i.test(m.subject)) return "unsubscribe";
  return "reply";
}

/** The addresses a bounce says could not be reached, and whether the failure is permanent. */
export function bounceDetails(m: RawMail): { addresses: string[]; permanent: boolean } {
  const found = new Set<string>();
  const add = (s: string | undefined) => {
    for (const a of s?.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []) found.add(a.toLowerCase());
  };
  add(m.headers["x-failed-recipients"]);
  for (const line of m.text.split("\n")) {
    if (/^(?:final|original)-recipient:/i.test(line.trim())) add(line);
  }
  if (!found.size) add(m.text.slice(0, 4000));
  found.delete(m.to.toLowerCase());
  found.delete(m.from.toLowerCase());
  const status = m.text.match(/\bStatus:\s*([245])\.\d+\.\d+/i)?.[1] ?? m.text.match(/\b([45])\d\d[ -]\d\.\d+\.\d+/)?.[1];
  const permanent = status
    ? status === "5"
    : /does not exist|user unknown|no such user|address not found|unknown recipient|invalid recipient|account (?:is )?disabled|\b55\d\b/i.test(m.text);
  return { addresses: [...found], permanent };
}
