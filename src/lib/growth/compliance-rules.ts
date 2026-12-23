import type { Region } from "./types";

/**
 * Whether an unsolicited business email may be sent to a recipient in a country, as the system applies it by default.
 *
 * allow      a named business contact may be emailed without prior consent, with the footer and opt-out below
 * role_only  only an address the company itself publishes for enquiries (info@, sales@ ...), never a named person
 * block      no unsolicited email; the system drafts a manual LinkedIn or referral approach for a person instead
 *
 * `review` means a person must approve every email to that country even when the agent runs on "auto".
 *
 * These are conservative operating defaults drawn from the sources listed, not legal advice. Where sources disagree
 * the stricter reading is used. Have counsel confirm before changing a rule.
 */
export type Policy = "allow" | "role_only" | "block";

export interface CountryRule {
  policy: Policy;
  review: boolean;
  law: string;
  note: string;
  source: string;
}

const EU_DEFAULT: CountryRule = {
  policy: "role_only",
  review: true,
  law: "ePrivacy Directive art. 13 as implemented nationally; GDPR",
  note: "No verified national rule on file. Published company addresses only, and a person approves each email.",
  source: "https://www.fieldfisher.com/en/insights/eu-e-marketing-requirements",
};

const OTHER_DEFAULT: CountryRule = {
  policy: "role_only",
  review: true,
  law: "Local law not assessed",
  note: "No rule on file for this country. Published company addresses only, and a person approves each email.",
  source: "",
};

