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
      /** The page in the form texts are compared in. */
      page: string;
      /** Where the sentence it stands in begins and ends there. */
      from: number;
      to: number;
    }
  | { problem: "missing" | "cut" | "denied" };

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
    const from = m.index - lead.length;
    return { page: text, from, to: m.index + m[0].length + rest.length };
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
}

const either = (names: string[]) =>
  names
    .filter(Boolean)
    .flatMap((n) => n.split("|"))
    .sort((a, b) => b.length - a.length)
    .join("|");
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

/** Dates that say nothing about when something happened: of a change to the page, or of another story. */
const OF_THE_PAGE =
  /\b(?:updated|modified|reviewed|checked|aktualisiert|bijgewerkt)\b[^\d\ue000]{0,20}$|\brelated\b[^\ue000]{0,80}$/;
/** "The firm, founded in 2018, opened an office". */
const FOUNDED_BEFORE = /[,(] ?(?:which was |that was )?(?:founded|established|est\.?)(?: in)? $/;
const OTHER_STORIES =
  /\b(?:related|read (?:also|next)|see also|more (?:news|stories|from)|latest (?:news|stories)|you may also like|recommended)\b/;

/**
 * The dates in a text, in their order. One without a year is given that of the nearest date with one, in front of it
 * first: "Posted in January 2026", and further down "in December", means the December before.
 */
function datesIn(text: string, given: PageDate, otherwise: PageDate | null): FoundDate[] {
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
    if (OF_THE_PAGE.test(before)) continue;
    if (FOUNDED_BEFORE.test(before) && /^ ?[,)]/.test(text.slice(to))) continue;
    // Of two ways to read it, the one that speaks for the date that was given.
    const [date] = options.sort((a, b) => compared(given, b).depth - compared(given, a).depth);
    found.push({ ...date, from, to });
  }
  const dated = found.filter((d) => d.year !== null);
  return found.flatMap((d) => {
    if (d.year !== null) return [d];
    const near =
      dated.findLast((o) => o.to <= d.from) ?? dated.find((o) => o.from >= d.to) ?? otherwise;
    if (!near?.year) return [];
    return [
      { ...d, year: near.month !== null && d.month! > near.month ? near.year - 1 : near.year },
    ];
  });
}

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
 */
export function dateOnPage(date: string, found: Quotation, url: string): string | null {
  if ("problem" in found) return null;
  const [year, month, day] = date.split("-").map(Number);
  const given: PageDate = { year, month: month ?? null, day: day ?? null };
  const page = withoutCopyright(found.page);
  const inUrl = dateInUrl(url);
  const top = datesIn(page.slice(0, NEAR + 20), given, inUrl).filter((d) => d.from < NEAR);

  const start = Math.max(0, found.from - NEAR - 40);
  const near = datesIn(page.slice(start, found.to + NEAR), given, top[0] ?? inUrl)
    .map((d) => ({ ...d, from: d.from + start, to: d.to + start }))
    .filter((d) => d.to > found.from - NEAR);
  const front = near.filter((d) => d.to <= found.from);
  const others = page.slice(found.to).search(OTHER_STORIES);
  const behind = near.filter(
    (d) => d.from >= found.to && (others < 0 || d.from < found.to + others),
  );
  const own = near.filter((d) => d.to > found.from && d.from < found.to);

  /** What the `witnesses` bear out, less what an earlier date among them or the others speaks against. */
  const borne = (witnesses: (PageDate | null | undefined)[], against: PageDate[] = []) => {
    const all = witnesses.filter((d) => d !== null && d !== undefined);
    let depth = Math.max(0, ...all.map((d) => compared(given, d).depth));
    for (const d of [...all, ...against]) {
      const { depth: shared, side } = compared(given, d);
      if (side < 0) depth = Math.min(depth, shared);
    }
    return depth ? date.split("-").slice(0, depth).join("-") : null;
  };
  // A sentence that speaks only of a later date tells of a plan. When it was written stands elsewhere.
  if (own.some((d) => compared(given, d).side <= 0)) return borne([...own, inUrl]);
  if (front.length) return borne([front.at(-1), inUrl], behind);
  if (behind.length) return borne([behind[0], inUrl], [...behind, ...top]);
  return borne([top.sort(byAge)[0], inUrl], top);
}
