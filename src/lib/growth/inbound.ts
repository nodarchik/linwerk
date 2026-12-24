import { causeOfRefusal, type RefusalCause } from "./refusals";

/**
 * What kind of message arrived in an outreach mailbox, decided from its headers and text alone. Bounces, out-of-office
 * notes and "unsubscribe" are handled by rule: they must work even when no model is available, and an opt-out must
 * never depend on a model's reading.
 *
 * Everything here runs on text that strangers send, before anyone knows who they are. So every text is cut to a size
 * and every pattern is written so that its work grows with the length of the text and not with its square: a pattern
 * cannot be interrupted, and one crafted email could otherwise hold the process until it is killed.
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
  /** When our mail server received it. */
  date: Date;
  /** The copy of the undelivered message, or of its headers, that a failure notice carries. */
  returned?: string;
  /** Where the sender asked for the answer (Reply-To), lower case. Anybody can write it, so it is never followed. */
  replyTo?: string;
}

export type RawKind = "bounce" | "auto" | "unsubscribe" | "reply";

// ---------------------------------------------------------------------------------------------------------------------
// Sizes

const MAX_TEXT = 40_000;
/** How much of that is kept from the end, where someone who answers below a long quote has written. */
const MAX_TAIL = 10_000;
/** No pattern looks further into a line than this. */
const MAX_LINE = 500;
export const MAX_HEADER = 2_000;

/**
 * Cuts a text that is too long out of its middle, at line ends: what a person says stands at the top or at the bottom.
 * Nothing marks the place, because a line that is no quote would count as the first words of the answer.
 */
export function capText(text: string, max = MAX_TEXT): string {
  if (text.length <= max) return text;
  const tail = text.slice(-Math.min(MAX_TAIL, Math.floor(max / 2)));
  const head = text.slice(0, max - tail.length - 1);
  const end = head.lastIndexOf("\n");
  return `${end > 0 ? head.slice(0, end) : head}\n${tail.slice(tail.indexOf("\n") + 1)}`;
}

// Spaces that take no room. They are used to hide a word from filters, and mail programs leave them behind.
const ZERO_WIDTH = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;

/** Whether a text shows nothing: empty, or only white space and characters without a width. */
export const isBlank = (text: string) => !text.replace(ZERO_WIDTH, "").trim();

// ---------------------------------------------------------------------------------------------------------------------
// The person's own words

const QUOTE_HEADERS = [
  /^On .{5,200}wrote:$/i,
  /^(?:Am|Le|El|Il|Op) .{5,200}(?:schrieb|a écrit|escribió|ha scritto|schreef)/i,
];
const DIVIDER =
  /^(?:-{2,20}\s*(?:Original Message|Forwarded message|Ursprüngliche Nachricht|Message d['’]origine|Mensaje original)\s*-{2,20}|Begin forwarded message:|_{10,}$)/i;
// Outlook quotes without ">": a block of "From:" and "Sent:" lines, in the sender's language.
const FROM_LINE = /^\*?(?:From|Von|De|Van|Da)\s*:\*?\s*\S/i;
const HEADER_LINE =
  /^\*?(?:Sent|Date|To|Subject|Gesendet|Datum|An|Betreff|Envoyé|À|Objet|Enviado|Para|Asunto|Inviato|Oggetto|Verzonden|Aan|Onderwerp)\s*:/i;

const ADDRESS = /[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,200}\.[a-z]{2,24}/gi;
const DOMAIN = /(?<![\w@.-])(?:[a-z0-9-]{1,63}\.){1,4}[a-z]{2,24}(?![\w-])/gi;

/** A line as the patterns read it. */
const start = (line: string | undefined) => (line ?? "").slice(0, MAX_LINE).trim();

/** How many lines at `i` introduce a quoted message; 0 when none does. */
function quoteHeader(lines: string[], i: number): number {
  const line = start(lines[i]);
  if (!line) return 0;
  if (QUOTE_HEADERS.some((re) => re.test(line))) return 1;
  // A long header is wrapped onto a second line, before "wrote:".
  if (/^(?:On|Am|Le|El|Il|Op) /i.test(line)) {
    const two = `${line} ${start(lines[i + 1])}`;
    if (QUOTE_HEADERS.some((re) => re.test(two))) return 2;
  }
  if (DIVIDER.test(line)) return 1;
  return FROM_LINE.test(line) && lines.slice(i + 1, i + 5).some((l) => HEADER_LINE.test(start(l)))
    ? 1
    : 0;
}

/** Cuts the quoted earlier message and the signature off a reply, leaving what the person wrote. */
export const stripQuoted = (text: string): string => withoutQuoted(text, false);

function withoutQuoted(text: string, keepSignature: boolean): string {
  const lines = capText(text).replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  // Before the person has written anything, a ">" quote is skipped, not the end: some answer below it.
  let wrote = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (start(line).startsWith(">")) {
      if (wrote) break;
      continue;
    }
    const header = quoteHeader(lines, i);
    if (header) {
      if (wrote) break;
      let after = i + header;
      while (after < lines.length && !lines[after].trim()) after += 1;
      if (!start(lines[after]).startsWith(">")) break;
      i = after - 1;
      continue;
    }
    if (!keepSignature && /^-- ?$/.test(line)) break;
    out.push(line);
    wrote ||= Boolean(line.trim());
  }
  return out.join("\n").trim();
}

/** Our own footer (mail/compose.ts), where a mail program copied it without marking it as a quote. */
const OUR_FOOTER =
  /not relevant\?\s{1,5}reply\s{1,5}\W{0,2}unsubscribe[^]{0,900}?(?:write again|$)|this is a business enquiry from [^\n]{0,120}below/gi;

/** All that the words of a message are read from. */
type Said = Pick<RawMail, "subject" | "text">;

// A mail program writes a linked address twice in the plain text: "a@b.example <mailto:a@b.example>", and a linked site
// with its whole address behind it.
const LINKED_TWICE =
  /([a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,200}\.[a-z]{2,24})\s{0,3}[<([](?:mailto:)?\1(?:\?[^\s<>()[\]]{0,300})?[>)\]]/gi;
const LINK_BEHIND =
  /((?<![\w@.-])(?:[a-z0-9-]{1,63}\.){1,4}[a-z]{2,24})\s{0,3}[<([]https?:\/\/[^\s>)\]]{1,300}[>)\]]/gi;

// Where a mail program broke a long line, or the line ends in a word that cannot end a sentence: "remove us from
// your list" on two lines is one request. A closing and a word that begins a request keep their line.
const WRAPPED =
  /(?:(?<=[^\n]{60})|(?<=[ \n](?:from|off|of|your|our|my|the|address|aus|von|dem|der|die|ihrem|ihrer|de|votre|la|su|dalla|vostra|van|uit|uw)))[ \t]?\n(?=[\p{Ll}"'<([])(?!(?:please|pls|kindly|remove|unsubscribe|delete|erase|take|stop|opt|do not|don['’]?t|never|no|bitte|ne|non|geen|keine|thanks|thank|regards|best|kind|cheers|yours|viele|gru(?:ss|ß)|mit freund|mfg|lg|vg|merci|cordialement|bien|gracias|saludos|atentamente|cordiali|distinti|saluti|grazie|met vriend|groet)\b)/gu;

/** What the person wrote, in the form the patterns below expect. */
const ownWords = (m: Said, o: { signature?: boolean } = {}) =>
  withoutQuoted(m.text.replace(ZERO_WIDTH, ""), o.signature ?? false)
    .normalize("NFC")
    .replace(OUR_FOOTER, "")
    .replace(WRAPPED, " ")
    .replace(LINKED_TWICE, "$1")
    .replace(LINK_BEHIND, "$1")
    .replace(/\bmailto:/gi, "")
    .trim();

// ---------------------------------------------------------------------------------------------------------------------
// Opt-outs

/** "Hi Nika," before what the person has to say. */
const SALUTATION =
  /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening|day)|hallo|guten (?:tag|morgen|abend)|sehr geehrte[rs]?|bonjour|bonsoir|hola|buenos d[ií]as|buenas tardes|estimad[oa]s?|ciao|buongiorno|salve|gentile|goedendag|goedemorgen|beste|geachte)\b[^\n,!:]{0,60}[,!:\n]\s*/i;

const GREETING = /^(?:hi|hello|hey|dear|hallo|bonjour|hola|ciao)\b(?: (?:there|all|team))?[\s,!]*/i;

// Whoever writes from another mailbox than the one we wrote to names that one: "remove info@example.com from your list".
const MAILBOX = String.raw`[<"'“„([]?[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,200}\.[a-z]{2,24}[>"'”“)\]]?`;
const SITE = String.raw`(?:[a-z0-9-]{1,63}\.){1,4}[a-z]{2,24}`;
/** One mailbox or several: "info@example.com and sales@example.com". */
const MAILBOXES = String.raw`${MAILBOX}(?:(?:,|;| &|,? (?:and|or|und|oder|et|ou|y|e|en|of)) ${MAILBOX}){0,4}`;
/** What it is called before it is named: "our old email address", "all addresses ending in". */
const CALLED = String.raw`(?:(?:my|our|the|this|these|any|all|both|following) ){0,2}(?:(?:old|work|business|company|general|shared) )?(?:(?:e-?mail (?:address(?:es)?|account)|e-?mails?|address(?:es)?(?: ending in)?|domains?|mailbox(?:es)?)(?: |: ?))?`;
/** The end of what was said about it: "remove info@example.com and add Anna" is no opt-out. */
const ENDS = String.raw`(?=\s*(?:$|[!,;)\n]|\.(?:\s|$)|(?:please|thanks|thank you|again|any ?more)\b))`;
const OF_LIST = String.raw`\b[^.!?\n]{0,30}\b(?:lists?|mailings?|database|e-?mails?|distribution|records|crm|systems?|newsletters?)\b`;
const NAMED = [
  `(?:unsubscribe|remove|delete|erase|take|opt) ${CALLED}(?:${MAILBOXES}(?: off| out)?${ENDS}|(?:${MAILBOXES}|@?${SITE}(?: (?:e-?mail )?address(?:es)?)?) (?:from|off|out)${OF_LIST})`,
  `(?:do not|don['’]?t|never|stop) (?:send(?:ing)?|writ(?:e|ing)|e-?mail(?:ing)?|mail(?:ing)?|contact(?:ing)?) (?:(?:any|more|further|your|these) ){0,3}(?:(?:e-?mails?|mails?|messages?) )?(?:to )?${CALLED}${MAILBOX}(?!\\s*,)${ENDS}`,
  // The same with the address in front: "info@example.com wants to be removed", "should not get any more mail".
  `(?:(?:i|we)(?: would|['’]d)? (?:like|want|need|ask(?: for)?) )?${CALLED}${MAILBOXES} (?:(?:(?:wants?|wish(?:es)?|would like|asks?|needs?|has|have|ought|is|are) )?(?:to )?be (?:removed|unsubscribed|deleted|erased|taken off|opted out)\\b|(?:should|must|may) not (?:be (?:contacted|e-?mailed|written to)\\b|(?:get|receive) [^.!?\\n]{0,30}\\b(?:e-?mails?|mails?|messages?|newsletters?)\\b)|(?:does not|doesn['’]?t|do not|don['’]?t|no longer) (?:want|wish)[^.!?\\n]{0,40}\\b(?:e-?mails?|mails?|messages?|newsletters?|contacted)\\b)`,
].join("|");

