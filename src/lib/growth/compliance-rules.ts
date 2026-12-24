import type { Region } from "./types";

/**
 * Whether an unsolicited business email may be sent to a recipient in a country, as the system applies it by default.
 *
 * allow      a named business contact may be emailed without prior consent, with the footer and opt-out below
 * role_only  only an address the company itself publishes for enquiries (info@, sales@ ...), never a named person
 * block      no unsolicited email at all, whether consent is needed or nobody has checked yet
 *
 * `review` means a person must approve every email to that country even when the agent runs on "auto".
 *
 * The table is about the recipient's law. Georgia's own law may forbid more than it does, wherever the recipient
 * lives: see `namedContacts` in settings.ts, which is applied on top of these rules.
 *
 * These are conservative operating defaults drawn from the sources listed, not legal advice. Where sources disagree
 * the stricter reading is used. Have counsel confirm before changing a rule.
 */
export type Policy = "allow" | "role_only" | "block";

export interface CountryRule {
  policy: Policy;
  review: boolean;
  /** Only a corporate body may be emailed, so its legal form has to be on record: see isCorporateBody. */
  corporateOnly?: boolean;
  law: string;
  note: string;
  source: string;
}

const EU_DEFAULT: CountryRule = {
  policy: "role_only",
  review: true,
  law: "ePrivacy Directive art. 13 as implemented nationally; GDPR",
  note: "Secondary sources report that a company's general mailbox may be emailed. No national rule has been read in full, so a person approves each email.",
  source: "https://www.fieldfisher.com/en/insights/eu-e-marketing-requirements",
};

