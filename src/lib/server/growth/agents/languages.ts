import "server-only";

/**
 * What pages in other languages say about figures and certificates, in the languages that the companies we write to
 * publish in (see LANGUAGES in sources.ts) and in Arabic. An agent writes its findings in English, and the sentence it
 * quotes stays as it is on the page. This is for the page and the quotation only. A message is never read this way:
 * what is unusual there is to be refused and not understood.
 */

/** The end of a word. \b knows only the letters of English. */
const END = String.raw`(?![\p{L}\p{M}])`;
const either = (words: string) =>
  `(?:${words
    .trim()
    .split(/\s*\n\s*/)
    .join("|")})`;

const THOUSAND = either(String.raw`thousand
  tausend|tsd\.
  mille|mila
  duizend
  tusen|tusind
  tuhat(?:ta)?
  tysiąc|tysiące|tysięcy|tys\.
  ألف|الف|آلاف`);
/** Before the short words for a million: "mil millones" and "milliard" are more. */
const BILLION = either(String.raw`billion
  mil\s(?:millones|milhões)
  milliarden?|milliarder|milliards?
  miljard(?:en|er)?|miljardi[an]?
  miliard[oi]|miliard(?:y|ów|a)?
  bilhão|bilhões
  (?:mrd|mld)\.?|mia\.
  مليار(?:ات)?`);
const MILLION = either(String.raw`million
  millionen|millions|millioner
  millón|millones|milhão|milhões
  miljoen|miljon(?:er)?|miljoona[an]?|milj\.
  milione|milioni|milion(?:y|ów)?
  (?:mio|mln)\.?
  مليون(?:ا|ًا|اً)?|ملايين`);
/** Whole words of languages in which a comma, and never a full stop, stands in front of the decimals. */
const DECIMAL_COMMA =
  /^(?:mio|mrd|mia\.|milliarden?|milliarder|milliards?|milj|mili|millionen|millions|millioner|millón|millones|milh|mil\s|bilh)/iu;

/** Short words that English, Dutch, Italian and Polish texts share, and what may be thousands there or decimals. */
const SHARED_SCALE = /^ml[nd]/iu;
const EITHER_WAY = /^\d{1,3}[.,]\d{3}$/;

/** The words for so many thousands, millions or billions behind a number, on a page in lower case. */
export const SCALE_WORDS = `(?:${BILLION}|${MILLION}|${THOUSAND})${END}`;

/** Each currency as English writes it, and the names it has. Behind the number and what scales it. */
const MONEY: [string, string][] = [
  ["euros", String.raw`euro[an]?|euros|يورو`],
  [
    "dollars",
    String.raw`(?:US[\s-]|U\.S\.\s|amerikanische\s)?(?:dollar[io]?|dollars|dollaria|dólar(?:es)?|dolar(?:y|ów)|دولار(?:ا|ًا|اً)?)${END}(?![\s-](?:d(?:el?|[iaou])\s|d['’])?(?:[ck]anad|austral|singap|hong|n[eé]o|taiw|كند|أسترال))`,
  ],
  // "500 Pfund" alone is mostly a weight.
  [
    "pounds",
    String.raw`britischen?\spfund|pfund[\s-]sterling|(?<=(?:thousand|million|billion)[\s-])pfund|livres?\ssterling|libras?\sesterlinas?|sterline|جنيه\s[إا]سترليني`,
  ],
  [
    "CHF",
    String.raw`(?:schweizer\s)?franken|francs?\ssuisses?|franchi\ssvizzeri|francos\ssuizos|swiss\sfrancs?`,
  ],
  ["SEK", "kronor"],
  ["PLN", "zł|złot(?:ych|y|e)"],
  ["AED", String.raw`(?:درهم(?:ا|ًا|اً)?|دراهم)${END}(?!\sمغرب)`],
  ["QAR", String.raw`qatari\sriyals?|ريال\sقطري`],
  ["SAR", String.raw`ريال(?:ا|ًا|اً)?${END}(?!\s(?:عمان|يمن|[إا]يران|برازيل))`],
];
const MONEY_NAMES = MONEY.map(
  ([english, names]) =>
    [
      english,
      new RegExp(
        String.raw`(\d|thousand|million|billion)[\s-]?(?:d['’]|de\s|di\s)?(?:${names})${END}`,
        "giu",
      ),
    ] as const,
);
/** A sign or a name of money behind "M" or "k", without which the letter may be anything. */
const BEFORE_MONEY = String.raw`(?=\s?(?:[€£$]|(?:EUR|USD|GBP|CHF|AED|SAR)\b|(?:d['’]|de\s)?euros?\b))`;

