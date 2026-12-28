import "server-only";
import { unwrapped } from "@/lib/growth/quality";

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

/** Text as it is compared: without case, line breaks and the different forms of quotes and dashes. */
export const comparable = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c-\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u00ad|[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The sentence as it was quoted, without the quotation marks or the dots a writer puts around it. */
export const quoted = (s: string) =>
  comparable(s)
    .replace(/^(?:["']|\.{3})+|(?:["']|\.{3})+$/g, "")
    .trim();

/** What stands behind a company's name on record and is left out where people write about it. */
const LEGAL_FORM =
  /(?:[\s,&]+(?:co|company|inc|incorporated|corp|corporation|ltd|limited|llc|llp|lp|plc|pty|pte|gmbh|mbh|ag|se|kg|kgaa|ug|ohg|e\.?k|b\.?v|n\.?v|s\.?a|s\.?a\.?s|sarl|s\.?r\.?l|s\.?p\.?a|s\.?l|ab|asa?|a\/s|aps|oyj?)\.?)+$/;

const plain = (s: string) => comparable(s).normalize("NFD").replace(/\p{M}/gu, "");

/** Whether an address is on a company's own site, or on a part of it such as careers.sample.example. */
export function isOnSite(url: string, domain: string): boolean {
  if (!URL.canParse(url)) return false;
  const host = new URL(url).hostname.replace(/\.$/, "");
  return host === domain || host.endsWith(`.${domain}`);
}

/** Whether a page names a company, with or without its legal form, or its web address. */
export function namesCompany(page: string, { name, domain }: { name: string; domain: string }) {
  const text = plain(page);
  const full = plain(name);
  const words = (full.replace(LEGAL_FORM, "") || full).match(/[\p{L}\p{N}]+/gu);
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
const NOT = /\b(?:not|never|no(?!\. ?\d)|cannot|nor|neither|without)\b|n't\b/;
/** What makes "5" in "raised 5 million" or "5.4" another figure. */
const GOES_ON = /^(?:[.,]\d| ?%| ?(?:per ?cent|percent|thousand|million|billion)\b)/;

export type Quotation =
  | {
      /** The sentence it stands in, from its first word to its last. */
      sentence: string;
      /** The text on both sides of it, and the top of the page. */
      around: string;
    }
  | { problem: "missing" | "cut" | "denied" };

/** How far from a quotation its date may stand, and how much of a page is its top. */
const NEAR = 300;

/**
 * Finds a quotation on a page. It has to stand there in whole words and numbers, and not behind a "not" of the same
 * sentence that was left out: "open an office" from "did not open an office" says the opposite of the page.
 */
export function findQuote(page: string, quote: string): Quotation {
  const text = comparable(unwrapped(page.replace(/\r\n?/g, "\n")).replace(/\n/g, ` ${LINE} `));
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
    const lead = before.split(END).at(-1)!;
    if (NOT.test(lead)) {
      problem = "denied";
      continue;
    }
    const rest = after.split(END)[0];
    const from = Math.max(0, m.index - NEAR);
    const near = text.slice(from, m.index + m[0].length + NEAR);
    return {
      sentence: lead + m[0] + rest,
      around: `${text.slice(0, Math.min(NEAR, from))} ; ${near}`,
    };
  }
  return { problem };
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A year in the foot of a page says nothing about what stands above it. */
const withoutCopyright = (text: string) =>
  text.replace(/(?:©|\(c\)|\bcopyright\b)[^\d\n]{0,20}\d{4}(?:\s?[-–]\s?\d{4})?/gi, " ");

/** The years a text names. An amount or a count such as "2,000" or "$2000" is none. */
export const yearsIn = (text: string): string[] => [
  ...new Set(
    withoutCopyright(text).match(
      /(?<![\p{L}\d]|\d,|[$€£]\s?)(?:19|20)\d{2}(?![\p{L}\d%]|[.,]\d)/gu,
    ) ?? [],
  ),
];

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

/**
 * As much of a date (YYYY, YYYY-MM or YYYY-MM-DD) as the page bears out: what stands around the quotation, at the top of
 * the page or in its address. Null when not even the year does, or when the sentence itself speaks of an earlier one.
 */
export function dateOnPage(date: string, found: Quotation, url: string): string | null {
  const [year, month, day] = date.split("-");
  if ("problem" in found) return null;
  const own = yearsIn(found.sentence);
  if (own.length && !own.includes(year) && own.some((y) => y < year)) return null;
  const text = withoutCopyright(found.around);
  const inUrl = (pattern: string) => new RegExp(`(?<!\\d)${pattern}(?!\\d)`).test(url);
  if (!yearsIn(text).includes(year) && !inUrl(`${year}(?:[-/_]?\\d{2}(?:[-/_]?\\d{2})?)?`))
    return null;
  if (!month) return year;

  const has = (pattern: string) =>
    new RegExp(`(?<![\\p{L}\\d])(?:${pattern})(?![\\p{L}\\d])`, "u").test(text);
  /** "December 2026", "3 December 2026", "December 3, 2026", "2026-12", "12/2026", "3.12.2026", "12/3/2026". */
  const besideYear = (m: number) =>
    has(`(?:${MONTHS[m - 1].any})\\.?,? (?:de |\\d{1,2}(?:st|nd|rd|th)?,? )?${year}`) ||
    has(
      `${year}[-/.]0?${m}|0?${m}[-/.]${year}|\\d{1,2}[-/.] ?0?${m}[-/.] ?${year}|0?${m}/\\d{1,2}/${year}`,
    );
  const m = Number(month);
  const { any, alone } = MONTHS[m - 1];
  const named = has(
    `${alone}|\\d{1,2}(?:st|nd|rd|th|\\.)? (?:of |de )?(?:${any})|(?:${any})\\.? \\d{1,2}`,
  );
  // "Posted in January 2026", and further down "in December": that was the December before.
  const latest = Math.max(
    0,
    ...MONTHS.keys()
      .filter((i) => besideYear(i + 1))
      .map((i) => i + 1),
  );
  const monthIsThere =
    besideYear(m) ||
    inUrl(`${year}[-/_]?${month}(?:[-/_]?\\d{2})?`) ||
    (named && (!latest || m < latest));
  if (!monthIsThere) return year;
  if (!day) return date;

  const d = `0?${Number(day)}`;
  const dayIsThere =
    has(`${d}(?:st|nd|rd|th|\\.)?,? (?:of |de )?(?:${any})|(?:${any})\\.? ${d}(?:st|nd|rd|th)?`) ||
    has(`${year}[-/.]0?${m}[-/.]${d}|${d}[-/.] ?0?${m}[-/.] ?${year}|0?${m}/${d}/${year}`) ||
    inUrl(`${year}[-/_]?${month}[-/_]?${day}`);
  return dayIsThere ? date : `${year}-${month}`;
}