// "Don't send me a deck yet" is no opt-out, "don't send me emails" is. What goes out to many may have any word before it
// ("cold emails", "your sales pitches"), but not "the": that is one thing they expect.
const SENT_TO_MANY = String.raw`(?:e-?mails?|mails?|messages?|mailings?|spam|junk|newsletters?|offers|ads|advert\w{0,8}|proposals|pitches|promotions?|marketing|follow-?ups|information|solicitations?)`;
const SEND_NOTHING = String.raw`(?=\s*(?:$|[.!,;\n])|\s+(?:(?:any|of|these|those|this|your|more|further|such)\s+){0,4}(?:again|any ?more|anything|more|stuff|these|those|this|in (?:the )?future|please|thanks)\b|\s+(?:(?!(?:the|by|via|per|yet)\b)[\w'’-]{1,20}\s+){0,5}${SENT_TO_MANY}\b)`;

// "stop" alone is an opt-out; "stop by on Tuesday" is not.
const STOP = new RegExp(
  String.raw`^\W*(?:(?:please|pls|plz|kindly)[\s,]+)?(?:unsubscribe|stop(?=\s*(?:$|[.!,;\n]|please\b)|\s+(?:all\s+)?(?:(?:these|the|this|your)\s+)?(?:e-?mail|mail|contact|send|messag|writ|spam))|remove(?=\s*(?:$|[.!\n]))|remove (?:me\b|us\b|(?:my|our|this) (?:e-?mail|address|name|details|company|contact|data)|from (?:your|the|this|all|any|lists?)\b)|opt(?:ing)?[ -]?(?:(?:me|us) )?out\b|take (?:me|us|(?:my|our)(?: [\w-]{1,20}){1,3}) off\b|(?:do not|never) (?:contact|e-?mail)\b|(?:do not|never) write (?:to )?(?:me|us)\b|(?:do not|never) send (?:to )?(?:me|us)\b${SEND_NOTHING}|don['’]?t (?:contact|e-?mail|write to) (?:me|us)\b|don['’]?t send (?:me|us)\b${SEND_NOTHING}|(?:delete|erase) (?:(?:me|us)\b|(?!(?:my|our|all)(?: [\w-]{1,20}){0,2} (?:last|previous|prior|earlier|recent) (?:e-?mails?(?! address)|messages?|notes?)\b)(?:my|our|all)(?: [\w-]{1,20}){0,3} (?:data|details|info(?:rmation)?|records?|address(?:es)?|e-?mails?|contacts?|name|entry|account)\b)|no more (?:e-?mails?|messages?)\b|${NAMED})`,
  "i",
);

// Of a list, and not "aus dem Einkauf": in German the same words say where a colleague works.
const AUS_LISTE = String.raw`(?:aus|von)(?: (?:dem|der|den|diesem|dieser|allen|ihrem|ihrer|ihren|eurem|eurer))?(?: [\wäöüß-]{1,30}){0,2} [\wäöüß-]{0,30}(?:verteiler|liste|datenbank|system|mailing|newsletter|kontakte|kartei|bestand|crm|(?:datei(?:en)?|daten|unterlagen)\b)`;
const DE_LISTE = String.raw`(?:de|des|du|da|dalla|dal|van|uit|von|aus)\b`;