const PERCENT = String.raw`[\s-]?(?:prozent(?:ige[nrsm]?)?|procent|prosent(?:tia|ti|in)?|pour\s?cent|por\s?ci?ento|per\s?cento|proc\.|(?:ب|في\s)ال(?:مئة|مائة))${END}|\s?٪`;

const CODE_AT_NUMBER =
  /(?<![\p{L}\p{N}])(USD|EUR|GBP|GEL|AED|SAR|QAR|BHD|CAD|CHF|SEK|NOK|DKK|PLN|Dhs?|SR)\.?\s?(?=\d)/gu;
/** The same in small letters, "sr 500" and "eur2019". The full stop of "Sr. 5" belongs to a senior. */
const SMALL_CODE_AT_NUMBER =
  /(?<![\p{L}\p{N}])(usd|eur|gbp|gel|aed|sar|qar|bhd|cad|chf|sek|nok|dkk|pln|dhs?|[Ss]r)\s?(?=\d)/gu;
/** Between "SR" and a job title, these say that the title belongs to something else: "500 SR that managers receive". */
const NO_TITLE_BEHIND = String.raw`(?:after|an?|and|as|at|because|before|but|by|each|every|for|from|if|in|of|on|or|per|plus|since|so|than|that|the|to|until|when|where|which|while|who|whose|with)\b`;
/** Not "500 SR manager bonuses" and "500 SR staff and driver bonuses". */
const NO_MONEY_BEHIND = String.raw`(?!(?:,?\s[\w-]+){0,4}\s(?:allowance|bonus|bonuse|budget|charge|cost|fee|grant|pay|payment|rate|salary|salarie|stipend|voucher)s?\b)`;
/** So long as nothing else follows, these behind a job title leave it one: "3 sr managers in Leeds". */
const BEHIND_SMALL = String.raw`[^\s\p{L}\p{N}'’/-]|$|\s(?:across|and|at|for|from|in|on|or|this|who|with)\b`;
/** The same behind capitals, where riyals are more likely: "500 SR staff: a bonus" and "500 SR lead, plus tax" are money. */
const BEHIND_CAPITALS = String.raw`\.|$|\s(?:and|in)\b`;
/**
 * What makes seniors of a number: a job title behind it, with at most so many words between. The titles in the second
 * group count only in front of what is given as `behind`: "500 SR designer bags" is money.
 */
const seniors = (between: number, betweenOthers: number, behind: string) =>
  String.raw`\s(?:(?:(?!${NO_TITLE_BEHIND})[\w-]+\s){0,${between}}(?:engineer|developer|specialist|expert)s?\b|(?:(?!${NO_TITLE_BEHIND})[\w-]+\s){0,${betweenOthers}}(?:manager|planner|designer|analyst|scientist|architect|consultant|programmer|tester|administrator|lead|recruiter|nurse|technician|people|staff)s?(?=${behind}))${NO_MONEY_BEHIND}`;
const SENIORS_SMALL = String.raw`(?:-level|\.)?${seniors(3, 3, BEHIND_SMALL)}`;
/**
 * What may be seniors all the same: "12 SR engineers pay less tax". Nobody writes riyals in small letters by rule, so
 * there any word but one such as "by" will do: "12 sr drivers".
 */
const PERHAPS_CAPITALS = String.raw`(?:-level)?\s(?:(?!${NO_TITLE_BEHIND})[\w-]+\s)?(?:engineer|developer|specialist|expert)s?\b`;
const PERHAPS_SMALL = String.raw`(?:-level|\.)?\s(?!${NO_TITLE_BEHIND})\p{L}`;
/** "SR" behind a number, unless one of these follows. */
const riyalsBehind = (capitals: string, small: string) =>
  new RegExp(
    String.raw`(?<=\d\s?|\d\s?(?:[kmMbB]|bn|thousand|million|billion)\s?)(?:SR(?![\p{L}\p{N}])(?!${capitals})|sr(?![\p{L}\p{N}])(?!${small}))`,
    "gu",
  );
/**
 * "800 SR by the city", "500 SR to engineers" and "500 SR extra staff receive" are riyals, "12 SR backend engineers" and
 * "3 SR managers" are not. Where it is in doubt, two texts have to agree in each of these readings: a right fact is then
 * refused and worded again. Some doubts stay: "500 SR staff and drivers" is people in each of them, and "3 SR project
 * managers" an amount.
 */
