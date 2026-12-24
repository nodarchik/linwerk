/** The words a message is signed off with, in the languages of the countries we write to. */
const CLOSING =
  /^[^\p{L}\n]{0,5}(?:(?:many |with )?thanks(?: again| in advance)?|thank you|thx|(?:(?:with|kind|kindest|best|warm|warmest) )*regards|best(?: wishes)?|all the best|cheers|sincerely|yours(?: sincerely| truly)?|mit freundlichen gr[üu](?:ß|ss)en|(?:viele|beste|freundliche|liebe) gr[üu](?:ß|ss)e|mfg|vg|lg|cordialement|bien [àa] vous|merci|saludos(?: cordiales)?|un saludo|atentamente|gracias|(?:cordiali|distinti) saluti|saluti|grazie|met vriendelijke groet(?:en)?|groet(?:en|jes)?|(?:med )?v[äa]nliga h[äa]lsningar|(?:med )?venlig hilsen|mvh|pozdrawiam|z powa[żz]aniem|cumprimentos|obrigad[oa])(?=[^\p{L}]|$)/iu;

const NAME =
  /^[^\p{L}\d]{0,4}(?:(?:Dr|Mr|Mrs|Ms|Prof)\.? )*(\p{Lu}[\p{L}'’-]{1,30})(?: \p{Lu}[\p{L}'’.-]{0,30}){0,3}[.,]?$/u;

/** Words that stand alone on a line like a name does, and are none. */
const NO_NAME =
  /^(?:team|support|sales|info|office|hello|hi|hey|dear|yes|no|ok|okay|sure|thanks|interested|interesting|sent|from|regards|best|the|we|it|and|unsubscribe|stop|please)$/i;

const nameIn = (line: string | undefined): string | null => {
  const first = NAME.exec((line ?? "").slice(0, 200).trim().replace(/\s+/g, " "))?.[1];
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
  // Below a closing, or on the same line: "Best, Anna".
  for (let i = lines.length - 1; i >= 0; i--) {
    const closing = CLOSING.exec(lines[i]);
    if (!closing) continue;
    const rest = lines[i].slice(closing[0].length).replace(/^[^\p{L}]+/u, "");
    const found = nameIn(rest || lines.slice(i + 1).find(Boolean));
    if (found) return found;
  }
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