/** The same in the languages of the other countries we write to, as they are usually put. */
const STOP_ELSEWHERE = new RegExp(
  `^\\W*(?:${[
    // German
    "(?:bitte )?(?:(?:vom )?newsletter )?(?:abmelden|abmeldung|abbestellen|austragen)\\b",
    "(?:bitte )?(?:entfernen|l[öo]schen|streichen) sie (?:mich|uns|meine|unsere)\\b",
    // "Nehmen Sie meine Kollegin in Kopie" and "Melden Sie uns Ihre Preise" are answers of somebody who is interested.
    `(?:bitte )?(?:nehmen|tragen|melden) sie (?:mich|uns|meine|unsere)\\b(?:, ?bitte\\b,?)?[^.!?,\\n]{0,60}\\b(?:${AUS_LISTE}|(?:aus|heraus|raus|ab)(?=\\s*(?:$|[.!,;\\n]|(?:bitte|danke)\\b)))`,
    `(?:bitte )?(?:entfernen|l[öo]schen|streichen|nehmen|tragen) sie (?:(?:bitte|die|diese|unsere|meine) ){0,2}(?:(?:e-?mail-?)?adresse )?(?:(?:${MAILBOX}|${SITE}) (?:bitte )?${AUS_LISTE}|${MAILBOX}(?: aus)?${ENDS})`,
    // "Bitte info@example.com aus dem Verteiler nehmen", "ich bitte Sie, info@example.com zu löschen".
    `(?:(?:bitte|hiermit|ich bitte sie|k[öo]nn(?:t?en) sie|w[üu]rden sie|(?:ich|wir) m[öo]chten?),? ){0,3}(?:(?:die|diese|folgende|meine|unsere) )?(?:(?:e-?mail-?)?adresse )?${MAILBOX} (?:bitte )?(?:${AUS_LISTE} )?(?:zu )?(?:l[öo]schen|entfernen|streichen|austragen|abmelden|herausnehmen|rausnehmen|nehmen)\\b`,
    `(?:bitte )?(?:schreiben|kontaktieren) sie (?:bitte )?(?:an )?${MAILBOX} (?:bitte )?nicht (?:mehr|l[äa]nger|weiter)\\b`,
    `(?:hiermit )?(?:melde|bestelle) ich ${MAILBOX} [^.!?\\n]{0,40}\\bab\\b`,
    // "Keine Mail nötig, rufen Sie an" asks for a call.
    "(?:bitte )?(?:keine (?:weiteren (?:e-?mails?|mails?|nachrichten|werbung)|(?:e-?mails?|mails?|nachrichten|werbung)(?=\\s*(?:$|[.!,;\\n]|(?:mehr|bitte|danke|von|an|per|zu|und|oder|dieser|(?:zu)?(?:schicken|senden)|erw[üu]nscht|gew[üu]nscht)\\b)))|(?:kontaktieren|schreiben) sie (?:mich|mir|uns) (?:bitte )?nicht)\\b",
    // French
    "(?:(?:merci de|veuillez|pri[èe]re de) )?(?:(?:me|nous) (?:retirer|supprimer)|(?:(?:me|nous) )?(?:d[ée]sabonn(?:er|ez|ement)|d[ée]sinscri(?:re|vez|ption))|(?:retire[rz]|supprime[rz])[ -](?:moi|nous|mon|mes|notre|nos)\\b)",
    `(?:(?:merci de|veuillez|pri[èe]re de|pou(?:vez|rriez)[ -]vous|je vous (?:prie|demande) de|nous vous (?:prions|demandons) de) )?(?:bien vouloir )?(?:retire[rz]|supprime[rz]|d[ée]sinscri(?:re|vez)|d[ée]sabonne[rz]) (?:l['’]adresse )?(?:${MAILBOX}${ENDS}|(?:${MAILBOX}|${SITE}) ${DE_LISTE})`,
    `(?:(?:merci de|veuillez|pri[èe]re de) )?ne (?:plus|pas) (?:[ée]crire|contacter|envoyer [^.!?\\n]{0,30}) ?(?:[àa] )?${MAILBOX}`,
    "(?:(?:merci de|veuillez|pri[èe]re de) )?ne (?:plus )?(?:me|nous) (?:plus )?(?:contacte|[ée]cri|sollicite)",
    // Spanish
    "(?:por favor,? )?(?:(?:d[eé]n?|dar)(?:me|nos) de baja|baja(?=\\s*(?:$|[.!,\\n]))|no (?:me|nos) (?:contacten?|escriban?)\\b|no (?:me|nos) env[ií]en?(?=\\s*(?:$|[.!,;\\n]|(?:m[áa]s|nada)\\b|(?:(?!(?:el|la)\\b)[^\\s.!?,;]{1,20} ){0,4}(?:correos?|e-?mails?|mensajes?|publicidad|propaganda|spam|ofertas|propuestas|informaci[óo]n)\\b))|elim[ií]n(?:en?|ar)(?:me|nos)\\b)",
    `(?:(?:por favor|pueden?|podr[íi]an?|(?:les? |os )?(?:pido|rogamos|ruego) que),? ){0,2}(?:(?:elimin|borr|quit|retir)(?:en?|ar)|(?:d[eé]n?|dar) de baja) (?:a )?(?:(?:la |esta )?direcci[óo]n )?(?:${MAILBOX}${ENDS}|(?:${MAILBOX}|${SITE}) ${DE_LISTE})`,
    `(?:por favor,? )?no (?:escriban?|env[ií]en?|contacten?) (?:m[áa]s )?(?:[^\\s.!?@]{1,20} ){0,2}(?:a )?${MAILBOX}`,
    `(?:solicit(?:o|amos)|pido|pedimos) la baja de ${MAILBOX}`,
    // Italian
    "(?:per favore,? )?(?:cancell(?:ami|atemi|ateci)\\b|disiscriv|rimuov(?:imi|etemi|eteci)\\b|non (?:mi|ci) (?:contattate|scrivete)\\b)",
    `(?:(?:per favore|pot(?:ete|reste)|vi (?:prego|preghiamo|chiedo|chiediamo) di),? ){0,2}(?:cancell|rimuov|elimin)(?:ate|ete|are|ere|i|a) (?:l['’]indirizzo )?(?:${MAILBOX}${ENDS}|(?:${MAILBOX}|${SITE}) ${DE_LISTE})`,
    `(?:per favore,? )?non (?:scrivete|scrivere|inviate|contattate) (?:pi[ùu] )?(?:[^\\s.!?@]{1,20} ){0,2}(?:a )?${MAILBOX}`,
    // Dutch
    "schrijf (?:mij|me|ons) uit\\b|(?:graag |gelieve )?(?:(?:mij|me|ons) )?(?:uitschrijven|afmelden|(?:te )?verwijderen)\\b|geen (?:e-?mails?|mails?) meer\\b",
    `(?:graag |gelieve )?(?:(?:verwijder|schrijf) (?:het adres )?${MAILBOX}|(?:(?:kunt|wilt) u )?(?:het adres )?${MAILBOX} (?:te )?(?:uitschrijven|afmelden|verwijderen)\\b)`,
  ].join("|")})`,
  "i",
);

/** Where an opt-out in the middle of a message is over: "remove us please", but not "don't email me on Friday". */
const STOP_ENDS = String.raw`(?=\s*(?:$|[.!;\n]|,?\s*(?:please|pls|thanks|thank you|now|immediately)\b))`;

/**
 * An opt-out after a few polite words: "Thanks for your email, but please take us off your list". In the middle of a
 * message the wording has to be plainer than at its start, because "don't call me, write to me" is no opt-out.
 */
const STOP_LATER = new RegExp(
  String.raw`^\W*(?:(?:so|and|but|please|pls|kindly|just|i want to|i(?: would|['’]d) like to|(?:can|could|would) you)[\s,]+){0,3}(?:unsubscribe(?:${STOP_ENDS}|(?=\s*(?:(?:me|us)\b|from (?:your|this|the|all|any)\b)))|(?:remove|take|delete) (?:me|us|(?:my|our|this) (?:e-?mail|address|name|company|contact))\b[^.!?\n]{0,40}\b(?:from|off)\b[^.!?\n]{0,30}\b(?:lists?|mailings?|database|e-?mails?|distribution|records|crm)\b|remove from (?:(?:your|the|this) )?(?:(?:e-?mail|mailing) )?list\b|(?:remove|(?:remove|unsubscribe) (?:me|us)|(?:take|opt) (?:me|us) (?:off|out)|take (?:my|our) (?:(?:e-?mail )?address|name|e-?mail) off|opt out|(?:do not|don['’]?t|never|stop) (?:contact|e-?mail|writ(?:e|ing) to)(?:ing)? (?:me|us))${STOP_ENDS}|(?:do not|don['’]?t|never|stop) (?:contact|e-?mail|writ(?:e|ing) to)(?:ing)? (?:me|us)\b[^.!?\n]{0,20}(?:again|any ?more|further|in (?:the )?future|$)|(?:cease|stop) (?:all )?(?:contact|e-?mail)(?:ing|s)?(?=\s*(?:$|[.!;\n]|(?:me|us)\b))|no (?:more|further) (?:e-?mails?|messages?)\b|${NAMED})`,
  "im",
);

/** A sentence that explains how or when to unsubscribe asks for nothing. */
const CONDITION =
  /^\W*(?:if|to|when|should|unless|in case|wenn|falls|um|si|pour|para|se|per|als|om)\b/i;

/** A line, or a subject, that says nothing but the opt-out. */
const ONLY_STOP = new RegExp(
  String.raw`^\W*(?:${MAILBOX}[\s,:–-]+)?(?:(?:please|pls|plz|kindly)[\s,]+)?(?:unsubscribe|remove from (?:(?:your|the|this) )?(?:(?:e-?mail|mailing) )?list|stop|opt(?:ing)?[ -]?(?:(?:me|us) )?out|(?:remove|delete) (?:me|us|${MAILBOX})|take (?:me|us|${MAILBOX}) off|abmelden|abmeldung|abbestellen|d[ée]sinscription|d[ée]sabonnement|baja|disiscrivimi|uitschrijven|afmelden)(?:[\s,:–-]+(?:me|us|now|please|thanks|thank you|(?:from|off) [\w-]{1,20}(?: [\w-]{1,20}){0,4}|${MAILBOX}|${SITE})){0,3}\W*$`,
  "i",
);

const REPLY_PREFIX = /^\s*(?:(?:re|aw|fwd?|wg|tr|sv|antw)\s{0,3}:\s{0,3}){0,5}/i;

/** A token of our own unsubscribe links (mail/unsubscribe.ts), as far as its form goes. */
const TOKEN = String.raw`\d{1,10}(?:\.[\w-]{1,700}){1,2}`;
const SUBJECT_TOKEN = new RegExp(`^unsubscribe[\\s:]{1,10}(${TOKEN})\\s*$`, "i");
// In a link as we wrote it, or inside the address a mail filter has put around it.
const LINK_TOKEN = new RegExp(`(?:[?&]|%3F|%26)t(?:=|%3D)(${TOKEN})`, "gi");

const subjectOf = (m: Pick<RawMail, "subject">) =>
  m.subject.slice(0, MAX_HEADER).replace(ZERO_WIDTH, "").replace(REPLY_PREFIX, "").trim();

/**
 * The tokens of our unsubscribe links that a message holds: in the subject, as our List-Unsubscribe address asks for
 * it, and in the text, where the quoted email shows whom we wrote to whatever address the answer comes from.
 */
export function tokensIn(m: RawMail): string[] {
  const subject = SUBJECT_TOKEN.exec(subjectOf(m))?.[1];
  const links = [...`${capText(m.text)}\n${m.returned ?? ""}`.matchAll(LINK_TOKEN)].map(
    (l) => l[1],
  );
  return [...new Set([...(subject ? [subject] : []), ...links])].slice(0, 5);
}

/** Mail sent to many at once: a newsletter ends in an "Unsubscribe" that nobody has said to us. */
export const isBulk = (m: RawMail) =>
  Boolean(m.headers["list-id"] || m.headers["list-unsubscribe"]) ||
  /\b(?:bulk|list|junk)\b/i.test(m.headers["precedence"] ?? "");

/** How far into a message the opt-out may begin. */
const OPENING = 240;

/** Where the opt-out stands that comes after a few other words, or null. */
function laterStop(said: string): { at: number; length: number } | null {
  const first = said.slice(0, OPENING);
  let sentence = 0;
  for (const { index, 0: mark } of [{ index: 0, 0: "" }, ...first.matchAll(/[.!?,;:\n]\s*/g)]) {
    const at = index + mark.length;
    if (!mark.startsWith(",")) sentence = at;
    if (CONDITION.test(first.slice(sentence))) continue;
    const clause = first.slice(at);
    const hit = STOP_LATER.exec(clause) ?? STOP_ELSEWHERE.exec(clause);
    if (hit?.index === 0) return { at, length: hit[0].length };
  }
  return null;
}

/** What else the person wrote around an opt-out. */
interface Around {
  before: string;
  /** The words that are read as the opt-out: "remove me from your". */
  what: string;
  /** The rest of the opt-out sentence itself: "from your mailing list". */
  rest: string;
  after: string;
}

/** How much of a message is searched for an opt-out: its first words, lines that say nothing else, or all sentences. */
type Search = "start" | "lines" | "all";

/** What stands around an opt-out in the person's own words, or null when there is none. */
function aroundWords(m: Said, search: Search): Around | null {
  const words = ownWords(m);
  const subject = subjectOf(m);
  if (SUBJECT_TOKEN.test(subject) || (subject.length <= 120 && ONLY_STOP.test(subject)))
    return { before: "", what: subject, rest: "", after: words };
  const split = (said: string, at: number, length: number): Around => {
    const after = said.slice(at + length);
    // Short lines are broken by hand, and "from your list" may stand on the next one.
    const rest =
      /^(?:[^.!?,;:\n]|[.,:](?=[^\s.,:])|\n(?=[a-z0-9._%+-]{1,64}@|(?:from|off|aus|von|vom|de|du|dalla?|van|uit)\b))*/i.exec(
        after,
      )![0];
    return {
      before: said.slice(0, at),
      what: said.slice(at, at + length),
      rest,
      after: after.slice(rest.length),
    };
  };
  // The second form is for a greeting that runs on without a comma: "Hi please unsubscribe me".
  for (const said of [words.replace(SALUTATION, ""), words.replace(GREETING, "")]) {
    const first = said.slice(0, OPENING);
    const hit = STOP.exec(first) ?? STOP_ELSEWHERE.exec(first);
    if (hit) return split(said, 0, hit[0].length);
  }
  if (search === "start") return null;
  const lines = words.split("\n");
  const line = lines.findIndex((l) => l.length <= 120 && ONLY_STOP.test(l));
  if (line >= 0)
    return {
      before: lines.slice(0, line).join("\n").replace(SALUTATION, ""),
      what: lines[line],
      rest: "",
      after: `\n${lines.slice(line + 1).join("\n")}`,
    };
  if (search === "lines") return null;
  const said = words.replace(SALUTATION, "");
  const hit = laterStop(said);
  return hit && split(said, hit.at, hit.length);
}

/** The opt-out in a message, or null. An automatic answer explains such things to everybody (see isDoubtfulAuto). */
const aroundOptOut = (m: RawMail) =>
  aroundWords(m, isBulk(m) ? "start" : isAutomatic(m) ? "lines" : "all");

/** Whether the person asks, in their own words, not to be written to. The email they quote does not count. */
export const optsOut = (m: RawMail): boolean => aroundOptOut(m) !== null;

/** Where the greeting at the end begins: a signature is no further message. */
const CLOSING =
  /^[^\w\n]{0,10}(?:thanks|thank you|thx|many thanks|(?:kind |best |warm )?regards|best|cheers|sincerely|yours|mit freundlichen|viele gr|freundliche gr|(?:mfg|mvg|vg|lg|br|rgds|danke|vielen dank|gru(?:ss|ß))\b|cordialement|bien [àa] vous|merci|saludos|atentamente|gracias|cordiali|distinti|saluti|grazie|met vriendelijke|groet|sent (?:from|with) |get outlook for|von meinem |gesendet (?:von|mit) |outlook f[üu]r |envoy[ée] (?:de|depuis) |enviado desde |inviato da|verzonden (?:vanaf|met) )/im;

/** A name on a line of its own, which begins a signature that has no greeting before it. */
const NAME_LINE =
  /\n[ \t]{0,20}\p{Lu}[\p{L}.'’-]{0,40}(?: {1,3}(?:\p{Lu}[\p{L}.'’-]{0,40}|van|von|der|den|de|del|di|da|la|le)){0,4}[ \t]{0,20}(?=\n|$|\|)/u;

// What people say to be polite, or to explain an opt-out. It is part of a no and no message of its own.
const POLITE =
  /^\W*(?:(?:but|and|so|aber|mais|pero|ma|maar) )?(?:(?:many |vielen |besten |muchas |hartelijk )?(?:thanks|thank you|thx|dank(?:e|jewel)?|bedankt|merci|gracias|grazie)\b|(?:no|nope|nein|non|nee|hi|hello|hallo|bonjour|hola|ciao|sorry|please|bitte|por favor|per favore|s['’]il vous pla[iî]t|svp|alstublieft|(?:no|nein|non|nee),? (?:thanks|thank you|thx|danke|merci|gracias|grazie|bedankt)(?: (?:very|so) much)?|(?:we(?: are|['’]re)|i(?: am|['’]m)) (?:all set|all good|good|fine|covered))\W*$|(?:good|guten) (?:morning|afternoon|evening|day|tag|morgen|abend)\b|(?!.*\b(?:but|yet|until|now)\b)(?:(?:i|we|this|it|that|your)\b.{0,12})?\b(?:not|never|no|\w{2,4}n['’]?t)\b.{0,20}\b(?:interest(?:ed|ing)?|relevant|need|fit|right (?:person|contact|address)|for (?:me|us)|sign(?:ed)? up|subscribed?|asked?|request(?:ed)?)\b|(?:wir haben |ich habe |es besteht )?kein(?:en|e)? (?:interesse|bedarf)\b|(?:pas|plus) int[ée]ress|(?:je ne suis|nous ne sommes) pas int[ée]ress|no (?:me|nos|estoy|estamos) interes|non (?:mi|ci|sono|siamo) interess|geen interesse)/i;

/** A remark longer than this is no politeness any more. */
const POLITE_WORDS = 9;

/** More words than this around an opt-out are a message of their own. */
const FEW_WORDS = 2;

const wordsIn = (text: string) => text.split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w));