export const COUNTRY_RULES: Record<string, CountryRule> = {
  US: {
    policy: "allow",
    review: false,
    law: "CAN-SPAM Act (15 U.S.C. 7701)",
    note: "Opt-out regime. Truthful headers and subject, a valid postal address, a working opt-out honoured within 10 business days.",
    source:
      "https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business",
  },
  GB: {
    policy: "allow",
    review: false,
    law: "PECR reg. 22 and 23; UK GDPR",
    note: "Corporate subscribers (companies, LLPs, public bodies) may be emailed without consent. Sole traders and ordinary partnerships need consent, so free-mail addresses are refused. Identify the sender and offer an opt-out; a named work address is personal data, sent on legitimate interests.",
    source:
      "https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/",
  },
  IE: {
    policy: "allow",
    review: false,
    law: "S.I. 336/2011 reg. 13",
    note: "An address used mainly for the recipient's business may be emailed when the message relates only to that role. Opt-out required.",
    source: "https://www.irishstatutebook.ie/eli/2011/si/336",
  },
  FR: {
    policy: "allow",
    review: false,
    law: "Code des postes et des communications électroniques art. L34-5; CNIL guidance",
    note: "B2B prospecting is exempt from prior consent when the message relates to the recipient's professional role. Tell them where the address came from and offer an opt-out.",
    source: "https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique",
  },
  SE: {
    policy: "allow",
    review: false,
    law: "Marketing Act (2008:486) s. 19 and 20",
    note: "Prior consent is required only for natural persons; legal entities and employer-provided addresses may be contacted. Sole traders count as individuals.",
    source:
      "https://schjodt.com/news/marketing-emails-and-consent-key-takeaways-from-recent-court-ruling",
  },
  FI: {
    policy: "allow",
    review: true,
    law: "Information Society Code (917/2014) s. 200 to 202",
    note: "Legal persons may be emailed unless they have refused, and a named employee only about matters within their job. A person approves each email.",
    source: "https://asml.fi/wp-content/uploads/2023/12/ASML_B2B_Email_marketing_practice.pdf",
  },
  NL: {
    policy: "role_only",
    review: true,
    law: "Telecommunicatiewet art. 11.7",
    note: "Unsolicited commercial email needs prior consent; the business exception is limited to contact details a company has published for that purpose.",
    source:
      "https://www.acm.nl/nl/publicaties/publicatie/10143/Uitleg-aan-marktpartijen-over-spamverbod-en-telemarketingregels-2011",
  },
  BE: {
    policy: "role_only",
    review: true,
    law: "Code of Economic Law art. XII.13; Royal Decree of 4 April 2003",
    note: "Impersonal addresses of legal persons (info@, sales@) are exempt from prior consent; a named address is not.",
    source: "https://www.fieldfisher.com/en/insights/eu-e-marketing-requirements",
  },
  IT: {
    policy: "role_only",
    review: true,
    law: "Privacy Code art. 130; Garante guidelines on marketing and spam",
    note: "Opt-in for automated marketing. Legal entities are not data subjects, but a first.last@company address is the employee's personal data.",
    source: "https://www.garanteprivacy.it/garante/doc.jsp?ID=2554512",
  },
  PT: {
    policy: "role_only",
    review: true,
    law: "Law 41/2004 art. 13-A and 13-B",
    note: "Legal persons are on an opt-out regime with a national refusal list; named individuals need consent.",
    source: "https://www.fieldfisher.com/en/insights/eu-e-marketing-requirements",
  },
  NO: {
    policy: "role_only",
    review: true,
    law: "Marketing Control Act s. 15",
    note: "Consent is required for natural persons, which includes a named employee's address.",
    source:
      "https://schjodt.com/news/marketing-emails-and-consent-key-takeaways-from-recent-court-ruling",
  },
  DE: {
    policy: "block",
    review: true,
    law: "UWG s. 7(2) no. 2",
    note: "Advertising email needs prior express consent, with no general B2B exemption. Competitors and associations send cease-and-desist letters with costs.",
    source: "https://www.gesetze-im-internet.de/uwg_2004/__7.html",
  },
  AT: {
    policy: "block",
    review: true,
    law: "TKG 2021 s. 174",
    note: "Opt-in for direct marketing email, for consumers and businesses alike.",
    source: "https://globallawexperts.com/news/section-174-tkg-austria",
  },
  CH: {
    policy: "block",
    review: true,
    law: "UWG art. 3(1)(o)",
    note: "Mass advertising email requires prior consent.",
    source: "https://www.fedlex.admin.ch/eli/cc/1988/223_223_223/en",
  },
  PL: {
    policy: "block",
    review: true,
    law: "Electronic Communications Law (PKE) art. 398, in force 10 November 2024",
    note: "Prior consent for direct marketing by email, and the rule covers B2B.",
    source: "https://www.linklaters.com/en/insights/data-protected/data-protected---poland",
  },
  ES: {
    policy: "block",
    review: true,
    law: "LSSI art. 21",
    note: "Commercial email needs prior express consent or an existing customer relationship. Recent AEPD decisions apply this to B2B.",
    source: "https://www.fieldfisher.com/es-es/locations/spain/insights/bases-datos-empresariales",
  },
  DK: {
    policy: "block",
    review: true,
    law: "Marketing Practices Act s. 10",
    note: "Prior consent for email marketing; sources disagree on a business exception, so the stricter reading applies.",
    source:
      "https://forbrugerombudsmanden.dk/media/46522/2016-guidance-unsolicited-communications-with-specific-customers.pdf",
  },
  AE: {
    policy: "role_only",
    review: true,
    law: "Federal Decree-Law 45/2021 (PDPL); TDRA unsolicited electronic communications rules",
    note: "Law firms list prior consent for email marketing to individuals. Published company addresses only, and a person approves each email.",
    source:
      "https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/uae/topics/cookies-online-tracking-and-direct-marketing",
  },
  SA: {
    policy: "block",
    review: true,
    law: "Personal Data Protection Law and Implementing Regulations",
    note: "Prior opt-in consent for direct marketing; an address taken from the web is not consent.",
    source:
      "https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/saudi-arabia/topics/cookies-online-tracking-and-direct-marketing",
  },
  QA: {
    policy: "block",
    review: true,
    law: "Law 13/2016 (PDPPL) art. 22",
    note: "Unsolicited direct marketing by electronic communication is prohibited without prior consent.",
    source: "https://chambers.com/practice-guides",
  },
  IL: {
    policy: "block",
    review: true,
    law: "Communications Law s. 30A",
    note: "Advertising email needs prior written consent. The law allows one message to a business asking whether it agrees to receive offers; that is a person's decision, not an automated one.",
    source:
      "https://www.law.co.il/en/news/2016/08/19/israeli-anti-spam-law-amended-for-first-time/",
  },
  CA: {
    policy: "role_only",
    review: true,
    law: "CASL",
    note: "Opt-in, with implied consent only for addresses published without a no-solicitation notice and relevant to the role.",
    source: "https://crtc.gc.ca/eng/com500/faq500.htm",
  },
  GE: {
    policy: "block",
    review: true,
    law: "Law of Georgia on Personal Data Protection",
    note: "Direct marketing requires consent.",
    source: "https://personaldata.ge/en",
  },
};

const EEA = new Set(
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO".split(
    " ",
  ),
);
const MENA = new Set("AE SA QA BH KW OM IL JO EG TR LB MA TN DZ IQ".split(" "));

export function regionOf(country: string | null | undefined): Region {
  const c = (country ?? "").toUpperCase();
  if (c === "US") return "US";
  if (c === "GB") return "UK";
  if (EEA.has(c) || c === "CH") return "EU";
  if (MENA.has(c)) return "MENA";
  return "OTHER";
}

