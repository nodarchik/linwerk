import type { FactSheet } from "./settings";
import type { ArticleBlock, GuardVerdict } from "./types";

/**
 * Checks on the words themselves, the same for a draft the agent wrote and for a person's edit. They catch what
 * would embarrass the company or break a promise the website makes: invented facts, tracking, deceptive subjects,
 * unfilled templates.
 */

const CLAIMS: [RegExp, string][] = [
  [/\bISO[\s/-]?(?:IEC[\s-]?)?\d{4,5}\b/gi, "a certification"],
  [/\bSOC[\s-]?2\b/gi, "a certification"],
  [/\bCyber Essentials\b/gi, "a certification"],
  [/\b(?:HIPAA|GDPR|PCI[\s-]?DSS)[\s-](?:certified|compliant)\b/gi, "a compliance claim"],
  [/\b(?:Clutch|GoodFirms)\b/gi, "an award or ranking"],
  [/\b(?:AWS|Amazon|Google Cloud|GCP|Microsoft|Azure|Shopify)\s+(?:certified\s+|premier\s+|select\s+|solutions?\s+)?partner(?:s|ship)?\b/gi, "a partnership"],
  [/\b(?:LVMH|Bulgari|Dior|Hennessy|Louis Vuitton|Mo[eë]t|Sephora|TAG Heuer|Tiffany)\b/gi, "a client name"],
  [/\b\d[\d,.]*\s?\+?\s?(?:senior\s+)?(?:engineers|specialists|developers|experts|clients|customers|projects|countries)\b/gi, "a company figure"],
  [/\b\d{1,3}(?:\.\d+)?\s?%/g, "a percentage"],
  [/\b(?:since|founded in|established in)\s+(?:19|20)\d{2}\b/gi, "a founding date"],
  [/\b(?:award[- ]winning|#\s?1\b|number one|top[- ]rated|market[- ]leading|trusted by|industry[- ]leading)/gi, "a superlative"],
];

const SHORTENERS = /\b(?:bit\.ly|tinyurl\.com|t\.co|lnkd\.in|goo\.gl|ow\.ly|rebrand\.ly|buff\.ly)\b/i;
const PLACEHOLDER =
  /\{\{|\}\}|\[(?:first[ _]?name|last[ _]?name|name|company|title|role|signal|x|\.\.\.)[^\]]*\]|<(?:first[ _]?name|name|company)>|\b(?:INSERT|TODO|TBD|XXX|lorem ipsum)\b/i;
const SPAM_SUBJECT =
  /\b(?:free|guarantee[ds]?|act now|limited time|urgent|risk[- ]free|winner|cash|100%|discount|cheap|last chance)\b|!!|\$\$/i;
const CLICHES =
  /\b(?:in today'?s (?:fast[- ]paced|digital|ever[- ]changing)|game[- ]chang(?:er|ing)|unlock (?:the )?(?:power|potential)|delve|leverage synerg|revolutioni[sz]e|cutting[- ]edge|seamless(?:ly)?|hope this (?:email|message) finds you well|i hope you'?re doing well|quick question|touch(?:ing)? base|circle back|pick your brain)\b/i;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * Statements about Linwerk that are not on the approved list. `context` is what is known about the other party
 * (their funding, their open roles): a figure that comes from there is theirs, not a claim of ours.
 */
export function claimProblems(text: string, facts: FactSheet, context = ""): string[] {
  const approved = norm(facts.approvedClaims.join(" \n ") + " \n " + facts.offers.map((o) => o.pitch).join(" \n "));
  const theirs = norm(context);
  const found = new Map<string, string>();
  for (const [re, what] of CLAIMS) {
    for (const m of text.matchAll(re)) {
      const hit = norm(m[0]).trim();
      if (approved.includes(hit)) continue;
      const figure = hit.match(/\d[\d,.]*/)?.[0];
      if (figure && theirs.includes(figure)) continue;
      found.set(hit, what);
    }
  }
  const out = [...found].map(([hit, what]) => `"${hit}" is ${what} that is not on the approved fact sheet`);
  for (const term of facts.forbiddenTerms) {
    if (!term.trim()) continue;
    const re = new RegExp(`(?<![\\w-])${term.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i");
    if (re.test(text) && !approved.includes(norm(term))) out.push(`"${term}" is on the list of words not to use`);
  }
  return out;
}

export interface EmailDraft {
  subject: string;
  body: string;
  /** 0 for the first email of a sequence; null for a reply to a message they sent. */
  step: number | null;
  /** The first name on record, or null for a shared mailbox. */
  firstName: string | null;
  senderName: string;
  /** Research on the recipient's company, so their own figures are not mistaken for claims. */
  context: string;
}

export function lintEmail(d: EmailDraft, facts: FactSheet): Pick<GuardVerdict, "blocks" | "warnings"> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const subject = d.subject.trim();
  const body = d.body.trim();
  const words = wordCount(body);
  const first = d.step === 0;
  const reply = d.step === null;

  if (!subject) blocks.push("The subject is empty");
  if (subject.length > 78) blocks.push(`The subject is ${subject.length} characters; keep it under 78`);
  else if (subject.length > 50) warnings.push(`The subject is ${subject.length} characters; under 50 reads better on a phone`);
  if (first && /^\s*(?:re|fwd?|aw|tr)\s*:/i.test(subject)) {
    blocks.push('A first email must not pretend to be a reply or a forward ("Re:", "Fwd:")');
  }
  if (!reply && SPAM_SUBJECT.test(subject)) blocks.push("The subject uses words that read as spam");
  if (subject.length > 8 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) {
    blocks.push("The subject is in capitals");
  }

  if (!body) blocks.push("The body is empty");
  if (/<\/?[a-z][^>]*>/i.test(body)) blocks.push("The body contains HTML; emails go out as plain text");
  if (PLACEHOLDER.test(`${subject}\n${body}`)) blocks.push("An unfilled placeholder is left in the text");

  const links = body.match(/https?:\/\/\S+/gi) ?? [];
  if (links.length > 1) blocks.push(`${links.length} links in the body; one at most (the unsubscribe link is added for you)`);
  if (SHORTENERS.test(body)) blocks.push("A link shortener hides where the link goes");
  if (/[?&](?:utm_[a-z]+|mc_eid|fbclid|gclid)=/i.test(body)) {
    blocks.push("Tracking parameters on a link (the privacy policy promises no tracking)");
  }
  if (/\b(?:attached|attachment|see the attached)\b/i.test(body)) warnings.push("Mentions an attachment; none is sent");

  if (first) {
    if (words > 150) blocks.push(`${words} words; a first email is at most 150`);
    else if (words > 120) warnings.push(`${words} words; under 120 gets more replies`);
    if (words < 25) blocks.push(`${words} words; too short to say why you are writing`);
  } else if (!reply) {
    if (words > 110) blocks.push(`${words} words; a follow-up is at most 110`);
    else if (words > 80) warnings.push(`${words} words; a follow-up under 80 is better`);
  } else if (words > 220) {
    warnings.push(`${words} words; a reply this long is rarely read to the end`);
  }

  const greeting = body.match(/^(?:hi|hello|hey|dear|good (?:morning|afternoon))[ ,]+([^\s,!.:]+)/i)?.[1];
  if (greeting && !/^(?:there|team|all|everyone)$/i.test(greeting)) {
    if (!d.firstName) blocks.push(`Greets "${greeting}", but this is a shared mailbox with no named person`);
    else if (norm(greeting) !== norm(d.firstName)) blocks.push(`Greets "${greeting}"; the contact's first name is "${d.firstName}"`);
  }

  const tail = body.split("\n").slice(-4).join("\n");
  if (d.senderName && norm(tail).includes(norm(d.senderName))) {
    warnings.push("The body ends with the sender's name; the signature is added automatically");
  }
  if (/unsubscribe|opt[- ]out/i.test(body)) warnings.push("Mentions unsubscribing; the footer already carries the opt-out");
  if (CLICHES.test(body)) warnings.push("Contains a stock phrase that reads as a template");
  if ((body.match(/\?/g) ?? []).length > 2) warnings.push("More than two questions; ask for one thing");

  blocks.push(...claimProblems(`${subject}\n${body}`, facts, d.context));
  return { blocks, warnings };
}

/** The plain text of an article's blocks. */
export function blocksText(blocks: ArticleBlock[]): string {
  return blocks
    .map((b) => (typeof b === "string" ? b : "h" in b ? b.h : "list" in b ? b.list.join("\n") : b.quote))
    .join("\n\n");
}

export interface BlogDraft {
  title: string;
  slug: string;
  summary: string;
  body: ArticleBlock[];
  sources: { title: string; url: string }[];
}

export function lintBlog(d: BlogDraft, facts: FactSheet): Pick<GuardVerdict, "blocks" | "warnings"> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const text = blocksText(d.body);
  const words = wordCount(text);

  if (!d.title.trim()) blocks.push("The title is empty");
  if (d.title.length > 80) blocks.push(`The title is ${d.title.length} characters; keep it under 80`);
  else if (d.title.length > 62) warnings.push(`The title is ${d.title.length} characters; search results cut it near 60`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(d.slug)) blocks.push("The slug must be lowercase words joined by hyphens");
  if (d.slug.length > 70) blocks.push("The slug is longer than 70 characters");
  if (d.summary.length < 60 || d.summary.length > 200) {
    blocks.push(`The summary is ${d.summary.length} characters; it must be between 60 and 200`);
  }
  if (words < 600) blocks.push(`${words} words; an article needs at least 600 to be worth a visit`);
  if (words > 2600) warnings.push(`${words} words; consider splitting it`);
  if (!d.body.some((b) => typeof b === "object" && "h" in b)) blocks.push("No headings; a reader cannot scan it");
  if (PLACEHOLDER.test(`${d.title}\n${text}`)) blocks.push("An unfilled placeholder is left in the text");
  if (CLICHES.test(text)) warnings.push("Contains a stock phrase that reads as machine-written");
  if (d.sources.length < 2) warnings.push("Fewer than two sources; statements of fact about the market need one each");
  for (const s of d.sources) {
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(s.url)) blocks.push(`The source "${s.title}" has no valid https link`);
  }
  // Figures in an article are about the market, with sources; only names and badges are checked as claims.
  blocks.push(...claimProblems(`${d.title}\n${d.summary}\n${text}`, facts, text).filter((p) => !p.includes("a percentage")));
  return { blocks, warnings };
}

