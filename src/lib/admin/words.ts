import { dayLabel } from "./format";

/* Words for the codes in the records, shared by the sections. Used by server components only: the names of countries
   come from the server's language data, which a browser may not share. */

const regions = new Intl.DisplayNames(["en"], { type: "region" });

/** "Germany" for "DE"; anything that is not a country code (a model may have written it) stays as it is. */
export function countryName(code: string | null | undefined): string | null {
  if (!code || code === "none") return null;
  return /^[A-Z]{2}$/i.test(code) ? (regions.of(code.toUpperCase()) ?? code) : code;
}

/**
 * The date research gave a signal: a day or only a month, never a time, so it is not shown with <Time>. Anything else
 * a model wrote there is shown as it is.
 */
export function signalDate(date: string | null | undefined): string {
  if (!date) return "";
  const [, year, month, day] = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(date) ?? [];
  if (!year || Number(month) < 1 || Number(month) > 12 || Number(day ?? 1) > 31) return date;
  const label = dayLabel(`${year}-${month}-${day ?? "01"}`);
  return `${day ? label : label.split(" ")[1]} ${year}`;
}

const POLICIES: Record<string, string> = {
  allow: "the rule there allows email to a named person and to a general mailbox",
  "role only": "the rule there allows email to a general mailbox only",
  block: "nobody there may be emailed without consent",
};

/** The country rule the guards wrote down, "US: allow (CAN-SPAM Act)", as a sentence. */
export function policyText(policy: string): string {
  const [, place, rule, law] = /^([^:]+): (allow|role only|block) \((.+)\)$/.exec(policy) ?? [];
  return place ? `${countryName(place)}: ${POLICIES[rule]} (${law})` : policy;
}