export const RIYALS_BEHIND: readonly RegExp[] = [
  // In doubt it is money. Riyals are mostly written in capitals, so fewer words may stand between there, and none
  // behind a full stop, which may end the sentence: "500 SR. Our engineers".
  riyalsBehind(`(?:-level)?${seniors(1, 0, BEHIND_CAPITALS)}`, SENIORS_SMALL),
  // The same with more that leaves a title one: "12 SR managers, all in Leeds" and "12 SR. engineers" are people.
  riyalsBehind(
    String.raw`(?:-level)?${seniors(1, 0, BEHIND_SMALL)}|\.${seniors(0, 0, BEHIND_SMALL)}`,
    SENIORS_SMALL,
  ),
  // In doubt it is people, so that "SAR 12" is not found in "12 SR engineers pay less tax".
  riyalsBehind(
    `(?:-level)?${seniors(1, 0, BEHIND_CAPITALS)}|${PERHAPS_CAPITALS}`,
    `${SENIORS_SMALL}|${PERHAPS_SMALL}`,
  ),
];
/**
 * Every currency code beside a number in the one form that is always read as money. The check of a message leaves out
 * "SR 500" and "USD2019", which may be a road or a name there. Here two texts are compared, and an amount that is taken
 * for a plain number would be found in "500 drivers". `riyals` is one of the readings above.
 */
export const withMoneyCodes = (text: string, riyals: RegExp): string =>
  latinDigits(text)
    .replace(CODE_AT_NUMBER, (_, code: string) => `${code === "SR" ? "SAR" : code} `)
    .replace(SMALL_CODE_AT_NUMBER, (_, code: string) =>
      /^sr$/i.test(code) ? "SAR " : `${code.toUpperCase()} `,
    )
    .replace(riyals, " SAR");