export function lintLinkedIn(text: string, facts: FactSheet): Pick<GuardVerdict, "blocks" | "warnings"> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const t = text.trim();
  if (t.length < 200) blocks.push(`${t.length} characters; too short to say anything`);
  if (t.length > 3000) blocks.push(`${t.length} characters; LinkedIn's limit is 3,000`);
  else if (t.length > 1900) warnings.push(`${t.length} characters; posts between 900 and 1,900 are read to the end more often`);
  const tags = t.match(/(?<![\w/])#[\p{L}\d_]+/gu) ?? [];
  if (tags.length > 3) blocks.push(`${tags.length} hashtags; three at most`);
  const links = t.match(/https?:\/\/\S+/gi) ?? [];
  if (links.length > 1) blocks.push("More than one link");
  if (links.length === 1) warnings.push("A link in the post lowers its reach; consider putting it in the first comment");
  if (SHORTENERS.test(t)) blocks.push("A link shortener hides where the link goes");
  if (PLACEHOLDER.test(t)) blocks.push("An unfilled placeholder is left in the text");
  if (CLICHES.test(t)) warnings.push("Contains a stock phrase that reads as machine-written");
  if (/^[\s\S]{0,160}\b(?:excited|thrilled|proud|delighted|humbled) to (?:announce|share)\b/i.test(t)) {
    warnings.push('Opens with "excited to announce"; lead with the point');
  }
  blocks.push(...claimProblems(t, facts, t).filter((p) => !p.includes("a percentage")));
  return { blocks, warnings };
}
