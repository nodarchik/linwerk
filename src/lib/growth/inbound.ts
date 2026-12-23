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
  /^\s*(?:auto(?:matic)?[ -]?(?:reply|response)|autoreply|auto\s*:|out of (?:the )?office|ooo\b|on (?:annual |parental )?leave|abwesen|automatische antwort|r[ée]ponse automatique|absence\b|absent(?:e)? (?:du bureau|jusqu)|message d['’]absence|respuesta autom[aá]tica|risposta automatica|automatisch antwoord|autosvar)/i;
/** "Hi Nika," before what the person has to say. */
const SALUTATION = /^(?:hi|hello|hey|dear)\b[^\n,!:]{0,40}[,!:\n]\s*/i;
// "stop" alone is an opt-out; "stop by on Tuesday" is not.
const STOP =
  /^\W*(?:(?:please|pls|plz|kindly)[\s,]+)?(?:unsubscribe|stop(?=\s*(?:$|[.!,;\n]|please\b)|\s+(?:all\s+)?(?:(?:these|the|this|your)\s+)?(?:e-?mail|mail|contact|send|messag|writ|spam))|remove (?:me\b|my (?:e-?mail|address|name|details))|opt(?:ing)?[ -]?(?:me )?out\b|take me off\b|do not (?:contact|e-?mail)\b|don['’]?t (?:contact|e-?mail) me\b)/i;

const QUOTE_HEADERS = [
  /^\s*On .{5,200}wrote:\s*$/i,
  /^\s*(?:Am|Le|El|Il|Op) .{5,200}(?:schrieb|a écrit|escribió|ha scritto|schreef).*:?\s*$/i,
];
const DIVIDER =
  /^\s*(?:-{2,}\s*(?:Original Message|Forwarded message|Ursprüngliche Nachricht|Message d['’]origine|Mensaje original)\s*-{2,}|Begin forwarded message:|_{10,}\s*$)/i;
// Outlook quotes without ">": a block of "From:" and "Sent:" lines, in the sender's language.
const FROM_LINE = /^\s*\*?(?:From|Von|De|Van|Da)\s*:\*?\s*\S/i;
const HEADER_LINE =
  /^\s*\*?(?:Sent|Date|To|Subject|Gesendet|Datum|An|Betreff|Envoyé|À|Objet|Enviado|Para|Asunto|Inviato|Oggetto|Verzonden|Aan|Onderwerp)\s*:/i;

/** How many lines at `i` introduce a quoted message; 0 when none does. */
function quoteHeader(lines: string[], i: number): number {
  const line = lines[i];
  if (QUOTE_HEADERS.some((re) => re.test(line))) return 1;
  // A long header is wrapped onto a second line, before "wrote:".
  const two = `${line} ${lines[i + 1]?.trim() ?? ""}`;
  if (/^\s*(?:On|Am|Le|El|Il|Op) /i.test(line) && QUOTE_HEADERS.some((re) => re.test(two)))
    return 2;
  if (DIVIDER.test(line)) return 1;
  return FROM_LINE.test(line) && lines.slice(i + 1, i + 5).some((l) => HEADER_LINE.test(l)) ? 1 : 0;
}

/** Cuts the quoted earlier message and the signature off a reply, leaving what the person wrote. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // Before the person has written anything, a ">" quote is skipped, not the end: some answer below it.
    const wrote = out.some((l) => l.trim());
    if (/^\s*>/.test(line)) {
      if (wrote) break;
      continue;
    }
    const header = quoteHeader(lines, i);
    if (header) {
      const after = lines.slice(i + header).find((l) => l.trim()) ?? "";
      if (wrote || !/^\s*>/.test(after)) break;
      i += header - 1;
      continue;
    }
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
    (BOUNCE_SUBJECT.test(m.subject) &&
      /daemon|postmaster|delivery/i.test(`${m.from} ${m.fromName}`))
  ) {
    return "bounce";
  }
  // A mail client's one-click opt-out may call itself automatic. It is still an opt-out.
  if (/^\s*unsubscribe\s*$/i.test(m.subject)) return "unsubscribe";
  const auto = (h["auto-submitted"] ?? "").toLowerCase();
  // X-Auto-Response-Suppress is not a sign: it asks others not to auto-answer, and people's mail carries it too.
  if (
    (auto && auto !== "no") ||
    h["x-autoreply"] ||
    h["x-autorespond"] ||
    /auto_reply|auto-reply/i.test(h["precedence"] ?? "") ||
    AUTO_SUBJECT.test(m.subject)
  ) {
    return "auto";
  }
  const said = stripQuoted(m.text).slice(0, 240).replace(SALUTATION, "");
  return STOP.test(said) ? "unsubscribe" : "reply";
}

/** The addresses a bounce says could not be reached, and whether the failure is permanent. */
export function bounceDetails(m: RawMail): { addresses: string[]; permanent: boolean } {
  const found = new Set<string>();
  const add = (s: string | undefined) => {
    for (const a of s?.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])
      found.add(a.toLowerCase());
  };
  add(m.headers["x-failed-recipients"]);
  for (const line of m.text.split("\n")) {
    if (/^(?:final|original)-recipient:/i.test(line.trim())) add(line);
  }
  if (!found.size) add(m.text.slice(0, 4000));
  found.delete(m.to.toLowerCase());
  found.delete(m.from.toLowerCase());
  const status =
    m.text.match(/\bStatus:\s*([245])\.\d+\.\d+/i)?.[1] ??
    m.text.match(/\b([45])\d\d[ -]\d\.\d+\.\d+/)?.[1];
  const permanent = status
    ? status === "5"
    : /does not exist|user unknown|no such user|address not found|unknown recipient|invalid recipient|account (?:is )?disabled|\b55\d\b/i.test(
        m.text,
      );
  return { addresses: [...found], permanent };
}