/** The rule for a country (ISO 3166-1 alpha-2). An unknown or missing country gets the most careful default. */
export function ruleFor(country: string | null | undefined): CountryRule {
  const c = (country ?? "").toUpperCase();
  if (COUNTRY_RULES[c]) return COUNTRY_RULES[c];
  if (EEA.has(c)) return EU_DEFAULT;
  return OTHER_DEFAULT;
}

/** Mail providers used by individuals: an address there is not a corporate subscriber's. */
export const FREE_MAIL = new Set(
  "gmail.com googlemail.com yahoo.com yahoo.co.uk outlook.com hotmail.com live.com msn.com icloud.com me.com aol.com proton.me protonmail.com gmx.de gmx.net web.de mail.com yandex.com yandex.ru mail.ru zoho.com hey.com fastmail.com t-online.de orange.fr free.fr wanadoo.fr libero.it"
    .split(" ")
    .concat(
      // The same providers under their national domains, and the UK and US internet providers' mailboxes.
      "hotmail.co.uk live.co.uk outlook.ie btinternet.com btopenworld.com talktalk.net blueyonder.co.uk ntlworld.com yahoo.ie yahoo.fr yahoo.de yahoo.it yahoo.es hotmail.fr hotmail.de hotmail.it hotmail.es live.fr live.nl live.it live.se outlook.fr outlook.de outlook.es outlook.it ymail.com rocketmail.com mac.com pm.me tutanota.com tuta.io gmx.at gmx.ch laposte.net sfr.fr comcast.net verizon.net att.net sbcglobal.net cox.net".split(
        " ",
      ),
    ),
);

const ROLE_LOCAL = new Set(
  "info contact hello hi office sales enquiries enquiry inquiries inquiry business bizdev partnerships partners team mail admin support press media marketing hr jobs careers general welcome kontakt contato contacto bonjour".split(
    " ",
  ),
);

/** Words that may stand beside a role word without making the address a person's: info-de@, sales.team@. */
const QUALIFIERS = new Set(
  "uk gb us usa de fr nl it es at pl be se fi dk no ie ch pt ae eu emea en global team desk office group dept department".split(
    " ",
  ),
);

/** Words of a general mailbox that is not on the role list, such as customer.service@. */
const GENERAL_WORDS = new Set(
  "customer customers client clients service services relations general new development".split(" "),
);

const localWords = (email: string) =>
  (email.split("@")[0]?.toLowerCase() ?? "")
    .replace(/\+.*$/, "")
    .split(/[._-]+/)
    .filter(Boolean);

/**
 * Whether the address is a shared company mailbox (info@ ...) and not a named person. Every word of it has to belong
 * to a mailbox: "hi.nguyen@" and "hr.smith@" are people, although they start with a role word.
 */
export function isRoleAddress(email: string): boolean {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (ROLE_LOCAL.has(local)) return true;
  const words = localWords(email)
    .map((w) => w.replace(/\d+$/, ""))
    .filter(Boolean);
  return (
    words.some((w) => ROLE_LOCAL.has(w)) &&
    words.every((w) => ROLE_LOCAL.has(w) || QUALIFIERS.has(w))
  );
}

/** Whether the address has the shape of a person's name, first.last@ or j_smith@. */
export function looksPersonal(email: string): boolean {
  const words = (email.split("@")[0]?.toLowerCase() ?? "").replace(/\+.*$/, "").split(/[._]+/);
  return (
    words.length > 1 &&
    words.every((w) => /^[a-z][a-z'-]*$/.test(w)) &&
    !words.some((w) => ROLE_LOCAL.has(w) || QUALIFIERS.has(w) || GENERAL_WORDS.has(w))
  );
}

/** Rough local time offset (hours from UTC) of a country's business centre, for the send window. */
export const UTC_OFFSET: Record<string, number> = {
  US: -5,
  CA: -5,
  GB: 0,
  IE: 0,
  PT: 0,
  FR: 1,
  NL: 1,
  BE: 1,
  LU: 1,
  DE: 1,
  AT: 1,
  CH: 1,
  IT: 1,
  ES: 1,
  PL: 1,
  CZ: 1,
  SK: 1,
  HU: 1,
  SI: 1,
  HR: 1,
  DK: 1,
  SE: 1,
  NO: 1,
  MT: 1,
  FI: 2,
  EE: 2,
  LV: 2,
  LT: 2,
  GR: 2,
  BG: 2,
  RO: 2,
  CY: 2,
  IL: 2,
  EG: 2,
  JO: 3,
  TR: 3,
  SA: 3,
  QA: 3,
  BH: 3,
  KW: 3,
  AE: 4,
  OM: 4,
  GE: 4,
};
