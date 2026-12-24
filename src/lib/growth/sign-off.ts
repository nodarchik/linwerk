/** The words a message is signed off with, in the languages of the countries we write to. */
const CLOSING =
  /^[^\p{L}\n]{0,5}(?:(?:many |with )?thanks(?: again| in advance)?|thank you|thx|(?:(?:with|kind|kindest|best|warm|warmest) )*regards|best(?: wishes)?|all the best|cheers|sincerely|yours(?: sincerely| truly)?|mit freundlichen gr[üu](?:ß|ss)en|(?:viele|beste|freundliche|liebe) gr[üu](?:ß|ss)e|mfg|vg|lg|cordialement|bien [àa] vous|merci|saludos(?: cordiales)?|un saludo|atentamente|gracias|(?:cordiali|distinti) saluti|saluti|grazie|met vriendelijke groet(?:en)?|groet(?:en|jes)?|(?:med )?v[äa]nliga h[äa]lsningar|(?:med )?venlig hilsen|mvh|pozdrawiam|z powa[żz]aniem|cumprimentos|obrigad[oa])(?=[^\p{L}]|$)/iu;

const NAME =
  /^[^\p{L}\d]{0,4}(?:(?:Dr|Mr|Mrs|Ms|Prof)\.? )*(\p{Lu}[\p{L}'’-]{1,30})(?: \p{Lu}[\p{L}'’.-]{0,30}){0,3}[.,]?$/u;

/** Closings that may as well speak to us: "Thanks Nika, sounds good" is not signed by Nika. */
const THANKS = /\b(?:thanks|thank you|thx|merci|gracias|grazie|obrigad[oa])\b/i;

/** Words that stand alone on a line like a name does, and are none. */
const NO_NAME =
  /^(?:team|support|sales|info|office|hello|hi|hey|dear|yes|no|ok|okay|sure|thanks|interested|interesting|sent|from|regards|best|the|we|it|and|unsubscribe|stop|please|customer|reception|accounts?|marketing|engineering|c[efiopt]o|cdo|ciso|vp|head|director|manager|founder|technical|managing|hr|it|finance|billing|purchasing|procurement|operations|legal|administration|helpdesk|service|buchhaltung|einkauf|vertrieb|empfang|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/i;
/** A line that names a department or a company, however much it looks like a name. */
const NO_PERSON = /\b(?:team|gmbh|ltd|limited|inc|llc|b\.?v|plc)\.?$/i;

/** The start of a job title, as it follows a name. */
const TITLE =
  /^(?:c[efiopt]o|cdo|ciso|[se]?vp|vice president|head|(?:managing |technical |engineering )?director|(?:[\w-]+ )?manager|(?:co-?)?founder|(?:lead|senior|software|staff|principal) [\w-]+|owner|partner|president)\b/i;
/** A sentence that begins with a word and a comma ("However, we need ...") and is no signature. */
const SENTENCE =
  /^(?:i|we|you|it|this|that|there|if|no|not)\b|[?!]$|(?<!\b(?:inc|ltd|co|corp))\.$/i;

/** What stands in front of the title or the company on a signature's line. */
function beforeTitle(line: string, signed: boolean): string {
  const [name] = line.split(/\s*(?:\||\/\/)/u);
  const cut = (signed ? /\s*(?:[,([]|\s[-–—]\s|\p{Extended_Pictographic})/u : /,|\s[-–—]\s/u).exec(
    name,
  );
  if (!cut) return name;
  const rest = name
    .slice(cut.index + cut[0].length)
    .trim()
    .replace(/[)\]]$/, "");
  // A comma stands in any line, so what follows it has to read like a signature: a title where nothing else says
  // that this is one, and no sentence below a closing.
  return (signed && rest.length <= 60 && !SENTENCE.test(rest)) || TITLE.test(rest)
    ? name.slice(0, cut.index)
    : line;
}

/** The first name on a line. `signed` says that the line stands below a closing. */
const nameIn = (text: string | undefined, signed = false): string | null => {
  const line = (text ?? "").slice(0, 200).replace(/\*/g, "").trim().replace(/\s+/g, " ");
  if (CLOSING.test(line)) return null;
  const name = beforeTitle(line, signed).trim();
  const first = NO_PERSON.test(name) ? null : NAME.exec(name)?.[1];
  return first && !NO_NAME.test(first) ? first : null;
};

/**
 * The first name a message is signed with, or null when it carries none that can be told with confidence. Whoever
 * answers for a general mailbox is not on record, and this is the only place that says who they are. `text` is the
 * message without what it quotes.
 */
export function signedName(text: string): string | null {
  const lines = text
    .slice(-3000)
    .split("\n")
    .map((l) => l.trim());
  const nextTo = (i: number) => lines.slice(i + 1).find(Boolean);
  // Below a closing, or on the same line: "Best, Anna".
  for (let i = lines.length - 1; i >= 0; i--) {
    const closing = CLOSING.exec(lines[i]);
    if (!closing) continue;
    const rest = lines[i].slice(closing[0].length).replace(/^[^\p{L}]+/u, "");
    const toUs = rest !== "" && THANKS.test(closing[0]);
    // Thanks in the first line, with more below it, open the message.
    if (toUs && nextTo(i) && !lines.slice(0, i).some(Boolean)) continue;
    const found = nameIn(rest || nextTo(i), !toUs);
    if (found) return found;
  }
  // Below the dashes a mail program puts over a signature. After the closings, because a company may stand there.
  const dashes = lines.findLastIndex((l) => /^[-–—]{2,}$/.test(l));
  const below = dashes < 0 ? null : nameIn(nextTo(dashes), true);
  if (below) return below;
  const last = lines.findLastIndex(Boolean);
  if (last < 0) return null;
  const start = lines.lastIndexOf("", last) + 1;
  // A paragraph of its own that begins with a name (a title or a phone number may follow), or a name in the last line.
  // Neither when it is all they wrote.
  if (start > 0 || start < last) {
    const found = (start > 0 && nameIn(lines[start])) || (last > 0 && nameIn(lines[last]));
    if (found) return found;
  }
  // "Can we talk on Thursday? Anna"
  return nameIn(/[.?!]\s+(\p{Lu}\p{Ll}+)$/u.exec(lines[last].slice(-200))?.[1]);
}
