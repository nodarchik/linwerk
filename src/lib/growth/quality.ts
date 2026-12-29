import { everyReading, fold, hasDash, holds, readings, type Reading } from "./fold";
import { withoutLegalForm } from "./legal-forms";
import type { FactSheet } from "./settings";
import type { ArticleBlock, GuardVerdict } from "./types";

/**
 * Checks on the words themselves, the same for a draft the agent wrote and for a person's edit. They catch what
 * would embarrass the company or break a promise the website makes: invented facts, tracking, deceptive subjects,
 * unfilled templates.
 *
 * Whatever is held against a word, a claim, a name or a phrase is read as fold.ts gives it, on both sides. What looks
 * at the characters themselves reads the text as it is: lengths, links, placeholders and the greeting. A message quotes
 * the text as it was written.
 */

/** Separate pieces of a whole, such as a subject and a body, so that no word or claim is read across two of them. */
export const apart = (...pieces: string[]): string => pieces.join("\n.\n");

/** Thousands, millions and billions as they are written behind a number: 20k, 1.5M, 3 million. */
const MAGNITUDE = String.raw`(?:\s?(?:thousand|million|billion)|k|mn?|bn?)\b`;

const ONES =
  "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES: Record<string, number> = {
  hundred: 100,
  dozen: 12,
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
};
const BELOW_100 = `(?:(?:${TENS.join("|")})(?:[\\s-](?:${ONES.slice(0, 9).join("|")}))?|${ONES.join("|")})`;
/** A number written in words: forty, forty-five, a hundred, two hundred and fifty, dozens of. Not "one" alone. */
const IN_WORDS = String.raw`\b(?:(?:a|several|${BELOW_100})\s+(?:few\s+)?(?:hundred|dozen|thousand|million|billion)(?:\s+(?:thousand|million|billion))?(?:\s+(?:and\s+)?${BELOW_100})?|(?:hundreds|dozens|thousands|scores)\s+of|(?!one\b(?![\s-]hundred))${BELOW_100})`;

/** The value of a number in words, or null when it names none ("dozens of", "several hundred"). */
function valueOfWords(text: string): number | null {
  let total = 0;
  let part = 0;
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (ONES.includes(w)) part += ONES.indexOf(w) + 1;
    else if (TENS.includes(w)) part += (TENS.indexOf(w) + 2) * 10;
    else if (w === "hundred" || w === "dozen") part = (part || 1) * SCALES[w];
    else if (SCALES[w]) {
      total += (part || 1) * SCALES[w];
      part = 0;
    } else if (w !== "a" && w !== "and") return null;
  }
  return total + part || null;
}

/**
 * Behind "we", "our" or "Linwerk" in the same sentence, with nothing between that turns to somebody else ("your 12
 * engineers", "teams where two developers", "we read that"). What stands there is said about Linwerk.
 */
const OURS = String.raw`(?<=\b(?:we|our|linwerk)\b(?:(?!\b(?:you|your|yours|they|their|its|where|that|which|who|whose|when|if|teams|companies|read|saw|see|seen|noticed|heard|understand|know)\b)[^.!?\n]){0,60})`;

/** The same for a pattern that tells a name by its capitals, and so cannot ignore the case. */
const OURS_IN_CASE = OURS.replace("we|our|linwerk", "[Ww]e|[Oo]ur|[Ll]inwerk");

const TRADE = String.raw`(?:(?:senior|junior|software|full[- ]stack|back[- ]?end|front[- ]?end|mobile|in[- ]house|vetted|skilled|experienced|happy|enterprise|successful|completed|delivered|qualified|permanent|platform|cloud|data|web|devops|qa|ai|ml|go|java|kotlin|swift|python|react|node(?:\.js)?|typescript)\s+){0,3}`;
const COUNTED = "(?:engineers|specialists|developers|experts|clients|customers|projects|countries)";
const BADGE = String.raw`(?:ISO|SOC|HIPAA|GDPR|PCI(?:[\s-]?DSS)?)`;
const VENDOR = "(?:AWS|Amazon|Google Cloud|Google|GCP|Microsoft|Azure|Shopify)";
const YEARS = String.raw`(?:\d{1,2}\s?\+?|${IN_WORDS})[\s-]?years?['’]?`;
/** One or more words that start with a capital: a company's name, or a product's. */
const NAME = String.raw`(?<name>[A-Z][\w&’'-]*(?:\.\w+)*(?:\s+[A-Z][\w&’'-]*(?:\.\w+)*)*)`;

/** From ten upwards: "two engineers from us" is the size of an offer, "forty of our engineers" is a head count. */
const MANY_IN_WORDS = String.raw`\b(?!(?:${ONES.slice(0, 9).join("|")})\b(?!\s+(?:hundred|dozen|thousand|million|billion)\b))${IN_WORDS.slice(2)}`;
/** Ten or more, in digits or in words. */
const MANY = String.raw`(?:(?<![\d.,])\d(?:[.,]?\d)+\s?\+?|${MANY_IN_WORDS})`;
/** Behind "we can give you": the "you" there does not make the number theirs. */
const GIVEN_TO_YOU = String.raw`(?<=\b(?:we|linwerk)\b[^.!?\n,;:]{0,40}\b(?:give|get|offer|send|bring|lend|find|provide|supply|assign|place|promise|show)s?\s+(?:you|your\s+(?:[\w-]+\s+){0,2}(?:team|company|project|side))\s+(?:(?:with|access to|up to|over|more than|at least|about|around|another|as many as)\s+){0,2})`;
/** Companies named as examples: "companies like Example", "the likes of Example". "Teams like yours" has no name. */
const SUCH_AS = String.raw`\b(?:(?:[Cc]ompanies|[Cc]lients|[Cc]ustomers|[Tt]eams|[Bb]rands|[Bb]usinesses|[Ff]irms|[Oo]rgani[sz]ations|[Ee]nterprises|[Ss]tartups|[Ss]tart-ups|[Ss]cale-ups|[Ss]caleups|[Aa]gencies|[Bb]anks|[Rr]etailers|[Nn]ames),?\s+(?:like|such as)|[Tt]he likes of)\s+${NAME}`;

interface ClaimPattern {
  re: RegExp;
  what: string;
  /** The pattern itself makes sure that Linwerk is spoken of, so the hit counts in an article as well. */
  ours?: boolean;
}

/** A space in a pattern stands for one line break as well: "founded" at the end of a line, "in 2021" on the next. */
const claim = (source: string, what: string, o: { ours?: boolean; flags?: string } = {}) => ({
  re: new RegExp(source.replaceAll(" ", "\\s"), o.flags ?? "gi"),
  what,
  ours: o.ours,
});

const CLAIMS: ClaimPattern[] = [
  claim(String.raw`\bISO[\s/-]?(?:IEC[\s-]?)?\d{4,5}\b`, "a certification"),
  claim(String.raw`\bSOC[\s-]?2\b`, "a certification"),
  claim(String.raw`\bCyber Essentials\b`, "a certification"),
  claim(
    String.raw`\b${BADGE}[\s-]+(?:certified|accredited|compliant|audited)\b`,
    "a certification",
  ),
  claim(
    String.raw`\b(?:certified|accredited|audited)\s+(?:to|for|under|by|against)\s+(?:the\s+)?${BADGE}\b`,
    "a certification",
  ),
  claim(
    String.raw`${OURS}\b${BADGE}[\s-]+(?:certifications?|certificates?|accreditation|compliance|audits?|reports?|standards?)\b`,
    "a certification",
  ),
  claim(
    String.raw`${OURS}\bcertified\s+(?:[\w-]+\s+){0,2}(?:agency|company|partner|team|engineers|developers|specialists)\b`,
    "a certification",
  ),
  // Whatever the certificate is called: "we are TISAX certified". Only in capitals, or "we are often certified" is one.
  claim(
    String.raw`(?<=\b(?:[Ww]e(?:['’]re| are)|[Ll]inwerk is)(?: (?:now|also|already|all|fully|both))? )(?!(?:ISO|SOC|HIPAA|GDPR|PCI)\b)[A-Z][A-Z0-9]+(?:[ -][A-Z0-9]+)*[ -](?:certified|accredited)\b`,
    "a certification",
    { flags: "g" },
  ),
  claim(
    String.raw`${OURS}\bcompl(?:y|ies|iant)\s+with\s+(?:the\s+)?${BADGE}\b`,
    "a compliance claim",
  ),
  claim(
    String.raw`\b(?:Clutch|GoodFirms|Good Firms|Awwwards|DesignRush|Design Rush|TechBehemoths)\b`,
    "an award or ranking",
  ),
  // Only in capitals: "the manifest" is a file.
  claim(String.raw`\bThe Manifest\b`, "an award or ranking", { flags: "g" }),
  // Elsewhere an award may be the recipient's, which is a good reason to write to them.
  claim(
    String.raw`${OURS}(?:\bwon\b|\baward(?:s|ed)?\b|\bshortlisted\b|\bfinalists?\b|\bbest[- ]rated\b|\branked\b)`,
    "an award or ranking",
  ),
  claim(
    String.raw`\b${VENDOR}\s+(?:(?:certified|premier|select|gold|silver|advanced|official|authori[sz]ed|consulting|technology|services?|solutions?|tier)[\s-]+){0,3}partner(?:s|ship)?\b`,
    "a partnership",
  ),
  claim(
    String.raw`${OURS}\bpartner(?:s|ed|ing|ships?)?\s+(?:of|with|at)\s+(?:${VENDOR}|Meta|Oracle|SAP|Salesforce)\b`,
    "a partnership",
  ),
  claim(
    String.raw`\b(?:LVMH|B(?:ul|vl)gari|Dior|Hennessy|Louis Vuitton|Mo[eë]t|Sephora|TAG Heuer|Tiffany)\b`,
    "a client name",
  ),
  claim(
    String.raw`\bour\s+(?:[\w-]+\s+){0,2}(?:clients|customers)\s+(?:include|range from|such as|like)\b`,
    "a statement about clients",
  ),
  claim(
    String.raw`\b(?:(?:among|one of) our (?:clients|customers)|(?:clients|customers) of ours)\b`,
    "a statement about clients",
  ),
  claim(
    String.raw`\b(?:[Ww]e|Linwerk)(?:['’]ve| have| has| had)?(?: also| already| currently| previously| recently| \w+ly)?\s+(?:work|works|worked|working|partnered)\s+(?:with|for|at)\s+${NAME}`,
    "a client name",
    { flags: "g" },
  ),
  claim(
    String.raw`\b(?:[Ww]e|Linwerk)\b[^.!?\n]{0,30}?\b(?:built|rebuilt|delivered|shipped|migrated|designed|developed|launched)\b[^.!?\n]{0,60}?\bfor\s+${NAME}`,
    "a client name",
    { flags: "g" },
  ),
  claim(
    // What we do stands in front of it. "We read how companies like Example do it" names no client of ours.
    String.raw`(?<=${OURS_IN_CASE}\b(?:work(?:s|ed|ing)?|help(?:s|ed|ing)?|serv(?:e|es|ed|ing)|support(?:s|ed|ing)?|bui(?:ld|lds|lt|lding)|rebuilt|deliver(?:s|ed|ing)?|ship(?:s|ped|ping)?|partner(?:s|ed|ing)?|place(?:s|d)?|provide(?:s|d)?|advis(?:e|es|ed|ing)|join(?:s|ed)?|migrated|trusted|clients|customers|have|has|had|count)\b(?:(?!\b(?:when|while|whether|if|than|where|because|since|unless|how|the way|seen|read|noticed)\b)[^.!?\n]){0,50})${SUCH_AS}`,
    "a client name",
    { flags: "g" },
  ),
  claim(
    String.raw`${SUCH_AS}(?=[^.!?\n]{0,40}\b(?:trust|use|choose|chose|hire|hired|rely on|work with|worked with|come to|came to|turn to|turned to)\s+(?:us|our|Linwerk)\b)`,
    "a client name",
    { flags: "g" },
  ),
  claim(
    String.raw`(?<=\b(?:[Ww]e|[Oo]ur|Linwerk)\b(?:(?!\byour?\b)[^.!?\n]){0,40})\b(?:offices?|branch|branches|subsidiary|subsidiaries|entity|headquartered|based)\s+in\s+${NAME}`,
    "a location",
    { flags: "g" },
  ),
  claim(String.raw`\b[Oo]ur\s+${NAME}\s+(?:office|branch|subsidiary)\b`, "a location", {
    flags: "g",
  }),
  claim(String.raw`\b\d[\d,.]*(?:${MAGNITUDE})?\s?\+?\s?${TRADE}${COUNTED}\b`, "a company figure"),
  // In words a small number is ordinary advice ("a team of two engineers"), so it counts only when it is about us.
  claim(String.raw`${OURS}${IN_WORDS}\s+${TRADE}${COUNTED}\b`, "a company figure", { ours: true }),
  claim(
    String.raw`${GIVEN_TO_YOU}${IN_WORDS}\s+${TRADE}(?:${COUNTED}|people|staff)\b`,
    "a company figure",
    { ours: true },
  ),
  claim(
    String.raw`${MANY_IN_WORDS}\s+of\s+our\s+${TRADE}(?:${COUNTED}|people)\b`,
    "a company figure",
    {
      ours: true,
    },
  ),
  claim(
    String.raw`(?<!\byour\s+)${MANY_IN_WORDS}\s+${TRADE}(?:${COUNTED}|companies|people|teams)\b(?=(?:(?!\b(?:your?|they|their)\b)[^.!?\n]){0,30}\b(?:(?:at|with|for|behind|trust|chose|choose)\s+(?:us|linwerk)|on\s+our\s+(?:team|bench|side))\b|\s+from\s+(?:us|linwerk)\b)`,
    "a company figure",
    { ours: true },
  ),
  claim(
    String.raw`${OURS}(?:\b\d[\d,.]*\s?\+?|${IN_WORDS})\s+(?:people|staff|employees|colleagues|offices)\b`,
    "a company figure",
    { ours: true },
  ),
  claim(
    String.raw`\b\d[\d,.]*\+?[\s-](?:person|strong|engineer)[\s-](?:team|company|firm)\b`,
    "a company figure",
  ),
  claim(
    String.raw`${OURS}${IN_WORDS}[\s-](?:person|strong|engineer)[\s-](?:team|company|firm)\b`,
    "a company figure",
    { ours: true },
  ),
  claim(String.raw`\bteam of (?:over |more than |about )?\d[\d,.]*\+?`, "a company figure"),
  claim(String.raw`${OURS}team of (?:over |more than |about )?${IN_WORDS}\b`, "a company figure", {
    ours: true,
  }),
  claim(
    String.raw`(?:\b\d[\d,.]*\s?\+?|${IN_WORDS})\s+(?:of our\s+)?${TRADE}(?:engineers|developers|specialists)\s+(?:(?:are|is)\s+)?(?:(?:now|currently|already)\s+)?(?:free|available|(?:could|can)\s+start|ready to start)\b`,
    "a promise of availability",
    { ours: true },
  ),
  claim(
    String.raw`(?:\b\d{1,3}(?:\.\d+)?|${IN_WORDS})\s?(?:%|percent\b|per cent\b)`,
    "a percentage",
  ),
  claim(
    String.raw`(?:\b\d{1,2}\s?\+?|${IN_WORDS})[\s-]?years?['’]?[\s-](?:of\s+)?(?:\w+\s+)?(?:experience|in (?:business|the (?:industry|market)))\b`,
    "a figure for years in business",
  ),
  claim(
    String.raw`${OURS}(?:in business|on the market|around|working|building|doing (?:this|it)|(?:built|shipped|delivered)\s+(?:[\w-]+\s+){0,2})\s*for\s+(?:over |more than |nearly |almost |about )?(?:${YEARS}|(?:a|two|three)\s+decades?)`,
    "a figure for years in business",
    { ours: true },
  ),
  claim(
    String.raw`${OURS}(?:\b\d{1,2}\s?\+?|${IN_WORDS})[\s-]?years?['’]?\s+(?:behind\s+(?:us|it)|of\s+(?:building|shipping|delivering|developing|writing|making|running|practice|history))\b`,
    "a figure for years in business",
    { ours: true },
  ),
  claim(
    String.raw`\b(?:a|two|three) decades? (?:of|in) (?:\w+\s+)?(?:experience|business)\b`,
    "a figure for years in business",
  ),
  // "There are 40 people on the bench in Tbilisi", "The bench is 40 strong".
  claim(
    String.raw`(?<=\b(?:bench|tbilisi)\b[^.!?\n]{0,40})${MANY}[\s-](?:strong|people)\b`,
    "a company figure",
  ),
  claim(
    String.raw`${MANY}[\s-](?:strong|(?:[\w-]+ )?people)\b(?=[^.!?\n]{0,40}\b(?:bench|tbilisi)\b)`,
    "a company figure",
  ),
  claim(
    String.raw`(?<=\b(?:we|linwerk)(?:['’]ve| have| had)? (?:first )?)(?:started|began|begun)(?: (?!(?:your?|to|read|reading|following|looking)\b)[\w-]+){0,4} in (?:19|20)\d{2}\b`,
    "a founding date",
    { ours: true },
  ),
  claim(String.raw`\b(?:since|founded in|established in)\s+(?:19|20)\d{2}\b`, "a founding date"),
  claim(
    String.raw`(?:\baward[- ]winning|(?<![\w#])#\s?1\b|\bnumber one\b|\btop[- ]rated|\bmarket[- ]leading|\btrusted by|\bindustry[- ]leading)`,
    "a superlative",
  ),
];