const OTHER_DEFAULT: CountryRule = {
  policy: "block",
  review: true,
  law: "Local law not assessed",
  note: "The country is unknown or has no rule on file. An address there could be in a country that requires consent, so nobody is emailed until it has been checked.",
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
    corporateOnly: true,
    law: "PECR reg. 22 and 23; UK GDPR",
    note: "Corporate subscribers (companies, LLPs, public bodies) may be emailed without consent, sole traders and ordinary partnerships may not, even at a business address. The company's legal form must therefore be on record, and a named work address is still personal data.",
    source:
      "https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/",
  },
  IE: {
    policy: "allow",
    review: true,
    law: "S.I. 336/2011 reg. 13",
    note: "An address used mainly for the recipient's business may be emailed when the message relates only to that business. That relevance is a condition of lawfulness and a model judges it, so a person approves each email.",
    source: "https://www.dataprotection.ie/sites/default/files/uploads/2018-11/SI336of2011.pdf",
  },
  FR: {
    policy: "allow",
    review: true,
    law: "Code des postes et des communications électroniques art. L34-5; CNIL guidance",
    note: "No prior consent when the message relates to the recipient's job, which a person confirms; they must be told where the address came from and be able to refuse. Since 2026 CNIL also limits addresses deduced from a pattern and tracking pixels, and the system uses neither.",
    source:
      "https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel",
  },
  SE: {
    policy: "role_only",
    review: true,
    law: "Marketing Act (2008:486) s. 19 and 20",
    note: "Natural persons must consent; companies are on an opt-out regime. Whether a named employee's address belongs to the person or the employer is unsettled, so only general mailboxes are used.",
    source:
      "https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/marknadsforingslag-2008486_sfs-2008-486/",
  },
  FI: {
    policy: "allow",
    review: true,
    law: "Act on Electronic Communications Services (917/2014) s. 200 to 202",
    note: "Companies may be emailed unless they have refused, and a named employee only when their job is essentially linked to what is offered. A person confirms that link before each email.",
    source: "https://www.tietosuoja.fi/en/information-and-instructions/direct-marketing/",
  },
  NL: {
    policy: "block",
    review: true,
    law: "Telecommunicatiewet art. 11.7",
    note: "Companies must consent too. The exception covers only an address the company has itself published to receive such offers; an info@ address on a website is not automatically that, and nothing here can establish it.",
    source:
      "https://www.acm.nl/nl/verkoop-aan-consumenten/reclame-en-verleiden/spam-voorkomen-uw-reclame",
  },
  BE: {
    policy: "role_only",
    review: true,
    law: "Code of Economic Law art. XII.13; Royal Decree of 4 April 2003",
    note: "Impersonal addresses of legal persons (info@, sales@) are exempt from prior consent, and the sender must prove it. A named address is not: the authority confirmed that in January 2025.",
    source:
      "https://economie.fgov.be/fr/themes/line/commerce-electronique/spam/questions-frequemment-posees",
  },
  IT: {
    policy: "block",
    review: true,
    law: "Privacy Code art. 130; Garante guidelines on marketing and spam",
    note: "Promotional email needs consent, and the rule protects every contracting party, companies included. That a company is not a data subject under the GDPR does not change it.",
    source: "https://www.garanteprivacy.it/home/docweb/-/docweb-display/docweb/2542348",
  },
  PT: {
    policy: "block",
    review: true,
    law: "Law 41/2004 art. 13-A and 13-B",
    note: "Companies are on an opt-out regime, but the sender must first check a national list of objections. Nothing here checks it; named individuals need consent.",
    source: "https://www.assoft.org/pt/legislacao/11/lei-no-412004-de-18-de-agosto",
  },
  BG: {
    policy: "block",
    review: true,
    law: "Electronic Commerce Act and Electronic Communications Act",
    note: "A company's general mailbox is reported as allowed, but the sender must first check the national opt-out register. Nothing here checks it.",
    source: "https://www.dlapiperdataprotection.com/guide.pdf?c=BG",
  },
  NO: {
    policy: "role_only",
    review: true,
    law: "Marketing Control Act s. 15",
    note: "Consent is required for natural persons, which is reported to include an employee's own work address; general addresses are allowed. An email that asks for consent is itself marketing.",
    source:
      "https://www.forbrukertilsynet.no/lov-og-rett/veiledninger-og-retningslinjer/forbrukertilsynets-veiledning-markedsforing-via-e-post-sms-o-l",
  },
  DE: {
    policy: "block",
    review: true,
    law: "UWG s. 7(2) no. 2",
    note: "Advertising email needs prior express consent, with no general B2B exemption; competitors and associations send cease-and-desist letters with costs. An appeal court (Hamm, 18 U 154/22, 2023) treats an unsolicited LinkedIn message the same way.",
    source: "https://www.gesetze-im-internet.de/uwg_2004/__7.html",
  },
  AT: {
    policy: "block",
    review: true,
    law: "TKG 2021 s. 174",
    note: "Consent is needed for consumers and businesses alike, and an email that asks for it is normally prohibited itself.",
    source:
      "https://www.wko.at/information-consulting/werbung-marktkommunikation/werbung-per-telefon-fax-e-mail-sms-was-ist-erlaubt",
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
    note: "Prior consent for email marketing, whoever receives it: consumer, business or public body.",
    source: "https://forbrugerombudsmanden.dk/media/1czlccaz/spamvejledningen-2026.pdf",
  },
  CZ: {
    policy: "block",
    review: true,
    law: "Act 480/2004 on certain information society services",
    note: "Commercial email needs consent, and the regulator says the law makes no distinction between recipients. A company's general address is covered too.",
    source:
      "https://uoou.gov.cz/cinnost/obchodni-sdeleni/casto-kladene-otazky-k-zakonu-c-4802004-sb",
  },
  GR: {
    policy: "block",
    review: true,
    law: "Law 3471/2006 art. 11",
    note: "The consent rule extends to companies, and the authority has fined a sender over a corporate address.",
    source:
      "https://www.lawspot.gr/nomika-nea/prostimo-gia-tin-apostoli-newsletter-se-etairiki-dieythynsi-email-kai-se-dieythynsi-poy/",
  },
  RO: {
    policy: "block",
    review: true,
    law: "Law 506/2004 art. 12",
    note: "Prior express consent, and the rule applies to company subscribers as well.",
    source:
      "https://lege6.ro/app/document/gu3dsnry/comunicarile-nesolicitate-lege-506-2004?dp=geztombugezds&_fl=1",
  },
  MT: {
    policy: "block",
    review: true,
    law: "National rules implementing ePrivacy Directive art. 13",
    note: "Consent is reported to be needed for natural and legal persons alike. This rests on a secondary source only.",
    source: "https://revexa.io/en/blog/is-cold-email-legal-in-malta",
  },
  CY: {
    policy: "block",
    review: true,
    law: "National rules implementing ePrivacy Directive art. 13, not verified",
    note: "Secondary sources conflict or could not read the rule. Blocked until it has been checked.",
    source: "https://revexa.io/en/blog/cold-email-laws-by-country",
  },
  IS: {
    policy: "block",
    review: true,
    law: "National rules implementing ePrivacy Directive art. 13, not verified",
    note: "Secondary sources conflict or could not read the rule. Blocked until it has been checked.",
    source: "https://revexa.io/en/blog/cold-email-laws-by-country",
  },
  LI: {
    policy: "block",
    review: true,
    law: "National rules implementing ePrivacy Directive art. 13, not verified",
    note: "Secondary sources conflict or could not read the rule. Blocked until it has been checked.",
    source: "https://revexa.io/en/blog/cold-email-laws-by-country",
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
    law: "Personal Data Protection Law art. 25 and Implementing Regulations; telecom regulator's spam rules (Decision 493/1444)",
    note: "Prior opt-in consent for direct marketing; an address taken from the web is not consent.",
    source:
      "https://sdaia.gov.sa/en/SDAIA/about/Documents/Personal%20Data%20English%20V2-23April2023-%20Reviewed-.pdf",
  },
  QA: {
    policy: "block",
    review: true,
    law: "Law 13/2016 (PDPPL) art. 22",
    note: "Electronic marketing to an individual is prohibited without prior consent, and a first email that asks for consent is rejected too. Whether a company's general mailbox is covered is not stated.",
    source:
      "https://assurance.ncsa.gov.qa/sites/default/files/library/2022-12/Electronic%20Communications%20for%20Direct%20Marketing%20-%20Guideline%20for%20Regulated%20Entities.pdf",
  },
  OM: {
    policy: "block",
    review: true,
    law: "Royal Decree 68/2026",
    note: "Explicit consent is required before commercial material is sent to a data subject.",
    source: "https://decree.om/2026/rd20260068/",
  },
  KW: {
    policy: "block",
    review: true,
    law: "No marketing-consent rule confirmed",
    note: "No rule could be confirmed either way. Blocked until it has been checked.",
    source: "https://www.dlapiperdataprotection.com/index.html?t=electronic-marketing&c=KW",
  },
  BH: {
    policy: "role_only",
    review: true,
    law: "Personal Data Protection Law (Law 30/2018)",
    note: "An objection regime: marketing must stop within 10 working days of a request. Published company addresses only, and a person approves each email.",
    source: "https://www.pdp.gov.bh/en/regulations.html",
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
    law: "Law of Georgia on Personal Data Protection art. 12",
    note: "Direct marketing to a natural person requires consent whatever the source of the data, public sources included. Supervision is reported to have moved to the State Audit Office in March 2026.",
    source:
      "https://pdps.ge/files/content/LAW%20OF%20GEORGIA%20ON%20PERSONAL%20DATA%20PROTECTION_en_1711020422.pdf",
  },
};

