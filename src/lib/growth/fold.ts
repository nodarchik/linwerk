/**
 * Text as it is compared with a word, a claim or a phrase. Models and word processors write a "risk-free" with a
 * hyphen that does not break, put invisible characters into words and curl the apostrophes; people type two spaces, and
 * mail programs break a line behind a hyphen: none of that changes what a sentence says. Rules about the characters
 * themselves (lengths, links, the name in the greeting) read the original.
 *
 * Letters of another alphabet that look the same, and digits for letters, are not brought together: nobody writes them
 * by accident.
 */

/** One way to read a text, with the way back to the words as they were written. */
export interface Reading {
  text: string;
  /** The place in the original of a place in `text`. */
  origin(at: number): number;
  /** What stands in the original for `length` characters of `text` from `at`. */
  written(at: number, length: number): string;
}

const SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/gu;
/** Marks a place where a line may break, or nothing at all, so there may be two words around it. */
const GAPS = /[\u200b\ufeff]/gu;
/** Soft hyphens, joiners, marks of direction and of style. */
const INVISIBLE = /[\p{Cf}\u034f\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;
/**
 * Full-width and small forms, ligatures and letters of the styles that posts are decorated with. Not fractions, raised
 * digits, "…" or "™", which would come out as something else than they say.
 */
const FORMS =
  /[\u017f\u212a\u212b\ufb00-\ufb06\uff01-\uff5e\uffe0-\uffe6\ufe50-\ufe6b\u2160-\u217f\u24b6-\u24e9\u{1d400}-\u{1d7ff}\u{1f130}-\u{1f149}]|(?=\p{L})[\u2102-\u2138]/gu;
const ACCENTED = /\p{L}\p{M}+/gu;
const APOSTROPHES = /[\u2018\u2019\u201a\u201b\u2032\u02b9\u02bc]|(?<=\p{L})[\u00b4`](?=\p{L})/gu;
const QUOTATION_MARKS = /[\u201c-\u201f\u2033\u00ab\u00bb]/gu;
/** Between two digits every hyphen and dash stays as it is: "10–20", "2019–2024". */
const HYPHENS = /(?<!\p{Nd})[\u2010\u2011\u2043]|[\u2010\u2011\u2043](?!\p{Nd})/gu;
/**
 * A short dash is typed for a hyphen and also between two parts of a sentence, so it may stand for one or not. The
 * long ones, U+2014 and U+2015, only part: "you take no risk—free of charge you can stop" has no "risk-free" in it.
 */
const DASH = "[\\u2012\\u2013\\u2212]";
const DASHES = new RegExp(
  `(?<=\\p{L})${DASH}(?=\\n?[\\p{L}\\p{N}])|(?<=\\p{N})${DASH}(?=\\n?\\p{L})`,
  "gu",
);
/** Anything but one plain space or one bare line break between two words. */
const RUNS = /\s{2,}|[^\S \n]/g;
/** A line break behind the hyphen of a word: the word goes on in the next line. */
const BROKEN_WORD = /(?<=[\p{L}\p{N}]-)\n(?=[\p{L}\p{N}])/gu;
/** Whether a piece of the original has such a dash in it. */
export const hasDash = (s: string) => new RegExp(DASH).test(s);

interface Marked {
  text: string;
  /** For each character, where the piece of the original that it stands for starts and ends. */
  from: number[];
  to: number[];
}

function rewrite(m: Marked, re: RegExp, by: (hit: string) => string): Marked {
  const out: Marked = { text: "", from: [], to: [] };
  let done = 0;
  const keep = (end: number) => {
    out.text += m.text.slice(done, end);
    for (let i = done; i < end; i++) {
      out.from.push(m.from[i]);
      out.to.push(m.to[i]);
    }
  };
  for (const hit of m.text.matchAll(re)) {
    const end = hit.index + hit[0].length;
    keep(hit.index);
    const piece = by(hit[0]);
    out.text += piece;
    for (let i = 0; i < piece.length; i++) {
      out.from.push(m.from[hit.index]);
      out.to.push(m.to[end - 1]);
    }
    done = end;
  }
  if (!done) return m;
  keep(m.text.length);
  return out;
}

const reading = (original: string, { text, from, to }: Marked): Reading => ({
  text,
  origin: (at) => from[at] ?? original.length,
  written: (at, length) => (length > 0 ? original.slice(from[at], to[at + length - 1]) : ""),
});

/** A text that every step below would leave as it is. */
const isPlain = (s: string) => /^[\0-\x7f]*$/.test(s) && !/[^\S \n]| [ \n]|\n |-\n/.test(s);

/**
 * The ways to read a text, the closest first. An invisible gap may stand inside a word or between two, a short dash may
 * join two words or part them ("our guarantee–always"), and a line may end behind a hyphen in the middle of a word, so a
 * text with one of these has two. Whatever is looked for is there when one of them has it.
 *
 * A run of spaces and tabs is one space. Line breaks stay, without the spaces around them: whether two lines are one
 * sentence is for the check to say.
 */
export function readings(original: string): Reading[] {
  if (isPlain(original))
    return [
      {
        text: original,
        origin: (at) => at,
        written: (at, length) => original.slice(at, at + length),
      },
    ];
  const places = Array.from({ length: original.length }, (_, i) => i);
  const start: Marked = { text: original, from: places, to: places.map((i) => i + 1) };
  const forms = (gap: string) => {
    let m = rewrite(start, SPACES, () => " ");
    m = rewrite(m, GAPS, () => gap);
    m = rewrite(m, INVISIBLE, () => "");
    m = rewrite(m, FORMS, (s) => s.normalize("NFKC"));
    m = rewrite(m, ACCENTED, (s) => s.normalize("NFC"));
    m = rewrite(m, APOSTROPHES, () => "'");
    m = rewrite(m, QUOTATION_MARKS, () => '"');
    m = rewrite(m, HYPHENS, () => "-");
    return rewrite(m, RUNS, (s) => s.replace(/[^\n]/g, "") || " ");
  };
  const joined = rewrite(
    rewrite(forms(""), DASHES, () => "-"),
    BROKEN_WORD,
    () => "",
  );
  const parted = forms(" ");
  return [joined, ...(parted.text === joined.text ? [] : [parted])].map((m) =>
    reading(original, m),
  );
}

/** The closest reading alone: the form of a listed word, a claim or a name. */
export const fold = (s: string): string => readings(s)[0].text;

/** All readings as one text, for a search that needs no positions. */
export const everyReading = (s: string): string =>
  readings(s)
    .map((r) => r.text)
    .join("\n.\n");

/** Whether a text has what a pattern looks for. */
export const holds = (text: string, re: RegExp): boolean =>
  readings(text).some((r) => r.text.search(re) >= 0);

/** What a pattern finds in a text, each thing once and as it was written there. */
export function phrasesIn(text: string, re: RegExp): string[] {
  const all = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  const found = new Map<string, string>();
  for (const r of readings(text))
    for (const m of r.text.matchAll(all))
      if (!found.has(m[0])) found.set(m[0], r.written(m.index, m[0].length));
  return [...found.values()];
}
