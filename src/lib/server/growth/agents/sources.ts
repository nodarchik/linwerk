import "server-only";
import { withoutLegalForm } from "@/lib/growth/legal-forms";
import { unwrapped } from "@/lib/growth/quality";
import { PARTICLE } from "../erase";
import { latinDigits, SCALE_WORDS } from "./languages";

/**
 * How what an agent says about a page is compared with the page: the figures in a text, one form for an address, and
 * one form for a quotation. Articles and research on a company are held to the same comparison.
 */

export interface Figure {
  raw: string;
  index: number;
  /** Value and unit in one form, so that "40,000" and "40k", or "42%" and "42 per cent", are the same figure. */
  key: string;
}

const UNIT = String.raw`\s?%|\s?per\s?cent\b|\s?percentage\s+points?\b|x\b|×|k\b|m\b|bn\b|\s?thousand\b|\s?million\b|\s?billion\b`;
const NUMBER = new RegExp(String.raw`(?<!\d|\d[.,])\d+(?:[.,]\d+)*(${UNIT})?`, "gi");
const RANGE_TAIL = new RegExp(String.raw`^\s?(?:-|–|to)\s?\d+(?:[.,]\d+)*(${UNIT})`, "i");
const SCALE: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  million: 1e6,
  bn: 1e9,
  billion: 1e9,
};

export function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const before = text.slice(Math.max(0, m.index - 4), m.index);
    // Part of a name (B2B, Q3, K8s) or of a versioned one (HTTP/2, UTC+4): not a figure.
    if (/\p{L}$/u.test(before) && !/(?:USD|EUR|GBP)$/.test(before)) continue;
    if (!m[1] && /\p{L}[-/+.]$/u.test(before)) continue;
    // In "30-40%" the unit belongs to both ends.
    const written = m[1] ?? text.slice(m.index + m[0].length).match(RANGE_TAIL)?.[1] ?? "";
    const unit = written.trim().toLowerCase().replace(/\s+/g, " ");
    const digits = m[0].slice(0, m[0].length - (m[1]?.length ?? 0));
    // A bare year is a date.
    if (!unit && /^(?:199\d|20[0-3]\d)$/.test(digits)) continue;
    const value =
      Number(digits.replace(/,(?=\d{3}(?!\d))/g, "").replace(",", ".")) * (SCALE[unit] ?? 1);
    const kind = /^(?:%|per ?cent)$/.test(unit)
      ? "%"
      : /^percentage/.test(unit)
        ? "pp"
        : /^[x×]$/.test(unit)
          ? "x"
          : "";
    out.push({ raw: m[0], index: m.index, key: `${Number.isNaN(value) ? digits : value}${kind}` });
  }
  return out;
}

/** One form for the ways the same page is addressed, so that a source is recognised as the page that was opened. */
export function pageKey(url: string): string {
  const at = url.trim();
  if (!URL.canParse(at)) return at;
  const { hostname, pathname, search } = new URL(at);
  return `${hostname.replace(/^www\./, "")}${pathname.replace(/\/+$/, "")}${search}`;
}

/**
 * Characters that turn the direction of the text beside them, and others that are not seen and can stand inside a word.
 * In a title from a page they can make another address of the one that stands behind it. The joiners stay: some scripts
 * and emoji need them.
 */
const DIRECTION = /[\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u206f]/g;
export const withoutDirection = (s: string) => s.replace(DIRECTION, "");
/** The same for an address, which has to lead to the same page as before. */
export const directionEncoded = (url: string) => url.replace(DIRECTION, encodeURIComponent);