const EEA = new Set(
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO".split(
    " ",
  ),
);
const MENA = new Set("AE SA QA BH KW OM IL JO EG TR LB MA TN DZ IQ".split(" "));

/** The countries of each region that have a rule here. In every other country the cautious default applies. */
export const COUNTRIES_BY_REGION: Record<Region, string[]> = {
  EU: [...EEA, "CH"],
  UK: ["GB"],
  US: ["US"],
  MENA: [...MENA],
  OTHER: Object.keys(COUNTRY_RULES).filter((c) => regionOf(c) === "OTHER"),
};

export function regionOf(country: string | null | undefined): Region {
  const c = (country ?? "").toUpperCase();
  if (c === "US") return "US";
  if (c === "GB") return "UK";
  if (EEA.has(c) || c === "CH") return "EU";
  if (MENA.has(c)) return "MENA";
  return "OTHER";
}

/** The rule for a country (ISO 3166-1 alpha-2). An unknown or missing country is blocked. */
export function ruleFor(country: string | null | undefined): CountryRule {
  const c = (country ?? "").toUpperCase();
  if (COUNTRY_RULES[c]) return COUNTRY_RULES[c];
  if (EEA.has(c)) return EU_DEFAULT;
  return OTHER_DEFAULT;
}

const STRICTNESS: Record<Policy, number> = { allow: 0, role_only: 1, block: 2 };

/**
 * The rule for a recipient, with the country it comes from. A person's record holds a country only when it differs
 * from their company's. Then both laws may apply, so the stricter policy is used and either country can ask for a
 * review or for the company's legal form.
 */
export function recipientRule(
  personCountry: string | null | undefined,
  companyCountry: string | null | undefined,
): CountryRule & { country: string | null } {
  const home = companyCountry?.toUpperCase() || null;
  const own = personCountry?.toUpperCase() || home;
  const a = ruleFor(own);
  const b = ruleFor(home);
  const [rule, country] = STRICTNESS[b.policy] > STRICTNESS[a.policy] ? [b, home] : [a, own];
  return {
    ...rule,
    country,
    review: a.review || b.review,
    corporateOnly: a.corporateOnly || b.corporateOnly,
  };
}

/** What makes a legal form no corporate body, or a guess: a sole trader, an ordinary or limited partnership. */
const NOT_CORPORATE =
  /\b(?:sole (?:trader|proprietor(?:ship)?|practitioner)|self[- ]employed|freelancer?|individual|unincorporated|unknown|unclear|unconfirmed|probably|likely|presumably|presumed|assumed)\b|\bnot\b(?![- ]for[- ]profit)|\?/i;
