import type { FactSheet } from "./settings";
import type { ArticleBlock, GuardVerdict } from "./types";

/**
 * Checks on the words themselves, the same for a draft the agent wrote and for a person's edit. They catch what
 * would embarrass the company or break a promise the website makes: invented facts, tracking, deceptive subjects,
 * unfilled templates.
 */

/** Thousands, millions and billions as they are written behind a number: 20k, 1.5M, 3 million. */
const MAGNITUDE = String.raw`(?:\s?(?:thousand|million|billion)|k|mn?|bn?)\b`;

const CLAIMS: [RegExp, string][] = [
  [/\bISO[\s/-]?(?:IEC[\s-]?)?\d{4,5}\b/gi, "a certification"],
  [/\bSOC[\s-]?2\b/gi, "a certification"],
  [/\bCyber Essentials\b/gi, "a certification"],
  [/\b(?:HIPAA|GDPR|PCI[\s-]?DSS)[\s-](?:certified|compliant)\b/gi, "a compliance claim"],
  [/\b(?:Clutch|GoodFirms)\b/gi, "an award or ranking"],
  [
    /\b(?:AWS|Amazon|Google Cloud|Google|GCP|Microsoft|Azure|Shopify)\s+(?:(?:certified|premier|select|gold|silver|advanced|official|authori[sz]ed|consulting|technology|services?|solutions?|tier)[\s-]+){0,3}partner(?:s|ship)?\b/gi,
    "a partnership",
  ],
  [
    /\b(?:LVMH|Bulgari|Dior|Hennessy|Louis Vuitton|Mo[eë]t|Sephora|TAG Heuer|Tiffany)\b/gi,
    "a client name",
  ],
  [
    new RegExp(
      String.raw`\b\d[\d,.]*(?:${MAGNITUDE})?\s?\+?\s?(?:(?:senior|software|full[- ]stack|back[- ]?end|front[- ]?end|mobile|in[- ]house|vetted|skilled|experienced|happy|enterprise|successful|completed|delivered)\s+){0,3}(?:engineers|specialists|developers|experts|clients|customers|projects|countries)\b`,
      "gi",
    ),
    "a company figure",
  ],
  [
    /\b\d[\d,.]*\+?[\s-](?:person|strong|engineer)[\s-](?:team|company|firm)\b/gi,
    "a company figure",
  ],
  [/\bteam of (?:over |more than |about )?\d[\d,.]*\+?/gi, "a company figure"],
  [/\b\d{1,3}(?:\.\d+)?\s?(?:%|percent\b|per cent\b)/gi, "a percentage"],
  [
    /\b\d{1,2}\s?\+?[\s-]?years?['’]?[\s-](?:of\s+)?(?:\w+\s+)?(?:experience|in (?:business|the (?:industry|market)))\b/gi,
    "a figure for years in business",
  ],
  [
    /\b(?:a|two|three) decades? (?:of|in) (?:\w+\s+)?(?:experience|business)\b/gi,
    "a figure for years in business",
  ],
  [/\b(?:since|founded in|established in)\s+(?:19|20)\d{2}\b/gi, "a founding date"],
  [
    /(?:\baward[- ]winning|(?<![\w#])#\s?1\b|\bnumber one\b|\btop[- ]rated|\bmarket[- ]leading|\btrusted by|\bindustry[- ]leading)/gi,
    "a superlative",
  ],
];

/** The kinds of claim that are a number, which may be the other party's own number. */
const FIGURES = new Set([
  "a company figure",
  "a percentage",
  "a founding date",
  "a figure for years in business",
]);

/** A sentence that speaks of Linwerk, so a figure in it is ours and not a fact about the market. */
const ABOUT_US =
  /\b(?:linwerk|our (?:[\w+,.-]+ ){0,3}(?:team|company|firm|agency|bench|staff|clients?|customers?|engineers|developers|specialists|experts|projects|retention)|we(?:['’]ve| have| are| now)?(?: already)? (?:a team of|more than|over|\d|employ|serve|served|delivered|completed|shipped|built|worked|work with|count|been))/i;

const SHORTENERS =
  /\b(?:bit\.ly|tinyurl\.com|t\.co|lnkd\.in|goo\.gl|ow\.ly|rebrand\.ly|buff\.ly)\b/i;
const TRACKING =
  /[?&](?:utm_[a-z]+|mc_eid|fbclid|gclid|msclkid|_hsenc|_hsmi|mkt_tok|li_fat_id|igshid)=/i;
const LINK = /(?:https?:\/\/|\bwww\.)\S+/gi;
const PLACEHOLDER =
  /\{\{|\}\}|\[(?:first[ _]?name|last[ _]?name|name|company|title|role|signal|your|their|insert|recipient|industry|x|\.\.\.)[^\]]*\]|\{\s*(?:(?:first|last|full|company|contact)[ _]?)?(?:name|company|title|role)\s*\}|<(?:first[ _]?name|name|company)>|\blorem ipsum\b/i;
/** Notes a writer leaves for later. Only in capitals: "insert" and "todo" are ordinary words. */
const MARKERS = /\b(?:INSERT|TODO|TBD|XXX)\b/;
const SPAM_SUBJECT =
  /\b(?:free|guarantee[ds]?|act now|limited time|urgent|risk[- ]free|winner|cash|discount|cheap|last chance)\b|\b100%|!!|\$\$/i;
const CLICHES =
  /\b(?:in today'?s (?:fast[- ]paced|digital|ever[- ]changing)|game[- ]chang(?:er|ing)|unlock (?:the )?(?:power|potential)|delve|leverage synerg|revolutioni[sz]e|cutting[- ]edge|seamless(?:ly)?|hope this (?:email|message) finds you well|i hope you'?re doing well|quick question|touch(?:ing)? base|circle back|pick your brain)\b/i;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

const unfilled = (s: string) => PLACEHOLDER.test(s) || MARKERS.test(s);

/** The phrase as whole words: "50 engineers" on the approved list does not approve "0 engineers" or the reverse. */
const hasPhrase = (text: string, phrase: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}]|\\p{N}[.,])${escapeRe(phrase)}(?![\\p{L}\\p{N}]|[.,]\\p{N})`,
    "u",
  ).test(text);

const approvedText = (facts: FactSheet) =>
  norm(facts.approvedClaims.join(" \n ") + " \n " + facts.offers.map((o) => o.pitch).join(" \n "));

const CURRENCIES: [RegExp, string][] = [
  [/^(?:[a-z]{0,3}\$|usd|dollars?)$/i, "$"],
  [/^(?:€|eur|euros?)$/i, "€"],
  [/^(?:£|gbp|pounds?)$/i, "£"],
  [/^(?:₾|gel|lari)$/i, "₾"],
];
const CODES = "USD|EUR|GBP|GEL|AED|SAR|QAR|BHD|CAD|CHF|SEK|NOK|DKK|PLN";
const BEFORE = String.raw`(?:(?:[A-Z]{1,3})?\$|[€£₾]|(?:${CODES})\b)`;
const AFTER = String.raw`(?:[$€£₾](?!\s?\d)|(?:${CODES}|dollars?|euros?|pounds?|lari|dirhams?|riyals?)\b)`;
/** A number with everything that gives it its meaning: the currency, the magnitude, the percent sign. */
const NUMBER = String.raw`(?<![\p{L}\p{N}]|\p{N}[.,/])(?:(?<before>${BEFORE})\s?)?(?<digits>\d+(?:[.,]\d+)*)(?<magnitude>${MAGNITUDE})?(?:\s?(?<after>${AFTER})|\s?(?<percent>%|percent\b|per cent\b))?`;

interface Figure {
  value: number;
  kind: "count" | "percent" | "money";
  /** The currency of an amount of money; null when it has none. */
  currency: string | null;
}

/** Whole and scaled, so that "1,200" and "1.2k" are one figure and "20" is none of "2026", "120" and "20 million". */
function figureOf(g: Record<string, string | undefined>): Figure {
  const digits = g.digits ?? "";
  const plain = /^\d{1,3}(?:[.,]\d{3})+$/.test(digits)
    ? digits.replace(/[.,]/g, "")
    : digits.replace(/,(?=\d{3}(?!\d))/g, "").replace(",", ".");
  const unit = g.magnitude?.trim().toLowerCase()[0] ?? "";
  const scale = unit === "k" || unit === "t" ? 1e3 : unit === "m" ? 1e6 : unit === "b" ? 1e9 : 1;
  const money = g.before ?? g.after;
  return {
    value: Number((Number(plain) * scale).toPrecision(12)),
    kind: money ? "money" : g.percent ? "percent" : "count",
    currency: money
      ? (CURRENCIES.find(([re]) => re.test(money))?.[1] ?? money.toUpperCase().slice(0, 3))
      : null,
  };
}

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?`;
const DAY_OF_MONTH = new RegExp(
  String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?=${MONTH}(?![\p{L}]))|(?<=\b${MONTH}\s)\d{1,2}(?:st|nd|rd|th)?(?=\s*(?:,|\s\d{4}|[.;)]|$))`,
  "giu",
);

/**
 * The figures in a research record. What only looks like one is left out: digits of a link, of a name such as K8s,
 * of a ratio such as 24/7, and the day and month of a date. A year stays, since "since 2018" may be quoted.
 */
function figuresIn(context: string): Figure[] {
  const text = context
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b((?:19|20)\d{2})-\d{2}(?:-\d{2})?/g, "$1 ")
    .replace(DAY_OF_MONTH, " ");
  return [...text.matchAll(new RegExp(NUMBER, "giu"))]
    .filter((m) => !/^(?:\p{L}|\p{N}|\/\p{N})/u.test(text.slice(m.index + m[0].length)))
    .map((m) => figureOf(m.groups ?? {}));
}

/** Whether a number in a claim is the other party's, as their research record has it. */
function isTheirs(hit: string, what: string, figures: Figure[]): boolean {
  if (!FIGURES.has(what)) return false;
  const groups = hit.match(new RegExp(NUMBER, "iu"))?.groups;
  if (!groups) return false;
  const { value } = figureOf(groups);
  // A percentage has to be one there too: "40 open roles" does not support "40%", nor "$20M" or "20%" "20 engineers".
  const kind = what === "a percentage" ? "percent" : "count";
  return figures.some((f) => f.kind === kind && f.value === value);
}

/** Every claim in the text that the approved list does not carry, with its kind. */
function findClaims(text: string, facts: FactSheet, context = ""): Map<string, string> {
  const approved = approvedText(facts);
  const figures = figuresIn(context);
  const found = new Map<string, string>();
  for (const [re, what] of CLAIMS) {
    for (const m of text.matchAll(re)) {
      const hit = norm(m[0]).trim();
      if (!hasPhrase(approved, hit) && !isTheirs(hit, what, figures)) found.set(hit, what);
    }
  }
  return found;
}

const claimMessages = (found: Map<string, string>) =>
  [...found].map(([hit, what]) => `"${hit}" is ${what} that is not on the approved fact sheet`);

function forbiddenProblems(text: string, facts: FactSheet): string[] {
  const approved = approvedText(facts);
  return facts.forbiddenTerms.flatMap((term) => {
    const t = norm(term).trim();
    if (!t || hasPhrase(approved, t)) return [];
    // Plurals count, and "best-in-class" is "best in class".
    const re = new RegExp(
      `(?<![\\w-])${escapeRe(t).replace(/ /g, "[\\s-]+")}(?:s|es)?(?![\\w-])`,
      "i",
    );
    return re.test(text) ? [`"${term}" is on the list of words not to use`] : [];
  });
}

/**
 * Statements about Linwerk that are not on the approved list. `context` is what is known about the other party
 * (their funding, their open roles): a figure that comes from there is theirs, not a claim of ours.
 */
export function claimProblems(text: string, facts: FactSheet, context = ""): string[] {
  return [...claimMessages(findClaims(text, facts, context)), ...forbiddenProblems(text, facts)];
}

const PER = String.raw`(?:\s+(?:per|an?|each|every)\s+(?:[\w-]+\s+){0,2}?(?:(?:per|an?|each|every)\s+)?|\s?/\s?(?:[a-z]+\s?/\s?)?)`;
const PRICE = new RegExp(
  `${NUMBER}(?<rate>${PER}(?:hour|hr|h|day|month|mo)s?\\b)?|(?:hourly|daily|day|monthly)\\s+rates?\\s+(?:is |are |of |at |from |starts? at |starts? from ){0,2}(?<bare>\\d[\\d.,]*\\d|\\d)`,
  "giu",
);
/** Words of a sentence about what something costs: an amount in it is a price, whoever else has the same figure. */
const COSTS =
  /\b(?:charg(?:e|es|ed|ing)|rates?|costs?|pric(?:e|es|ed|ing)|fees?|quot(?:e|es|ed)|bill(?:s|ed)?)\b/i;

/**
 * Prices and rates: an amount in a currency, or a number per hour, day or month. A price is a commitment only a
 * person makes, so each one has to stand on the fact sheet in the same words. An amount from the research record (a
 * funding round) is the other party's own and may be quoted back, except in a sentence about costs.
 */
export function priceProblems(text: string, facts: FactSheet, context = ""): string[] {
  const approved = approvedText(facts);
  const record = norm(context);
  const theirs = figuresIn(context).filter((f) => f.kind === "money");
  const found = new Set<string>();
  for (const sentence of text.split(/\n+|(?<=[.!?])\s+/)) {
    for (const m of sentence.matchAll(PRICE)) {
      const g = m.groups ?? {};
      const figure = g.bare ? null : figureOf(g);
      if (figure && figure.kind !== "money" && (figure.kind === "percent" || !g.rate)) continue;
      const hit = norm(m[0]).trim();
      if (hasPhrase(approved, hit)) continue;
      const quoted =
        !COSTS.test(sentence) &&
        (g.rate || !figure
          ? hasPhrase(record, hit)
          : theirs.some((f) => f.value === figure.value && f.currency === figure.currency));
      if (!quoted) found.add(hit);
    }
  }
  return [...found].map(
    (hit) => `"${hit}" is a price or an amount that is not on the approved fact sheet`,
  );
}

/**
 * The same for an article or a post, where most figures are about the market. A figure counts as a claim of ours
 * when its sentence speaks of Linwerk, or when it is one the fact sheet lists as unconfirmed; names, badges and
 * superlatives are checked wherever they stand.
 */
function contentClaimProblems(text: string, facts: FactSheet): string[] {
  const unconfirmed = new Set(
    facts.unverifiedClaims.flatMap((c) =>
      [...findClaims(c, facts)].filter(([, what]) => what !== "a percentage").map(([hit]) => hit),
    ),
  );
  const found = new Map<string, string>();
  const prices: string[] = [];
  for (const sentence of text.split(/\n+|(?<=[.!?])\s+/)) {
    for (const [hit, what] of findClaims(sentence, facts)) {
      if (!FIGURES.has(what) || ABOUT_US.test(sentence) || unconfirmed.has(hit))
        found.set(hit, what);
    }
    // A market price is a fact like any other figure; one in a sentence about our costs is an offer.
    if (ABOUT_US.test(sentence) || (/\b(?:we|our)\b/i.test(sentence) && COSTS.test(sentence)))
      prices.push(...priceProblems(sentence, facts));
  }
  return [...claimMessages(found), ...new Set(prices), ...forbiddenProblems(text, facts)];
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

export function lintEmail(
  d: EmailDraft,
  facts: FactSheet,
): Pick<GuardVerdict, "blocks" | "warnings"> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const subject = d.subject.trim();
  const body = d.body.trim();
  const words = wordCount(body);
  const first = d.step === 0;
  const reply = d.step === null;

  if (!subject) blocks.push("The subject is empty");
  if (subject.length > 78)
    blocks.push(`The subject is ${subject.length} characters; keep it under 78`);
  else if (subject.length > 50)
    warnings.push(`The subject is ${subject.length} characters; under 50 reads better on a phone`);
  if (first && /^\s*(?:re|fwd?|aw|tr)\s*:/i.test(subject)) {
    blocks.push('A first email must not pretend to be a reply or a forward ("Re:", "Fwd:")');
  }
  if (!reply && SPAM_SUBJECT.test(subject)) blocks.push("The subject uses words that read as spam");
  if (subject.length > 8 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) {
    blocks.push("The subject is in capitals");
  }

  if (!body) blocks.push("The body is empty");
  if (/<\/?[a-z][^>]*>/i.test(body))
    blocks.push("The body contains HTML; emails go out as plain text");
  if (unfilled(`${subject}\n${body}`)) blocks.push("An unfilled placeholder is left in the text");

  const links = body.match(LINK) ?? [];
  if (links.length > 1)
    blocks.push(
      `${links.length} links in the body; one at most (the unsubscribe link is added for you)`,
    );
  if (SHORTENERS.test(body)) blocks.push("A link shortener hides where the link goes");
  if (TRACKING.test(body)) {
    blocks.push("Tracking parameters on a link (the privacy policy promises no tracking)");
  }
  if (/\b(?:attached|attachment|see the attached)\b/i.test(body))
    warnings.push("Mentions an attachment; none is sent");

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

  // "Hi Anna" or "Hi, Anna," but not "Hi, saw you are hiring".
  const greeting =
    body.match(/^(?:hi|hello|hey|dear|good (?:morning|afternoon))[ \t]+([^\s,!.:;]+)/i) ??
    body.match(
      /^(?:hi|hello|hey|dear|good (?:morning|afternoon)),[ \t]*([^\s,!.:;]+)(?=[ \t]*(?:[,!:]|\n|$))/i,
    );
  const greeted = greeting?.[1];
  // A first name of two words ("Jean Pierre") is compared whole.
  const rest = greeting ? norm(body.slice(greeting[0].length - greeting[1].length)) : "";
  const rightName =
    !!d.firstName &&
    new RegExp(`^${escapeRe(norm(d.firstName))}(?![\\p{L}\\p{N}-])`, "u").test(rest);
  // "Hello Example team," is how a shared mailbox is greeted.
  const toTeam = /^[^\n,!:]*\bteam\b/i.test(body);
  if (greeted && !rightName && !toTeam && !/^(?:there|team|all|everyone)$/i.test(greeted)) {
    if (!d.firstName)
      blocks.push(`Greets "${greeted}", but this is a shared mailbox with no named person`);
    else blocks.push(`Greets "${greeted}"; the contact's first name is "${d.firstName}"`);
  }

  const tail = body.split("\n").slice(-4).join("\n");
  if (d.senderName && norm(tail).includes(norm(d.senderName))) {
    warnings.push("The body ends with the sender's name; the signature is added automatically");
  }
  if (/unsubscribe|opt[- ]out/i.test(body))
    warnings.push("Mentions unsubscribing; the footer already carries the opt-out");
  if (CLICHES.test(body)) warnings.push("Contains a stock phrase that reads as a template");
  if ((body.match(/\?/g) ?? []).length > 2)
    warnings.push("More than two questions; ask for one thing");

  // The recipient's own name is not a client name, even when it is Tiffany.
  const claimed =
    greeting && rightName
      ? body.slice(greeting[0].length - greeting[1].length + d.firstName!.length)
      : body;
  const all = `${subject}\n${claimed}`;
  blocks.push(...claimProblems(all, facts, d.context), ...priceProblems(all, facts, d.context));
  return { blocks, warnings };
}

/** LinkedIn's own limit for the note that goes with a connection request. */
export const CONNECTION_NOTE_LIMIT = 300;

const ANY_LINK =
  /(?:https?:\/\/|\bwww\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S*|\blinwerk\.[a-z]{2,}\b|\S+@\S+\.\S+/i;
/** What turns a request to connect into an advertisement, even when each word of it is true and approved. */
const PITCHES: RegExp[] = [
  /\b(?:we|i|linwerk)(?:['’]d| would| can| could| will|['’]ll| also)*(?: (?:love|like|be able|be happy|be glad)(?: to)?)? (?:offers?|provides?|suppl(?:y|ies)|sells?|speciali[sz]es? in|helps?|support|save|place)\b/i,
  /\bour (?:[\w-]+ ){0,2}(?:services?|offers?|offerings?|solutions?|rates?|prices?|pricing|packages?|engineers|developers|specialists|clients?|customers?|case stud(?:y|ies)|portfolio|trial)\b/i,
  /\b(?:risk[- ]free|free (?:trial|audit|consultation|quote)|no (?:recruitment )?fees?|discount|no obligation|warranty)\b/i,
  /\b(?:outstaff\w*|outsourc\w*|staff augmentation|white[- ]label)\b/i,
  /\b(?:book|schedule|arrange|set up|hop on|jump on|have|open to|free for)\b[^.!?\n]{0,20}\b(?:call|meeting|demo|chat)\b/i,
  /\b(?:quick|short|brief|\d+[- ]min(?:ute)?s?) (?:call|chat|demo|meeting)\b/i,
  /\b(?:if|when(?:ever)?|should) you(?:['’]re| are| ever)? (?:need|require|want|look(?:ing)? for)\b/i,
  /\b(?:extra|additional|more|available|spare) (?:senior |software |backend |frontend )*(?:engineers|developers|hands|capacity)\b/i,
  /\b(?:(?:you|be) interested in|would (?:it|this) (?:help|be useful)|could (?:help|support) you|(?:help|support) (?:you|your))\b/i,
];

/**
 * What stops a LinkedIn note from being a plain request to connect. A German appeal court treats an unsolicited
 * LinkedIn message as email advertising, on reasoning that rests on an EU ruling, so a note carries no offer, no
 * link and no price in any country. `context` is the research: an amount found there is the other party's own.
 */
export function connectionNoteProblems(note: string, facts: FactSheet, context = ""): string[] {
  const out: string[] = [];
  const text = note.trim();
  if (!text) out.push("The note is empty");
  if (text.length > CONNECTION_NOTE_LIMIT)
    out.push(`${text.length} characters; LinkedIn cuts a note at ${CONNECTION_NOTE_LIMIT}`);
  if (ANY_LINK.test(text)) out.push("A link or an address; a connection request carries none");
  // An approved price is still a price, so the fact sheet's approvals do not count here.
  if (priceProblems(text, { ...facts, approvedClaims: [], offers: [] }, context).length)
    out.push("An amount of money or a rate; a connection request states no price");
  const pitch = PITCHES.map((re) => text.match(re)?.[0]).filter((hit) => hit !== undefined);
  if (pitch.length) {
    out.push(
      `${pitch.map((hit) => `"${hit}"`).join(", ")} ${pitch.length === 1 ? "reads" : "read"} as a pitch. Say only who you are and the professional reason to connect`,
    );
  }
  return out;
}

/** The plain text of an article's blocks. */
export function blocksText(blocks: ArticleBlock[]): string {
  return blocks
    .map((b) =>
      typeof b === "string" ? b : "h" in b ? b.h : "list" in b ? b.list.join("\n") : b.quote,
    )
    .join("\n\n");
}

export interface BlogDraft {
  title: string;
  slug: string;
  summary: string;
  body: ArticleBlock[];
  sources: { title: string; url: string }[];
}

export function lintBlog(
  d: BlogDraft,
  facts: FactSheet,
): Pick<GuardVerdict, "blocks" | "warnings"> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const text = blocksText(d.body);
  const words = wordCount(text);

  if (!d.title.trim()) blocks.push("The title is empty");
  if (d.title.length > 80)
    blocks.push(`The title is ${d.title.length} characters; keep it under 80`);
  else if (d.title.length > 62)
    warnings.push(`The title is ${d.title.length} characters; search results cut it near 60`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(d.slug))
    blocks.push("The slug must be lowercase words joined by hyphens");
  if (d.slug.length > 70) blocks.push("The slug is longer than 70 characters");
  if (d.summary.length < 60 || d.summary.length > 200) {
    blocks.push(`The summary is ${d.summary.length} characters; it must be between 60 and 200`);
  }
  if (words < 600) blocks.push(`${words} words; an article needs at least 600 to be worth a visit`);
  if (words > 2600) warnings.push(`${words} words; consider splitting it`);
  if (!d.body.some((b) => typeof b === "object" && "h" in b))
    blocks.push("No headings; a reader cannot scan it");
  if (unfilled(`${d.title}\n${d.summary}\n${text}`))
    blocks.push("An unfilled placeholder is left in the text");
  if (CLICHES.test(text)) warnings.push("Contains a stock phrase that reads as machine-written");
  if (d.sources.length < 2)
    warnings.push("Fewer than two sources; statements of fact about the market need one each");
  for (const s of d.sources) {
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(s.url))
      blocks.push(`The source "${s.title}" has no valid https link`);
  }
  blocks.push(...contentClaimProblems(`${d.title}\n${d.summary}\n${text}`, facts));
  return { blocks, warnings };
}

export function lintLinkedIn(
  text: string,
  facts: FactSheet,
): Pick<GuardVerdict, "blocks" | "warnings"> {
  const blocks: string[] = [];
  const warnings: string[] = [];
  const t = text.trim();
  if (t.length < 200) blocks.push(`${t.length} characters; too short to say anything`);
  if (t.length > 3000) blocks.push(`${t.length} characters; LinkedIn's limit is 3,000`);
  else if (t.length > 1900)
    warnings.push(
      `${t.length} characters; posts between 900 and 1,900 are read to the end more often`,
    );
  const tags = t.match(/(?<![\w/])#(?=[\p{L}\d_]*\p{L})[\p{L}\d_]+/gu) ?? [];
  if (tags.length > 3) blocks.push(`${tags.length} hashtags; three at most`);
  const links = t.match(LINK) ?? [];
  if (links.length > 1) blocks.push("More than one link");
  if (links.length === 1)
    warnings.push("A link in the post lowers its reach; consider putting it in the first comment");
  if (SHORTENERS.test(t)) blocks.push("A link shortener hides where the link goes");
  if (TRACKING.test(t))
    blocks.push("Tracking parameters on a link (the privacy policy promises no tracking)");
  if (unfilled(t)) blocks.push("An unfilled placeholder is left in the text");
  if (CLICHES.test(t)) warnings.push("Contains a stock phrase that reads as machine-written");
  if (
    /^[\s\S]{0,160}\b(?:excited|thrilled|proud|delighted|humbled) to (?:announce|share)\b/i.test(t)
  ) {
    warnings.push('Opens with "excited to announce"; lead with the point');
  }
  blocks.push(...contentClaimProblems(t, facts));
  return { blocks, warnings };
}