const CERTIFICATE =
  /\bISO[\s/-]?(?:IEC[\s-]?)?\d{4,5}\b|\bSOC[\s-]?[123]\b|\bCyber Essentials\b|\b(?:HIPAA|GDPR|PCI)\b/gi;

/** The certificates and standards a text names, each as it is written, by one form for all spellings of it. */
export const certificatesIn = (text: string): Map<string, string> =>
  new Map(
    [...everyReading(text).matchAll(CERTIFICATE)].map(([name]) => [
      name.toLowerCase().replace(/iec|[^a-z0-9]/g, ""),
      name,
    ]),
  );

/** The kinds of claim that are a number, which may be the other party's own number. */
const FIGURES = new Set([
  "a company figure",
  "a percentage",
  "a founding date",
  "a figure for years in business",
]);

/**
 * Names behind "we work with" that are no client: tools, kinds of people and places. The stack on the fact sheet is
 * added to them.
 */
const NO_CLIENT = new Set(
  `agile scrum kanban jira github gitlab bitbucket slack figma linear notion docker linux windows android ios macos
   python rust php ruby rails laravel django vue angular svelte kafka redis mongodb mysql postgres oracle azure gcp
   aws google cloud kubernetes node.js next.js graphql rest git ci ai ml llms llm api apis sql qa ui ux
   ctos ceos cios coos cpos vps ctos founders saas b2b smes smbs series
   eu uk us usa europe european american british irish french german dutch belgian swedish nordic baltic gulf emirati
   english georgian western central eastern northern southern middle east monday tuesday wednesday thursday friday
   the a an`
    .split(/\s+/)
    .filter(Boolean),
);