/** Text without line breaks and the different forms of quotes and dashes. */
const evened = (s: string) =>
  withoutDirection(s)
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c-\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00ad|[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/**
 * A text in small letters, with every character in its place. "İ" is the only capital whose small form is longer. The
 * text is lowered as a whole, because the form of a Greek letter depends on the end of its word.
 */
const small = (s: string) => s.replace(/\u0130/g, "i").toLowerCase();

/** Text as it is compared: evened, and without case. */
export const comparable = (s: string) => small(evened(s));

/** The sentence as it was quoted, without the quotation marks or the dots a writer puts around it. */
export const quoted = (s: string) =>
  comparable(s)
    .replace(/^(?:["']|\.{3})+|(?:["']|\.{3})+$/g, "")
    .trim();

const plain = (s: string) => comparable(s).normalize("NFD").replace(/\p{M}/gu, "");

/** Whether an address is on a company's own site, or on a part of it such as careers.sample.example. */
export function isOnSite(url: string, domain: string): boolean {
  if (!URL.canParse(url)) return false;
  const host = new URL(url).hostname.replace(/\.$/, "");
  return host === domain || host.endsWith(`.${domain}`);
}

interface Named {
  name: string;
  domain: string;
}

/**
 * The words by which a company is found on a page. What stands in brackets at the end of its name is left out, unless
 * that leaves a single word: "Acme (Software)" is not every other company called Acme.
 */
function wordsOfName(name: string): string[] | null {
  const words = (s: string) => withoutLegalForm(s).match(/[\p{L}\p{N}]+/gu);
  const short = words(name);
  return short?.length === 1 ? words(name.replace(/[()]/g, " ").trim()) : short;
}

/** Whether a page names a company, with or without its legal form, or its web address. */
export function namesCompany(page: string, { name, domain }: Named) {
  const text = plain(page);
  const words = wordsOfName(plain(name));
  // "Sample Works" is also written "Sample-Works" and "SampleWorks".
  const forms = [
    ...(words
      ? [`(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]{0,3}")}(?![\\p{L}\\p{N}])`]
      : []),
    `(?<![\\p{L}\\p{N}-])${escaped(plain(domain))}(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`,
  ];
  return forms.some((form) => new RegExp(form, "u").test(text));
}

/**
 * Whether a text names a person: their first and last name as on record, in whole words. A name of one word is not
 * looked for, because it may be a word like any other.
 */
export function namesPerson(text: string, fullName: string): boolean {
  const words = plain(fullName).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length < 2) return false;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]{1,3}")}(?![\\p{L}\\p{N}])`,
    "u",
  ).test(plain(text));
}

// ---------------------------------------------------------------------------------------------------------------------
// Where a quotation stands on a page, and what the page says around it

/** Stands for the end of a line while a page is compared. It occurs in no text. */
const LINE = "\ue000";
const END = new RegExp(`[.!?]["')\\]]* |${LINE}`);
/** Letters of a script that has no capitals, where nothing tells a name from another word. Georgian counts as small. */
const NO_CAPITALS = /[\p{Lo}\p{Script=Georgian}]/u;
const SMALL_FIRST = /^(?!\p{Script=Georgian})\p{Ll}/u;
/** What a full stop belongs to without ending a sentence: "J. Sample", "Dr. Sample", "Sample Ltd. has", "20 Mio. Euro". */
const SHORTENED =
  /(?<![\p{L}\p{N}]|\p{L}')(?:\p{L}|dr|prof|mrs?|ms|[js]r|inc|ltd|p[vt]e|pvt|pty|co|corp|st|nr|bzw|ca|approx|vs|ggf|mio|mrd|tsd)$/iu;
/** The same only in front of a number. "No." alone is an answer, and "art" a word. */
const SHORTENED_NUMBER = /(?<!\p{L})(?:no|art|abs|tel)$/iu;
/** Short names of months that are no whole ones, such as "may" and "mai", which need no full stop. */
const SHORT_MONTH =
  /(?<!\p{L})(?:jan|janv|ene|febr?|févr|mar|mrz|mrt|apr|avr|abr|jun|jul|juil|aug|sept?|o[ck]t|nov|de[cz]|déc|dic)$/u;

/** Whether a full stop at `at` stands inside a date: "3. Dezember", "Dec. 3", "Sept. 2026", "3. 12. 2026". */
function isInDate(text: string, at: number, next: string): boolean {
  const front = small(text.slice(Math.max(0, at - 7), at));
  const day = /(?<!\d)(?:0?[1-9]|[12]\d|3[01])$/;
  if (day.test(front) && MONTH_FIRST.test(small(next))) return true;
  if (/^(?:\d{1,2}|(?:19|20)\d\d)(?!\d|[.,]\d)/.test(next) && SHORT_MONTH.test(front)) return true;
  if (/^(?:0?[1-9]|1[0-2])\. ?(?:(?:19|20)\d\d|\p{Ll})/u.test(next)) return day.test(front);
  return /^(?:19|20)\d\d(?!\d)/.test(next) && /(?<!\d)\d{1,2}\. ?\d{1,2}$/.test(front);
}

/** Whether a sentence goes on behind a full stop at `at`, whatever stands in front of it: "Ltd. has", "3. Dezember". */
const goesOnBehind = (text: string, at: number, next: string) =>
  SMALL_FIRST.test(next) || isInDate(text, at, next);

/** Whether what END has found in a text with its capitals ends a sentence. In doubt it goes on: too much is shown then. */
function isEnd(text: string, at: number, mark: string): boolean {
  if (mark[0] !== ".") return true;
  const next = text.slice(at + mark.length, at + mark.length + 20);
  if (goesOnBehind(text, at, next)) return false;
  const front = text.slice(Math.max(0, at - 8), at);
  return !SHORTENED.test(front) && !(SHORTENED_NUMBER.test(front) && /^\d/.test(next));
}

/**
 * What may follow the full stop of a short form that is no end for certain: a small letter, the rest of a legal form, or
 * a short remark behind which the sentence goes on, as in "Inc. (NYSE: SMPL) has" and "Ltd. - based in Leeds - has". In
 * "Ltd. (see map) The office" and "Ltd. - the office has been open" it does not.
 */
const REST_OF_NAME =
  /^(?:(?:\([^().!?]{1,40}\) ?){0,2}(?:\p{Ll}|- \p{Ll}[^.!?]{0,60}? - )|(?:\([^().!?]{1,40}\) ?){1,2}[,;:]|(?:KG|KGaA|OHG|Ltd|Limited|Inc|LLC|Co|Corp|Bhd)(?![\p{L}-]))/u;
/** Two letters that belong together: "e. K.", "S. A.", "z. B.". */
const LETTER = /(?<![\p{L}\p{N}]|\p{L}')\p{L}$/u;
const LETTER_FIRST = /^\p{L}\.(?!\p{L})/u;
/**
 * Other ends of a company's name that are written with a full stop: "Mock Bros. has", "Sample Sp. z o.o.". They are asked
 * for only where the name goes on for certain. In front of another capital they mostly end a sentence.
 */
const SHORT_NAME =
  /(?<![\p{L}\p{N}])(?:bros|assoc|intl|mfg|cie|plc|ll[cp]|ltda|lda|sp|sdn|bhd|kft|zrt|nyrt)$/iu;
const SHORT_NUMBER = /(?<!\p{L})(?:n[or]|ca|approx)$/iu;
/** A title in front of a name. Behind the name of a street, "St." and "Dr." are no titles: "Mock St." */
const TITLE =
  /(?<![\p{L}\p{N}])(?:Prof|Mrs?|Ms|(?<=(?:^|[^\p{L}\p{N}])\p{Ll}\p{L}*,? |, |Prof\. )(?:St|Dr))$/u;

/**
 * The page as its dates are looked for: the full stop of a short form is a comma there, so that "Sample Ltd. has grown
 * since 2011" is one sentence. Everything keeps its place. Only what is no end for certain counts. In doubt a sentence
 * ends here, unlike the one that is shown, because an old year of the next one would be excused, or count as its own.
 */
const withoutShortForms = (written: string, text: string) =>
  text.replace(/\.([")\]]*) /g, (stop, marks: string, at: number) => {
    const front = written.slice(Math.max(0, at - 40), at);
    const next = written.slice(at + stop.length, at + stop.length + 160);
    if (REST_OF_NAME.test(next) && (SHORTENED.test(front) || SHORT_NAME.test(front)))
      return `,${marks} `;
    if (marks) return stop;
    if (LETTER.test(front) && LETTER_FIRST.test(next)) return ", ";
    if (/^\d/.test(next) && SHORT_NUMBER.test(front)) return ", ";
    const name = /^\p{Lu}\p{L}*/u.exec(next);
    return name && TITLE.test(front) && !OPENERS.has(small(name[0])) ? ", " : stop;
  });

/** Where the sentences end in a text whose short forms were taken care of. */
const bordersIn = (text: string) =>
  [...text.matchAll(new RegExp(END, "g"))]
    .map((e) => ({ from: e.index, to: e.index + e[0].length }))
    .filter(({ from, to }) => text[from] !== "." || !isInDate(text, from, text.slice(to, to + 20)));

const NOT = /\b(?:not|never|no(?!\. ?\d)|cannot|nor|neither|without)\b|n't\b/;
/** What makes "5" in "raised 5 million" or "5.4" another figure. */
const GOES_ON = new RegExp(`^(?:[.,]\\d| ?%| ?(?:per ?cent|percent)\\b|[ -]?${SCALE_WORDS})`, "u");

export type Quotation =
  | {
      /** The page in the form its dates are looked for. */
      page: string;
      /**
       * Where the sentence it stands in begins and ends there, as far as its dates go. It can be shorter than the one that
       * is shown: a full stop that may be an end is one here.
       */
      from: number;
      to: number;
      /** That sentence as the page writes it, and the same cut to a length that can be shown beside others. */
      sentence: string;
      shown: string;
      /** What the sentence has in front of the quotation and behind it. */
      added: [front: string, behind: string];
    }
  | { problem: "missing" | "cut" | "denied" };

/** The longest sentence that is shown whole, and how much stays in front of a quotation in a longer one. */
const SHOWN_CHARS = 400;
const SHOWN_BEFORE = 150;

/**
 * Whether a text may be cut at a place: at the space behind a comma or a similar mark, unless a capital follows, or
 * between two words in small letters of which neither is a small word of a last name.
 */
function mayCut(text: string, at: number): boolean {
  if (text[at] !== " ") return false;
  const front = text.slice(text.lastIndexOf(" ", at - 1) + 1, at);
  const [next, afterNext = ""] = text.slice(at + 1).split(" ", 2);
  // "Berg, van der, Jan" and "Berg, v. d., Jan".
  if (/[,;:\u060c\u061b]["')\]]*$/.test(front))
    return !/^[^\p{L}]*\p{Lu}|^\p{L}\./u.test(next) && !PARTICLE.test(next.replace(/[,;:]$/, ""));
  // "Sophie in 't Veld".
  if ([front, next].some((word) => /^'\p{L}{1,2}$/u.test(word))) return false;
  // "Jan in het Veld". Elsewhere "het" is a word like any other, so only a capital behind it tells.
  if (next === "het" && /^\p{Lu}/u.test(afterNext)) return false;
  return [front, next].every((word) => {
    const bare = word.replace(/^["'([]+|["')\]]+$/g, "");
    // A full stop inside a sentence belongs to a short form: "Jan v. d. Berg".
    return SMALL_FIRST.test(bare) && !/[\p{Lu}.]/u.test(bare) && !PARTICLE.test(bare);
  });
}

/**
 * A long sentence, cut around the quotation that stands in it from `at` to `end`. The quotation itself is never
 * shortened, however long it is. Dots say where something is missing. No cut is made beside a capital or a small word
 * of a last name, nor between two words of a script without capitals, so that a name is not left in half: it could not
 * be found again to be erased. Empty when there is no such place.
 */
function cutAround(sentence: string, at: number, end: number): string {
  if (sentence.length <= SHOWN_CHARS) return sentence;
  const mayBegin = (i: number) => i <= 0 || mayCut(sentence, i - 1);
  const mayEnd = (i: number) => i >= sentence.length || mayCut(sentence, i);
  let from = end <= SHOWN_CHARS ? 0 : Math.max(0, at - SHOWN_BEFORE);
  const earliest = from - SHOWN_BEFORE;
  while (from < at && !mayBegin(from)) from++;
  while (from > earliest && !mayBegin(from)) from--;
  if (!mayBegin(from)) return "";
  let to = Math.min(sentence.length, Math.max(end, from + SHOWN_CHARS));
  const latest = to + SHOWN_BEFORE;
  while (to > end && !mayEnd(to)) to--;
  while (to < latest && !mayEnd(to)) to++;
  if (!mayEnd(to)) return "";
  return `${from > 0 ? "..." : ""}${sentence.slice(from, to)}${to < sentence.length ? "..." : ""}`;
}

/**
 * Finds a quotation on a page. It has to stand there in whole words and numbers, and not behind a "not" of the same
 * sentence that was left out: "open an office" from "did not open an office" says the opposite of the page.
 */
export function findQuote(page: string, quote: string): Quotation {
  const written = evened(unwrapped(page.replace(/\r\n?/g, "\n")).replace(/\n/g, ` ${LINE} `));
  const text = small(written);
  const ends = [...written.matchAll(new RegExp(END, "g"))]
    .filter((e) => isEnd(written, e.index, e[0]))
    .map((e) => ({ from: e.index, to: e.index + e[0].length }));
  const dated = withoutShortForms(written, text);
  const borders = bordersIn(dated);
  const words = quoted(quote).split(" ").map(escaped);
  if (!words[0]) return { problem: "missing" };
  let problem: "missing" | "cut" | "denied" = "missing";
  for (const m of text.matchAll(new RegExp(words.join(`[ ${LINE}]+`), "g"))) {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    const cut =
      (/^[\p{L}\p{N}]/u.test(m[0]) && /[\p{L}\p{N}]$/u.test(before)) ||
      (/^\d/.test(m[0]) && /(?:\d[.,]|[$€£] ?)$/.test(before)) ||
      (/[\p{L}\p{N}]$/u.test(m[0]) && /^[\p{L}\p{N}]/u.test(after)) ||
      (/\d$/.test(m[0]) && GOES_ON.test(after));
    if (cut) {
      if (problem === "missing") problem = "cut";
      continue;
    }
    const from = ends.findLast((e) => e.to <= m.index)?.to ?? 0;
    const lead = text.slice(from, m.index);
    if (NOT.test(lead)) {
      problem = "denied";
      continue;
    }
    const behind = m.index + m[0].length;
    // A quotation with its full stop is a whole sentence already, unless the page goes on in small letters: "Ltd. has".
    const mark = /[.!?]["')\]]*$/.exec(m[0]);
    const isWhole =
      mark !== null &&
      !(
        mark[0][0] === "." &&
        written[behind] === " " &&
        goesOnBehind(written, m.index + mark.index, written.slice(behind + 1, behind + 21))
      );
    const to = isWhole ? behind : (ends.find((e) => e.from >= behind)?.from ?? text.length);
    const stop = /^[.!?]["')\]]*/.exec(text.slice(to))?.[0].length ?? 0;
    const lines = new RegExp(` ?${LINE} ?`, "g");
    const inLine = (s: string) => s.replace(lines, " ");
    const [front, quotation, rest] = [
      written.slice(from, m.index),
      m[0],
      written.slice(behind, to + stop),
    ].map(inLine);
    const whole = inLine(written.slice(from, to + stop));
    const sentence = whole.trim();
    const at = front.length - (whole.length - whole.trimStart().length);
    return {
      page: dated,
      from: borders.findLast((e) => e.to <= m.index)?.to ?? 0,
      to: borders.find((e) => e.to > behind)?.from ?? text.length,
      sentence,
      shown: cutAround(sentence, at, at + quotation.length),
      added: [front, rest],
    };
  }
  return { problem };
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A year in the foot of a page says nothing about what stands above it. Everything else keeps its place. */
const withoutCopyright = (text: string) =>
  text.replace(/(?:©|\(c\)|\bcopyright\b)[^\d\n]{0,20}\d{4}(?:\s?[-–]\s?\d{4})?/gi, (found) =>
    " ".repeat(found.length),
  );

/** The years a text names. An amount or a count such as "2,000" or "$2000" is none. */
export const yearsIn = (text: string): string[] => [
  ...new Set(
    withoutCopyright(text).match(
      /(?<![\p{L}\d]|\d,|[$€£]\s?)(?:19|20)\d{2}(?![\p{L}\d%]|[.,]\d)/gu,
    ) ?? [],
  ),
];

const either = (names: string[]) =>
  names
    .filter(Boolean)
    .flatMap((n) => n.split("|"))
    .sort((a, b) => b.length - a.length)
    .join("|");

/** The languages that the pages of companies we write to are mostly in. */
const LANGUAGES = "en de fr nl es it pt sv da nb fi pl".split(" ");

/** What the twelve months are called there, in the form texts are compared in, as patterns. */
const MONTHS = Array.from({ length: 12 }, (_, i) => {
  const day = new Date(Date.UTC(2026, i, 15));
  const names = LANGUAGES.flatMap((language) =>
    (["long", "short"] as const).flatMap((month) =>
      [{ month }, { month, day: "numeric" } as const].map((form) =>
        comparable(
          new Intl.DateTimeFormat(language, { ...form, timeZone: "UTC" })
            .formatToParts(day)
            .find((p) => p.type === "month")!.value,
        ).replace(/\.$/, ""),
      ),
    ),
  );
  // A month that is written as a number has no name.
  const named = [...new Set(names)].filter((name) => /^\p{L}{3,}$/u.test(name));
  return {
    any: named.map(escaped).join("|"),
    /** Those that are hardly another word: "may" and "march" count only beside a number. */
    alone: named
      .filter((name) => name.length > 4 && name !== "march")
      .map(escaped)
      .join("|"),
  };
});

/** The name of a month at the start of a text: "3. Dezember". */
const MONTH_FIRST = new RegExp(`^(?:${either(MONTHS.map((m) => m.any))})(?!\\p{L})`, "u");

/**
 * Months and weekdays as they are written with a capital. Only whole names, and only in the two languages that write
 * them so: "Jan", "Julio", "Domingo" and "Maja" are people.
 */
const CALENDAR = new Set(
  ["en", "de"].flatMap((language) => {
    const named = (form: Intl.DateTimeFormatOptions, month: number, day: number) =>
      new Intl.DateTimeFormat(language, { ...form, timeZone: "UTC" })
        .format(new Date(Date.UTC(2026, month, day)))
        .toLowerCase();
    return [
      ...Array.from({ length: 12 }, (_, i) => named({ month: "long" }, i, 15)),
      ...Array.from({ length: 7 }, (_, i) => named({ weekday: "long" }, 0, i + 1)),
    ];
  }),
);

/** Words that sentences begin with and that are no names. */
const OPENERS = new Set(
  `a after also an and as at before but by during earlier following for from has have here his how however if in it its
   last later more my no not now of on once one our she since so that the their then there these they this those though
   to today under until we when where while with within yesterday you your
   am an auf aus bei bis damit das der die diese dieser ein eine er es für heute ihr im in mit nach sein seit sie so
   unser unsere und vom von vor wir zu zum zur
   au avec dans depuis en l la le les nous notre pour une
   con desde el las los nuestra nuestro para una
   het naar ons onze op sinds voor`.split(/\s+/),
);

/**
 * Whether what a sentence adds in front of its quotation and behind it can name nobody, as far as its capitals tell: it
 * has none but in the company's own name, in a month or a weekday, and in an ordinary first word. An address of an email
 * mostly holds a name, and in a script without capitals nothing tells.
 */
export function addsNoName([front, behind]: [string, string], company: string): boolean {
  const wordsIn = (s: string) => s.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const own = new Set(wordsIn(company).map(plain));
  if (/@|\[at\]|\(at\)/i.test(`${front} ${behind}`)) return false;
  const first = wordsIn(front).findIndex((w) => /\p{L}/u.test(w));
  return [...wordsIn(front), ...wordsIn(behind)].every((word, i) => {
    if (NO_CAPITALS.test(word)) return false;
    if (!/\p{Lu}/u.test(word)) return true;
    const name = small(word);
    return own.has(plain(word)) || CALENDAR.has(name) || (i === first && OPENERS.has(name));
  });
}

/** How far from a sentence its date may stand, and how much of a page is its top. */
const NEAR = 300;

interface PageDate {
  year: number | null;
  month: number | null;
  day: number | null;
}
interface FoundDate extends PageDate {
  from: number;
  to: number;
  /** Whether the year stands there, and was not taken from another date. */
  full: boolean;
  /** Whether it says when the page was changed. Such a date only ever speaks against a later one. */
  ofPage: boolean;
}

const MONTH_NAME = `(?<name>${either(MONTHS.map((m) => m.any))})\\.?`;
const YEAR = "(?<year>(?:19|20)\\d{2})";
const MONTH = "(?<month>0?[1-9]|1[0-2])";
const DAY = "(?<day>0?[1-9]|[12]\\d|3[01])";
/** The ways a date is written, each as a whole: "20.12.2026", "december 3, 2026", "3 december", "2026". */
const DATE_FORMS = [
  `${DAY}(?:st|nd|rd|th|\\.)?,? (?:of |de )?${MONTH_NAME}(?:,? (?:de |of )?${YEAR})?`,
  `${MONTH_NAME} ${DAY}(?:st|nd|rd|th)?(?:,? ${YEAR})?`,
  `${MONTH_NAME},? (?:de |of )?${YEAR}`,
  `${YEAR}[-/.]${MONTH}(?:[-/.]${DAY})?`,
  `(?<one>\\d{1,2})[-/.] ?(?<two>\\d{1,2})[-/.] ?${YEAR}`,
  `${MONTH}[-/.]${YEAR}`,
  `(?<name>${either(MONTHS.map((m) => m.alone))})`,
  `(?<!\\d,|[$€£] ?)${YEAR}(?!%|[.,]\\d)`,
].map((form) => new RegExp(`(?<![\\p{L}\\d])(?:${form})(?!\\d|(?!t\\d)\\p{L})`, "gu"));
const NAMED = MONTHS.map((m) => new RegExp(`^(?:${m.any})$`, "u"));

/** The dates a match may stand for: 3/4/2026 is one in March or one in April. */
function readingsOf(g: Record<string, string | undefined>): PageDate[] {
  const year = g.year ? Number(g.year) : null;
  if (g.one && g.two) {
    const [a, b] = [Number(g.one), Number(g.two)];
    return [
      { year, month: b, day: a },
      { year, month: a, day: b },
    ].filter((d) => d.month >= 1 && d.month <= 12 && d.day >= 1 && d.day <= 31);
  }
  const day = g.day ? Number(g.day) : null;
  if (!g.name) return [{ year, month: g.month ? Number(g.month) : null, day }];
  return [...NAMED.keys()]
    .filter((i) => NAMED[i].test(g.name!))
    .map((i) => ({ year, month: i + 1, day }));
}

/**
 * How much of a date (1 the year, 2 the month, 3 the day) another one bears out, and whether that one is an earlier (-1)
 * or a later (1) date. 0 when they agree as far as both go.
 */
function compared(given: PageDate, other: PageDate): { depth: number; side: number } {
  const [a, b] = [given, other].map((d) => [d.year, d.month, d.day]);
  for (let i = 0; i < 3; i++) {
    const [ours, theirs] = [a[i], b[i]];
    if (ours === null || theirs === null) return { depth: i, side: 0 };
    if (ours !== theirs) return { depth: i, side: Math.sign(theirs - ours) };
  }
  return { depth: 3, side: 0 };
}

const byAge = (a: PageDate, b: PageDate) => {
  const key = (d: PageDate) => (d.year ?? 0) * 10_000 + (d.month ?? 0) * 100 + (d.day ?? 0);
  return key(a) - key(b);
};

/**
 * In front of the day on which a page was changed. That day proves nothing about its news, but a page that was last
 * changed in 2019 tells of nothing that happened later. "Stand" without a colon counts only where a line or a part of
 * a sentence begins with it.
 */
const OF_THE_PAGE = new RegExp(
  `(?<!\\p{L})(?:(?:${[
    "updated|modified|reviewed|checked",
    "last (?:edited|revised)",
    "aktualisiert|geändert|änderung|aktualisierung|zuletzt bearbeitet",
    "mis à jour|mise à jour|modifiée?|dernière modification",
    "bijgewerkt|gewijzigd",
    "actualizad[oa]|actualización|última modificación",
    "aggiornat[oa]|aggiornamento",
    "atualizad[oa]|atualização",
    "uppdaterad|ändrad|opdateret|oppdatert|päivitetty",
    "zaktualizowan[oay]|aktualizacja|data aktualizacji",
    "تحديث",
  ].join("|")})(?!\\p{L})|stand:)[^\\d${LINE}]{0,20}$|(?<!\\p{L} ?)stand $`,
  "u",
);
/** In front of the date of another story, which does not count at all. */
const OF_ANOTHER = new RegExp(`\\brelated\\b[^${LINE}]{0,80}$`, "u");
/** "The firm, founded in 2018, opened an office". */
const FOUNDED_BEFORE = /[,(] ?(?:which was |that was )?(?:founded|established|est\.?)(?: in)? $/;
/**
 * "About the firm: founded in 2011", "the firm has grown since 2019". Most press releases end with such a line, or begin
 * with one. A bare year there is the age of the company and not that of the news, as long as the sentence speaks of the
 * company: "the office has been open since 2019" says how old the story is.
 */
const SINCE = new RegExp(
  `(?<!\\p{L})(?:${[
    "founded|established|since|began|started",
    "gegründet|seit|fondée?|créée?|depuis",
    "opgericht|sinds|fundad[oa]|desde|fondat[oa]|dal",
    "grundat|grundades|sedan|grundlagt|stiftet|siden",
  ].join("|")})(?: (?:in|en|nel|em|i))? $`,
  "u",
);
const FOUNDING =
  /(?<!\p{L})(?:founded|gegründet|fondée?|opgericht|fundad[oa]|fondat[oa]|grundat|grundades|grundlagt|stiftet)(?!\p{L})/u;
/** "The company" in the languages of the words above, as the one that does something: not "the office of the company". */
const THE_COMPANY = new RegExp(
  `(?<!\\p{L}|(?<!\\p{L})(?:of|at|by|for|de|chez|par|dans|van|voor|bij|en|av|af|hos|för|til) )(?:${[
    "the (?:company|firm)|das unternehmen|die firma",
    "l'entreprise|la société|het bedrijf|de onderneming|de firma",
    "la (?:empresa|compañía)|a empresa|a companhia|l'azienda|la società",
    "företaget|bolaget|virksomheden|firmaet|selskabet|selskapet|bedriften|virksomheten",
  ].join("|")})(?!\\p{L})`,
  "u",
);
const FOUNDED_BEHIND = /^ (?:gegründet|opgericht)(?!\p{L})/u;

/**
 * A text without what something belongs to, because that is not what the text speaks of: "Sample Works' office", "the
 * company's office", "Sample Works Ltd.'s office". An "'s" of the company's own name stays: "Mock's Bakery".
 */
function withoutOwners(text: string, company: Named): string {
  const own = new Set(plain(company.name).match(/[\p{L}\p{N}]+'s?(?!\p{L})/gu));
  let said = "";
  let end = 0;
  for (const m of text.matchAll(/([\p{L}\p{N}]+)\.?'s?(?!\p{L})/gu)) {
    if (own.has(plain(m[0]))) continue;
    const owner = said + text.slice(end, m.index) + m[1];
    // Behind a legal form it is the name in front of it that has to go.
    said = withoutLegalForm(owner).replace(/[\p{L}\p{M}\p{N}]+$/u, " ");
    end = m.index + m[0].length;
  }
  return said + text.slice(end);
}

/** Whether the sentence around a place in a text speaks of the company. */
function isOfCompany(text: string, from: number, to: number, company: Named): boolean {
  const front = text.slice(Math.max(0, from - NEAR), from);
  const behind = text.slice(from, to + NEAR);
  const said = withoutOwners(
    front.slice(bordersIn(front).at(-1)?.to ?? 0) + behind.slice(0, bordersIn(behind)[0]?.from),
    company,
  );
  return FOUNDING.test(said) || THE_COMPANY.test(said) || namesCompany(said, company);
}

const OTHER_STORIES =
  /\b(?:related|read (?:also|next)|see also|more (?:news|stories|from)|latest (?:news|stories)|you may also like|recommended)\b/;

/**
 * The dates in a text, in their order. One without a year is given that of the nearest date with one, in front of it
 * first: "Posted in January 2026", and further down "in December", means the December before. The year in which the
 * company began is left out, unless it stands in the sentence itself, which `inSentence` tells of a place in the text.
 * The day of a change to the page lends its year to none.
 */
function datesIn(
  text: string,
  given: PageDate,
  otherwise: PageDate | null,
  inSentence: (at: number) => boolean,
  company: Named,
): FoundDate[] {
  const hits = DATE_FORMS.flatMap((form) => [...text.matchAll(form)]).sort(
    (a, b) => a.index - b.index || b[0].length - a[0].length,
  );
  const found: FoundDate[] = [];
  let end = 0;
  for (const m of hits) {
    if (m.index < end) continue;
    const [from, to] = [m.index, m.index + m[0].length];
    const before = text.slice(Math.max(0, from - 100), from);
    const options = readingsOf(m.groups ?? {});
    if (!options.length) continue;
    end = to;
    if (OF_ANOTHER.test(before)) continue;
    if (FOUNDED_BEFORE.test(before) && /^ ?[,)]/.test(text.slice(to))) continue;
    const bare = options[0].year !== null && options[0].month === null;
    if (
      bare &&
      !inSentence(from) &&
      (FOUNDED_BEHIND.test(text.slice(to)) ||
        (SINCE.test(before) && isOfCompany(text, from, to, company)))
    )
      continue;
    // Of two ways to read it, the one that speaks for the date that was given.
    const [date] = options.sort((a, b) => compared(given, b).depth - compared(given, a).depth);
    found.push({ ...date, from, to, full: date.year !== null, ofPage: OF_THE_PAGE.test(before) });
  }
  const dated = found.filter((d) => d.year !== null && !d.ofPage);
  return found.flatMap((d) => {
    if (d.year !== null) return [d];
    if (d.ofPage) return [];
    const near =
      dated.findLast((o) => o.to <= d.from) ?? dated.find((o) => o.from >= d.to) ?? otherwise;
    if (!near?.year) return [];
    return [
      { ...d, year: near.month !== null && d.month! > near.month ? near.year - 1 : near.year },
    ];
  });
}

const SHORT_YEAR = "'(?<yy>\\d{2})";
/** Dates with a year of two digits: "12.03.19", "12 mar '19", "mar 12, '19". */
const SHORT_FORMS = [
  `(?<one>\\d{1,2})(?<sign>[-/.])(?<two>\\d{1,2})\\k<sign>(?<yy>\\d{2})`,
  `(?:${DAY}\\.? )?${MONTH_NAME} ?${SHORT_YEAR}`,
  `${MONTH_NAME} ${DAY},? ${SHORT_YEAR}`,
].map(
  (form) => new RegExp(`(?<![\\p{L}\\d]|\\d[-/.,:])(?:${form})(?![\\p{L}\\d]|[-/.,:]\\d)`, "gu"),
);

/**
 * The same for dates with a year of two digits. They only ever speak against a date: "12.03.19" is hardly proof of one,
 * but reason enough to doubt that the story is of today.
 */
const shortDatesIn = (text: string, given: PageDate): FoundDate[] =>
  SHORT_FORMS.flatMap((form) => [...text.matchAll(form)]).flatMap((m) => {
    const before = text.slice(Math.max(0, m.index - 100), m.index);
    if (OF_ANOTHER.test(before)) return [];
    const recent = 2000 + Number(m.groups!.yy);
    const year = String(recent > given.year! ? recent - 100 : recent);
    const [date] = readingsOf({ ...m.groups, year }).sort(
      (a, b) => compared(given, b).depth - compared(given, a).depth,
    );
    if (!date) return [];
    const ofPage = OF_THE_PAGE.test(before);
    return [{ ...date, from: m.index, to: m.index + m[0].length, full: true, ofPage }];
  });

/** The date in the address of a page: /2026/12/20/, 2026-12 or 20261220. */
function dateInUrl(url: string): PageDate | null {
  const m =
    /(?<!\d)((?:19|20)\d{2})(?:[-/_]?(0[1-9]|1[0-2])(?:[-/_]?(0[1-9]|[12]\d|3[01]))?)?(?!\d)/.exec(
      url,
    );
  const part = (s?: string) => (s ? Number(s) : null);
  return m && { year: Number(m[1]), month: part(m[2]), day: part(m[3]) };
}

/**
 * As much of a date (YYYY, YYYY-MM or YYYY-MM-DD) as the page bears out, or null when not even the year. The date in the
 * sentence itself counts first, then the nearest one in front of it, then one close behind it, and the top of the page
 * only when none stands near: many pages begin with the date of today. The address counts beside these. An earlier date
 * among them, or close behind the sentence, speaks against the one that was given, so that old news is not taken for new.
 * Where only the top speaks for it, the last whole date in front of the sentence does so from any distance. The day on
 * which the page was changed is none of these: it speaks against a later date, and for none.
 */
export function dateOnPage(
  date: string,
  found: Quotation,
  url: string,
  company: Named,
): string | null {
  if ("problem" in found) return null;
  const [year, month, day] = date.split("-").map(Number);
  const given: PageDate = { year, month: month ?? null, day: day ?? null };
  // A full stop in the company's own name ends no sentence either: "J. Sample & Sons".
  const name = withoutLegalForm(comparable(company.name)).replace(/\.$/, "");
  // Two first letters in it were taken care of before: "J. K. Mock" is "J, K. Mock" there.
  const asWritten = new RegExp(escaped(name).replace(/\\\. /g, "[.,] "), "g");
  const page = withoutCopyright(latinDigits(found.page)).replace(asWritten, (s) =>
    s.replace(/\. /g, ", "),
  );
  const inUrl = dateInUrl(url);
  const inSentence = (at: number) => at >= found.from && at < found.to;
  const happened = (d: FoundDate) => !d.ofPage;
  const changed = (d: FoundDate) => d.ofPage;
  const head = page.slice(0, NEAR + 20);
  const atTop = (d: FoundDate) => d.from < NEAR;
  const inHead = datesIn(head, given, inUrl, inSentence, company).filter(atTop);
  const top = inHead.filter(happened);

  const start = Math.max(0, found.from - NEAR - 40);
  // A little more than what counts, so that no date is cut in two: "12.03.2026" would be one of 2020.
  const around = page.slice(start, found.to + NEAR + 20);
  const placed = (dates: FoundDate[]) =>
    dates
      .map((d) => ({ ...d, from: d.from + start, to: d.to + start }))
      .filter((d) => d.to > found.from - NEAR && d.from < found.to + NEAR);
  const dates = placed(
    datesIn(around, given, top[0] ?? inUrl, (at) => inSentence(at + start), company),
  );
  const near = dates.filter(happened);
  const front = near.filter((d) => d.to <= found.from);
  const others = page.slice(found.to).search(OTHER_STORIES);
  const isBehind = (d: FoundDate) =>
    d.from >= found.to && (others < 0 || d.from < found.to + others);
  const behind = near.filter(isBehind);
  const own = near.filter((d) => d.to > found.from && d.from < found.to);

  // One in front of the date that counts belongs to another story, as any date there does.
  const nearest = front.at(-1)?.to ?? 0;
  const short = placed(shortDatesIn(around, given));
  const doubts = [
    ...short.filter((d) => (d.to > nearest && d.from < found.to) || isBehind(d)),
    ...[...inHead, ...shortDatesIn(head, given).filter(atTop), ...dates, ...short].filter(changed),
  ];

  /** What the `witnesses` bear out, less what an earlier date among them or the others speaks against. */
  const borne = (witnesses: (PageDate | null | undefined)[], against: PageDate[] = []) => {
    const all = witnesses.filter((d) => d !== null && d !== undefined);
    let depth = Math.max(0, ...all.map((d) => compared(given, d).depth));
    for (const d of [...all, ...against, ...doubts]) {
      const { depth: shared, side } = compared(given, d);
      if (side < 0) depth = Math.min(depth, shared);
    }
    return depth ? date.split("-").slice(0, depth).join("-") : null;
  };
  // A sentence that speaks only of a later date tells of a plan. When it was written stands elsewhere.
  if (own.some((d) => compared(given, d).side <= 0)) return borne([...own, inUrl]);
  if (front.length) return borne([front.at(-1), inUrl], behind);
  if (behind.length) return borne([behind[0], inUrl], [...behind, ...top]);
  const before = page.slice(0, found.from);
  const all = [
    ...datesIn(before, given, inUrl, () => false, company),
    ...shortDatesIn(before, given),
  ]
    .filter((d) => d.full && d.month !== null)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const last = all.findLastIndex(happened);
  // Behind the last of them there may still be a day on which the page was changed.
  return borne([top.sort(byAge)[0], inUrl], [...top, ...all.slice(Math.max(0, last))]);
}