// How the sentence of an opt-out goes on: "me FROM your list", "contact us AGAIN". "Unsubscribe RATES are" does not.
const GOES_ON =
  /^\w{0,12}\s*(?:$|(?:e-?mail|mail|contact|send|messag|writ|spam)|(?:from|off|out|of|in|on|at|to|with|about|again|an?|another|any|all|further|cold|unsolicited|unwanted|automated|marketing|sales|promotional|such|immediately|now|please|and|or|me|us|my|our|it|this|these|your|the|aus|von|vom|ab|an|per|zu|und|oder|dieser|mehr|weiter\w*|nicht|bitte|ihre[mnrs]?|eure[mr]?|alle[nr]?|sofort|umgehend|mich|uns|de|des|du|par|plus|s'il|svp|por|del|est[eo]s?|sus?|m[áa]s|pi[ùu]|dalla?|vostr[aeio]|votre|vos|van|naar|uit|uw|jullie|meer|a\.?u\.?b)\b)/i;

/** How many of the addresses in a message are looked up, and how many of its domains. */
const MAX_NAMES = 200;

/** An address or a site, as the words of a message name it. */
const NAME = `(?:${MAILBOX}|${SITE})`;

const NAMES = new RegExp(NAME, "i");
const EACH_NAME = new RegExp(NAME, "gi");
const STARTS_WITH_NAME = new RegExp(`^\\s*${NAME}(?=\\s|$)`, "i");

// "Remove my email ADDRESS from your list": the rest of what they want to be taken off.
const REST_OF_THEIRS =
  /^\s*(?:(?:e-?mail|contact|personal|business|company)[ -])?(?:address(?:es)?|details|data|info(?:rmation)?|name|accounts?)(?=\s|$)/i;

/** "Remove our address info@example.com from your list" goes on after the address. */
const goesOn = (rest: string) =>
  GOES_ON.test(rest.replace(REST_OF_THEIRS, "").replace(STARTS_WITH_NAME, ""));

// Where the sentence of an opt-out turns to something else: "take me off your list AND CALL ME on Tuesday". "And my
// colleagues", "and delete my address" or "and confirm" belong to the opt-out.
const TURNS =
  /(?<=\s)(?:and|but|und|aber|et|mais|y|pero|ma|maar)\s+(?!(?:please |bitte )?(?:me|us|my|our|all|any|do not|don['’]?t|never|not|no|stop|delete|remove|erase|unsubscribe|take|from|the|this|these|other|your|further|confirm|thank\w*|mich|uns|meine|unsere|alle|keine|l[öo]schen|entfernen|nicht|danke|moi|mes|nos|ne|merci|mis|gracias|non|grazie|niet|geen)\b)/i;

const WEEKDAY = String.raw`(?:mon|tues|wednes|thurs|fri|satur|sun)days?|(?:mon|diens|donners|frei|sams|sonn)tags?|mittwochs?|lundi|mardi|mercredi|jeudi|vendredi|lunes|martes|mi[ée]rcoles|jueves|viernes|(?:lune|marte|mercole|giove|vener)d[ìi]|(?:maan|dins|woens|donder|vrij)dag`;
const MONTH_NAME = String.raw`(?:jan(?:uar[yi]?|vier)?|enero|gennaio|feb(?:ruar[yi]?)?|f[ée]vrier|febrero|febbraio|m[aä]r(?:ch|z|s|zo)|maart|a[pvb]ril[e]?|ma[iy]|mayo|maggio|mei|jun[ei]?|juin|junio|giugno|jul[yi]?|juillet|julio|luglio|aug(?:ust(?:us)?)?|ao[ûu]t|agosto|sept?(?:ember|embre|iembre)?|settembre|o[ck]t(?:ober|obre|ubre)?|ottobre|nov(?:ember|embre|iembre)?|de[cz](?:ember|embre|iembre)?|d[ée]cembre|dicembre|diciembre)`;

/**
 * What limits a no: until when, by which way, in which language, or with what exception. "Do not contact me by phone",
 * "schreiben Sie mir nicht vor Montag". It is obeyed as a no all the same, and a person reads it.
 */
const LIMITED = new RegExp(
  `(?<![\\p{L}\\d-])(?:${[
    // Until when
    "week-?ends?|wochenende\\w{0,2}|fin(?:es)? de semana|(?:at|by) night|nachts|abends|in the (?:morning|afternoon|evening)s?",
    `${WEEKDAY}|(?:in|on|by|from|after|before|until|this|next|im|vor|bis|ab|en|avant|hasta|a|prima di|fino a|voor|tot) ${MONTH_NAME}`,
    "before|until|till|during|while|for now|at the moment|tomorrow|(?:this|next) (?:week|month|quarter|year|spring|summer|autumn|fall|winter)",
    "vor (?!allem)|bis|w[äa]hrend|solange|vorerst|zurzeit|momentan|n[äa]chste[nrs]? (?:woche|monat|jahr)|avant|jusqu\\S{0,3}|pendant|pour l['’]instant|antes de|hasta|por ahora|prima d\\S{1,4}|fino a\\S{0,3}|per ora|voorlopig|tot",
    // For how long. Written out, because "take us off your list for good" is no limit.
    "for (?:an? |the |at least |about |some |\\w{1,12} |\\d{1,3} ){0,3}(?:days?|weeks?|months?|quarters?|years?|while|moment|time being|season|holidays?)",
    "(?:in|within|over) the (?:next|coming)|(?:over|during|at) (?:christmas|easter|the (?:holidays?|summer|winter|break))|in q[1-4]|yet",
    "f[üu]r (?:\\w{1,12} ){1,3}(?:tage|wochen|monate|zeit)|im (?:urlaub|sommer|winter)|noch nicht|pour (?:\\w{1,12} ){1,2}(?:jours|semaines|mois)|por (?:\\w{1,12} ){1,2}(?:d[íi]as|semanas|meses)|per (?:\\w{1,12} ){1,2}(?:giorni|settimane|mesi)",
    // By which way, or in which language
    "(?:by|via|per|over|through|on|par|por|al|mit|[üu]ber|auf) (?:(?:the|my|our|mein|unser)\\w{0,2} )?(?:tele)?(?:phone|mobile|cell|linkedin|whatsapp|sms|text|fax|post|xing|teams|slack|skype|telegram|(?:(?:web|contact|online)[ -]?)?form|(?:kontakt)?formular\\w{0,2}|formulaire|telefon|handy|t[ée]l[ée]phone|tel[ée]fono|cellulare|telefoon)|telefonisch|call(?:s|ing)?",
    // Of which kind
    "(?:with|as|mit|als|avec|con) (?:\\w{1,12} )?(?:attach\\w{1,6}|pdfs?|anh[äa]nge?n?|pi[èe]ces? jointes?|allegati|adjuntos)",
    "(?:in|auf|en|in het) (?:german|english|french|spanish|italian|dutch|deutsch|englisch|franz[öo]sisch|allemand|anglais|fran[çc]ais|alem[áa]n|ingl[ée]s|espa[ñn]ol|tedesco|inglese|italiano|duits|engels|nederlands)",
    "(?:at|under|unter|on) (?:my|our|the|meiner|unserer|der) (?:old|former|previous|other|private|personal|alten?|fr[üu]heren|privaten)",
    // With what exception
    "but|except|only|unless|besides|apart from|aber|nur|au(?:ß|ss)er|sondern|mais|sauf|seulement|pero|salvo|excepto|s[óo]lo|solamente|sino|ma|tranne|soltanto|maar|behalve|alleen",
  ].join("|")})(?![\\p{L}\\d])`,
  "iu",
);
/** Words that make it a no to every way of writing: "neither by phone nor by email". */
const EVERY_WAY = /\b(?:e-?mails?|any (?:way|means|channel)|at all)\b/i;
const CHANNEL =
  /(?:phone|mobile|cell|linkedin|whatsapp|sms|text|fax|post|xing|teams|slack|skype|telegram|telefon|handy|t[ée]l[ée]phone|tel[ée]fono|cellulare|telefoon|telefonisch|call(?:s|ing)?)\b/i;

/** The verbs that take somebody off something. What they are taken off tells a no from a wish about something else. */
const TAKE_OFF =
  /(?<!\p{L})(?:remove|delete|erase|take|unsubscribe|opt|entfernen|l[öo]schen|streichen|nehmen|tragen|melden|retire[rz]|supprime[rz]|d[ée]sabonn\w*|d[ée]sinscri\w*|(?:elimin|borr|quit|retir|cancell|rimuov)\p{L}*|baja|verwijder\w*|schrijf|uitschrijven)(?!\p{L})/iu;
const FROM_WHAT =
  /\s(?:off|from|out of|aus|von|vom|du|des|del?|dal|dalla|dai|uit|van)\s+(\S[^]{0,200})$/i;
/** What people are written to from: lists and files, and the emails themselves. */
const LISTED_IN =
  /lists?\b|mailing|data ?base|e-?mails?\b|\bmails?\b|messages?\b|distribution|records?\b|\bcrm\b|systems?\b|newsletter|campaign|sequence|outreach|communication|correspondence|contacts?\b|\bfiles?\b|\bdata\b|register|registry|directory|marketing|\bspam|\bjunk\b|advert|\bsales\b|thread\b|conversation|service\b|platform|software|updates?\b|offers?\b|promotion|subscription|programs?\b|address ?book|\bstuff\b|nonsense|\bads?\b|verteiler|liste|datenbank|system|kontakt|kartei|bestand|datei|daten|unterlagen|adress|werbung|verzeichnis|speicher|\bbases?\b|fichier|diffusion|envois?\b|registre|courriel|publicit|lista|datos|correos?\b|bolet[ií]n|registro|sistema|env[ií]os|publicidad|\bbaja\b|elenco|archivi|contatti|indirizz|rubrica|lijst|bestand|nieuwsbrief|systeem|gegevens|adres|@|\.[a-z]{2,24}\b|^\W*(?:this|these|that|it|them|all|here|you|there|everything)\W*$/i;
/** What may be said about how it is to be done: "from your list immediately, please". */
const HOW =
  /\b(?:please|pls|kindly|now|asap|immediately|at once|right (?:away|now)|straight away|as soon as possible|today|thanks?|thank you|again|any ?more|in (?:the )?future|permanently|completely|entirely|altogether|ever|forever|for good|bitte|sofort|umgehend|danke|merci|svp|gracias|grazie|graag|aub)\b/gi;
/** What of theirs is erased with an opt-out, where the opt-out itself stops at "my": "löschen Sie meine ...". */
const OF_THEIRS =
  /^\W*(?:(?:e-?mail|mail|kontakt|firmen|pers[öo]nlichen?|gesamten?|s[äa]mtlichen?)[ -]?)*(?:adressen?|daten|angaben|kontakte?|eintr[äa]ge?|namen?|firma|infos?|informationen|profil|konto|adresse|e-?mail|mail|noms?|contacts?|coordonn[ée]es|donn[ée]es|soci[ée]t[ée]|entreprise|compte)\b|^\W*\S{1,64}@/i;
const NOT_THE_LATEST =
  /\b(?:my|our|mein\w{0,2}|unser\w{0,2})\s(?:[\w-]{1,20}\s){0,2}(?:old|former|previous|last|earlier|other|second|wrong|duplicate|alten?|letzten?|fr[üu]heren?|falschen?|zweiten?)\b/i;

// Few words that ask for something else: "Stop. Call me.", "Don't email me, call me.", "Remove me, add Anna."
const ASKS_ELSE = new RegExp(
  String.raw`(?<!\p{L})(?:call|ring|phone|text|use|try|ask|add|write|talk|speak|meet|instead|send|(?:an)?rufen?|ruf|passt|schreiben|fragen|nehmen|appele[rz]|[ée]crive[rz]|ll[áa]m\p{L}*|escr[ií]b\p{L}*|chiam\p{L}*|scriv\p{L}*|bel|bellen|${WEEKDAY})(?!\p{L})|@|\d{5}`,
  "iu",
);
const REFUSES =
  /n['’]t(?!\p{L})|(?<!\p{L})(?:not|never|no|stop|nicht|kein\w*|pas|plus|non|niet|geen)(?!\p{L})/iu;
const asksElse = (said: string) => ASKS_ELSE.test(said) && !REFUSES.test(said);

const bareWord = (word: string) =>
  word
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’`]/g, "'")
    .toLowerCase();

/**
 * The words that a plain "do not write to us" is made of: the refusal itself, how one writes, what is sent to many, whom
 * and from now on. What else such a sentence holds may limit it ("for two weeks", "about this role", "so often"), and
 * no list of limits would ever be complete.
 */
const PLAIN_NO = new Set(
  `do not don't dont never no nor neither stop cease please pls plz kindly just and or but i we you your yours want
  would like to can could contact contacting contacted e-mail e email emailing mail mailing write writing send sending
  message messaging messages spam spamming me us my our ours it that this these those them the a an any all of from
  with by via on in at for further more longer anymore again another ever future way ways means reason kind kinds sort
  sorts type whatsoever whatever circumstances under else anybody anyone everybody e-mails emails mails mailings
  newsletter newsletters offer offers ad ads advert adverts advertising advertisement advertisements proposal proposals
  pitch pitches promotion promotions marketing sales follow-up follow-ups followup followups information solicitation
  solicitations junk stuff anything nothing cold unsolicited unwanted automated promotional commercial such now
  immediately asap thanks thank very much address addresses company team colleagues staff office domain mailbox list
  lists database general shared old work business phone telephone mobile text sms post fax linkedin whatsapp
  bitte keine kein keinen weiteren weitere weiterhin weiter werbung werbemails e-mail-adresse mailadresse nachrichten
  nachricht mehr danke vielen dank von ihnen ihrer euch an per zu und oder diese dieser dieses diesem unsere unser unserer
  meine mein meiner adresse adressen firma mich mir uns sie nicht nie niemals wieder nochmals nochmal künftig zukunft der
  den dem die das dass schicken senden zuschicken zusenden schreiben schreibt anschreiben kontaktieren kontaktiert
  erwünscht gewünscht angebote anfragen art jegliche sofort umgehend telefon telefonisch hiermit ab
  abmelden abmeldung abbestellen austragen
  merci de d' veuillez prière ne pas plus nous moi contacter contactez contacte contactent recontacter écrire écrivez écris
  sollicite solliciter sollicitez jamais vos votre courriel courriels envoyer envoyez envoi envois publicité s'il vous
  plaît svp par et ou ni aucun aucune des les le la l' ces ce cette mon mes notre nos adresse désormais avenir l'avenir
  por favor contacte contacten escriba escriban envíe envíen más nada correo correos mensaje mensajes publicidad propaganda
  ofertas propuestas información este esta estos tipo ningún ninguna y o mi mis nuestro nuestra dirección gracias nunca
  su sus se
  favore non ci contattate contattare scrivete scrivere scriveteci inviate inviateci più mai posta messaggi messaggio
  pubblicità vostre vostri vostra grazie né di questo nostro nostra indirizzo
  geen meer aub alstublieft graag bedankt u uw jullie deze ons mij niet en of berichten reclame naar
  uitschrijven afmelden désinscription désabonnement désinscrire désabonner`
    .split(/\s+/)
    .map(bareWord),
);

/** Whether a text says something that is no part of a plain no. */
const goesBeyondNo = (text: string) =>
  (
    text
      .replace(ADDRESS, " ")
      .replace(DOMAIN, " ")
      .match(/[\p{L}\d][\p{L}\p{M}\d'’-]*/gu) ?? []
  ).some((word) => !PLAIN_NO.has(bareWord(word)));

/** What leads into an opt-out: the "but" of "thanks, but please do not write again" is no exception. */
const LEADS_IN = /^\W*(?:(?:so|and|but|und|aber|et|mais|y|pero|ma|en|maar)\s)?/i;

/**
 * Whether the sentence of an opt-out says more than a no, although it begins like one: a limit, an exception, or
 * something that is no list of ours. "Do not contact me by phone", "remove us from the January slot", "löschen Sie uns
 * nicht aus der Planung".
 */
function sentenceSaysMore(what: string, rest: string): boolean {
  const own = `${what}${rest}`.replace(/\s+/g, " ").replace(LEADS_IN, "");
  const limit = LIMITED.exec(own)?.[0];
  if (limit && !(CHANNEL.test(limit) && EVERY_WAY.test(rest))) return true;
  const verb = TAKE_OFF.exec(own);
  if (!verb) return goesBeyondNo(own);
  const [clause, ...others] = own
    .slice(verb.index)
    .split(/\s(?:and|or|as|so|because|since|und|oder|et|y|en|e)\s/i);
  if (/(?<!\p{L})(?:not|nicht)(?!\p{L})/iu.test(clause)) return true;
  // "Remove tom@example.com and add Anna."
  if (others.some((said) => asksElse(said.replace(ADDRESS, "")))) return true;
  if (/(?:meine|unsere|mon|mes|notre|nos)$/i.test(what) && !OF_THEIRS.test(rest)) return true;
  const source = FROM_WHAT.exec(clause)?.[1].replace(HOW, " ") ?? "";
  if (/[\p{L}\d]/u.test(source)) return !LISTED_IN.test(source);
  // "Take me off mute" has nothing between.
  if (/ off$/i.test(what) && /[\p{L}\d]/u.test(rest.split(TURNS)[0].replace(HOW, " ")))
    return !LISTED_IN.test(rest);
  return NOT_THE_LATEST.test(clause);
}

/**
 * What a person said besides opting out, in words: without what goes with an opt-out, such as the rest of its sentence,
 * thanks, a signature, or that they are not interested. Few words that say something else count for more than there
 * are, so that a person reads them.
 */
function saidMore({ before, what, rest, after }: Around): number {
  // Both end a message only when they come after the opt-out.
  const signed = Math.min(
    CLOSING.exec(after)?.index ?? Infinity,
    NAME_LINE.exec(after)?.index ?? Infinity,
  );
  const others = `${before}\n${after.slice(0, signed)}`
    .split(/[.!?,;:\n]+(?:\s|$)|\n/)
    .map((said) => ({ said, words: wordsIn(said) }))
    .filter(({ said, words }) => !(words.length <= POLITE_WORDS && POLITE.test(said)));
  const turn = TURNS.exec(rest);
  const said = turn && goesOn(rest) ? rest.slice(turn.index) : rest;
  const own = wordsIn(said).length > 2 && (turn || !goesOn(rest)) ? wordsIn(said).length : 0;
  const count = others.reduce((n, { words }) => n + words.length, own);
  const other = sentenceSaysMore(what, rest) || others.some((o) => asksElse(o.said));
  return other ? Math.max(count, FEW_WORDS + 1) : count;
}

/**
 * Whether a message says nothing but that its sender wants no more email: its subject does, or its text apart from
 * thanks and a signature. Then nobody can have misread it. It needs no more than the two, so that a stored message
 * can be asked as well.
 */
export function onlyOptsOut(m: Said): boolean {
  const around = aroundWords(m, "all");
  if (around === null) return false;
  const subject = subjectOf(m);
  return ONLY_STOP.test(subject.slice(0, 120)) || SUBJECT_TOKEN.test(subject) || !saidMore(around);
}

/** "We are example.com", "you wrote to info@example.com": whom somebody who opts out writes for. */
const WRITES_FOR = new RegExp(
  `(?<!\\p{L})(?:${[
    `(?:i|we|this|it)(?:['’](?:m|re)| am| are| is) (?:[^\\s.!?@]{1,30} ){0,4}?(?:(?:from|at|of) )?`,
    "(?:i|we) (?:work|write) (?:at|for|from) ",
    "(?:i|we) (?:also )?(?:got|get|receive|received|read) (?:[^\\s.!?@]{1,30} ){0,5}?(?:at |on |under )?",
    "you (?:wrote|write|sent|send|e-?mailed|have|keep) (?:[^\\s.!?@]{1,30} ){0,5}?(?:to |at )?",
    "your (?:e-?mails?|messages?) (?:to|at) ",
    "(?:my|our) (?:[^\\s.!?@]{1,30} ){0,2}?(?:e-?mail|address|mailbox|domain|company|site|website)(?: is)?:? ",
    "(?:ich bin|wir sind|hier (?:ist|schreibt)|sie haben an) (?:[^\\s.!?@]{1,30} ){0,4}?(?:(?:von|bei|der) )?",
    "(?:je suis|nous sommes|ici|soy|somos|sono|siamo|ik ben|wij zijn) (?:[^\\s.!?@]{1,30} ){0,4}?(?:(?:de|chez|di|van) )?",
  ].join("|")})${NAME}`,
  "iu",
);
/** Words that speak of a customer and not of oneself: "we are trusted by example.com". */
const REFERENCE =
  /\b(?:by|like|with|trusted|used|clients?|customers?|helped|von|wie|kunden?|par|comme|por|como|da|come|door|zoals)\b/i;

/** The same between an opt-out and a name in one sentence: what is asked for there is not about them. */
const AS_THEY_DO =
  /\b(?:like|as|says?|said|used|trusted|clients?|customers?|wie|kunden?|comme|clientes?|como|clienti|come|zoals|klanten)\b/i;

/**
 * Whether an opt-out speaks for whoever its words name: it says "remove info@example.com" or "unsubscribe us, we are
 * example.com", or says nothing but the no, so that the name stands in a signature. "Stop writing emails by hand!
 * Teams like example.com use our tool" begins like an opt-out and names somebody too, and is an advertisement.
 */
export function speaksForNamed(m: RawMail): boolean {
  const around = aroundOptOut(m);
  if (around === null) return false;
  const names = (text: string) => NAMES.test(text);
  if (names(around.what)) return true;
  // "Remove our address info@example.com from your list", "no more mail to info@example.com": the name has to be what the
  // no is about. Not "opt out of paper invoices like example.com", "no more emails to answer by hand, ask example.com"
  // nor "stop sending invoices to example.com by hand".
  const asTheyDo = (text: string) => names(text) && AS_THEY_DO.test(text.split(NAMES)[0]);
  if (names(around.rest))
    return (
      goesOn(around.rest) && !asTheyDo(around.rest) && !goesBeyondNo(around.rest.split(NAMES)[0])
    );
  if ([around.before, around.after].some((text) => text.split(/[.!?\n]\s/).some(asTheyDo)))
    return false;
  // Of the other sentences, those that only say who writes, or whom to take off, are part of the no.
  const other = (text: string) =>
    text
      .split(/(?<=[.!?])\s|\n/)
      .filter(
        (said) =>
          wordsIn(said.replace(EACH_NAME, "")).length > 0 &&
          (!WRITES_FOR.test(said) || REFERENCE.test(said) || names(said.replace(WRITES_FOR, ""))),
      )
      .join("\n");
  return (
    saidMore({ ...around, before: other(around.before), after: other(around.after) }) <= FEW_WORDS
  );
}

/** "info[at]example.com", "info (at) example (dot) com": an address as people write it to hide it from machines. */
const plainForm = (text: string) =>
  text
    .replace(/(?<=[\w-]) ?[[({](?:at|@|[äa]t)[\])}] ?(?=[\w-])/gi, "@")
    .replace(/(?<=[\w-]) ?[[({](?:dot|punkt|point|punto|\.)[\])}] ?(?=[\w-])/gi, ".");

/**
 * The addresses and the domains a person names, without those they quote: whom they mean, when they write from another.
 * Those in their signature count, since that is where many say who they are.
 */
export function namedIn(m: Said): { addresses: string[]; domains: string[] } {
  const words = ownWords(m, { signature: true });
  const text = plainForm(`${subjectOf(m)}\n${words}`).toLowerCase();
  const addresses = Array.from(text.matchAll(ADDRESS), ([a]) => a);
  // "All addresses ending in @example.com" names the domain.
  const rest = text.replace(ADDRESS, " ").replace(/(?<![\w.+-])@/g, " ");
  const sites = Array.from(rest.matchAll(DOMAIN), ([d]) => d.replace(/^www\./, ""));
  return {
    addresses: [...new Set(addresses)].slice(0, MAX_NAMES),
    domains: [...new Set([...addresses.map((a) => a.split("@")[1]), ...sites])].slice(0, MAX_NAMES),
  };
}

const TO_LINE = /^\*?(?:To|An|À|A|Para|Aan)\s*:/i;
/** How many lines below "From:" the "To:" of a copied email may stand. */
const HEADER_LINES = 6;

/**
 * Whom a copied email of ours went to, by the header lines above it ("From: ... To: ..."). Somebody who was passed our
 * email shows that way whom it was sent to, also when our link at its end was cut off. `ours` tells our domains: the
 * copy of an email between other people is about nobody.
 */
export function copiedTo(
  m: Pick<RawMail, "text" | "returned">,
  ours: ReadonlySet<string>,
): string[] {
  const lines = `${capText(m.text)}\n\n${m.returned ?? ""}`.split("\n").map((line) =>
    start(line)
      .replace(/^[>\s]+/, "")
      .normalize("NFC"),
  );
  const found = new Set<string>();
  for (const [i, line] of lines.entries()) {
    if (!FROM_LINE.test(line)) continue;
    const from = line.toLowerCase().match(ADDRESS) ?? [];
    if (from.length && !from.some((a) => ours.has(a.split("@")[1]))) continue;
    for (const below of lines.slice(i + 1, i + 1 + HEADER_LINES))
      if (TO_LINE.test(below))
        for (const a of below.toLowerCase().match(ADDRESS) ?? []) found.add(a);
  }
  return [...found].slice(0, MAX_NAMES);
}

/** Whom an opt-out is for, when it does not name them. "Unsubscribe" alone is what every newsletter ends in. */
const FOR_THEMSELVES =
  /(?<!\p{L})(?:me|us|my|our|mich|uns|meine|unsere|moi|nous|mon|mes|notre|nos|mij|ons)(?!\p{L})/iu;

/**
 * Whether the first sentences of a message ask, after some polite words, to take off the writer or somebody they name.
 * It is for what comes through a mailing tool, where only an opt-out in the very first words is obeyed.
 */
export function asksInPassing(m: Said): boolean {
  const said = ownWords(m).replace(SALUTATION, "");
  const hit = laterStop(said);
  if (!hit) return false;
  const words = said.slice(hit.at, hit.at + hit.length);
  return NAMES.test(words) || FOR_THEMSELVES.test(words);
}

// ---------------------------------------------------------------------------------------------------------------------
// What only a person can settle

// A request to see, correct or delete data, or an objection, in words that leave little doubt.
const DATA_REQUEST =
  /\b(?:art(?:icle|ikel|icolo|[ií]culo)?s?\.? ?(?:1[5-8]|2[01])\b(?=[^\n]{0,60}(?:gdpr|dsgvo|ds-gvo|rgpd|avg|regulation|verordnung))|subject access|(?:right|request) (?:of|to|for) (?:access|erasure|be forgotten|object)|copy of (?:all |any |the |my |our )?(?:personal )?(?:data|information)|(?:delete|erase|remove|destroy) (?:all |any |of |the |my |our |everything|personal ){1,5}(?:data|details|information|records?|you (?:hold|have|store))|(?:what|which) (?:personal )?(?:data|information|details) (?:do )?you (?:hold|have|store|keep)|where (?:did|do) you (?:get|got|find|found|obtain) (?:my|our|this)|how (?:did|do) you (?:get|got|find|found|obtain) (?:my|our|this) (?:e-?mail|address|data|details|contact)|(?:meine|unsere|personenbezogenen?) daten|auskunft (?:nach|gem|[üu]ber)|datenauskunft|(?:mes|nos) donn[ée]es|donn[ée]es personnelles|(?:mis|nuestros) datos|datos personales|(?:miei|nostri) dati|dati personali|(?:mijn|onze) gegevens|persoonsgegevens)/i;

// The same as people ask it who know no article of a law. What a customer asks about a project ("what information do
// you need from me?", "what do you know about our industry?") has other verbs, or is not about the person.
const FEW = "(?:[^\\s.!?]{1,15} ){0,2}?";
const DATA_QUESTION = new RegExp(
  `(?<!\\p{L})(?:${[
    `what (?:else |all )?(?:do|did|have|has) (?:you|your (?:company|system|crm)) (?:(?:hold|have|store|stored|keep|kept|saved?|collect|collected) ${FEW}(?:about|on) (?:me|us|my|our)|(?:know|got) ${FEW}(?:about|on) (?:me|my))`,
    `what (?:you|your company) (?:hold|have|store|stored|keep|kept|know|got) ${FEW}(?:about|on) (?:me|us|my)`,
    "(?:who gave you|how come you (?:have|got)) (?:my|our) (?:e-?mail|address|name|data|details|contact|number)",
    "restriction of (?:the )?processing|einschr[äa]nkung der verarbeitung|limitation du traitement|limitaci[óo]n del tratamiento|limitazione del trattamento|beperking van de verwerking",
    `(?:everything|anything|all|whatever)(?: that| which)? you(?:['’]ve| have)? (?:hold|have|stored?|keep|kept|saved|collected|know|got) ${FEW}(?:about|on|of) (?:me|us|my|our)`,
    "where you (?:have |had )?(?:got|get|found|obtained|took|have) (?:my|our) (?:e-?mail|address|name|data|details|contact|number)",
    "(?:restrict|correct|rectify|stop using|stop processing) (?:[^\\s.!?]{1,15} ){0,4}?my (?:personal )?(?:data|details|information)",
    "my personal (?:data|details|information)",
    `was (?:haben|speichern|wissen) sie ${FEW}(?:(?:[üu]ber|von|zu) (?:mich|mir)|(?:[üu]ber|von|zu) uns (?:gespeichert|erfasst))`,
    `welche (?:\\p{L}{1,25} )?(?:daten|informationen|angaben) (?:(?:haben|speichern|besitzen|verarbeiten|f[üu]hren) )?sie ${FEW}(?:[üu]ber|von|zu) (?:mich|mir|uns|meiner)`,
    "was sie (?:alles )?[üu]ber mich (?:wissen|haben|speichern|gespeichert)",
    "woher (?:haben|kennen) sie (?:meine|unsere|diese) (?:\\p{L}{1,20}-?)?(?:adresse|mail|daten|nummer|kontakt\\p{L}{0,8})",
    `quelles? (?:donn[ée]es|informations?) (?:avez|poss[ée]dez|d[ée]tenez|conservez|stockez|gardez)[ -]vous ${FEW}(?:sur|[àa] propos de) (?:moi|nous)`,
    "(?:que savez[ -]vous|ce que vous (?:savez|avez)) (?:sur|de) moi",
    `d['’]o[ùu] (?:tenez|avez|sort\\p{L}{0,4}|provien\\p{L}{0,4}|vien\\p{L}{0,4})(?:[ -]vous)? ${FEW}(?:mon|mes|notre|nos) (?:adresse|e-?mail|mail|courriel|coordonn[ée]es|contact|num[ée]ro|donn[ée]es|nom)`,
    "comment avez[ -]vous (?:eu|obtenu|trouv[ée]|r[ée]cup[ée]r[ée]) (?:mon|mes|notre|nos) (?:adresse|e-?mail|mail|courriel|coordonn[ée]es|contact|num[ée]ro)",
    `qu[ée] (?:datos|informaci[óo]n) (?:tienen?|guardan?|almacenan?|poseen?|conservan?) ${FEW}(?:sobre|de) (?:m[íi]|nosotros)`,
    "(?:de d[óo]nde|c[óo]mo) (?:han? )?(?:sac|obt|consig|consegu|tien|encontr)\\p{L}{1,8} (?:mi|mis|nuestr[oa]s?) (?:correo|e-?mail|direcci[óo]n|datos|contacto|n[úu]mero)",
    `(?:quali|che) (?:dati|informazioni) (?:avete|ha|possedete|conservate|detenete) ${FEW}(?:su|di) (?:di )?(?:me|noi)`,
    "(?:dove|come) avete (?:preso|trovato|ottenuto|avuto) (?:il |la |i |le )?(?:mi[oae]i?|nostr[oaie]) (?:e-?mail|mail|indirizzo|dati|contatt[oi]|numero)",
    `welke (?:gegevens|informatie|data) (?:heeft|hebben|hebt|bewaart|bewaren) ${FEW}(?:van|over) (?:mij|me|ons)`,
    `(?:waar|hoe) (?:heeft|hebben|hebt|haalt|halen|komt|komen) (?:u|jullie|je) ${FEW}(?:mijn|ons|onze) (?:e-?mail(?:adres)?|mailadres|adres|gegevens|nummer)`,
  ].join("|")})(?!\\p{L})`,
  "iu",
);

const asksAboutData = (text: string) => DATA_REQUEST.test(text) || DATA_QUESTION.test(text);

// With an opt-out these words are reason enough for a person to look; alone they may be a customer's question.
const COMPLAINT =
  /\b(?:gdpr|dsgvo|ds-gvo|rgpd|ccpa|pecr|personal data|data protection|privacy|complain(?:t|ts|ing)?|report(?:ing)? (?:you|this)|lawyer|solicitor|attorney|legal|lawsuit|illegal|unlawful|spam(?:m(?:er|ing))?|regulator|authority|ombudsman|ico|cnil|datenschutz|beschwer(?:de|en)|anwalt|abmahnung|rechtswidrig|plainte|avocat|ill[ée]gal|queja|denuncia|abogado|ilegal|reclamo|avvocato|garante|klacht|advocaat)\b/i;

/**
 * Why a person must read a message, whatever else is done with it:
 *
 * data   they ask to see or delete what we hold about them, or complain. The law gives us one month to answer
 * more   an opt-out that also says something else, which nobody would read otherwise: it may even be a yes, because an
 *        opt-out is obeyed in doubt
 */
export function needsPerson(m: RawMail): "data" | "more" | null {
  const words = ownWords(m).slice(0, MAX_TEXT);
  if (asksAboutData(words) || asksAboutData(subjectOf(m))) return "data";
  const around = aroundOptOut(m);
  if (around === null) return null;
  if ([around.before, around.rest, around.after].some((said) => COMPLAINT.test(said)))
    return "data";
  return saidMore(around) > FEW_WORDS ? "more" : null;
}

// Words that may mean "leave us alone", in more forms than the opt-outs above, which are obeyed at once.
const MAYBE_STOP =
  /(?<![\w-])(?:unsubscribe|opt(?:ing)?[ -]?out|remove (?:me|us|my|our)|take (?:me|us) off|(?:remove|delete|erase|take)\b[^.!?\n]{0,60}\b(?:from|off) (?:your|the|this|all|any)\b[^.!?\n]{0,20}\b(?:lists?|mailings?|database|records|crm)|delist|desist|(?:do not|don['’]?t|never|stop) (?:(?:all|any|these|those|your|the|further) ){0,2}(?:contact|e-?mail|mail|messag|newsletter|writ|send|spam|bother)\w*|leave (?:me|us) alone|no (?:more|further) (?:e-?mails?|messages?)|not interested|no interest|abmelden|abbestellen|austragen|verteiler|kein interesse|keine werbung|keine weiteren (?:e-?mails?|mails?|nachrichten)|nicht (?:mehr |weiter )?(?:anschreiben|kontaktieren)|unterlassen sie|d[ée]sinscri\w*|d[ée]sabonn\w*|pas int[ée]ress\w*|ne (?:souhait|veu|d[ée]sir)\w* (?:plus|pas) (?:recevoir|[êe]tre)|ne (?:plus|pas) (?:me |nous |m['’])?(?:recevoir|envoyer|[ée]crire|contacter|recontacter)|arr[êe]te[rz] de|de baja|la baja|no (?:me|nos) contact\w*|no (?:quiero|queremos|deseo|deseamos) (?:recibir|m[áa]s)|dej(?:en|e|ad) de (?:escrib|envi|contact|mand)\w*|cancellar?(?:mi|ci)|disiscriv\w*|non (?:voglio|vogliamo|desidero|desideriamo|scrive\w*)|uitschrijven|afmelden|geen interesse|geen (?:e-?mails?|mails?) meer)/i;

// More of the same. In an automatic answer these say too little, and from somebody we know the inbox agent reads them:
// here nobody else would.
const STRANGER_STOP =
  /(?<![\w-])(?:(?:do not|don['’]?t|no longer) (?:want|wish|need|like)\b[^.!?\n]{0,40}\b(?:e-?mails?|mails?|messages?|mailings?|newsletters?|contacted|hear)\b|(?:nobody|no one|none of us) [^.!?\n]{0,40}\b(?:wants?|needs?|asked for) [^.!?\n]{0,20}\b(?:e-?mails?|mails?|messages?|newsletters?)\b|asked (?:you )?(?:\w+ )?to (?:stop|remove|delete|unsubscribe)|(?:please |now )?stop (?:this|it)\b|you keep (?:on )?(?:e-?mail|writ|send|contact|spam)\w*|still (?:get|receiv)\w* (?:your|these|this|e-?mails|mails)|exclude (?:me|us|my|our)\b|enough (?:e-?mails|mails|spam)|(?:refrain|abstain) from\b|cease\b[^.!?\n]{0,30}\b(?:contact|communicat|correspond|e-?mail|writ|send)\w*|to be (?:removed|unsubscribed|deleted|taken off|excluded)\b|(?:should|must|may) not (?:be (?:contacted|e-?mailed)|(?:get|receive)\b[^.!?\n]{0,30}\b(?:e-?mails?|mails?|messages?)\b)|get (?:me|us) off|lose (?:my|our|this) (?:e-?mail|address|number|contact|details)|don['’]?t do (?:this|that|it) (?:again|any ?more)|(?:are|is) (?:unwanted|not wanted|not welcome)|(?:remove|delete|unsubscribe) (?:pls|plz|please|this address)\b|remove from (?:the |your |this )?(?:mailing )?list|keine (?:weiteren |weitere )?(?:angebote|kontaktaufnahmen?|zusendungen|anfragen)\b|widersprech\w*|widerspruch|in ruhe\b|(?:adresse|mich|uns)\b[^.!?\n]{0,60}\b(?:l[öo]schen|streichen|entfernen|austragen)\b(?=\W*$)|stop pub\b|pas de (?:pub|publicit[ée])\b|(?:cessez|cesser) de|keine (?:e-?mails?|mails?|nachrichten)\b[^.!?\n]{0,30}\b(?:mehr|von ihnen|bekommen|erhalten)\b|h[öo]ren sie (?:bitte )?(?:damit )?auf|ne (?:m['’] ?|me |nous )(?:[ée]cri|envo|contact|sollicit)\w* (?:plus|pas)|stop aux? (?:e-?mails?|mails?)|enleve[rz][ -](?:moi|nous)|(?:qu[ií]t|b[óo]rr|s[áa]qu|elim[ií]n|ret[ií]r)\w{0,3}(?:me|nos) de|no (?:me|nos) (?:env[ií]|mand|escrib)\w*|(?:togli|rimuov|cancell|elimin)\w{0,4}(?:mi|ci) d[ai]|non (?:mand|invi|scriv|contatt)\w{1,4}(?:mi|ci)\b|basta (?:con |alle |le )?(?:e-?mail|mail|messagg|pubblicit)\w*|smett\w* di|(?:mio|nostro) indirizzo (?:dal|dalla|dai)\b|niet meer (?:benader|mail|schrijv|contact|aanschrijv|lastigvall)\w*|laat (?:mij|me|ons) met rust|haal (?:mij|me|ons) (?:van|uit)|stop met (?:mailen|e-?mailen|schrijven))/i;

// Words that say nobody reads the address any more.
const GONE =
  /\b(?:no longer (?:work|with|employed|at\b|part)\w*|(?:has|have) left|left the (?:company|firm|business)|nicht mehr (?:bei|im|f[üu]r|t[äa]tig)|ne travaille plus|a quitt[ée]|ya no trabaja|non lavora pi[ùu]|niet meer (?:werkzaam|in dienst))/i;

// Every sales email ends in a sentence that explains to us how to unsubscribe, and asks for nothing. That a link does not
// work, or "I would be glad if you would stop", is no such sentence.
const EXPLAINS =
  /\b(?:click|klicken|cliquez|clic|clicca|klik|link)\b(?![^.!?\n]{0,80}\b(?:(?:not|n['’]t) work|broken|still)\b)|\b(?:reply|respond|answer|write back|antworten|r[ée]pond\w*|responda|rispond\w*)\b[^.!?\n]{0,40}\b(?:unsubscribe|stop|remove|opt|no|abmelden)\b|\byou (?:can|may|could) (?:\w+ ){0,2}(?:unsubscribe|opt|reply|manage)|\b(?:i|we)(?:['’]ll| will(?! report)| won['’]t)\b[^.!?\n]{0,30}\b(?:stop|remove|not|never|e-?mail|contact|reach|write|follow)|\bif (?:you(?:['’]re|['’]d| are| do(?! not stop| not remove)| don(?!['’]?t (?:stop|remove))| would (?:like|prefer|rather)| want| wish| prefer| no)|this|it|now|that)\b|\bunsubscribe (?:here|at any|any ?time)|^\W*(?:not?|don['’]?t|kein|pas|sin|geen)\b[^?\n]*\?/i;

/**
 * Whether a message nobody was found for may ask us to stop, in words that the patterns for an opt-out miss: a person
 * then reads it. Mail to many and sentences that only explain an opt-out do not count, or every sales email from
 * another firm would become a to-do.
 */
export const mayOptOut = (m: RawMail): boolean =>
  !isBulk(m) &&
  // The dot in an address ends no sentence.
  sentences(unnamed(`${subjectOf(m)}\n${ownWords(m)}`)).some(
    (said) => (MAYBE_STOP.test(said) || STRANGER_STOP.test(said)) && !explains(said),
  );

/** The text with something without a dot in place of every address and site in it. */
const unnamed = (text: string) => text.replace(ADDRESS, "their@address").replace(DOMAIN, "website");

const sentences = (text: string): string[] => text.match(/[^.!?\n]+[.!?]*/g) ?? [];

const explains = (said: string) => CONDITION.test(said) || EXPLAINS.test(said);

// What automatic answers are for: to say that someone is away, or that a message has arrived.
const PLAIN_AUTO =
  /out of (?:the )?office|\b(?:ooo|away|absen\w*|vacation|holidays?|pto|sabbatical|on (?:\w{1,12} )?leave|closed|limited access|(?:back|return\w*) (?:on|in|to|by)|not (?:be )?in the office)\b|abwesen|urlaub|feiertag|nicht im (?:b[üu]ro|haus)|geschlossen|\b(?:cong[ée]s?|vacances|ferm[ée]e?s?|vacaciones|cerrad[oa]s?|ferie|chius[oi]|vakantie|afwezig|gesloten)\b|\bauto(?:mat|-?repl)|(?:received|receipt of) your|thank(?:s| you) for (?:contacting|reaching|getting|writing|your)|(?:get back|respond|reply) to you|\b(?:ticket|case|reference) ?(?:number|no\b|id\b|#|\d)|f[üu]r ihre (?:nachricht|anfrage|e-?mail)|avons bien re[çc]u|hemos recibido|abbiamo ricevuto|hebben (?:uw|je) /i;

/**
 * Whether an automatic answer has to be read by a person before anyone is written to again: it may mean "leave us
 * alone", or it is not what automatic answers are for. Ticket systems mark what a person typed as automatic too.
 */
export function isDoubtfulAuto(m: RawMail): boolean {
  const words = ownWords(m);
  if (MAYBE_STOP.test(words) || GONE.test(words) || needsPerson(m) !== null) return true;
  return Boolean(words) && !AUTO_SUBJECT.test(subjectOf(m)) && !PLAIN_AUTO.test(words);
}

// ---------------------------------------------------------------------------------------------------------------------
// The kind of a message

const BOUNCE_FROM = /^(?:mailer-daemon|postmaster|mail-daemon|bounces?)(?:[+-][^@]*)?@/i;
const BOUNCE_SUBJECT =
  /undeliver(?:able|ed)|delivery status notification|delivery (?:has )?fail|returned mail|failure notice|mail delivery (?:failed|subsystem)|could not be delivered|non remis|unzustellbar/i;
const AUTO_SUBJECT =
  /^\s*(?:auto(?:matic)?[ -]?(?:reply|response)|autoreply|auto\s*:|out of (?:the )?office|ooo\b|on (?:annual |parental )?leave|abwesen|automatische antwort|r[ée]ponse automatique|absence (?:du bureau|jusqu)|absent(?:e)? (?:du bureau|jusqu)|message d['’]absence|respuesta autom[aá]tica|risposta automatica|automatisch antwoord|autosvar)/i;

const header = (m: RawMail, name: string) => (m.headers[name] ?? "").slice(0, MAX_HEADER);

/** Whether a mail system says that it is one. Anybody can write these; they prove nothing about what was sent. */
export const fromMailSystem = (m: RawMail): boolean =>
  BOUNCE_FROM.test(m.from) ||
  /report-type="?delivery-status/i.test(header(m, "content-type")) ||
  Boolean(m.headers["x-failed-recipients"]);

function isBounce(m: RawMail): boolean {
  if (fromMailSystem(m)) return true;
  const sender = `${m.from} ${m.fromName}`.slice(0, MAX_HEADER);
  return (
    BOUNCE_SUBJECT.test(m.subject.slice(0, MAX_HEADER)) &&
    /daemon|postmaster|delivery/i.test(sender)
  );
}

function isAutomatic(m: RawMail): boolean {
  const auto = header(m, "auto-submitted").trim().toLowerCase();
  // X-Auto-Response-Suppress is not a sign: it asks others not to auto-answer, and people's mail carries it too.
  return (
    (auto !== "" && !/^no\b/.test(auto)) ||
    Boolean(m.headers["x-autoreply"] || m.headers["x-autorespond"]) ||
    /auto_reply|auto-reply/i.test(header(m, "precedence")) ||
    AUTO_SUBJECT.test(m.subject.slice(0, MAX_HEADER))
  );
}

/**
 * The opt-out comes first. A ticket system marks the answer a person typed as automatic, and a one-click opt-out may
 * call itself that; either way somebody asked to be left alone.
 */
export function rawKind(m: RawMail): RawKind {
  if (optsOut(m)) return "unsubscribe";
  if (isBounce(m)) return "bounce";
  return isAutomatic(m) ? "auto" : "reply";
}

// ---------------------------------------------------------------------------------------------------------------------
// Failure notices

/** What the failed server said, from the machine-readable part of a notice. A long answer is folded over several lines. */
const SERVER_SAID = /^(?:status|diagnostic-code):.{0,500}(?:\n[ \t]{1,20}\S.{0,500}){0,5}/gim;
const DIAGNOSTIC = /^diagnostic-code:/im;
/** Where a notice in plain words goes on with a copy of our own email. */
const COPY_BELOW =
  /^\W{0,10}(?:below this line is a copy|(?:this is )?(?:a |the )?(?:copy|original message(?! (?:was received|details))|returned message)\b)/im;

/**
 * The addresses a bounce says could not be reached, whether the failure is permanent, and what it is about. Only a
 * permanent failure of the address itself is a reason never to write to it again.
 */
export function bounceDetails(m: RawMail): {
  addresses: string[];
  permanent: boolean;
  cause: RefusalCause;
} {
  const text = capText(m.text);
  const found = new Set<string>();
  const add = (s: string) => {
    for (const a of s.match(ADDRESS) ?? []) found.add(a.toLowerCase());
  };
  add(header(m, "x-failed-recipients"));
  for (const line of text.split("\n")) {
    if (/^(?:final|original)-recipient:/i.test(start(line))) add(start(line));
  }
  if (!found.size) add(text.slice(0, 4000));
  found.delete(m.to.toLowerCase());
  found.delete(m.from.toLowerCase());
  const status =
    text.match(/\bStatus:\s{0,20}([245])\.\d{1,3}\.\d{1,3}/i)?.[1] ??
    text.match(/\b([45])\d\d[ -]\d\.\d{1,3}\.\d{1,3}/)?.[1] ??
    // "Sorry, no mailbox here by that name. (#5.1.1)"
    text.match(/\(#([245])\.\d{1,3}\.\d{1,3}\)/)?.[1];
  const permanent = status
    ? status === "5"
    : /does not exist|user unknown|no such user|address not found|unknown recipient|invalid recipient|account (?:is )?disabled|\b55\d\b/i.test(
        text,
      );
  // Unfolded, so that words are found that a line break stands between.
  const said = (text.replace(/\r/g, "").match(SERVER_SAID) ?? [])
    .map((field) => field.replace(/\n[ \t]+/g, " "))
    .join("\n");
  const notice = text.slice(0, 4000);
  const cause = causeOfRefusal(
    DIAGNOSTIC.test(said) ? said : `${said}\n${notice.slice(0, COPY_BELOW.exec(notice)?.index)}`,
  );
  // As in the sender (faultOf): what does not exist by an answer that names our own address may be that one. A notice in
  // plain words has our address in other places too, so there it has to be the only one in the server's answer.
  const us = m.to.toLowerCase();
  const ours = DIAGNOSTIC.test(said)
    ? said.toLowerCase().includes(us)
    : notice.split("\n").some((line) => {
        const answer = line.slice(Math.max(line.search(/\b5\d\d[ -]/), 0)).toLowerCase();
        const named: string[] = answer.match(ADDRESS) ?? [];
        return (
          named.includes(us) && named.every((a) => a === us) && causeOfRefusal(answer) === "address"
        );
      });
  // A server that only ever said "try again later" has not said that the address is wrong, whoever gave up in the end.
  const later =
    /^diagnostic-code:\s{0,10}(?:[^;\n]{0,40};\s{0,10})?4\d\d\b/im.test(said) &&
    !/^diagnostic-code:\s{0,10}(?:[^;\n]{0,40};\s{0,10})?5\d\d\b/im.test(said);
  return {
    addresses: [...found],
    permanent,
    cause: cause === "address" && (ours || later) ? "other" : cause,
  };
}

/** The Message-IDs of the message a failure notice is about, from its own headers and from the copy it returns. */
export function returnedIds(m: RawMail): string[] {
  const copies = `${m.returned ?? ""}\n${capText(m.text)}`;
  const quoted = [...copies.matchAll(/^[> \t]{0,10}Message-ID:\s{0,20}(<[^<>\s]{3,400}>)/gim)];
  const ids = [m.inReplyTo, ...m.references, ...quoted.slice(0, 20).map((hit) => hit[1])];
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

// ---------------------------------------------------------------------------------------------------------------------
// Absence notes

const DAY = 86_400_000;
/** No absence note holds a sequence back for longer. */
const MAX_AWAY_DAYS = 180;

/** Month names and their short forms without accents, in English, German, French, Spanish, Italian and Dutch. */
const MONTHS: Record<string, number> = Object.fromEntries(
  [
    "january jan januar janvier enero gennaio januari",
    "february feb februar fevrier fevr febrero febbraio februari",
    "march mar marz mars marzo maart mrt",
    "april apr avril abril aprile",
    "may mai mayo maggio mei",
    "june jun juni juin junio giugno",
    "july jul juli juillet juil julio luglio",
    "august aug aout agosto augustus",
    "september sep sept septembre septiembre settembre",
    "october oct oktober okt octobre octubre ottobre",
    "november nov novembre noviembre",
    "december dec dezember dez decembre diciembre dicembre",
  ].flatMap((names, month) => names.split(" ").map((name) => [name, month])),
);
const MONTH = `(${Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join("|")})`;

type Reading = [year: string | undefined, month: number, day: number];

/** The forms a date is written in, each with the ways it can be read. */
const DATES: { form: RegExp; read: (g: (string | undefined)[]) => Reading[] }[] = [
  { form: /\b(20\d\d)-(\d\d)-(\d\d)\b/g, read: ([y, m, d]) => [[y, Number(m) - 1, Number(d)]] },
  {
    form: new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th|er|\\.)? {0,2}(?:of |de )?${MONTH}\\b\\.?(?:,? (?:de )?(20\\d\\d)\\b)?`,
      "g",
    ),
    read: ([d, m, y]) => [[y, MONTHS[m!], Number(d)]],
  },
  {
    form: new RegExp(`\\b${MONTH}\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (20\\d\\d)\\b)?`, "g"),
    read: ([m, d, y]) => [[y, MONTHS[m!], Number(d)]],
  },
  // With dots the day comes first everywhere.
  {
    form: /\b(\d{1,2})\. ?(\d{1,2})\.(?: ?(20\d\d|\d\d)\b)?/g,
    read: ([d, m, y]) => [[y, Number(m) - 1, Number(d)]],
  },
  // With a slash it depends on the country, so both readings are kept.
  {
    form: /\b(?!24\/7\b)(\d{1,2})\/(\d{1,2})(?:\/(20\d\d|\d\d))?\b/g,
    read: ([a, b, y]) => [
      [y, Number(b) - 1, Number(a)],
      [y, Number(a) - 1, Number(b)],
    ],
  },
];

// The words that stand before the last day of an absence, or the first day back.
const UNTIL =
  /(?:\b(?:until|till|til|through|thru|to|back|return\w{0,5}|re-?open\w{0,3}|resum\w{0,5}|available (?:again )?(?:from|on)|bis|zuruck|wieder|ab|jusqu\w{0,3}|au|retour|revien\w{0,4}|rentr\w{0,4}|hasta|al|vuel\w{0,4}|regres\w{0,4}|fino|rientr\w{0,4}|torn\w{0,4}|tot|terug|weer)\b[^\n!?]{0,40}|[-\u2013] ?)$/;

/** The first moment of a day as it was written, or null when there is no such day or it has passed. */
function dayAhead([year, month, day]: Reading, from: Date): number | null {
  const at = (y: number) => {
    const d = new Date(Date.UTC(y, month, day));
    return d.getUTCMonth() === month && d.getUTCDate() === day ? d.getTime() : null;
  };
  const today = Math.floor(from.getTime() / DAY) * DAY;
  if (year) {
    const t = at(Number(year) + (year.length === 2 ? 2000 : 0));
    return t !== null && t >= today ? t : null;
  }
  const y = from.getUTCFullYear();
  const t = [at(y), at(y + 1)].find((d) => d !== null && d >= today) ?? null;
  // Written without a year, a day that comes round in ten months or more is one that has just passed.
  return t !== null && t - today <= 300 * DAY ? t : null;
}

/**
 * When someone who is away may be written to again: a day after the date their note gives, and at most 180 days ahead.
 * Null when the note gives no clear date. Of several dates, and of two ways to read one (03/04), the later counts: an
 * email that comes late does less harm than one that comes during the absence.
 */
export function awayUntil(m: RawMail): Date | null {
  const text = `${subjectOf(m)}\n${ownWords(m).slice(0, 3000)}`
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[ \t\u00a0]*\n(?![ \t]*\n)|[ \t\u00a0]+/g, " ");
  let latest: number | null = null;
  for (const { form, read } of DATES) {
    for (const hit of text.matchAll(form)) {
      if (!UNTIL.test(text.slice(Math.max(0, hit.index - 60), hit.index))) continue;
      for (const reading of read(hit.slice(1))) {
        const day = dayAhead(reading, m.date);
        if (day !== null) latest = Math.max(latest ?? 0, day);
      }
    }
  }
  if (latest === null) return null;
  return new Date(Math.min(latest + DAY, m.date.getTime() + MAX_AWAY_DAYS * DAY));
}