const LIMITED_LIABILITY_PARTNERSHIP = /\b(?:limited liability partnership|llp)\b/i;
const CORPORATE =
  /\b(?:ltd|limited|plc|cic|community interest company|unlimited company|company limited|(?:charitable )?incorporated|cio|royal charter|(?:co-?operative|community benefit) society|public (?:body|authority|corporation)|local authority|government (?:department|agency|body)|council|nhs (?:foundation )?trust|inc|corp|corporation|llc|dac|gmbh|sas|sarl|b\.?v)\b/i;

/**
 * Whether a legal form, as research recorded it, is a corporate body: a company, an LLP or a public body. It has to
 * say so in words that are known here. Anything else counts as a sole trader or a partnership, whose consent UK law
 * asks for.
 */
export function isCorporateBody(legalForm: string | null | undefined): boolean {
  const form = legalForm?.trim() ?? "";
  if (!form || NOT_CORPORATE.test(form)) return false;
  if (LIMITED_LIABILITY_PARTNERSHIP.test(form)) return true;
  return !/\bpartnership\b/i.test(form) && CORPORATE.test(form);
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
      // Internet providers whose customers write from the provider's domain. Small companies among them do too.
      "eircom.net indigo.ie sky.com virginmedia.com virgin.net tiscali.co.uk tesco.net freeserve.co.uk lineone.net bellsouth.net charter.net earthlink.net mindspring.com optonline.net windstream.net frontiernet.net rr.com juno.com netzero.net ameritech.net pacbell.net swbell.net sympatico.ca telus.net yahoo.ca hotmail.ca telenet.be skynet.be outlook.be live.be hotmail.be ziggo.nl kpnmail.nl xs4all.nl hetnet.nl planet.nl home.nl upcmail.nl chello.nl hotmail.nl bluewin.ch hispeed.ch aon.at chello.at arcor.de freenet.de yahoo.at neuf.fr bbox.fr numericable.fr aliceadsl.fr club-internet.fr voila.fr tin.it alice.it virgilio.it tiscali.it inwind.it iol.it email.it telefonica.net terra.es sapo.pt wp.pl o2.pl onet.pl interia.pl seznam.cz centrum.cz abv.bg online.no mail.dk yahoo.se walla.co.il walla.com netvision.net.il bezeqint.net eim.ae emirates.net.ae".split(
        " ",
      ),
    ),
);

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

/**
 * Domains under which unrelated companies have their own: endings that a registry or a reseller gives out, and the
 * names at which hosting services put their customers' sites. Only well-known ones, since no full list can be kept.
 */
const SHARED_PARENTS = words(`
  ltd.uk plc.uk me.uk nhs.uk sch.uk police.uk or.jp ne.jp go.jp ad.jp gr.jp lg.jp ed.jp or.kr re.kr pe.kr go.kr
  or.at gv.at priv.at gouv.fr asso.fr tm.fr gob.mx gob.es gob.ar gob.cl nom.es asn.au id.au govt.nz gen.nz school.nz
  geek.nz maori.nz iwi.nz kiwi.nz web.za law.za nom.za in.th or.th go.th web.tr gen.tr bel.tr av.tr dr.tr k12.tr
  muni.il k12.il gen.in firm.in ind.in waw.pl info.pl biz.pl art.br blog.br eng.br adv.br ind.br
  uk.com eu.com de.com us.com gb.com jpn.com cn.com br.com za.com ru.com sa.com co.com
  uk.net gb.net se.net jp.net in.net ae.org eu.org us.org com.de com.se
  github.io gitlab.io pages.dev workers.dev vercel.app netlify.app herokuapp.com azurewebsites.net cloudfront.net
  amazonaws.com web.app firebaseapp.com appspot.com run.app onrender.com fly.dev surge.sh railway.app replit.app
  glitch.me blogspot.com wordpress.com wixsite.com weebly.com webflow.io myshopify.com business.site
  godaddysites.com jimdosite.com jimdofree.com mystrikingly.com carrd.co notion.site substack.com framer.website
  framer.app ghost.io bubbleapps.io
`);

/** "co.uk", "com.au", "k12.ca.us": endings that follow a pattern. */
const SHARED_ENDING =
  /^(?:(?:ac|co|com|edu|gov|net|org)\.[a-z]{2}|(?:k12|cc|state|lib)\.[a-z]{2}\.us)$/;