/** Read from its first digit only, so that a long row of digits is not read again from each of them. */
const DIGITS = String.raw`(?<!\d|\d[.,])\d+(?:[.,]\d+)*`;
const SPACED_THOUSANDS =
  /(?<![\p{L}\d.,]|\p{L}-)\d{1,3}(?:[ \u00a0\u2009\u202f'’]\d{3})+(?![\p{L}\d])/gu;
/** Spanish or Portuguese. "20 mil" is 200 kilometres in Swedish, and 20 million in some English. */
const MIL_IS_THOUSAND =
  /(?<![\p{L}.])(?:el|los|las|una|del|con|por|más|sus|com|uma|dos|das|em|mais|seus)(?!\p{L})/iu;

/** Arabic digits as the ones we use. Every character keeps its place. */
export const latinDigits = (text: string): string =>
  text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

const withDecimalPoint = (digits: string) => digits.replace(/\./g, "").replace(",", ".");

/**
 * A text of a page with its figures in the form that English gives them: "20 Mio. Euro" is "20 million euros", "1 200"
 * is "1200", "35 Prozent" is "35%". Everything else stays, so this is for comparing and not for reading.
 */
export function figuresInEnglish(text: string): string {
  const scaled = (s: string, words: string, name: string, below: string) =>
    s.replace(
      new RegExp(String.raw`(${DIGITS})[\s-]?(${words})${END}`, "giu"),
      (whole, digits: string, word: string) => {
        if (SHARED_SCALE.test(word) && EITHER_WAY.test(digits)) return whole;
        if (!DECIMAL_COMMA.test(word) || !/^(?:\d+,\d+|\d{1,3}(?:\.\d{3})+(?:,\d+)?)$/.test(digits))
          return `${digits} ${name}`;
        const plainly = withDecimalPoint(digits);
        // Three decimals would be read as thousands: "1,250 Milliarden" is 1250 million.
        return /\.\d{3}$/.test(plainly)
          ? `${plainly.replace(".", "")} ${below}`
          : `${plainly} ${name}`;
      },
    );
  let out = latinDigits(text)
    .replace(/(?<=\d)٫(?=\d)/g, ".")
    .replace(/(?<=\d)٬(?=\d)/g, ",")
    .replace(/\bUS\s?\$/g, "$")
    .replace(CODE_AT_NUMBER, "$1 ")
    .replace(SPACED_THOUSANDS, (s) => s.replace(/\D/g, ""))
    // "1.234,56" is written in no English text.
    .replace(/(?<![\d.,])\d{1,3}(?:\.\d{3})+,\d+(?![\d.,]\d)/g, withDecimalPoint);
  out = scaled(out, BILLION, "billion", "million");
  out = scaled(out, MILLION, "million", "thousand");
  out = scaled(out, THOUSAND, "thousand", "");
  if (MIL_IS_THOUSAND.test(out))
    out = out.replace(
      new RegExp(String.raw`(?<![$€£]\s?|[\d.,])(${DIGITS})\smil${END}`, "giu"),
      "$1 thousand",
    );
  out = out
    .replace(new RegExp(String.raw`(\d)\s?Mds?${BEFORE_MONEY}`, "g"), "$1 billion")
    .replace(new RegExp(String.raw`(\d)\s?MM?${BEFORE_MONEY}`, "g"), "$1 million")
    .replace(new RegExp(String.raw`(\d)\s?k${BEFORE_MONEY}`, "g"), "$1 thousand");
  for (const [english, names] of MONEY_NAMES) out = out.replace(names, `$1 ${english}`);
  return out.replace(new RegExp(String.raw`(\d)(?:${PERCENT})`, "giu"), "$1%");
}

/** "20 million US dollars" as "20 million dollars": the word between a sum and its currency hides that it is money. */
export const withoutCountryOfMoney = (text: string): string =>
  text.replace(
    /(?<=(?:\d|thousand|million|billion)\s)(?:(?:US|U\.S\.)\s(?=dollars?\b)|(?:UAE|Emirati)\s(?=dirhams?\b)|Saudi(?:\sArabian)?\s(?=riyals?\b)|British\s(?=pounds?\b))/gi,
    "",
  );

/** What the law that is GDPR in English is called elsewhere. "Avg" in small letters is an average. */
export const lawsInEnglish = (text: string): string =>
  text.replace(/(?<!\p{L})(?:DS-?GVO|RGPD|AVG|RODO)(?!\p{L})/gu, "GDPR");

/** One form for words with and without accents. Some letters are no letter with an accent, but are written like one. */
const unaccented = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/ł/g, "l")
    .replace(/ø/g, "o")
    .replace(/æ/g, "ae");
const plain = (s: string) => unaccented(s.toLowerCase());
/** Words of a page as a pattern, in the same form as the text: a sign above an Arabic letter is lost there, too. */
const wordsOf = (pattern: RegExp) => new RegExp(unaccented(pattern.source), pattern.flags);

/**
 * Kinds of statement that make a company look better than it is when they are wrong: how English says them, and the
 * words of that kind on a page. A word of the kind proves little, but a quotation without any proves nothing.
 */
const STATEMENTS: { said: RegExp; words: RegExp }[] = [
  {
    said: /\b(?:certifi(?:ed|cations?|cates?)|accredit(?:ed|ations?)|authori[sz]ed)\b/i,
    words: wordsOf(
      /certif|zertif|sertif|certyfik|accredit|akkredit|ackredit|acredit|akredyt|authori[sz]|autori[sz]|zugelassen|zulassung|erkend|(?<!\p{L})agreee?s?(?!\p{L})|godk[aej]|hyvaksy|homolog|شهاد|معتمد|اعتماد|مرخص|ترخيص/u,
    ),
  },
  {
    said: /\bpartner(?:s|ships?|ed|ing)?\b/i,
    words: wordsOf(
      /partner|parten|parceir|parceri|(?<!\p{L})soci[oae]s?(?!\p{L})|allian|alianz|alianc|alleanz|kooper|cooper|collabor|colabor|zusammenarbeit|samenwerk|samarbe|yhteisty|kumppan|wspolprac|شريك|شراك|شركاء/u,
    ),
  },
  {
    said: /\bawards?\b|\bawarded\b/i,
    words: wordsOf(
      /award|prize|prix|(?:preis|prij[sz]|palkin)|(?<!\p{L})pris(?:et|en|er)?(?!\p{L})|premi[ao](?!\p{L}*um)|premie(?!r)|nagrod|wyrozn|auszeichn|ausgezeichn|recompens|laureat|onderscheid|bekroond|troph|trofe|medal|honou?r|zuschlag|(?<!\p{L})(?:win|wins|won|winn\p{L}*|gewonn\p{L}*|gewinn\p{L}*|sieger|gagn\p{L}*|remport\p{L}*|gana\p{L}*|gano|ganh\p{L}*|vinc\p{L}*|vinto|venc\p{L}*|vann|vunnit|vundet|vant|voitt\p{L}*|wygra\p{L}*)(?!\p{L})|جائز|جوائز|فاز/u,
    ),
  },
  {
    said: /\bclients?\b/i,
    words: wordsOf(
      /client|klient|customer|(?<!se)kund|klant|asiak|auftraggeb|opdrachtgever|mandant|referen|عميل|عملاء|زبون|زبائن/u,
    ),
  },
];

/**
 * The words of these kinds in a fact that its quotation has nothing of, as they are written. `named` are other names
 * that stand for the first kind: who says that it meets ISO 27001 says that it is certified.
 */
export function unsupportedStatements(fact: string, quote: string, named: boolean): string[] {
  const words = plain(quote);
  return STATEMENTS.flatMap(({ said, words: any }, i) => {
    const word = said.exec(fact)?.[0];
    return word && !any.test(words) && !(i === 0 && named) ? [word] : [];
  });
}
