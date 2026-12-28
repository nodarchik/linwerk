/**
 * The end of a company's name that says what kind of company it is, and is left out where people write about it. One list
 * for the check of a message and for the check of a page.
 */
const FORMS = [
  // Britain, Ireland, North America and most of Asia
  "co|company|inc|incorporated|corp|corporation|ltd|limited|llc|llp|lp|plc|pty|pte|pvt",
  // The Gulf
  String.raw`fz-?(?:llc|co|e)|fze|w\.?l\.?l|l\.l\.c|b\.?s\.?c`,
  // Germany, Austria and Switzerland
  String.raw`gmbh|mbh|ag|se|kg|kgaa|ug|ohg|e\.?k`,
  // France, Belgium, the Netherlands and the south
  String.raw`b\.?v|n\.?v|s\.?a|s\.?a\.?s|s\.?a\.?r\.?l|s\.?r\.?l|s\.?p\.?a|s\.?l`,
  // The north and the Baltic states
  String.raw`ab|asa?|a\/s|aps|oyj?|o[uü]`,
  // Poland, Czechia, Hungary and Romania
  String.raw`sp\. ?z ?o\. ?o|s\.?r\.?o|kft|zrt|nyrt`,
].join("|");

/** "Sample Works (UK) Ltd": the country stands in brackets in front of the form. */
const ENDING = new RegExp(`(?:[\\s,&+]+(?:${FORMS})\\.?|\\s*\\([\\p{L} .]{2,24}\\))+$`, "iu");

/** A company's name without its legal form. A name that would leave nothing but an article stays whole. */
export function withoutLegalForm(name: string): string {
  const short = name.replace(ENDING, "");
  return /^(?:the)?$/i.test(short.trim()) ? name : short;
}