/** Domains that the ones below them say nothing about: a mail provider's, a hosting service's, a registry's ending. */
export const SHARED_DOMAINS: ReadonlySet<string> = new Set([...FREE_MAIL, ...SHARED_PARENTS]);

/** Whether a domain is shared by people and companies that have nothing to do with each other. */
export const isSharedDomain = (domain: string) =>
  SHARED_DOMAINS.has(domain) || SHARED_ENDING.test(domain);

/** Mailboxes a company publishes for anyone who wants to reach it, in the languages of the countries above. */
const GENERAL = words(`
  info infos information contact contactus hello hi hey welcome sayhello getintouch general mail email post office
  reception frontdesk team sales enquiries enquiry inquiries inquiry generalenquiries generalinquiries business
  bizdev newbusiness businessdevelopment partnerships partnership partners partner
  kontakt hallo buero büro empfang zentrale sekretariat anfrage anfragen vertrieb verkauf informationen partnerschaften
  bonjour salut accueil bureau secretariat commercial ventes demandes renseignements courrier equipe partenariats
  hola contacto oficina ventas comercial informacion consultas correo equipo recepcion
  ciao contatti contatto ufficio segreteria vendite commerciale informazioni richieste posta
  kantoor verkoop informatie aanvraag aanvragen receptie zakelijk
  contato firmapost epost
`);

/**
 * Mailboxes that exist for another purpose. Whoever reads them did not publish them for business offers, so a sales
 * message there is hard to defend anywhere.
 */
const FUNCTIONAL = words(`
  jobs job careers career recruiting recruitment recruiter hiring talent hr humanresources people applications cv
  press media pr news newsroom marketing newsletter events
  support help helpdesk servicedesk service customerservice customerservices customercare customersupport care
  techsupport itteam itoffice feedback complaints returns orders
  billing accounts account accounting accountspayable accountsreceivable finance invoice invoices payments payroll
  legal compliance privacy dpo gdpr dataprotection security abuse admin administrator administration postmaster
  hostmaster webmaster root noreply donotreply mailerdaemon bounce bounces
  karriere stellen bewerbung bewerbungen personal personalabteilung presse medien hilfe kundenservice kundendienst
  rechnung rechnungen buchhaltung recht datenschutz impressum sicherheit verwaltung
  emploi emplois recrutement carriere carrieres rh candidature candidatures aide assistance serviceclient sav
  facturation facture factures comptabilite compta juridique rgpd confidentialite securite nepasrepondre
  empleo trabajo rrhh seleccion prensa ayuda soporte atencionalcliente facturacion facturas contabilidad privacidad
  seguridad administracion noresponder
  lavoro lavoraconnoi carriera risorseumane selezione stampa ufficiostampa assistenza aiuto servizioclienti fatture
  fatturazione contabilita legale sicurezza amministrazione
  vacatures vacature werkenbij sollicitatie sollicitaties pers hulp klantenservice facturen facturatie boekhouding
  juridisch beveiliging administratie
`);

/** Words that may stand beside a mailbox word without making the address a person's: info-de@, sales.team@. */
const QUALIFIERS = words(`
  uk gb us usa de fr nl it es at pl be se fi dk no ie ch pt ae eu emea en global team desk office group dept department
`);

/**
 * What an address is, by its local part alone and never by the label an agent gave it.
 *
 * general     info@, hello@, sales.uk@: the company's own front door
 * functional  jobs@, support@, privacy@: a mailbox for another purpose, not one to send an offer to
 * named       everything else. An address on neither list is taken for a person's, because jane@ and jdoe@ look like
 *             any other word
 *
 * Every word of it has to be known: "hi.nguyen@" and "hr.smith@" are people, although they start with a mailbox word.
 */
export function mailboxKind(email: string): "general" | "functional" | "named" {
  const parts = (email.split("@")[0]?.toLowerCase() ?? "")
    .replace(/\+.*$/, "")
    .split(/[._-]+/)
    .map((w) => w.replace(/\d+$/, ""))
    .filter(Boolean);
  // "no-reply" and "customer.service" are on the lists as one word.
  const joined = parts.join("");
  if (FUNCTIONAL.has(joined)) return "functional";
  if (GENERAL.has(joined)) return "general";
  if (!parts.every((w) => GENERAL.has(w) || FUNCTIONAL.has(w) || QUALIFIERS.has(w))) return "named";
  if (parts.some((w) => FUNCTIONAL.has(w))) return "functional";
  return parts.some((w) => GENERAL.has(w)) ? "general" : "named";
}

/** Whether the address is a company's general mailbox, the only kind a sales message may go to without a name. */
export const isRoleAddress = (email: string) => mailboxKind(email) === "general";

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
