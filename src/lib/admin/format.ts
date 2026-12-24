/**
 * Numbers, money and dates as the panel writes them. Pure and usable on both sides. Dates are put together from
 * numeric parts, not from Intl's finished strings: Node and the browser may ship different language data, and a
 * different comma would be a hydration error.
 */

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const WEEKDAYS = "Sun Mon Tue Wed Thu Fri Sat".split(" ");

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    const options: Intl.DateTimeFormatOptions = {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    };
    try {
      f = new Intl.DateTimeFormat("en-US", { ...options, timeZone: tz });
    } catch {
      // A time zone nobody knows must not take the page down.
      f = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" });
    }
    formatters.set(tz, f);
  }
  return f;
}

export type DateLike = Date | string | number;

function parts(at: DateLike, tz: string) {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(at))) out[p.type] = Number(p.value);
  return out as { year: number; month: number; day: number; hour: number; minute: number };
}

const two = (n: number) => String(n).padStart(2, "0");

/** The local day of a moment, as YYYY-MM-DD. */
export function localDay(at: DateLike, tz: string): string {
  const p = parts(at, tz);
  return `${p.year}-${two(p.month)}-${two(p.day)}`;
}

/** The day `days` after a YYYY-MM-DD day. */
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD day as "14 Dec", or "Mon 14 Dec". */
export function dayLabel(day: string, weekday = false): string {
  const d = new Date(`${day}T00:00:00Z`);
  const label = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return weekday ? `${WEEKDAYS[d.getUTCDay()]} ${label}` : label;
}

/** "14 Dec 2026, 09:05" in the given time zone. */
export function exactTime(at: DateLike, tz: string): string {
  const p = parts(at, tz);
  return `${p.day} ${MONTHS[p.month - 1]} ${p.year}, ${two(p.hour)}:${two(p.minute)}`;
}

/** "14 Dec", with the year when it is not the current one. */
export function shortDate(at: DateLike, tz: string, now: DateLike): string {
  const p = parts(at, tz);
  const year = p.year === parts(now, tz).year ? "" : ` ${p.year}`;
  return `${p.day} ${MONTHS[p.month - 1]}${year}`;
}

/** "3 h ago", "in 20 min", "just now"; a plain date once it is a week away. */
export function relativeTime(at: DateLike, now: DateLike, tz: string): string {
  const seconds = (new Date(at).getTime() - new Date(now).getTime()) / 1000;
  const away = Math.abs(seconds);
  if (away < 60) return "just now";
  if (away >= 7 * 86_400) return shortDate(at, tz, now);
  const minutes = Math.floor(away / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const span =
    minutes < 60 ? `${minutes} min` : hours < 24 ? `${hours} h` : plural(days, "day", "days");
  return seconds < 0 ? `${span} ago` : `in ${span}`;
}

/** "4 s", "2 min 5 s", "1 h 12 min". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+$)/g, ",");

/** "1,284" */
export function count(n: number): string {
  const whole = Math.round(n);
  return `${whole < 0 ? "-" : ""}${group(String(Math.abs(whole)))}`;
}

/** US dollars: "$1.62", "$1,284", "under $0.01". */
export function usd(n: number): string {
  if (n > 0 && n < 0.005) return "under $0.01";
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  if (abs >= 1000) return `${sign}$${group(String(Math.round(abs)))}`;
  return `${sign}$${abs.toFixed(2)}`;
}

/**
 * Where the lines of a chart's scale go, from 0 to at least `max`: four or five steps at most, each 1, 2 or 5 of some
 * unit, so that they can be read. `whole` is for things that are counted.
 */
export function axisTicks(max: number, whole: boolean): number[] {
  const least = whole ? 1 : 0.01;
  const rough = Math.max(max, 0) / 4 || (whole ? 1 : 0.25);
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(least, ([1, 2, 5].find((n) => n * unit >= rough * 0.999) ?? 10) * unit);
  const steps = Math.max(1, Math.ceil(max / step - 0.001));
  // Rounded, because 3 * 0.2 is 0.6000000000000001.
  return Array.from({ length: steps + 1 }, (_, i) => Number((i * step).toFixed(2)));
}

/** A share as "12%"; a dash when there is nothing to divide by. */
export function percent(part: number, whole: number, digits = 0): string {
  return whole > 0 ? `${((part / whole) * 100).toFixed(digits)}%` : "–";
}

/** A stored name as words: "Linkedin touch" for "linkedin_touch". For names the panel has no words for. */
export function sentence(name: string): string {
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "1 email", "3 emails". */
export function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

/** How long a message has to stay to be read, in milliseconds: some confirmations are a paragraph. */
export const readingTime = (text: string): number =>
  Math.min(30_000, Math.max(4_000, text.length * 60));