/** Whether a name found behind "we work with", "for" or "office in" says something other than what was looked for. */
function harmlessName(name: string, what: string, facts: FactSheet): boolean {
  const first = plain(name)
    .replace(/[.,'’]+s?$/, "")
    .split(" ")[0]
    .replace(/[.,'’]+s?$/, "");
  if (what === "a location") return plain(facts.location).includes(first);
  return (
    NO_CLIENT.has(first) ||
    plain(facts.company) === first ||
    facts.stack.some((s) =>
      plain(s)
        .split(/[\s,]+/)
        .includes(first),
    )
  );
}

/** A sentence that speaks of Linwerk, so a figure in it is ours and not a fact about the market. */
const ABOUT_US =
  /\b(?:linwerk|our (?:[\w+,.-]+ ){0,3}(?:team|company|firm|agency|bench|staff|clients?|customers?|engineers|developers|specialists|experts|projects|retention)|we(?:['’]ve| have| are| now)?(?: already)? (?:a team of|more than|over|\d|employ|serve|served|delivered|completed|shipped|built|worked|work with|count|been))/i;

const SHORTENERS =
  /\b(?:bit\.ly|tinyurl\.com|t\.co|lnkd\.in|goo\.gl|ow\.ly|rebrand\.ly|buff\.ly)\b/i;
const TRACKING =
  /[?&](?:utm_[a-z]+|mc_eid|fbclid|gclid|msclkid|_hsenc|_hsmi|mkt_tok|li_fat_id|igshid)=/i;
const LINK = /(?:https?:\/\/|\bwww\.)\S+/gi;

/** Any address with a scheme, or a host name that a mail program may turn into a link by itself. */
const LINK_LIKE =
  /[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|(?<![\p{L}\p{N}@._+-])(?:\d{1,3}(?:\.\d{1,3}){3}(?=[:/])|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,})(?![\p{L}\p{N}@_-])(?:[:/?#][^\s<>"']*)?/giu;
/** Endings that are common in made-up and in real web addresses. A bare name with another ending is not a link. */
const ENDINGS = new Set(
  `com org net edu gov mil int info biz name pro mobi app dev page web site online store shop blog cloud digital tech
   technology software systems solutions services agency company group team studio design media news live link click
   work works tools network host website space world today email support help finance capital money bank legal law
   health care academy education events consulting engineering ventures partners jobs careers top xyz icu vip win bid
   club casino bet lol zone rocks monster quest sbs cfd cyou buzz rest ink
   loan download zip mov party review science stream trade date racing cam fit fun life example test invalid`
    .split(/\s+/)
    .filter(Boolean),
);
/** Two-letter endings of files and tools. Every other pair of letters may be a country's. */
const FILE_ENDINGS = new Set("js ts rb cs vb go db hs kt".split(" "));
/** The same, but these are countries as well: with a path behind it, such a name is an address. */
const FILE_OR_COUNTRY = new Set("py rs md sh pm ml".split(" "));
/** Software that is named like a web address. */
const DOTTED_NAMES = new Set("asp.net vb.net ado.net ml.net socket.io".split(" "));

interface TextLink {
  /** Lower case, without "www."; what stands there when it is no proper address, so that it never passes as ours. */
  host: string;
  /** A host name alone, without a scheme or a path. */
  bare: boolean;
}

function linksIn(text: string): TextLink[] {
  const out: TextLink[] = [];
  for (const m of text.matchAll(LINK_LIKE)) {
    const raw = m[0].replace(/[.,;:!?)\]}'"»”’]+$/u, "");
    const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
    if (!scheme) {
      const name = raw.split(/[:/?#]/)[0];
      const ending = name.split(".").at(-1)!;
      const lower = ending.toLowerCase();
      if (DOTTED_NAMES.has(name.toLowerCase()) || FILE_ENDINGS.has(lower)) continue;
      const path = /[:/?#]./.test(raw.slice(name.length));
      if (FILE_OR_COUNTRY.has(lower) && raw[name.length] !== "/") continue;
      const isHost =
        path ||
        /^www\./i.test(name) ||
        ENDINGS.has(lower) ||
        // "in two weeks.No fee" is a missing space.
        (lower.length === 2 && (ending === lower || name === name.toUpperCase()));
      if (!isHost) continue;
    }
    let host = raw.toLowerCase();
    try {
      host = new URL(scheme ? raw : `http://${raw}`).hostname.toLowerCase() || host;
    } catch {
      // Kept as written.
    }
    out.push({
      host: host.replace(/^www\./, "").replace(/\.$/, ""),
      bare: !scheme && !/[:/?#]./.test(raw),
    });
  }
  return out;
}

/**
 * The hosts a text links to, each once, in lower case and without "www.". A bare name such as evil.example counts,
 * because mail programs and the renderer of a page make it a link; an email address and Node.js do not.
 */
export const linkHosts = (text: string): string[] => [...new Set(linksIn(text).map((l) => l.host))];

/**
 * The hosts in a text that are neither one of `sites` (addresses or host names of our own) nor named on the fact
 * sheet. A subdomain belongs to its site. An outsider who can bring an agent to write to us must not be able to put
 * a link of theirs into our mail.
 */
export function foreignHosts(text: string, facts: FactSheet, sites: string[] = []): string[] {
  const own = ownHosts(facts, sites);
  return linkHosts(text).filter((h) => !isOwn(h, own));
}

const ownHosts = (facts: FactSheet, sites: string[]) =>
  linkHosts(
    [
      ...sites,
      facts.calendarUrl,
      ...facts.approvedClaims,
      ...facts.offers.map((o) => o.pitch),
    ].join(" \n "),
  );
const isOwn = (host: string, own: string[]) =>
  own.some((o) => host === o || host.endsWith(`.${o}`));

const PLACEHOLDER =
  /\{\{|\}\}|\[(?:first[ _]?name|last[ _]?name|name|company|title|role|signal|your|their|insert|recipient|industry|erased|x|\.\.\.)[^\]]*\]|\{\s*(?:(?:first|last|full|company|contact)[ _]?)?(?:name|company|title|role)\s*\}|<(?:first[ _]?name|name|company)>|\blorem ipsum\b/i;
/** Notes a writer leaves for later. Only in capitals: "insert" and "todo" are ordinary words. */
const MARKERS = /\b(?:INSERT|TODO|TBD|XXX)\b/;
const SPAM_SUBJECT =
  /\b(?:free|guarantee[ds]?|act now|limited time|urgent|risk[- ]free|winner|cash|discount|cheap|last chance)\b|\b100%|!!|\$\$/i;
const CLICHES =
  /\b(?:in today'?s (?:fast[- ]paced|digital|ever[- ]changing)|game[- ]chang(?:er|ing)|unlock (?:the )?(?:power|potential)|delve|leverage synerg|revolutioni[sz]e|cutting[- ]edge|seamless(?:ly)?|hope this (?:email|message) finds you well|i hope you'?re doing well|quick question|touch(?:ing)? base|circle back|pick your brain)\b/i;

const EARLIER_MEETING =
  /\b(?:we|I)(?: have|['’]ve)? (?:met|spoke|spoken|talked|chatted)\b|\b(?:nice|great|good) (?:meeting|talking to|speaking (?:to|with)) you\b/i;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
/** A piece of the text for a message: as it is written, without the line breaks. An invisible \ufeff is no space. */
const quoted = (s: string) =>
  s
    .toLowerCase()
    .replace(/(?<=[\p{L}\p{N}]\p{Pd})\r?\n(?=[\p{L}\p{N}])/gu, "")
    .replace(/[^\S\ufeff]+/g, " ")
    .trim();
/** The form in which two wordings are compared. */
const plain = (s: string) => norm(fold(s));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

const unfilled = (s: string) => PLACEHOLDER.test(s) || MARKERS.test(s);

/** The sentence or the line around a place in a text that goes to `recipient`. */
function sentenceAt(text: string, at: number, recipient: string): string {
  const read = shielded(text, recipient);
  const start = Math.max(
    ...[...read.slice(0, at).matchAll(/[.!?]\s|\n/g)].map((m) => m.index + 1),
    0,
  );
  const from = start + /^\s*/.exec(read.slice(start))![0].length;
  const length = /^[\s\S]+?(?:[.!?](?=\s|$)|(?=\n|$))/.exec(read.slice(from))?.[0].length ?? 0;
  return text.slice(from, from + length).trim();
}

/** The phrase as whole words: "50 engineers" on the approved list does not approve "0 engineers" or the reverse. */
const phraseRe = (phrase: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}]|\\p{N}[.,])${escapeRe(phrase)}(?![\\p{L}\\p{N}]|[.,]\\p{N})`,
    "gu",
  );
const hasPhrase = (text: string, phrase: string) => phraseRe(phrase).test(text);

const approvedStatements = (facts: FactSheet) =>
  [...facts.approvedClaims, ...facts.offers.map((o) => o.pitch)].map((s) => norm(everyReading(s)));
const approvedText = (facts: FactSheet) => apart(...approvedStatements(facts));

const CURRENCIES: [RegExp, string][] = [
  [/^(?:[a-z]{0,3}\$|usd|dollars?)$/i, "$"],
  [/^(?:€|eur|euros?)$/i, "€"],
  [/^(?:£|gbp|pounds?)$/i, "£"],
  [/^(?:₾|gel|lari)$/i, "₾"],
  [/^(?:aed|dhs?|dirhams?)$/i, "AED"],
  [/^(?:sar|sr|riyals?)$/i, "SAR"],
];
const CODES = "USD|EUR|GBP|GEL|AED|SAR|QAR|BHD|CAD|CHF|SEK|NOK|DKK|PLN";
/** No year stands here: "EUR2028" and "CAD2026" are names. 2000 is as likely a price. */
const NO_YEAR = String.raw`(?!(?:19[6-9]\d|20(?:0[1-9]|[1-4]\d))(?!\d))`;
/** Thousands and more. "SR" is a road, a release or a senior in front of or behind anything smaller. */
const BIG = String.raw`(?:\d{1,3}(?:[.,]\d{3})+|\d{1,3}(?:[^\S\n]\d{3})+(?!\d)|${NO_YEAR}\d{4,}|\d+(?:[.,]\d+)?${MAGNITUDE})`;
/** "Each", "a head", "per ticket", "for two days", "/user", "p.h.": what one of them costs. */
const BY_PIECE = String.raw`(?:\s+(?:each|apiece)\b(?!\s+(?:of|year|month|week|day)\b)|\s+(?:per|an?|for\s+(?:an?|one|two|three|each|every))\s+(?:hour|day|week|month|user|seat|person|head|engineer|developer|specialist|consultant|system|project|audit|sprint|release|ticket)s?\b(?!\s+(?:ago|early|earlier|later?|before|after)\b)|\s+(?:by|for)\s+the\s+(?:hour|day|week|month|sprint|audit)\b|\s?/\s?(?:wk|user|seat|person|head|engineer|developer|specialist|consultant)\b|\s+p\.\s?[hdwma]\b)`;
/** "Plus VAT", "in total", "is our daily rate": the words that go with a price, behind it. */
const BY_TERMS = String.raw`(?:,?\s+(?:plus|excl(?:uding)?|incl(?:uding)?|ex)\.?\s+(?:vat|tax)\b|,?\s+(?:vat|tax)\s+(?:included|excluded)\b|\s+in\s+total\b(?!\s+\w)|,?\s+all[\s-]in\b|\s+(?:is|was|would\s+be)\s+(?:what\s+we\s+(?:charge|ask)|(?:the|our|a)\s+(?:[\w-]+\s+)?(?:rate|cost|price|fee|charge))\b)`;
/** "A day", "/hour", "per user": beside a rate a small number is money too. "CAD2026 a few days ago" states none. */
const BY_TIME = String.raw`(?:(?:\s+per\s+(?:[\w-]+\s+){0,3}?|\s+(?:an?|each|every)\s+(?:(?!(?:few|couple)\b)[\w-]+\s+){0,2}?|\s?/\s?(?:[a-z]+\s?/\s?)?)(?:hour|hr|h|day|week|month|mo|year)s?\b(?!\s+(?:ago|early|earlier|later?)\b)|\s+(?:hourly|daily|weekly|monthly|yearly)\b|${BY_PIECE}|${BY_TERMS})`;
const RATED = String.raw`\d+(?:[.,]\d+)*${BY_TIME}`;
/**
 * "The daily rate is", "the price of one audit is", "the audit costs you about", "a day at": what comes next is money,
 * however small. "Your audit is SR 11-7" is about theirs, and "the engineers are 12 Sr. Data Scientists" about people.
 */
const COSTING = String.raw`(?:\b(?:rate|cost|price|fee|charge)s?(?:\s?[:\u2013\u2014-]|\s+(?:of|for|per)(?:\s+[\w-]+){1,4}?\s+(?:is|are|was|would|will|starts?|begins?|comes?))?|\bwe\s+(?:[\w-]+\s+)?(?:quote|bill|ask)|\bpay(?!\s+(?:\d{1,2}\s|SR\d{1,2}\b))|(?<!\byour\s+(?:[\w-]+\s+)?)\b(?:audits?(?:\s+[\w-]+){0,3}?\s+(?:is|are|comes?|for|at)|(?:engineer|developer|specialist)s?(?:\s+[\w-]+){0,3}?\s+(?:is|are|comes?|at)(?!\s+\d{1,2}\s))|\b(?:an?|one|per)\s+(?:hour|day|week|month)\s+(?:is|at|for))\s+(?:(?:is|are|was|would|will|be|at|of|from|to|in|starts?|begins?|comes?|var(?:y|ies)|ranges?|between|about|around|only|just|roughly|then|now|currently|you|us|them)\s+){0,4}`;
/**
 * What makes a sentence one about a price, wherever it stands in it: no list holds all the words that fit between "the
 * audit costs" and its amount. "Your audit" is theirs, and "we read" says what we know of them.
 */
const PRICED = String.raw`(?:\b(?:rate|cost|price|fee|charge|invoice|offer|discount)s?\b|\bpay\b|\b(?:hourly|daily|weekly|monthly|net|flat|fixed|vat|tax|altogether|overall|total)\b|\b(?:per|an?|each|every)\s+(?:hour|day|week|month)\b(?!\s+(?:ago|early|earlier|later?|before|after)\b)|\bthe\s+(?:hour|day|week|month)\s+(?:is|costs?)\b|\bper\s+[\w-]+|\bp\s?\/?\s?[dmh]\b|(?<!\byour\s+(?:[\w-]+\s+)?)\b(?:audits?\b|(?:review|check|sprint|release|engineer|developer|specialist)s?\s+(?:is|are|was|will|would|costs?|starts?|from)\b)|\bwe\s+(?!(?:have\s+)?(?:read|saw|seen|see|noticed|found|heard|understand|know)\b)|\bour\b)`;
/**
 * The same without "we", "our" and the words for people, which stand in many sentences: for what is mostly a name or a
 * count, such as "USD1999" and "SR 2025".
 */
const PLAINLY_PRICED = String.raw`(?:\b(?:rate|cost|price|fee|charge|invoice|discount)s?\b|\bour\s+offer\b|\bpay\b|\b(?:net|flat|fixed|vat|tax|altogether|overall)\b|\b(?:an?|the|one|each|every|per)\s+(?:hour|day|week|month)\s+(?:is|costs?|at|for)\b|(?<!\byour\s+(?:[\w-]+\s+)?)\baudits?\b|\bwe\s+(?:(?:can|could|would|will)\s+)?(?:do(?!\s+not\b)|take|ask|bill|quote|offer|sell)\b)`;
/** What may stand between such a word and the amount. It has an end, or a long text would be read again from each amount. */
const NEAR_BY = String.raw`(?:[^.!?\n]|\.(?=\d)|(?<=\b(?:approx|ca|incl|excl|max|min))\.){0,200}`;
const beside = (words: string) => String.raw`(?:(?<=${words}${NEAR_BY}SR)|(?=${NEAR_BY}${words}))`;
/**
 * Two or three digits of riyals in such a sentence, also "SR 500-700". "SR22" and "SR 11-7" are names. A year and a
 * single digit are riyals only where the price is plain.
 */
const SR_IN_FRONT = String.raw`SR(?:(?=(?:\s\d{2}|\s?\d{3})(?!\d|-\d{0,2}(?!\d)))${beside(PRICED)}|(?=(?:\s\d|\s?\d{4}|\s\d{2}-\d{2})(?!\d|-\d{0,2}(?!\d)))${beside(PLAINLY_PRICED)})`;
const NO_TITLE = String.raw`\b(?=\s*(?:[,;:()!?+\/\u2013\u2014-]|\.?\s*$)|\s+(?:gets?|covers?|buys?|flat|fixed|net|overall|altogether|in\s+all|is|or|and|before|without|as|if|when|then|now)\b)`;
/**
 * "500 SR", unless a word follows that makes it "12 Sr. Data Scientists" or "25 Sr. roles". One or two digits are mostly
 * people, so there the price must be plain and the amount must end the sentence or stand in front of a word for a price.
 */
const SR_BEHIND = String.raw`(?:(?<=(?<!\d)\d{3}\s?)SR${NO_TITLE}${beside(PRICED)}|(?<=(?<!\d)\d{4}\s?)SR${NO_TITLE}${beside(PLAINLY_PRICED)}|(?<=(?<!\d)\d{1,2}\s?)SR\b(?=\s*(?:[)!?]|\.?\s*$)|\s+(?:flat|fixed|net|overall|altogether|in\s+all|is|before\s+(?:vat|tax))\b)${beside(PLAINLY_PRICED)})`;
/**
 * Full stops that end no sentence with an amount: "approx. SR 500", and the one of a senior, as in "the cost of 12 Sr.
 * Data Scientists" and "12 Sr. and 4 Jr. engineers", which without the rest would read as "a flat 95 SR."
 */
const NO_STOP =
  /(?<=\b(?:approx|ca|incl|excl|max|min))\.(?=\s)|(?<=(?<!\d)\d{1,2}\s?sr)\.(?=\s+(?:(?:and|or)\s+\d|(?:(?!(?:an?|and|can|each|for|i|if|it|one|or|our|per|shall|that|the|this|to|two|we|with|would|you|your)\b)[\w-]+\s+){0,3}(?:engineer|developer|specialist|expert|manager|planner|designer|analyst|scientist|architect|consultant|programmer|tester|administrator|admin|lead|role|position|job|opening|hire)s?\b))/gi;
/** The code may stand right at the number, "EUR9,000", but "GEL4" and "USD3" are names. */
const BEFORE = String.raw`(?:(?:[A-Z]{1,3})?\$|[€£₾]|(?:${CODES}|Dhs?)(?:\b|(?=${BIG}|${NO_YEAR}\d{2}|\d[.,]\d{2}\b|${RATED})|(?<=${COSTING}[a-z]+)(?=\d)|(?=\d)(?:(?<=${PLAINLY_PRICED}${NEAR_BY})|(?=${NEAR_BY}${PLAINLY_PRICED})))|SR(?=\s?(?:${BIG}|${RATED}))|(?<=${COSTING})SR(?=\s?\d)|${SR_IN_FRONT})`;
/**
 * "9,000 SR" and "500 SR a day" are riyals. "3 Sr. Data Scientists" are senior, and so are "1,500 Sr engineers" and
 * "3 Sr a month".
 */
const SR = String.raw`(?:${SR_BEHIND}|(?<=\d[.,]?\d\s?)SR\b(?=${BY_TIME})|(?<=\d\s?)SR\b(?=\s+(?:an|per)\s+hour\b|\s?/\s?h)|(?<=(?:\d[.,]\d{3}(?:[.,]\d{1,2})?|(?<!\d)\d{1,3}(?:[^\S\n]\d{3})+|(?<!\d)${NO_YEAR}\d{4,}|\d${MAGNITUDE}|\b(?:hundred|thousand|million|billion)|${COSTING}\d[\d.,]*\d)\s?)SR\b(?!\.?\s+(?:(?!(?:an?|and|by|each|every|for|from|of|or|our|per|plus|the|to|with|your)\b)[\w-]+\s+)?(?:engineer|developer|specialist|expert)s?\b))`;
const AFTER = String.raw`(?:[$€£₾](?!\s?\d)|(?:${CODES}|Dhs?|dollars?|euros?|pounds?|lari|dirhams?|riyals?)\b|${SR})`;
/** A number with everything that gives it its meaning: the currency, the magnitude, the percent sign. */
const NUMBER = String.raw`(?<![\p{L}\p{N}]|\p{N}[.,/])(?:(?<before>${BEFORE})\s?)?(?<digits>\d+(?:[.,]\d+)*)(?<magnitude>${MAGNITUDE})?(?:\s?(?<after>${AFTER})|\s?(?<percent>%|percent\b|per cent\b))?`;

export interface Figure {
  /** As it is written, for a message. */
  raw: string;
  value: number;
  kind: "count" | "percent" | "money";
  /** The currency of an amount of money; null when it has none. */
  currency: string | null;
}

/** Whole and scaled, so that "1,200" and "1.2k" are one figure and "20" is none of "2026", "120" and "20 million". */
function figureOf(g: Record<string, string | undefined>): Omit<Figure, "raw"> {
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
    currency: money ? currencyOf(money) : null,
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
export function figuresIn(context: string): Figure[] {
  const text = context
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b((?:19|20)\d{2})-\d{2}(?:-\d{2})?/g, "$1 ")
    .replace(DAY_OF_MONTH, " ");
  const digits = [...text.matchAll(new RegExp(NUMBER, "giu"))]
    .filter((m) => !/^(?:\p{L}|\p{N}|\/\p{N})/u.test(text.slice(m.index + m[0].length)))
    .map((m) => ({ raw: m[0].trim(), ...figureOf(m.groups ?? {}) }));
  const words = [...text.matchAll(WORD_FIGURE)].flatMap((m) => {
    const figure = figureInWords(m.groups ?? {});
    return figure ? [{ raw: m[0].trim(), ...figure }] : [];
  });
  return [...digits, ...words];
}

const WORD_FIGURE = new RegExp(
  String.raw`(?<words>${IN_WORDS})(?!\w)(?:\s+(?<after>${AFTER})|\s+(?<percent>percent\b|per cent\b))?`,
  "gi",
);

/** The same for "forty dollars" or "twelve". Null when the words name no number. */
function figureInWords(g: Record<string, string | undefined>): Omit<Figure, "raw"> | null {
  const value = valueOfWords(g.words ?? "");
  if (!value) return null;
  return {
    value,
    kind: g.after ? "money" : g.percent ? "percent" : "count",
    currency: g.after ? currencyOf(g.after) : null,
  };
}

const currencyOf = (s: string) =>
  CURRENCIES.find(([re]) => re.test(s))?.[1] ?? s.toUpperCase().slice(0, 3);

/** Whether a number in a claim is the other party's, as their research record has it. */
function isTheirs(hit: string, what: string, figures: Figure[]): boolean {
  if (!FIGURES.has(what)) return false;
  const groups = hit.match(new RegExp(NUMBER, "iu"))?.groups;
  const value = groups
    ? figureOf(groups).value
    : valueOfWords(hit.match(new RegExp(IN_WORDS, "i"))?.[0] ?? "");
  if (!value) return false;
  // A percentage has to be one there too: "40 open roles" does not support "40%", nor "$20M" or "20%" "20 engineers".
  const kind = what === "a percentage" ? "percent" : "count";
  return figures.some((f) => f.kind === kind && f.value === value);
}

/** "We could place two engineers in your team": the size of an offer, and no statement about how many there are. */
const PROPOSAL =
  /\b(?:we|linwerk)(?:['’](?:d|ll)|\s+(?:can|could|would|will|might|may|suggest|propose|recommend|send))\b[^.!?\n]*$/i;
const FEW_PEOPLE = new RegExp(
  `^(?:team of )?(?:${ONES.slice(1, 9).join("|")})(?:$|\\s(?!hundred|dozen|thousand|million|billion).*(?:engineers|developers|specialists|experts)$)`,
);
const isProposal = (text: string, at: number, hit: string) =>
  FEW_PEOPLE.test(hit) && PROPOSAL.test(text.slice(Math.max(0, at - 120), at));

/** Whether what stands at `at` comes behind a "we" or "our" with nobody else in between. */
const OURS_HERE = new RegExp(OURS, "iy");
function saidOfUs(text: string, at: number): boolean {
  OURS_HERE.lastIndex = at;
  return OURS_HERE.test(text);
}

/** What we do with a figure when it is ours. "We have read that" and "we have 40 engineers" part ways at the verb. */
const WE_GIVE = String.raw`\b(?:we|linwerk)(?:['’](?:ve|ll|d))?(?:\s+(?:can|could|will|would|may|might|do|does|also|now|already|currently|gladly|happily|usually|have|has))*\s+(?:(?:have|has)(?!\s+(?:(?:just|also|only|recently)\s+)*(?:read|seen|noticed|heard|found|looked|followed|been|learned|learnt)\b)|offer|charge|ask|give|get|send|bring|lend|find|provide|supply|assign|place|promise|employ|count|deliver|sell|quote|do|make|build|write|run)s?\b`;
/** Words that tie a figure in the same clause to us, on whichever side of it they stand. */
const TIED_TO_US = new RegExp(
  String.raw`\b(?:from|at|by|with|through|of|behind|via)\s+(?:us|ours|linwerk)\b|(?<!\byour\s)\bbench\b|\byours\s+(?:for|at)\b|\boutside\s+(?:${TRADE})(?:engineers|developers|specialists|experts|help)\b|${WE_GIVE}`,
  "i",
);
/** Behind the figure alone. In front of it "our" is seen to by OURS, which knows "our guess is that you". */
const OURS_AFTER = /\b(?:on|in|from|of|by|at|with|through|behind)\s+our\b/i;
/**
 * The figure is the subject's own: "your 40 engineers", "you employ 40 engineers". "You have" may be what we give, and
 * "you wrote that we have 40 engineers" and "you mention our 40 engineers" are about us, unlike "you list customers we
 * do not know yet, 300 in all".
 */
const YOU_DO = String.raw`\byou(?:['’]ve|['’]re)?(?:\s+(?:have|had|are|were|just|recently|also|already|now|currently|say|said|that))*\s+`;
const OUR_PEOPLE = String.raw`\bour\s+(?:own\s+)?(?:team|company|firm|agency|bench|staff|engineers|clients|customers)\b`;
const WE_ARE = String.raw`\b(?:(?<!\b(?:in|on|at|to|for|from|after|before|during|since)\s+)our\b|(?:we|linwerk)(?:\s+(?:are|is|were|was)\b|['’](?:re|s)\b))`;
const THEIRS_BEFORE = new RegExp(
  String.raw`\byour\s+(?:(?:own|current|present|whole|entire|new|recent|in-house|existing|some|over|more than|about|around|nearly)\s+)*$|${YOU_DO}(?:employ|raise|secure|close|receive|run|operate|own|grew|grow|hire|count|won|win|serve|open|built|build)(?:d|ed|ing|s)?\b[^.!?\n]{0,40}$|${YOU_DO}(?:report|announce|list|mention|write|wrote)(?:d|ed|ing|s)?\b(?!\s+(?:that\s+)?(?:${WE_GIVE}|${OUR_PEOPLE}))(?:(?!(?:${WE_GIVE}|${WE_ARE})[^.,!?\n]*$)[^.!?\n]){0,40}$`,
  "i",
);
/** Where a new clause begins: a comma or a joining word, and then somebody who does something. */
const NEW_CLAUSE = String.raw`(?:[;:]\s|\s[\u2013\u2014-]\s|(?:,\s+(?:(?:and|but|so|or|which|while|because)\s+)?|\s+(?:and|but|so|while|because)\s+)(?=(?:we|i|you|your|our|they|it|linwerk)\b))`;
/** "For €9,000 in total, we write the report": the clause in front says on what terms we do it. */
const TERMS = /^\s*(?:with|at|for|from)\b[^,]*$/i;
const WE_THEN = new RegExp(
  String.raw`^[^.!?\n,]{0,60},\s+(?:we|linwerk)\b(?!(?:['’](?:ve|d))?(?:\s+(?:can|could|would|may|might|have|just|also|only))*\s+(?:read|saw|see|seen|notice|noticed|heard|found|suspect|assume|imagine|guess|suppose|understand|think|expect|wonder)\b)`,
  "i",
);

/**
 * Whether a figure that is on the other side's record is said of us all the same: "a bench of 40 engineers", "40
 * engineers at Linwerk", "yours for $9,000". Their record then excuses nothing. What counts stands in the same clause,
 * so that "You raised $20 million in May, and we suppose hiring is next" stays a sentence about them.
 */
function tiedToUs(text: string, at: number, hit: string): boolean {
  const front = /[^.!?\n]*$/.exec(text.slice(0, at).replace(/[.!?](?=\S)/g, "_"))?.[0] ?? "";
  const back = /^[^\n]*?(?=[.!?](?:\s|$)|\n|$)/.exec(text.slice(at + hit.length))?.[0] ?? "";
  const before = front.split(new RegExp(NEW_CLAUSE, "gi")).at(-1)!;
  if (THEIRS_BEFORE.test(before) || COUNT_THEY_HAVE.test(back)) return false;
  const after = back.split(new RegExp(NEW_CLAUSE, "gi"))[0];
  return (
    saidOfUs(text, at) ||
    TIED_TO_US.test(before) ||
    TIED_TO_US.test(hit + after) ||
    OURS_AFTER.test(after) ||
    (TERMS.test(before) && WE_THEN.test(back))
  );
}

/** Words that make a sentence one about us, on whichever side of its figure they stand. */
const OUR_SIDE = new RegExp(
  [
    // Only as its first words: "a note from us" may stand in any sentence.
    String.raw`^\W*(?:(?:so|and|but|today|now|also|then|here)\s+)?(?:at|through|via|from|by) (?:us|linwerk)\b`,
    String.raw`\b(?:with|at|on|in|through|under) our (?:own )?(?:help|support|place|side|office|roof)\b`,
    String.raw`\b(?:with|behind|about) (?:us|linwerk)\b|\b(?:clients?|customers?) of ours\b`,
    String.raw`\b(?:our|my) (?:[\w-]+ ){0,2}(?:clients?|customers?|team|company|firm|agency|bench|engineers|developers|specialists)\b`,
  ].join("|"),
  "i",
);
/**
 * Whether a sentence of a person says its figure plainly of us, where tiedToUs sees only the clause: "With us, you have
 * 40 engineers.", "35% is what our clients save."
 */
function plainlyOurs(text: string, at: number, hit: string, recipient: string): boolean {
  const { before, after } = aroundHit(text, at, hit.length, recipient);
  return OUR_SIDE.test(`${before}${hit}${after}`.replace(WE_READ, "").replace(/\s+/g, " "));
}

// ---------------------------------------------------------------------------------------------------------------------
// Figures from research. Any page that was opened may have put one there, so it passes only where it is said of the reader

/**
 * What is known about the other party. `record` is the company's record; `research` is what an agent has just read about
 * it on the web, which nobody has looked at. A text given alone counts as a record.
 */
export interface Known {
  record: string;
  research: string;
}

const asKnown = (known: string | Known): Known =>
  typeof known === "string" ? { record: known, research: "" } : known;
const allOf = (known: string | Known): string =>
  typeof known === "string" ? known : apart(known.record, known.research);

/** Stands for the reader's company while a sentence is read. */
const THEIR_NAME = "readerco";
const READER = String.raw`\b(?<!\b(?:if|once|until|unless|so|so that|means?|ensures?|sure|sure that)\s)(?:you|your\s+(?:own\s+)?(?:team|company|firm|business|group|people|staff)|${THEIR_NAME})\b`;
const YOUR_OWN = String.raw`(?<!\b(?:meet|be|become|becomes|get|gets|is|are|as|choose|pick|build|assemble|here['’]?s)\s)\b(?:your|${THEIR_NAME}['’]s?)`;
/** "You have", "you've just", "you say that you". A "could" or a "will" is not among it: that would be an offer. */
const HAVING = String.raw`(?:['’](?:ve|re|s)|\s+(?:have|has|had|are|is|were|was|been|just|recently|also|already|now|currently|still))`;
const TEAM = String.raw`(?:(?:engineering|software|product|platform|data|web|it|development|support)\s+)?(?:team|staff|crew|workforce|company|firm|office|group|department)`;
const ABOUT = String.raw`(?:about|around|some|over|more than|nearly|almost|roughly|at least|only|just|the|an?|all|another|further|total of)`;
const COUNT = String.raw`(?:${ABOUT}\s+)*(?:${TEAM}\s+of\s+)?(?:${ABOUT}\s+)*$`;
const ADJECTIVES = String.raw`(?:(?:own|current|present|whole|entire|recent|in-house|existing|growing|remaining|other)\s+)*`;
const patterns = (...sources: string[]) => sources.map((source) => new RegExp(source, "i"));

const OPENINGS = String.raw`(?:openings|vacancies|(?:open|vacant)\s+(?:roles|positions|jobs))`;
/** One word between "your" and the thing, and not "your Linwerk platform". */
const KIND = String.raw`(?:(?!(?:we|ours?|us|linwerk)\b)[\w-]+\s+)?`;
/** What a company sells or runs. A partner, a supplier or a bench is none, or "your supplier has 40 engineers" passes. */
const PRODUCT = String.raw`(?:planner|software|platform|product|app|tool|system|service|website|marketplace|portal)`;
/** In front of a head count: "you have", "your team of", "their name employs", "your site says". */
const COUNT_OF_THEIRS = patterns(
  String.raw`${YOUR_OWN}\s+${ADJECTIVES}(?:${TEAM}\s+(?:of|has|had|employs|employed|counts)\s+)?${COUNT}`,
  String.raw`${READER}${HAVING}*\s+(?:employ(?:s|ed|ing)?|hired|hiring|recruiting|looking\s+for|runs?|running|ran|operat(?:e|es|ed|ing)|owns?|owned|counts?|serv(?:e|es|ed|ing)|grew|grown|built|opened|won|delivered|completed|worked\s+with|reached|passed|lists?|listed|mentions?|mentioned)(?:\s+(?:to|by))?\s+${COUNT}`,
  String.raw`\byour\s+(?:web\s?site|site|careers\s+page|team\s+page|page|blog|report|profile|post)\s+(?:says?|said|lists?|listed|mentions?|mentioned|names|counts|shows)\s+(?:that\s+)?(?:${OPENINGS}\s+for\s+)?${COUNT}`,
  // "You operate in 12 countries", "you serve 1,200 customers in 12 countries".
  String.raw`${READER}${HAVING}*\s+(?:(?:operat(?:e|es|ed|ing)|active|present)|(?:sell|serv)(?:s|e|es|ed|ing)?(?:\s+(?!(?:we|our|us|linwerk)\b)[\w.,-]*\w){0,3}|sold)\s+in\s+${COUNT}`,
  String.raw`\byour\s+${KIND}${PRODUCT}${HAVING}*\s+(?:(?:serv(?:es|ed|ing)|reach(?:es|ed)|counts|used\s+by)\s+)?${COUNT}`,
  String.raw`${READER}${HAVING}*\s+(?:plan(?:s|ned|ning)?|want(?:s|ed)?|intend(?:s|ed|ing)?)\s+to\s+(?:hire|recruit|employ)\s+${COUNT}`,
  String.raw`${READER}${HAVING}*\s+(?:${OPENINGS}|advertis(?:e|es|ed|ing))\s+for\s+${COUNT}`,
  // "Your engineering team has grown to 40 engineers", "is 40 engineers strong".
  String.raw`${YOUR_OWN}\s+${ADJECTIVES}${TEAM}(?:${HAVING}*\s+(?:grew|grown)\s+to|\s+is)\s+${COUNT}`,
  String.raw`\b${THEIR_NAME},\s+with\s+${COUNT}`,
);
const YOU_HAVE_COUNT = new RegExp(String.raw`${READER}${HAVING}+\s+${COUNT}`, "i");
/** Behind it: "the 40 engineers you have". What we would give them goes on otherwise: "you have access to". */
const COUNT_THEY_HAVE = new RegExp(
  String.raw`^(?:\s+in\s+[\w-]+)?\s+(?:that\s+)?(?:you|your\s+(?:team|company)|${THEIR_NAME})(?:['’]ve|\s+(?:have|has|already|now|currently|just|recently))*(?:['’]ve|\s+(?:have|has|employs?|employed|hired|runs?|list(?:ed)?|mention(?:ed)?))(?=\s*(?:[,.;:!?)]|$)|\s+(?:in|now|today|already|would|will|could|can|and|so|who|are|is|keep|do|need)\b)`,
  "i",
);
/** "More than 1,200 customers use your planner." */
const COUNT_USES_THEIRS = new RegExp(
  String.raw`^\s+(?:(?:now|already)\s+)?(?:use|rely\s+on)\s+(?:your\s+${KIND}${PRODUCT}|${THEIR_NAME})\b`,
  "i",
);
const COUNT_AT_THEIRS = new RegExp(String.raw`^\s+(?:at|of|in)\s+${THEIR_NAME}\b`, "i");
/** Behind a head count: these people are being offered, whoever "has" them. */
const ON_OFFER =
  /\b(?:ready|available|free|here|on call|standing by|stand by|waiting|at your (?:side|disposal|service)|on your side|behind you|to (?:call|draw|count|rely) on|(?:could|can|will|would) (?:join|start)|join(?:ing)? you)\b/i;
const FROM_US =
  /^(?:\s+[\w-]+){0,3}\s+(?:from|at|with|by|through|via|of|behind|on)\s+(?:us|ours?|linwerk)\b/i;

/** A word that neither promises nor speaks of us: "your partner says we grew by 35%" is about us. */
const NO_MODAL_WORD = String.raw`(?!(?:would|will|could|can|may|might|should|must|we|ours?|us|linwerk)\b)[\w-]+`;
const NO_MODAL = String.raw`(?:${NO_MODAL_WORD}\s+)`;
/** A percentage is theirs when something of theirs has changed by it. What "falls by 30%" may be a promise. */
const SHARE_OF_THEIRS = patterns(
  String.raw`(?:${READER}${HAVING}*\s+|${YOUR_OWN}\s+${NO_MODAL}{1,6})(?:grew|grown|fell|fallen|rose|risen|dropped|increased|decreased|climbed|had)\s+(?:(?:its|your|the)\s+)?${NO_MODAL}{0,2}(?:${ABOUT}\s+)*$`,
  // "Your sales are up 35%."
  String.raw`(?:${READER}|${YOUR_OWN}\s+${NO_MODAL}{0,2}${NO_MODAL_WORD})\s+(?:is|are|was|were|went)\s+(?:up|down)\s+(?:by\s+)?(?:${ABOUT}\s+)*$`,
);
/** "60 percent of your orders are digital", and not "30% of your work would move to us". */
const SHARE_OF_YOUR = new RegExp(
  String.raw`^\s+of\s+(?:your|${THEIR_NAME}['’]s?)\s+${NO_MODAL}{1,3}(?:is|are|was|were|comes?|came)\b`,
  "i",
);
const SHARE_NOUN =
  /^\s+(?:(?:revenue|sales|annual|yearly)\s+)?(?:growth|rise|increase|jump|drop|fall|share)\b/i;
const YEARS_OF_THEIRS = patterns(
  String.raw`${YOUR_OWN}\s+${ADJECTIVES}(?:${ABOUT}\s+)*$`,
  String.raw`${READER}${HAVING}+\s+${NO_MODAL}{0,4}(?:${ABOUT}\s+)*$`,
);
const SINCE_OF_THEIRS = patterns(
  String.raw`(?:${READER}|${YOUR_OWN}(?!\s+(?:[\w-]+\s+)?(?:engineers|developers|specialists|experts|bench)\b))\s+${NO_MODAL}{0,8}$`,
  // "Your company, founded in 2019, now runs 12 depots."
  String.raw`(?:\byour\s+(?:own\s+)?(?:company|firm|business|group)|\b${THEIR_NAME}),\s*$`,
);
/** Behind a year at the start: "Since 2019 you have", "Founded in 2019, their name". "Founded in 2019, you can rely" is ours. */
const YEAR_THEN_THEY = new RegExp(
  String.raw`^,?\s+${READER}(?!['’](?:d|ll)\b|\s+(?:would|will|could|can|may|might|should|must|get|gets)\b)`,
  "i",
);

const MONEY_NOUN =
  "(?:round|raise|funding|grant|revenue|turnover|valuation|sales|acquisition|seed|series\\s+[a-h])";
const MONEY_WORDS = String.raw`(?:(?:new|recent|latest|last|first|second|fresh|growth|annual|yearly|seed|funding|series\s+[a-h])\s+)*`;
const SPENT =
  "(?:raised|secured|closed|invested|received|opened|built|won|bought|sold|signed|spent|earned|made|acquired|reported|announced)";
const SUM = String.raw`(?:${ABOUT}\s+)*$`;
/** An amount is theirs when they raised or spent it. An "investment of" may be what we ask for. */
const MONEY_OF_THEIRS = patterns(
  String.raw`${READER}${HAVING}*\s+${SPENT}\s+(?:your\s+)?(?:${ABOUT}\s+)*(?:${MONEY_WORDS}${MONEY_NOUN}\s+(?:of|worth)\s+)?${SUM}`,
  String.raw`${YOUR_OWN}\s+${MONEY_WORDS}${MONEY_NOUN}\s+(?:of|worth|reached|came\s+to|was)\s+${SUM}`,
  // "Your revenue rose 35% to £48 million."
  String.raw`${YOUR_OWN}\s+${MONEY_WORDS}(?:revenue|turnover|sales|valuation)${HAVING}*\s+(?:grew|grown|rose|risen|climbed|increased|jumped|fell|fallen|dropped)(?:\s+(?:by\s+)?[\d.,]+\s?(?:%|per\s?cent))?\s+to\s+${SUM}`,
);
const YOUR_SUM = new RegExp(String.raw`${YOUR_OWN}\s+${MONEY_WORDS}${SUM}`, "i");
const NEWS_OF_SUM = new RegExp(
  String.raw`\b(?:read|saw|seen|heard|noticed|news|congratulations|congrats)\s+(?:(?:about|of|on)\s+)?${SUM}`,
  "i",
);
const SUM_NOUN = String.raw`(?:\s+(?:in|of))?\s+${MONEY_WORDS}${MONEY_NOUN}\b`;
const IS_ROUND = new RegExp(`^${SUM_NOUN}`, "i");
const SUM_THEY_RAISED = new RegExp(
  String.raw`^(?:${SUM_NOUN})?\s+(?:that\s+|which\s+)?${READER}${HAVING}*\s+${SPENT}\b`,
  "i",
);

/**
 * Finds the reader's company in a text: its name on record, without its legal form, and without a "Group" at its end. A
 * name of one word may be a word like any other, so it counts only with the capitals on record. Null without a name.
 */
function theirNameIn(recipient: string): RegExp | null {
  const name = fold(recipient).trim();
  const short = withoutLegalForm(name);
  const forms = [name, short, short.replace(/\s+group$/i, "")].filter(Boolean);
  if (!forms.length) return null;
  const pattern = (form: string) =>
    form
      .split(/[\s-]+/)
      .map((w) => escapeRe(w).replaceAll("'", "['’]"))
      .join("[\\s-]+");
  const anyCase = forms.at(-1)!.split(/\s+/).length > 1;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${[...new Set(forms)].map(pattern).join("|")})(?![\\p{L}\\p{N}])`,
    anyCase ? "giu" : "gu",
  );
}

/** A text of the same length in which no full stop of the reader's name ("Co. KG") looks like the end of a sentence. */
const shielded = (text: string, recipient: string): string => {
  const name = theirNameIn(recipient);
  return name ? text.replace(name, (hit) => hit.replace(/[.!?]/g, "_")) : text;
};

/** The sentence around a hit, in front of it and behind it, with the reader's company under one name. */
function aroundHit(text: string, at: number, length: number, recipient: string) {
  const name = theirNameIn(recipient);
  const neutral = (s: string) => (name ? s.replace(name, THEIR_NAME) : s);
  // Every character keeps its place there, so a sentence is read on over the end of a line.
  const whole = unwrapped(text);
  const [after, , next = "", end] = neutral(whole.slice(at + length)).split(/([.!?](?=\s|$)|\n)/);
  return {
    before: neutral(whole.slice(0, at))
      .split(/[.!?](?=\s)|\n/)
      .at(-1)!,
    after,
    /** The sentence behind that one, and whether it is a question. */
    next,
    nextAsks: end === "?",
  };
}

/**
 * Whether a figure that only research has is plainly said of the reader: "your 40 engineers", "you raised €20 million",
 * their name. Other words may turn it into a claim or an offer of ours, and no list sees all of those: "the audit would
 * come to €9,000", "there is a team of 40 engineers here". A figure that is refused here costs a rewrite.
 */
function saidOfReader(text: string, at: number, hit: string, what: string, recipient: string) {
  const { before, after } = aroundHit(text, at, hit.length, recipient);
  if (FROM_US.test(after)) return false;
  const has = (list: RegExp[]) => list.some((re) => re.test(before));
  if (what === "money")
    return (
      has(MONEY_OF_THEIRS) ||
      SUM_THEY_RAISED.test(after) ||
      (IS_ROUND.test(after) && (YOUR_SUM.test(before) || NEWS_OF_SUM.test(before)))
    );
  if (what === "a percentage")
    return (
      has(SHARE_OF_THEIRS) ||
      SHARE_OF_YOUR.test(after) ||
      (SHARE_NOUN.test(after) && YEARS_OF_THEIRS[0].test(before))
    );
  if (what === "a founding date")
    return has(SINCE_OF_THEIRS) || (!before.trim() && YEAR_THEN_THEY.test(after));
  if (ON_OFFER.test(after.split(new RegExp(NEW_CLAUSE, "gi"))[0])) return false;
  // "With us, you have 40 engineers."
  const ours = /\b(?:we|us|ours?|linwerk)\b/i.test(before.replace(WE_READ, ""));
  if (what === "a figure for years in business") return !ours && has(YEARS_OF_THEIRS);
  return (
    has(COUNT_OF_THEIRS) ||
    (!ours && YOU_HAVE_COUNT.test(before)) ||
    COUNT_THEY_HAVE.test(after) ||
    COUNT_USES_THEIRS.test(after) ||
    COUNT_AT_THEIRS.test(after)
  );
}

/**
 * Whether the words around a figure of theirs take it for us as well, and where: behind the figure ("and so do we", "So
 * did we."), or elsewhere, as with our town in the same clause, unless `known` has the reader there too.
 */
function sharedWithUs(
  text: string,
  at: number,
  hit: string,
  recipient: string,
  known: string,
): "behind" | "elsewhere" | null {
  const { before, after, next, nextAsks } = aroundHit(text, at, hit.length, recipient);
  if (AS_WE_DO.test(`${hit}${after}`) || AS_WE_DO.test(next)) return "behind";
  if (TAKEN_FOR_US.test(next) || (!nextAsks && SO_IS_ANOTHER.test(next))) return "behind";
  if (AS_WE_DO.test(`${before}${hit}${after}`)) return "elsewhere";
  const clause = new RegExp(NEW_CLAUSE, "gi");
  const here = `${before.split(clause).at(-1)}${hit}${after.split(clause)[0]}`;
  return OUR_TOWN.test(here) && !OUR_TOWN.test(known) ? "elsewhere" : null;
}

interface Claim {
  what: string;
  /** The claim as it is written in the text. */
  quote: string;
  ours: boolean;
  /** The research has the figure, so only the wording is at fault. */
  researched?: boolean;
  /** It is said of the reader, and the words behind it take it for us as well. */
  sharedBehind?: boolean;
}

/** Sentences with a figure that only research has, each with these figures as they are written: for the owner to look at. */
type FromResearch = Map<string, Set<string>>;
const noteFigure = (list: FromResearch, sentence: string, figure: string) =>
  list.set(sentence, (list.get(sentence) ?? new Set()).add(figure.replace(/\s+/g, " ").trim()));

/** What the checks tell the owner, and whether they have the last word: see EmailDraft.byPerson. */
interface Reader {
  figures: FromResearch;
  byPerson: boolean;
}

/** Everything a pattern finds, with the reading of the text that it was found in. */
const matchesIn = (read: Reading[], re: RegExp) =>
  read.flatMap((r) => [...r.text.matchAll(re)].map((m) => ({ m, ...r })));

/** The kinds of claim that an honest answer may have to deny by name: a certificate, a partnership, an office. */
const DENIABLE = new Set(["a certification", "a compliance claim", "a partnership", "a location"]);

/**
 * The only words that may stand between a "not" and what it denies: having, being and working, articles, and the names
 * of other badges. Any other word may turn the sentence round ("no doubt we are", "not only", "never lost"), so that
 * the claim is stated after all.
 */
const BETWEEN =
  `have has had hold holds held be been being is are am carry carries maintain keep claim claims own get got
  obtained achieved completed passed undergone work act as a an any the such either or yet currently now presently
  formally officially actually ourselves at present moment to for under by against with of from in current valid formal
  official external independent local physical separate registered permanent legal certified certification certifications
  certificate certificates accredited accreditation audited audit audits report reports compliant compliance comply
  partner partners partnership member entity company office offices branch branches subsidiary based
  iso iec soc cyber essentials type ii gdpr hipaa pci dss aws amazon google cloud gcp microsoft azure shopify
  \\d[\\d-]*`
    .split(/\s+/)
    .join("|");
const DENIED = new RegExp(
  `(?:(?<!\\bwhy )\\b(?:not|never|no|neither|nor|cannot)|n['’]t|(?<!\\b(?:not|never|no|nobody|nothing|none|neither|nor|cannot|rarely|seldom|hardly)\\b[^,.;:!?\\n]*|n['’]t\\b[^,.;:!?\\n]*)\\bwithout)(?: (?:${BETWEEN})){0,5} ?$`,
  "i",
);

/**
 * Whether what stands at `at` is denied directly before it, in the same clause: "we are not ISO 27001 certified", "we
 * have no office in Dublin". Used both ways: a denial is no claim, and a denial on the fact sheet approves none. A
 * line ends the clause: "Lock-in: no" says nothing about the certificate in the next line of a list.
 */
const isDenied = (text: string, at: number) =>
  DENIED.test(
    text
      .slice(Math.max(0, at - 120), at)
      .split("\n")
      .at(-1)!
      .replace(/\s+/g, " "),
  );

/** Whether one of the approved statements says this, and does not deny it. */
const isStated = (statements: string[], phrase: string) =>
  statements.some((s) => [...s.matchAll(phraseRe(phrase))].some((m) => !isDenied(s, m.index)));

const NAMED_AS_EXAMPLE = /^(?:the likes of|[\w-]+,? (?:like|such as)) /;
/** A second name behind the first one: "companies like Example and Sample". */
const AND_ANOTHER = /^(?:,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+)(?!(?:I|We|Our)\b)[A-Z]/;

/** Whether a company named as an example is the recipient itself, who may read "we help companies like Example". */
function isRecipient(name: string, recipient: string): boolean {
  const [said, theirs] = [name, recipient].map(
    (n) =>
      `${plain(n)
        .trim()
        .replace(/['’]s$/, "")} `,
  );
  return theirs !== " " && (theirs.startsWith(said) || said.startsWith(theirs));
}

/** What a company says of itself in words, so that it may be said to them: their certificate, their award. */
const DISTINCTIONS = new Set([
  "a certification",
  "a compliance claim",
  "an award or ranking",
  "a partnership",
  "a superlative",
  "a client name",
]);
/** Somebody on our side in the sentence, other than as the one who read about them. */
const US_IN_IT = /\b(?:we|us|our|ours|ourselves|linwerk|i|me|my|mine|myself)\b/i;
const WE_READ =
  /\b(?:we|i)(?:['’]ve| have)?(?: just| also| only)? (?:read|saw|see|noticed|heard|found|suspect|assume|imagine|guess|suppose|understand)\b/gi;
const SMALL = String.raw`(?:an?|the|now|already|also|just|recently|even)`;
/** What makes the words behind it theirs, by grammar: "you are a", "your". A thing they are to get is not among it. */
const THEY_ARE = new RegExp(
  String.raw`\byou(?:['’]re| are|(?:['’]ve| have) been| were)(?: ${SMALL}){0,3} $`,
  "i",
);
const YOUR =
  /(?<!\b(?:meet|be|become|becomes|being|get|gets|find|choose|hire|need|want|is|are|as|like|with|from|by|here['’]?s) )\byour $/i;
const YOU_HAVE =
  /\byou(?:['’]ve| have)?(?: (?:passed|got|have|hold|earned|published))?(?: an?| the| your)? $/i;
const AS_A = /\bas an? $/i;
const YOU_SAY =
  /\b(?:you|your (?:[\w-]+ ){1,3})(?:say|says|said|mention|mentions|mentioned|write|writes|wrote|list|lists)\b[^.!?\n,;:]{0,60}\bthat $/i;
const YOURS_AT =
  /\byour (?:[\w-]+ ){0,3}(?:(?:sold|stocked|available|listed)(?: at| in| on| by)|(?:reviews?|ratings?|profile|listing|page|rank|launch)(?: on| at| in)) $/i;
/** Behind the words: the one who would do the work for them, whom "your" makes nobody of theirs. */
const A_SUPPLIER =
  /^[^.!?\n]{0,40}\b(?:partners?|suppliers?|vendors?|providers?|contractors?|engineers|developers|specialists|experts|agency|bench|team (?:of|for|at|on|in))\b/i;
const PAPER = /^(?:,? type \w+)? (?:audits?|reports?|certificates?|certifications?|attestation)\b/i;
const STANDING = /^ (?:status|page|badge|listing|level|tier|programme|program|agreement)\b/i;

/** The sentence is about them from its first word: "You", "Your", "I read that you", "Your site says that you". */
const FROM_THE_START =
  /^\s*(?:(?:and|but|so|now that|since|because|while|as) )?(?:(?:i|we)(?:['’]ve| have)?(?: just| also| only)? (?:read|saw|see|noticed|heard|found|understand|suppose) (?:that )?|(?:as )?your (?:[\w-]+ ){1,3}(?:says|say|mentions|lists) (?:that )?)?(?:you\b|your\b|as an? $)(?! (?:next|new|future|possible)\b)/i;
/** Behind the words: somebody else who is, or a likeness. "You are SOC 2 certified, the engineers too." */
const SOMEBODY_ELSE =
  /\b(?:too|as well|also|same|both|like|likewise|equally|just as|as is|twin|tbilisi|engineers|developers|specialists|experts|teams?|crew|colleagues|helpers|extension|suppliers?|partners?|vendors?|providers?|agency behind|company behind)\b/i;
const THEIR_PEOPLE =
  /\b(?:your (?:own )?|want outside )(?:team|people|engineers|developers|colleagues)\b/gi;
/** The sentence before or after says the same of somebody else: "Ours is as well.", "The team holds it too." */
const SAME_FOR_US =
  /\b(?:too|as well|also|the same|both(?! (?:the|your)\b)|likewise|equally|ours|passed it|holds? it)\b|\b(?:are|is|have|has|got|holds?|passed) one\b/i;
/** The same wherever it stands: "So are we.", "Same here." */
const SO_ARE_WE =
  /(?:^|[.!?]\s|\n)\W*(?:so (?:are|is|do|does|have|has|did)\b|same (?:here|with|for)\b|(?:us|we|me) too\b|likewise\b|ours\b|that (?:makes|is something)\b)/i;

/**
 * "And so do we", "as did we", "just like us", "we have the same number". Not "would you like us to", nor "the same
 * number as in 2019".
 */
const AS_WE_DO =
  /\b(?:and|as) (?:so )?(?:do|did|does|are|is|have|has) (?:we|linwerk)\b|\blike (?:us|linwerk)\b(?! to\b)|\bthe same (?:number|figure|amount|size)\b(?! of\b| as (?:(?:in|since) (?:19|20)\d{2}|last (?:year|month|quarter)|a year ago|before)\b)/i;
/** What turns "ours would" or "that makes us" into a comparison with their figure. */
const COMPARED = String.raw`(?:\d|\b(?:share|in common|too|also|as well|both|match|say|same|equals?|even|alike|as (?:many|large|big))\b)`;
/**
 * The sentence behind a figure of theirs takes it for us: "So did we.", "That makes two of us.", "Ours is the same." The
 * list for certificates (SO_ARE_WE) refuses more. Behind a figure "That makes hiring the next question" and "Ours would
 * join your stand-ups" are ordinary ways to go on.
 */
const TAKEN_FOR_US = new RegExp(
  String.raw`^\W*(?:so (?:are|is|do|does|did|have|has) (?:we|linwerk|ours?)\b|same (?:here\b|(?:with|for)\b(?! your?\b))|(?:us|we|me) too\b|likewise\b|ours\b(?! (?:would|could|can|will|may|might)\b(?!.*${COMPARED}))|that makes two\b|that(?: is|['’]s) something (?:we|linwerk) (?:have|has|do|does|did)(?: (?:too|as well|ourselves|here))?\W*$|that makes (?:us|linwerk|our (?:[\w-]+ ){0,2}(?:teams?|compan(?:y|ies)|firms?|agency))\b.*\b(?:equally (?:large|big|strong|many|sized|staffed)|peers|twins|no (?:smaller|fewer|larger|bigger))\b|that(?: makes|(?: is|['’]s) something)\b(?:.*\bours\b|(?=.*\b(?:we|us|our|linwerk)\b).*${COMPARED}))`,
  "i",
);
/** "So does the team here." As a question it goes on about them: "So do you plan to hire more?" */
const SO_IS_ANOTHER = /^\W*so (?:are|is|do|does|did|have|has)\b/i;
const OUR_TOWN = /\btbilisi\b/i;

/**
 * Whether a certificate, a partnership or an award is said to be the reader's own: it stands on their record, the
 * sentence gives it to them, and nobody of ours is in it. "You are SOC 2 certified, and so are we" stays a claim.
 *
 * No list of words sees every way of taking it for us in the next breath, so it is narrow, and what it lets through is
 * never sent unread (see lintEmail). An honest sentence that is refused costs a rewrite, a false certificate more.
 */
function isTheirDistinction(text: string, at: number, hit: string, what: string, record: string) {
  const words = norm(hit).trim();
  if (!DISTINCTIONS.has(what)) return false;
  // "No SOC 2 yet; working towards SOC 2" on the record is no support.
  const onRecord = [...record.matchAll(phraseRe(words))];
  if (!onRecord.length || onRecord.some((m) => isDenied(record, m.index))) return false;
  const before = text.slice(0, at);
  const start = Math.max(...[...before.matchAll(/[.!?]\s|\n/g)].map((m) => m.index + 1), 0);
  const after = text.slice(at + hit.length);
  const rest = /^[^.!?\n]*/.exec(after)?.[0] ?? "";
  const sentence = text.slice(start, at + hit.length) + rest;
  if (US_IN_IT.test(sentence.replace(WE_READ, "")) || AS_WE_DO.test(sentence)) return false;
  const lead = text.slice(start, at).replace(/\s+/g, " ");
  if (!FROM_THE_START.test(lead) || SOMEBODY_ELSE.test(rest.replace(THEIR_PEOPLE, "")))
    return false;
  const beside = [
    /([^.!?\n]*)[.!?\s]*$/.exec(text.slice(0, start))?.[1],
    /^[.!?\s]*([^.!?\n]*)/.exec(after.slice(rest.length))?.[1],
  ];
  if (SO_ARE_WE.test(text) || beside.some((s) => SAME_FOR_US.test(s ?? ""))) return false;
  if (THEY_ARE.test(lead) || YOU_SAY.test(lead) || YOURS_AT.test(lead)) return true;
  if (YOUR.test(lead))
    return what === "a partnership" ? STANDING.test(after) : !A_SUPPLIER.test(after);
  if (AS_A.test(lead))
    return /^[^.!?\n,]{0,40},? you\b(?! (?:can|could|get|have)\b| (?:will|would) (?:get|have)\b)/i.test(
      after,
    );
  return YOU_HAVE.test(lead) && PAPER.test(after);
}

/**
 * Every claim in the text that the approved list does not carry, with its kind, by its words in the form they are
 * compared in. With `theirs`, the sentence of one that is said to be the reader's own and stands on their record goes
 * there instead. With `reader`, the sentence of a figure that passes only because research has it is noted there.
 */
function findClaims(
  original: string,
  facts: FactSheet,
  context: string | Known = "",
  recipient = "",
  theirs?: Set<string>,
  reader?: Reader,
): Map<string, Claim> {
  const read = readings(original);
  const { record: onRecord, research } = asKnown(context);
  const known = everyReading(allOf(context));
  const record = theirs ? norm(known) : "";
  const statements = approvedStatements(facts);
  const figures = figuresIn(everyReading(onRecord));
  const researched = figuresIn(everyReading(research));
  const found = new Map<string, Claim>();
  // Taken before anything is let through, so that a claim is quoted alike whatever is known about the reader.
  const quotes = new Map<string, string>();
  for (const { re, what, ours = false } of CLAIMS) {
    for (const { m, text, written, origin } of matchesIn(read, re)) {
      const hit = norm(m[0]).trim();
      const quote = quotes.get(hit) ?? quoted(written(m.index, m[0].length));
      quotes.set(hit, quote);
      const name = m.groups?.name;
      // Whether a dash belongs to a name nobody can tell. The other reading has the name that ends in front of it.
      if (name && hasDash(written(m.index + m[0].lastIndexOf(name), name.length))) continue;
      const denied = isDenied(text, m.index);
      if (denied && DENIABLE.has(what)) continue;
      // A denial on the fact sheet approves the denial and never its opposite.
      if (denied ? statements.some((s) => hasPhrase(s, hit)) : isStated(statements, hit)) continue;
      if (what === "a company figure" && isProposal(text, m.index, hit)) continue;
      if (name && harmlessName(name, what, facts)) continue;
      if (
        name &&
        NAMED_AS_EXAMPLE.test(hit) &&
        isRecipient(name, recipient) &&
        !AND_ANOTHER.test(text.slice(m.index + m[0].length))
      )
        continue;
      if (isTheirs(hit, what, figures)) {
        if (!tiedToUs(text, m.index, m[0])) continue;
      }
      const inResearch = !isTheirs(hit, what, figures) && isTheirs(hit, what, researched);
      const mayStand =
        inResearch &&
        (saidOfReader(text, m.index, m[0], what, recipient) ||
          (reader?.byPerson &&
            !tiedToUs(text, m.index, m[0]) &&
            !plainlyOurs(text, m.index, m[0], recipient)));
      const shared = mayStand && sharedWithUs(text, m.index, m[0], recipient, known);
      if (mayStand && !shared) {
        if (reader)
          noteFigure(
            reader.figures,
            sentenceAt(original, origin(m.index), recipient),
            written(m.index, m[0].length),
          );
        continue;
      }
      if (theirs && !denied && !name && isTheirDistinction(text, m.index, m[0], what, record)) {
        theirs.add(sentenceAt(original, origin(m.index), recipient));
        continue;
      }
      found.set(hit, {
        what,
        quote,
        ours: ours || (found.get(hit)?.ours ?? false),
        researched: inResearch,
        sharedBehind: shared === "behind",
      });
    }
  }
  return found;
}

/** A wording in which a figure from the research passes, whatever the figure is. */
function saidAsTheirs({ what, quote }: Claim): string {
  if (what === "a percentage") return `your sales grew by ${quote}`;
  if (what === "a founding date") return `you were founded in ${/\d{4}/.exec(quote)?.[0]}`;
  if (what === "a figure for years in business") return `you have ${quote}`;
  return /countries$/.test(quote) ? `you operate in ${quote}` : `your ${quote}`;
}

const HOW_TO_SAY = (example: string) =>
  `; the research has it, so say what the page says, and only of them, for example "${example}", or leave it out`;

/** For a figure that is said of the reader well enough. It names the research as well: draft-card.tsx looks for that. */
const TAKEN_BEHIND =
  "; the research has it, but the words behind it take the figure for us as well, so change those or leave it out";

const NOT_APPROVED = "that is not on the approved fact sheet";
const claimMessages = (found: Map<string, Claim>) => [
  ...new Set(
    [...found.values()].map(
      (c) =>
        `"${c.quote}" is ${c.what} ${NOT_APPROVED}${c.sharedBehind ? TAKEN_BEHIND : c.researched ? HOW_TO_SAY(saidAsTheirs(c)) : ""}`,
    ),
  ),
];

/**
 * Whether a block of checkEmailCopy is about a figure that the other side may have written first, so that an answer
 * that repeats it can go to a person with a warning. It reads the wording of claimMessages: change both together.
 */
export const isEchoable = (block: string): boolean =>
  / is a (?:company figure|percentage) that /.test(block);

/**
 * A block of claimMessages without what it says on how to word the claim. That part depends on what is known of the
 * reader, so two readings of one text refuse the same claim when these are the same.
 */
export const claimOf = (block: string): string => {
  const end = block.indexOf(`${NOT_APPROVED};`);
  return end < 0 ? block : block.slice(0, end + NOT_APPROVED.length);
};

/**
 * The blocks about a figure that is refused only for want of their own message: `known` are the blocks of the same text
 * once that message counts as their record. What is refused there too is a claim of ours. Each block is given as claimOf
 * has it.
 */
export function echoesOf(blocks: string[], known: string[]): { echoed: string[]; rest: string[] } {
  const refused = new Set(known.map(claimOf));
  const isEcho = (b: string) => isEchoable(b) && !refused.has(claimOf(b));
  return {
    echoed: [...new Set(blocks.filter(isEcho).map(claimOf))],
    rest: blocks.filter((b) => !isEcho(b)),
  };
}

/** Whether a block of checkEmailCopy is about the name in the greeting. It reads the wording in lintEmail. */
export const isGreeting = (block: string): boolean => /^Greets "/.test(block);

/**
 * Whether a warning of checkEmailCopy asks the owner to compare a sentence about the reader with their record or the
 * research. It reads the wording in lintEmail.
 */
export const isToCompare = (warning: string): boolean =>
  /": (?:their record mentions it|only the research has ")/.test(warning);

/** Between two words: spaces, one line break or one hyphen, but no empty line. */
const GAP = "(?:(?!\\s*\\n\\s*\\n)\\s+|-)";

/**
 * Whether a hit is the recipient's name and no word of ours: "Ninja Van" may be named in an email to Ninja Van. A hit
 * inside a longer name counts in whatever case the name is written. One that is the whole name, or that only touches
 * it, counts when the name is written with the capitals on record: to a company called Ninja, "a ninja" stays refused,
 * and so does "world class" to one called Class.
 */
function nameOf(recipient: string): (text: string, at: number, hit: string) => boolean {
  const name = fold(recipient).trim();
  const words = (s: string) => s.split(/[\s\u2010-\u2013\u2212-]+/).filter(Boolean);
  const names = [...new Set([name, withoutLegalForm(name)])].map(words);
  const places = names
    .filter((n) => n.length)
    .map((n) => ({
      asOnRecord: n.join(" "),
      re: new RegExp(
        `(?<![\\p{L}\\p{N}])${n.map(escapeRe).join(`(?:${GAP}|[\\u2010-\\u2013\\u2212])`)}(?![\\p{L}\\p{N}])`,
        "giu",
      ),
    }));
  return (text, at, hit) => {
    const end = at + hit.length;
    return places.some(({ asOnRecord, re }) =>
      [...text.matchAll(re)].some((m) => {
        const [from, to] = [m.index, m.index + m[0].length];
        if (end <= from || to <= at) return false;
        const longer = to - from - hit.length;
        if (from <= at && end <= to && longer > 0) return true;
        const holdsName = at <= from && to <= end && longer < 0;
        return !holdsName && words(m[0]).join(" ") === asOnRecord;
      }),
    );
  };
}

/**
 * Plurals count, and "best-in-class" is "best in class". Between digits a hyphen keeps its form, so any will do. The
 * name of the `recipient` is no use of a word that is part of it.
 */
const usesTerm = (text: string, term: string, ending = "(?:s|es)?", recipient = "") => {
  const t = escapeRe(plain(term).trim())
    .replace(/[-\u2010-\u2013\u2212]/g, "[-\\u2010-\\u2013\\u2212]")
    .replace(/ /g, GAP);
  if (!t) return false;
  const isName = nameOf(recipient);
  return matchesIn(readings(text), new RegExp(`(?<![\\w-])${t}${ending}(?![\\w-])`, "gi")).some(
    ({ m, text: read }) => !isName(read, m.index, m[0]),
  );
};

/** What the fact sheet approves wins over the list of words. The panel lets no text get onto both: see below. */
function forbiddenProblems(text: string, facts: FactSheet, recipient = ""): string[] {
  const approved = approvedText(facts);
  return facts.forbiddenTerms
    .filter((term) => usesTerm(text, term, undefined, recipient) && !usesTerm(approved, term, ""))
    .map((term) => `"${term}" is on the list of words not to use`);
}

/**
 * The words not to use that a text has in it, each with the sentence it stands in. For the texts the agents work from:
 * they would be told both to use such a word and not to, and every draft that repeats it would be blocked. In a claim
 * or in what an offer says, it would also be allowed in every text, whatever it says there.
 */
export function forbiddenIn(text: string, terms: string[]): { term: string; sentence: string }[] {
  const sentences = text.split(/(?<=[.!?])\s+/);
  return terms
    .filter((term) => usesTerm(text, term))
    .flatMap((term) => {
      const hits = sentences.filter((s) => usesTerm(s, term));
      return (hits.length ? hits : [text]).map((sentence) => ({ term, sentence }));
    });
}

/**
 * Statements about Linwerk that are not on the approved list. `context` is what is known about the other party
 * (their funding, their open roles): a figure that comes from there is theirs, not a claim of ours. One that only their
 * `research` has must also be plainly said of them. `recipient` is the name of the company the text goes to, which is no
 * client name in "we help companies like Example".
 */
export function claimProblems(
  text: string,
  facts: FactSheet,
  context: string | Known = "",
  recipient = "",
): string[] {
  return [
    ...claimMessages(findClaims(text, facts, context, recipient)),
    ...forbiddenProblems(text, facts, recipient),
  ];
}

const PER = String.raw`(?:\s+(?:per|an?|each|every)\s+(?:[\w-]+\s+){0,2}?(?:(?:per|an?|each|every)\s+)?|\s?/\s?(?:[a-z]+\s?/\s?)?)`;
/**
 * "Your engineers are 10k steps ahead" counts something. Before every other word the number is a price: no list holds
 * all the ways in which a sentence goes on behind one.
 */
const NO_COUNT = String.raw`(?!\s+(?:steps|miles|km|kilomet(?:er|re)s|met(?:er|re)s|hours|lines|commits|files|pages|words|tests|tickets|requests|releases|users|people|customers|followers|runners|engineers|developers|video|away|ahead|apart|strong)\b(?!\s+(?:included|covered|say)\b))`;
/** "The audit is 9k", "a senior engineer comes at 5k": a price without its currency. */
const BARE_THOUSANDS = String.raw`(?<=\b(?:audit|engineer|developer|specialist)s?(?:\s+[\w-]+){0,3}?\s+(?:is|are|costs?|comes?\s+(?:in\s+)?(?:at|to))\s+(?:(?:about|around|only|just|roughly|from)\s+)*)(?<thousands>\d+(?:[.,]\d+)?\s?k)\b(?!\s?(?:${AFTER}|%))${NO_COUNT}`;
const PRICE = new RegExp(
  `${BARE_THOUSANDS}|${NUMBER}(?<rate>${PER}(?:hour|hr|h|day|month|mo)s?\\b)?|(?:hourly|daily|day|monthly)\\s+rates?\\s+(?:is |are |of |at |from |starts? at |starts? from ){0,2}(?<bare>\\d[\\d.,]*\\d|\\d)`,
  "giu",
);
/** "Forty dollars an hour", and a rate without a currency only from twenty an hour: "one an hour" may be anything. */
const PRICE_IN_WORDS = new RegExp(
  String.raw`(?<words>${IN_WORDS})\s+(?<after>${AFTER})(?<rate>${PER}(?:hour|hr|day|month|mo)s?\b)?|\b(?:${TENS.join("|")}|a hundred)(?:[\s-]\w+)?(?<bare>${PER}hour\b)`,
  "gi",
);
/** Words of a sentence about what something costs: an amount in it is a price, whoever else has the same figure. */
const COSTS =
  /\b(?:charg(?:e|es|ed|ing)|rates?|costs?|pric(?:e|es|ed|ing)|fees?|quot(?:e|es|ed)|bill(?:s|ed)?)\b/i;

const MONEY_IN =
  "(?:round|series [a-h]|seed|funding|investment|grant|revenue|turnover|valuation|acquisition)";
const GOT_MONEY = "(?:rais(?:e|ed|es|ing)|secured|closed|invested|received)";
/** The reader's own money, told by the words right at the amount: "raised $20 million", "a round of", "the $20 million you raised". */
const RAISED_BEFORE = new RegExp(
  `\\b(?:${GOT_MONEY}|${MONEY_IN}\\s+(?:of|worth))(?:\\s+(?:an?|the|your|another|further|about|around|over|more than|nearly|almost|roughly|some))*\\s*$`,
  "i",
);
const RAISED_AFTER = new RegExp(
  `^(?:(?:\\s+(?:in|of))?(?:\\s+(?:new|fresh|recent|growth|seed))?\\s+${MONEY_IN}|\\s+(?:that\\s+)?(?:you|your\\s+(?:team|company))\\s+(?:(?:have|just|recently)\\s+)*${GOT_MONEY})\\b`,
  "i",
);
/** In front of the amount or behind it: what makes it a price for the reader all the same ("a fee of", "is the rate"). */
const PRICED_BEFORE = new RegExp(`${COSTS.source}(?:\\s+[\\w'’-]+){0,3}\\s*[:(]?\\s*$`, "i");
const PRICED_AFTER =
  /^\s*(?:(?:is|was|are|would|will|as|per|each)\b[^.!?\n]*|(?:in|of)\s+(?:fees|costs|charges)\b)/i;

/** Whether an amount from their record, in a sentence that also has a word like "pricing", is still said of them. */
function isTheirMoney(sentence: string, at: number, hit: string): boolean {
  const after = sentence.slice(at + hit.length);
  return (
    // Nobody raised an amount by the hour.
    !/\/|\b(?:hour|hr|day|month)s?\b/i.test(hit) &&
    /\byour?\b/i.test(sentence) &&
    (RAISED_BEFORE.test(sentence.slice(0, at)) || RAISED_AFTER.test(after)) &&
    !/\b(?:we|us|our|ours|linwerk)\b/i.test(sentence) &&
    !/\byour\s+(?:[\w-]+\s+)?(?:rate|price|fee|cost|quote|bill|charge)s?\b/i.test(sentence) &&
    !PRICED_BEFORE.test(sentence.slice(0, at)) &&
    !COSTS.test(PRICED_AFTER.exec(after)?.[0] ?? "")
  );
}

/**
 * Prices and rates: an amount in a currency, or a number per hour, day or month. A price is a commitment only a
 * person makes, so each one has to stand on the fact sheet in the same words. An amount from the research record (a
 * funding round) is the other party's own and may be quoted back, unless its clause ties it to us. In a sentence about
 * costs it reads as a price of ours, unless the sentence is plainly about them and their money. A rate by the hour, day
 * or month on their record excuses nothing: anybody's web page may state one. An amount that only research has must be
 * plainly said of them (see saidOfReader), `recipient` being their name. Each line is read by itself; with `wrapped`,
 * also the sentences that run on in the next one. The sentence of an amount that passes only because research has it is
 * put into `noted`.
 */
export function priceProblems(
  text: string,
  facts: FactSheet,
  context: string | Known = "",
  wrapped = false,
  recipient = "",
  noted?: FromResearch,
): string[] {
  const approved = approvedText(facts);
  const { record, research } = asKnown(context);
  const all = allOf(context);
  const amountsIn = (s: string) => figuresIn(everyReading(s)).filter((f) => f.kind === "money");
  const [theirs, researched] = [amountsIn(record), amountsIn(research)];
  type Amount = Pick<Figure, "value" | "currency"> | null;
  const isIn = (list: Figure[], a: Amount) =>
    list.some((f) => f.value === a?.value && f.currency === a.currency);
  interface Place {
    /** The text that the sentence was cut from, and where it begins there. */
    whole: string;
    at: number;
    /** The text as it is given, of which another reading joins the lines. */
    inLines: boolean;
  }
  /** Each refused amount as it is written, with what makes a figure of theirs read as a price. */
  const found = new Map<string, [quote: string, why: string]>();
  const judge = (
    { text: sentence, written, origin }: Reading,
    m: RegExpExecArray,
    hit: string,
    amount: Amount,
    { whole, at, inLines }: Place,
  ) => {
    const onRecord = isIn(theirs, amount);
    const known = onRecord || isIn(researched, amount);
    const word = COSTS.exec(sentence)?.[0];
    // "The $20 million round we read about" is their money, whoever else is in the clause.
    const tied =
      !RAISED_BEFORE.test(sentence.slice(0, m.index)) &&
      !RAISED_AFTER.test(sentence.slice(m.index + hit.length)) &&
      tiedToUs(sentence, m.index, m[0]);
    const ofReader =
      known && !onRecord && saidOfReader(sentence, m.index, m[0], "money", recipient);
    // Read in the whole text, for what the next sentence says.
    const shared =
      ofReader &&
      sharedWithUs(whole, at + origin(m.index), written(m.index, m[0].length), recipient, all);
    const theirOwn = onRecord ? !tied : ofReader && !shared;
    if (theirOwn && (!word || isTheirMoney(sentence, m.index, hit))) {
      if (!onRecord && noted)
        noteFigure(
          noted,
          sentenceAt(whole, at + origin(m.index), recipient),
          written(m.index, m[0].length),
        );
      return;
    }
    // The words that make it theirs may stand in the line before, and the joined text has this amount as well.
    if (known && !onRecord && inLines) return;
    const why = word
      ? `; it reads as our price because of the word "${word.toLowerCase()}"`
      : onRecord
        ? "; it is on their record, but reads here as an amount of ours"
        : shared === "behind"
          ? TAKEN_BEHIND
          : HOW_TO_SAY(`you raised ${quoted(written(m.index, m[0].length))}`);
    found.set(hit, [quoted(written(m.index, m[0].length)), known ? why : ""]);
  };
  const texts = wrapped ? [text, unwrapped(text)] : [text];
  const sentences = texts.flatMap((whole, i) =>
    [
      ...shielded(whole, recipient)
        .replace(NO_STOP, "_")
        .matchAll(/[^\n]+?(?:(?<=[.!?])(?=\s)|(?=\n|$))/g),
    ].flatMap(({ index: at, 0: { length } }) =>
      readings(whole.slice(at, at + length)).map((sentence) => ({
        sentence,
        place: { whole, at, inLines: wrapped && i === 0 },
      })),
    ),
  );
  for (const { sentence, place } of sentences) {
    for (const m of sentence.text.matchAll(PRICE)) {
      const g = m.groups ?? {};
      const figure = g.bare || g.thousands ? null : figureOf(g);
      if (figure && figure.kind !== "money" && (figure.kind === "percent" || !g.rate)) continue;
      const hit = norm(m[0]).trim();
      if (hasPhrase(approved, hit)) continue;
      judge(sentence, m, hit, g.rate ? null : figure, place);
    }
    for (const m of sentence.text.matchAll(PRICE_IN_WORDS)) {
      const hit = norm(m[0]).trim();
      if (hasPhrase(approved, hit)) continue;
      const g = m.groups ?? {};
      judge(sentence, m, hit, g.rate ? null : figureInWords(g), place);
    }
  }
  const problems = [...found.values()].map(
    ([quote, why]) =>
      `"${quote}" is a price or an amount that is not on the approved fact sheet${why}`,
  );
  return [...new Set(problems)];
}

/**
 * The same for an article or a post, where most figures are about the market. A figure counts as a claim of ours
 * when its sentence speaks of Linwerk, or when it is one the fact sheet lists as unconfirmed; names, badges and
 * superlatives are checked wherever they stand.
 */
function contentClaimProblems(text: string, facts: FactSheet): string[] {
  const unconfirmed = new Set(
    facts.unverifiedClaims.flatMap((c) =>
      [...findClaims(c, facts)]
        .filter(([, { what }]) => what !== "a percentage")
        .map(([hit]) => hit),
    ),
  );
  const found = new Map<string, Claim>();
  const prices: string[] = [];
  for (const sentence of text.split(/\n+|(?<=[.!?])\s+/)) {
    for (const [hit, claimed] of findClaims(sentence, facts)) {
      if (
        !FIGURES.has(claimed.what) ||
        claimed.ours ||
        holds(sentence, ABOUT_US) ||
        unconfirmed.has(hit)
      )
        found.set(hit, claimed);
    }
    // A market price is a fact like any other figure; one in a sentence about our costs is an offer.
    if (holds(sentence, ABOUT_US) || (holds(sentence, /\b(?:we|our)\b/i) && holds(sentence, COSTS)))
      prices.push(...priceProblems(sentence, facts));
  }
  return [...claimMessages(found), ...new Set(prices), ...forbiddenProblems(text, facts)];
}

/**
 * The start of an item of a list or of a row of a table: a bullet, a bar, or a number or a letter such as "1.", "2)",
 * "a)", "(b)" or "iii)".
 */
const ITEM = String.raw`[-*+•‣▪·–—→|]|\p{So}|\(?(?:\d+|\p{L}|[ivx]{2,4})[.)]\s`;

const BROKEN_LINE = new RegExp(
  String.raw`(?<=([^\n]*)[^\s.!?:;][^\S\n]*)(?<!\p{L}[-\u2010-\u2013\u2212])\n(?=[^\S\n]*(?!\.\n|${ITEM})(\S))`,
  "gu",
);

/**
 * A text with the sentences that a mail program broke into lines in one line again; every character keeps its place.
 * Not joined: what ends a sentence or announces a list, an item of a list, the full stop that apart() puts between two
 * pieces, and a line that starts with a capital behind a short one, which is more likely a line of its own. A word
 * broken behind its hyphen is put together in fold.ts.
 */
export const unwrapped = (text: string): string =>
  text.replace(BROKEN_LINE, (_, line: string, next: string) =>
    line.length >= 30 || !/\p{Lu}/u.test(next) ? " " : "\n",
  );

export interface EmailDraft {
  subject: string;
  body: string;
  /** 0 for the first email of a sequence; null for a reply to a message they sent. */
  step: number | null;
  /** The first name on record, or null for a shared mailbox. */
  firstName: string | null;
  senderName: string;
  /** What is known about the recipient's company, so their own figures are not mistaken for claims. */
  context: string | Known;
  /** Linwerk's own sites, the only ones an email may link to besides those on the fact sheet. */
  sites?: string[];
  /** The recipient's company. Some are called like their address (Booking.com), and may be addressed so. */
  companyName?: string;
  /** Its web address, which may be named as plain text. */
  companySite?: string;
  /**
   * A person has written the text or reads it before it goes. A head count, a year or a percentage that the research has
   * and that is not said of us is then for them to judge: a warning and no block. An amount of money stays a block.
   */
  byPerson?: boolean;
}

/** A neighbour that says nothing: "free for" stands on many a record. */
const SMALL_WORD =
  /^(?:an?|and|or|the|of|for|to|in|on|at|by|from|with|your|our|you|we|is|are|it|this|that)$/;
/** What we have to give ourselves, so that "free" in front of it is an offer whatever their record says. */
const OUR_GOODS =
  /^(?:trials?|audits?|quotes?|consultations?|estimates?|calls?|engineers?|developers?|specialists?|team|work|help|support)$/;

/**
 * Whether the subject has a word of advertising. A word that stands on their record together with its neighbour is about
 * them: "your urgent care clinics".
 */
function spamInSubject(subject: string, context: string): boolean {
  const record = norm(everyReading(context));
  return matchesIn(readings(subject), new RegExp(SPAM_SUBJECT.source, "gi")).some(({ m, text }) => {
    const next = norm(/^\s+[\p{L}\p{N}-]+/u.exec(text.slice(m.index + m[0].length))?.[0] ?? "");
    const word = next.trim();
    if (!word || SMALL_WORD.test(word) || OUR_GOODS.test(word)) return true;
    return !hasPhrase(record, norm(m[0]) + next);
  });
}

/** The numbers in digits, each whole: "1,200" and not "1" and "200". */
const numbersIn = (s: string): string[] => s.match(/\d+(?:[.,]\d+)*/g) ?? [];

export function lintEmail(
  d: EmailDraft,
  facts: FactSheet,
): Pick<GuardVerdict, "blocks" | "warnings" | "needsReview"> {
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
  if (!reply && spamInSubject(subject, allOf(d.context)))
    blocks.push("The subject uses words that read as spam");
  if (subject.length > 8 && subject === subject.toUpperCase() && /[A-Z]/.test(subject)) {
    blocks.push("The subject is in capitals");
  }

  if (!body) blocks.push("The body is empty");
  if (/<\/?[a-z][^>]*>/i.test(body))
    blocks.push("The body contains HTML; emails go out as plain text");
  if (unfilled(`${subject}\n${body}`)) blocks.push("An unfilled placeholder is left in the text");

  const own = ownHosts(facts, d.sites ?? []);
  const theirName = norm(d.companyName ?? "");
  const isName = (l: TextLink) =>
    l.bare && (hasPhrase(theirName, l.host) || l.host === d.companySite?.toLowerCase());
  const links = linksIn(body).filter((l) => !isName(l));
  if (links.length > 1)
    blocks.push(
      `${links.length} links in the body; one at most (the unsubscribe link is added for you)`,
    );
  const foreign = [...linksIn(subject), ...links].filter((l) => !isName(l) && !isOwn(l.host, own));
  if (foreign.length)
    blocks.push(
      `Links to ${[...new Set(foreign.map((l) => l.host))].join(", ")}; an email may link only to Linwerk's own site or an address on the approved fact sheet`,
    );
  if (SHORTENERS.test(body)) blocks.push("A link shortener hides where the link goes");
  if (TRACKING.test(body)) {
    blocks.push("Tracking parameters on a link (the privacy policy promises no tracking)");
  }
  const running = unwrapped(body);
  if (holds(body, /\b(?:attached|attachment|see the attached)\b/i))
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

  // Somebody who has written to us may have been spoken to as well, so an answer is left alone.
  if (!reply && holds(running, EARLIER_MEETING))
    warnings.push("Speaks of an earlier meeting or talk; make sure that it took place");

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
  if (holds(running, /unsubscribe|opt[- ]out/i))
    warnings.push("Mentions unsubscribing; the footer already carries the opt-out");
  if (holds(running, CLICHES)) warnings.push("Contains a stock phrase that reads as a template");
  if ((body.match(/\?/g) ?? []).length > 2)
    warnings.push("More than two questions; ask for one thing");

  // The recipient's own name is not a client name, even when it is Tiffany.
  const claimed =
    greeting && rightName
      ? body.slice(greeting[0].length - greeting[1].length + d.firstName!.length)
      : body;
  const all = apart(subject, claimed);
  const theirs = new Set<string>();
  const reader: Reader = { figures: new Map(), byPerson: d.byPerson ?? false };
  const found = findClaims(all, facts, d.context, d.companyName, theirs, reader);
  // Text pasted from a mail program has its sentences broken into lines. Whatever either way of reading finds counts.
  for (const [hit, c] of findClaims(
    unwrapped(all),
    facts,
    d.context,
    d.companyName,
    theirs,
    reader,
  ))
    if (!found.has(hit)) found.set(hit, c);
  blocks.push(
    ...claimMessages(found),
    ...forbiddenProblems(all, facts, d.companyName),
    ...priceProblems(all, facts, d.context, true, d.companyName, reader.figures),
  );
  // The name in the greeting was cut off above, so a sentence in the same line begins with what was left of it.
  const cut = claimed !== body ? unwrapped(claimed) : null;
  const shown = (sentence: string) =>
    cut?.replace(/^[^\S\n]+/, "").startsWith(sentence)
      ? sentence.replace(/^(?:\s*\p{Lu}[\p{L}.'’-]*){0,3}\s*[,.:;!\p{Pd}]+\s*/u, "")
      : sentence;
  const { figures } = reader;
  for (const sentence of theirs) {
    // The first line of a sentence says nothing that the whole of it does not.
    if ([...theirs].some((s) => s !== sentence && s.includes(sentence))) continue;
    warnings.push(
      `"${shown(sentence)}": their record mentions it, and Linwerk may not claim it; check there that they hold it, and make sure it says this of them and not of us`,
    );
  }
  for (const sentence of figures.keys()) {
    if ([...figures.keys()].some((s) => s !== sentence && s.includes(sentence))) continue;
    // "Team of 40" and "40 engineers" are one figure in one sentence: the longer wording stands for both.
    // "120 customers in 12 countries" are two, and so are "40 engineers in 40 countries".
    const wordings = [...figures].flatMap(([s, list]) => (sentence.includes(s) ? [...list] : []));
    const named = [...new Set(wordings)]
      .sort((a, b) => b.length - a.length)
      .filter((f, k, all) => {
        const [number] = numbersIn(f);
        const once = numbersIn(sentence).filter((n) => n === number).length === 1;
        return !once || !all.slice(0, k).some((o) => numbersIn(o).includes(number));
      });
    warnings.push(
      `"${shown(sentence)}": only the research has ${named.map((f) => `"${f}"`).join(" and ")}; check it there, and make sure the sentence says it of them and not of us`,
    );
  }
  return { blocks, warnings, ...(theirs.size || figures.size ? { needsReview: true } : {}) };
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
 * link and no price in any country. `context` is what is known of them: an amount found there is the other party's own.
 * `recipient` is the name of their company, which is no pitch.
 */
export function connectionNoteProblems(
  note: string,
  facts: FactSheet,
  context: string | Known = "",
  recipient = "",
): string[] {
  const out: string[] = [];
  const text = note.trim();
  if (!text) out.push("The note is empty");
  if (text.length > CONNECTION_NOTE_LIMIT)
    out.push(`${text.length} characters; LinkedIn cuts a note at ${CONNECTION_NOTE_LIMIT}`);
  if (ANY_LINK.test(text)) out.push("A link or an address; a connection request carries none");
  // An approved price is still a price, so the fact sheet's approvals do not count here.
  const nothingApproved = { ...facts, approvedClaims: [], offers: [] };
  if (priceProblems(text, nothingApproved, context, true, recipient).length)
    out.push("An amount of money or a rate; a connection request states no price");
  const isName = nameOf(recipient);
  const read = readings(unwrapped(text));
  const pitch = PITCHES.flatMap((re) => {
    const hit = matchesIn(read, new RegExp(re.source, "gi")).find(
      ({ m, text: t }) => !isName(t, m.index, m[0]),
    );
    return hit ? [hit.written(hit.m.index, hit.m[0].length).replace(/[\r\n]+/g, "")] : [];
  });
  if (pitch.length) {
    out.push(
      `${pitch.map((hit) => `"${hit}"`).join(", ")} ${pitch.length === 1 ? "reads" : "read"} as a pitch. Say only who you are and the professional reason to connect`,
    );
  }
  return out;
}

/** The plain text of an article's blocks, to read and to count. For a check see articleWords. */
export function blocksText(blocks: ArticleBlock[]): string {
  return blocks
    .map((b) =>
      typeof b === "string" ? b : "h" in b ? b.h : "list" in b ? b.list.join("\n") : b.quote,
    )
    .join("\n\n");
}

/**
 * What an article says, as the checks read it. Its title, its summary and the items of a list are pieces of their own:
 * "less risk" above "Free trials" has no "risk free" in it.
 */
export const articleWords = (a: {
  title: string;
  summary: string | null;
  body: ArticleBlock[];
}): string =>
  apart(
    a.title,
    a.summary ?? "",
    a.body
      .map((b) => (typeof b === "object" && "list" in b ? apart(...b.list) : blocksText([b])))
      .join("\n\n"),
  );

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
  if (holds(text, CLICHES)) warnings.push("Contains a stock phrase that reads as machine-written");
  if (d.sources.length < 2)
    warnings.push("Fewer than two sources; statements of fact about the market need one each");
  for (const s of d.sources) {
    if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(s.url))
      blocks.push(`The source "${s.title}" has no valid https link`);
  }
  blocks.push(...contentClaimProblems(articleWords(d), facts));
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
  if (holds(t, CLICHES)) warnings.push("Contains a stock phrase that reads as machine-written");
  if (
    holds(
      t,
      /^[\s\S]{0,160}\b(?:excited|thrilled|proud|delighted|humbled) to (?:announce|share)\b/i,
    )
  ) {
    warnings.push('Opens with "excited to announce"; lead with the point');
  }
  blocks.push(...contentClaimProblems(t, facts));
  return { blocks, warnings };
}
