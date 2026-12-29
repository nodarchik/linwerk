import "server-only";
import { z } from "zod";
import { everyReading, fold } from "@/lib/growth/fold";
import { withoutLegalForm } from "@/lib/growth/legal-forms";
import { certificatesIn, figuresIn as figuresWithUnits } from "@/lib/growth/quality";
import type { Settings } from "@/lib/growth/settings";
import type {
  Company,
  Contact,
  ContentSource,
  Email,
  Finding,
  ResearchBrief,
} from "@/lib/growth/types";
import { isSharedMailbox } from "../guards";
import { defineTool, LINKEDIN_SITES, ToolError, type RunCtx, type ToolDef } from "../llm/tools";
import { addBrief, briefsByIds } from "../store/briefs";
import { listContacts } from "../store/crm";
import { ErasedContact, thread } from "../store/emails";
import {
  figuresInEnglish,
  latinDigits,
  lawsInEnglish,
  unsupportedStatements,
  RIYALS_BEHIND,
  withMoneyCodes,
  withoutCountryOfMoney,
} from "./languages";
import {
  addsNoName,
  dateOnPage,
  directionEncoded,
  figuresIn,
  findQuote,
  isOnSite,
  namesCompany,
  namesPerson,
  pageKey,
  quoted,
  withoutDirection,
  yearsIn,
  type Quotation,
} from "./sources";

/**
 * The research an agent saves before it writes to somebody. What the model says about a page proves nothing, so every
 * finding names a page that was opened in this run and the sentence that states it there, and code compares the two.
 */

/** Whom the research is for, and what has become of it. The run that writes the message holds the same object. */
export interface Subject {
  company: Company;
  /** Null for research on a company that no message is written on yet. */
  contact: Contact | null;
  /** The touch to write: 0 is the first message. */
  step: number;
  /** What the person who asked wants to say; empty when they said nothing, null when nobody asked. */
  ownerNote: string | null;
  /** The research saved last in this run. A message may be saved only once it is there. */
  brief: ResearchBrief | null;
  /** Set once there is nothing more to do in this run. */
  closed: string | null;
  /** How often save_brief has found something wrong with the research itself. */
  refusals?: number;
}

const MAX_FINDINGS = 6;
const MAX_PERSON_FINDINGS = 3;
/** From this refusal on, the agent is told to save what holds. Every one costs a turn, and a run has few. */
const REFUSALS_BEFORE_LESS = 3;
/** Shorter than this, a quotation stands on almost any page. */
const MIN_QUOTE_CHARS = 12;

/** Places where people are private. What stands there is no matter for a business message. */
const PRIVATE_SITES = [
  "facebook.com",
  "instagram.com",
  "threads.net",
  "threads.com",
  "tiktok.com",
  "x.com",
  "twitter.com",
  "reddit.com",
];

/** What this research neither searches nor opens. */
const CLOSED_SITES = [...PRIVATE_SITES, ...LINKEDIN_SITES];

/** What a run may look up: a few pages about one company, and none on a closed site. */
export const RESEARCH_WEB = {
  searches: 4,
  fetches: 4,
  maxSearchesPerRun: 10,
  blocked: CLOSED_SITES,
};

const hostOf = (url: string) =>
  URL.canParse(url) ? new URL(url).hostname.replace(/\.$/, "").replace(/^www\./, "") : url;
const isOneOf = (sites: string[], url: string) => {
  const host = hostOf(url);
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
};
const isClosed = (url: string) => isOneOf(CLOSED_SITES, url);

/** Whether a person may be looked up: only somebody who may be written to by name, and never who reads a shared mailbox. */
export const mayLookUp = (contact: Contact | null, settings: Settings): contact is Contact =>
  settings.outreach.namedContacts && Boolean(contact?.full_name) && !isSharedMailbox(contact!);

const DATE = /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/;
const day = (at: Date) => at.toISOString().slice(0, 10);

/**
 * Whether the whole of a date (a day, a month or a year) lies after a day. One that is still to come does not count: it
 * says when something is planned for, and not that it became known after our last email.
 */
const isAfter = (date: string | null, last: string, now = new Date()) => {
  if (!date) return false;
  const first = `${date}-01-01`.slice(0, 10);
  return first > last && first <= day(now);
};

const findingInput = (about: string) =>
  z.object({
    fact: z
      .string()
      .max(300)
      .describe(
        `One thing ${about}, in one plain sentence that says no more than the quote. Write a sum in English, with its currency: "€20 million" for "20 Mio. Euro". Where such a figure is refused although the page has it, or the page writes the number in words of another language, leave the sum out of the fact. 300 characters at most.`,
      ),
    date: z
      .string()
      .nullable()
      .describe(
        "When it happened or was published, as YYYY-MM-DD, YYYY-MM or YYYY, as exactly as the page says. It is compared with the page: the date in the sentence counts, then the nearest one in front of it, then the top of the page and its address. Where dates disagree the later one is left out, so take the article's own page rather than a list of news. Null when the page gives no date.",
      ),
    quote: z
      .string()
      .max(1000)
      .describe(
        "The sentence of the page that states it, word for word and in the language of the page, with every figure and every certificate that the fact names. A fact that says certified, partner, award or client needs such a word here too. A year in the fact has to be the one that the page gives for this sentence.",
      ),
    url: z
      .string()
      .describe("The page it stands on, which you have opened with web_fetch in this run."),
  });

const shared = {
  what_they_do: z
    .string()
    .max(600)
    .describe(
      "What the company does and for whom, in a few plain sentences. 600 characters at most.",
    ),
  findings: z
    .array(findingInput("about the company that matters for a message"))
    .max(MAX_FINDINGS)
    .describe(`What happened there lately, the most useful first. ${MAX_FINDINGS} at most.`),
  why_fit: z
    .string()
    .max(500)
    .describe("Why Linwerk could be useful to them now, or why not. 500 characters at most."),
  angle: z
    .string()
    .max(400)
    .describe("The one thing a message to them should be built on. 400 characters at most."),
  not_found: z
    .array(z.string().max(300))
    .max(6)
    .describe("What you looked for and could not find out, one point each. Six at most."),
  source_titles: z
    .array(z.object({ url: z.string(), title: z.string() }))
    .describe("The titles of the pages you opened, for the list a person reads."),
};

const forPerson = {
  person_findings: z
    .array(findingInput("about this person's work"))
    .max(MAX_PERSON_FINDINGS)
    .describe(
      `What a page that is open to you says about the person's work: the company's team page, a conference or speaker page, an article by or about them. ${MAX_PERSON_FINDINGS} at most, and none is fine.`,
    ),
};

const forFollowUp = {
  reason_to_write: z
    .string()
    .max(300)
    .describe(
      "Why it is worth writing to them again now, in one sentence. 300 characters at most. Without such a reason, call skip instead.",
    ),
  reason_from: z
    .enum(["research", "thread"])
    .describe(
      "research: one of the findings is new since your last email. thread: they have written something that gives the reason.",
    ),
};

type FindingInput = z.infer<ReturnType<typeof findingInput>>;
type BriefInput = z.infer<z.ZodObject<typeof shared>> & {
  contact_id?: number;
  person_findings?: FindingInput[];
  reason_to_write?: string;
  reason_from?: "research" | "thread";
};

type Found = Exclude<Quotation, { problem: string }>;

interface Page {
  url: string;
  text: string;
}

/**
 * The pages opened in this run, by the one form of their address. The fetch tool refuses closed sites. Should one get
 * through all the same, also by way of another address, it is no page that research can rest on.
 */
function pagesOpened(web: RunCtx["web"]): Map<string, Page> {
  const pages = new Map<string, Page>();
  const opened = [...web.fetched];
  const hidden = new Set(opened.flatMap(([url, text]) => (text && isClosed(url) ? [text] : [])));
  for (const [url, text] of opened) {
    if (isClosed(url) || hidden.has(text)) continue;
    const key = pageKey(url);
    if (/^https?:\/\//i.test(url) && (text || !pages.has(key))) pages.set(key, { url, text });
  }
  return pages;
}

/**
 * The pages as they are listed for a person. Which ones there are comes from what was opened, and only the titles from
 * the model. A page that was redirected is known under two addresses and listed once.
 */
function sourcesOf(pages: Map<string, Page>, titles: BriefInput["source_titles"]): ContentSource[] {
  const titleOf = new Map(titles.map((t) => [pageKey(t.url), t.title.replace(/\s+/g, " ").trim()]));
  const byText = new Map<string, ContentSource>();
  const sources: ContentSource[] = [];
  for (const [key, { url, text }] of pages) {
    const title = titleOf.get(key)?.slice(0, 200);
    const same = text ? byText.get(text) : undefined;
    if (same) {
      if (title && same.title === hostOf(same.url)) same.title = title;
      continue;
    }
    const source = { title: title || hostOf(url), url: directionEncoded(url) };
    sources.push(source);
    if (text) byText.set(text, source);
  }
  return sources;
}

/** The number of an ISO standard is part of its name. Names are compared by themselves. */
function withoutCertificates(text: string): string {
  let out = everyReading(text);
  for (let named = certificatesIn(out); named.size; named = certificatesIn(out))
    for (const name of named.values()) out = out.replaceAll(name, " ");
  return out;
}

/**
 * The figures of a text that stand in none of the sources, as they are written: in digits or in words, and with the
 * same currency or percent sign. A source counts as it stands and in the form that English gives its figures. A bare
 * year is no figure here. Where riyals may be seniors, a figure has to stand there in every reading.
 */
function missingFigures(statement: string, pages: string[]): string[] {
  const inDoubt = /\d\s?\p{L}*\s?sr/iu.test(latinDigits([statement, ...pages].join("\n")));
  const readings = inDoubt ? RIYALS_BEHIND : RIYALS_BEHIND.slice(0, 1);
  return [...new Set(readings.flatMap((riyals) => missingWhen(riyals, statement, pages)))];
}

function missingWhen(riyals: RegExp, statement: string, pages: string[]): string[] {
  const text = withMoneyCodes(withoutCountryOfMoney(withoutCertificates(statement)), riyals);
  const sources = pages.flatMap((page) => {
    const asWritten = withMoneyCodes(withoutCountryOfMoney(withoutCertificates(page)), riyals);
    return [asWritten, figuresInEnglish(asWritten)];
  });
  const read = sources.flatMap((s) => figuresWithUnits(everyReading(s)));
  const known = new Set([
    ...sources.flatMap((s) => figuresIn(s).map((f) => f.key)),
    ...read.map((f) => `${f.value}${f.kind === "percent" ? "%" : ""}`),
  ]);
  const missing = figuresIn(text).flatMap((f) => (known.has(f.key) ? [] : [f.raw.trim()]));
  for (const f of figuresWithUnits(everyReading(text))) {
    const alike = read.filter((r) => r.value === f.value);
    const same = alike.some((r) => r.kind === f.kind && r.currency === f.currency);
    // In "30-40%" the sign belongs to both ends, and the day of a date is read in more than one way. The other reader
    // sees to figures in digits, so here only their unit counts.
    const inDigits = /\d/.test(f.raw);
    const fine =
      f.kind === "percent"
        ? known.has(`${f.value}%`)
        : f.kind === "count" && inDigits
          ? !alike.length || alike.some((r) => r.kind === "count")
          : same;
    if (!same && !fine && !missing.some((raw) => f.raw.includes(raw))) missing.push(f.raw);
  }
  return [...new Set(missing)];
}

const CUT = {
  missing: "is not on the page",
  cut: "is cut out of a longer word or number on the page",
  denied: 'leaves out the "not", "no" or "never" in front of it on the page',
};
const COPY = {
  missing: "Copy the sentence as it stands there",
  cut: "Give the whole sentence",
  denied: "Give the whole sentence from its first word, and say in the fact what it says",
};

/** What is stored of the sentence around a quotation: the sentence, or the mark that there is more of it. */
function sentenceOf(
  found: Found,
  quote: string,
  mayKeep: (found: Found, quote: string) => boolean,
): Pick<Finding, "sentence" | "longer"> {
  if (found.shown && mayKeep(found, quote)) return { sentence: found.shown };
  return found.added.some((s) => /[\p{L}\p{N}]/u.test(s)) ? { longer: true } : {};
}

/**
 * Compares findings with the pages they name. Adds what is wrong with them to `problems`. A date is kept as far as the
 * page bears it out; `undated` gets a line on each that is not kept whole. A finding is marked when nothing on its page
 * ties it to the company: another one may have a similar name. It is kept, since the press often uses a trade name.
 * The sentence of the page is stored with it when it `mayKeep`: whoever reads the research then sees what a quotation
 * has left out, as in "failed to | open an office". Where only the quotation is stored and the sentence says more, the
 * finding is marked, and the card sends the reader to the page.
 */
function readFindings(
  given: FindingInput[],
  company: Company,
  pages: Map<string, Page>,
  web: RunCtx["web"],
  problems: string[],
  undated: string[],
  mayKeep: (found: Found, quote: string) => boolean,
): Finding[] {
  const listed = new Set([...web.found].map(pageKey));
  // A page that sent the reader on is known under both addresses, with one text.
  const ownTexts = new Set(
    [...web.fetched].flatMap(([url, text]) => (isOnSite(url, company.domain) ? [text] : [])),
  );
  const isAbout = ({ text }: Page) => !text || ownTexts.has(text) || namesCompany(text, company);
  return given.flatMap(({ fact, date, quote, url }) => {
    const about = `"${fact.trim().slice(0, 80)}"`;
    const before = problems.length;
    if (!fact.trim()) problems.push("A finding has no text");
    if (date !== null && !DATE.test(date))
      problems.push(`${about}: the date "${date}" is not written as YYYY, YYYY-MM or YYYY-MM-DD`);
    if (isClosed(url)) {
      problems.push(
        `${about} rests on ${hostOf(url)}, ${isOneOf(PRIVATE_SITES, url) ? "where people are private" : "which is closed to this research"}. Use a page of the company or of the press, or leave it out`,
      );
      return [];
    }
    const page = pages.get(pageKey(url));
    if (!page) {
      problems.push(
        `${about}: ${url} was ${listed.has(pageKey(url)) ? "only listed in search results" : "not opened"} in this run. Open it with web_fetch and read it there, or leave the finding out`,
      );
      return [];
    }
    const sentence = quoted(quote);
    if (sentence.length < MIN_QUOTE_CHARS)
      problems.push(`${about}: the quote is too short to prove it. Give the whole sentence`);
    const found = findQuote(page.text, quote);
    if (sentence.length >= MIN_QUOTE_CHARS && page.text && "problem" in found)
      problems.push(
        `${about}: its quote ${CUT[found.problem]} ${page.url}. ${COPY[found.problem]}, or leave the finding out`,
      );
    for (const figure of missingFigures(fact, [quote]))
      problems.push(`${about}: the figure "${figure}" is not in the quote you give for it`);
    const certified = certificatesIn(lawsInEnglish(quote));
    for (const [key, name] of certificatesIn(fact))
      if (!certified.has(key))
        problems.push(`${about}: "${name}" is not in the quote you give for it`);
    // The company's own name is no statement: "Sample Partners opened a depot".
    const said = fact.replaceAll(withoutLegalForm(company.name), " ");
    for (const word of unsupportedStatements(said, quote, certified.size > 0))
      problems.push(
        `${about}: it says "${word}", and the quote you give for it has no such word. Say what the sentence says, or leave the finding out`,
      );
    // One that stands elsewhere on the page belongs to something else.
    const years = yearsIn(latinDigits(quote));
    for (const year of yearsIn(fact))
      if (!years.includes(year) && dateOnPage(year, found, page.url, company) !== year)
        problems.push(
          `${about}: the page does not give the year ${year} for the sentence you quote. Give the sentence with its year, or leave the year out`,
        );
    if (problems.length > before) return [];
    // Nothing can be said about the date on a page that could not be read. The finding is marked as a whole.
    const kept = date && page.text ? dateOnPage(date, found, page.url, company) : date;
    if (kept !== date)
      undated.push(
        `${about}: the page does not bear out the date ${date}, so ${kept ? `only ${kept} was kept` : "it was saved without a date"}`,
      );
    return [
      {
        fact: fact.trim(),
        date: kept,
        quote: quote.trim(),
        ...("problem" in found ? {} : sentenceOf(found, quote, mayKeep)),
        url: directionEncoded(page.url),
        checked: page.text !== "",
        ...(isAbout(page) ? {} : { unnamed: true as const }),
      },
    ];
  });
}

/** Finds the names in a text of those on record at the company. */
async function namesOnRecord(company: Company): Promise<(text: string) => string[]> {
  const people = (await listContacts(company.id)).flatMap((k) =>
    // A company may bear the name of its founder.
    k.full_name && !namesPerson(company.name, k.full_name) ? [k.full_name] : [],
  );
  return (text) => people.filter((name) => namesPerson(text, name));
}

/**
 * What is wrong with research that names somebody on record at the company. While nobody may be looked up there, no name
 * belongs in it. Otherwise the facts about the person of the run have a field of their own, and those about colleagues
 * have none; a quote may name them, since the press often names a founder. Only names on record are known here, so the
 * rules in the prompt are needed as well.
 */
function nameProblems(
  given: BriefInput,
  named: boolean,
  namesOneOf: (text: string) => boolean,
): string[] {
  const about = (f: FindingInput) => `"${f.fact.trim().slice(0, 80)}"`;
  if (named) {
    return given.findings
      .filter((f) => namesOneOf(f.fact))
      .map(
        (f) =>
          `${about(f)} names a person. What concerns the work of the person this message is for goes into person_findings. Leave out everybody else there`,
      );
  }
  return [
    ...given.findings.flatMap((f) => [
      ...(namesOneOf(f.fact)
        ? [`${about(f)} names a person. Say what happened at the company, without names`]
        : []),
      ...(namesOneOf(f.quote)
        ? [`${about(f)}: its quote names a person. Take another sentence, or leave the finding out`]
        : []),
    ]),
    ...(namesOneOf(given.what_they_do) ? ["what_they_do names a person. Leave the name out"] : []),
  ];
}

/** An email of ours that reached them, or may have. */
const hasLeft = (e: Email) =>
  e.direction === "out" && (e.status === "sent" || (e.status === "failed" && e.sent_at !== null));

/** What earlier research for this person found: a follow-up cannot rest on it again. */
export async function toldBefore(messages: Email[]): Promise<Finding[] | null> {
  const ids = messages.filter(hasLeft).flatMap((e) => e.research_brief_id ?? []);
  const briefs = [...(await briefsByIds(ids)).values()];
  return briefs.length ? briefs.flatMap((b) => [...b.findings, ...(b.person ?? [])]) : null;
}

/** Why a follow-up has no reason yet, or null. */
async function reasonProblem(
  input: BriefInput,
  { contact, company }: { contact: Contact; company: Company },
  findings: Finding[],
): Promise<string | null> {
  if (!input.reason_to_write?.trim())
    return "There is no reason to write again. Give it in reason_to_write, or call skip";
  const messages = await thread(contact.id);
  if (input.reason_from === "thread") {
    // An absence note says nothing to us, and a message that nobody has read yet may be a no.
    const wrote = messages.some(
      (m) =>
        m.direction === "in" &&
        m.kind === "inbound" &&
        m.classification !== null &&
        !["out_of_office", "bounce"].includes(m.classification),
    );
    return wrote
      ? null
      : "They have not written anything that could be the reason. Find something new about them, or call skip";
  }
  // What nobody could compare with its page proves nothing.
  const proven = findings.filter((f) => f.checked);
  if (findings.length && !proven.length)
    return "What you found stands on pages that could not be read, so it does not count as a reason. Find it on a page with text, or call skip";
  // Nor does news that may be about another company.
  const theirs = proven.filter((f) => !f.unnamed);
  if (proven.length && !theirs.length)
    return `What you found stands on pages that do not name ${company.name}, so it does not count as a reason. Find it on a page that names them, or call skip`;
  const told = await toldBefore(messages);
  if (told) {
    const had = told.map((f) => quoted(f.quote)).filter(Boolean);
    const isNew = ({ quote }: Finding) => {
      const now = quoted(quote);
      return !had.some((h) => h.includes(now) || now.includes(h));
    };
    return theirs.some(isNew)
      ? null
      : "Everything you found was known when the last email was written. Find something that is new since then, or call skip";
  }
  const left = messages.filter(hasLeft).map((e) => day(e.sent_at ?? e.created_at));
  const last = left.sort().at(-1) ?? "";
  return theirs.some((f) => isAfter(f.date, last))
    ? null
    : `Nothing you found is dated after our last email to them (${last}). A date counts only as far as the page bears it out, and not where a nearer or an older one stands beside the quote. Find something that happened since then, with its date, or call skip`;
}

/** Everything the model wrote, without the characters that turn the direction of a text. */
const withoutMarks = <T>(value: T): T =>
  (typeof value === "string"
    ? withoutDirection(value)
    : Array.isArray(value)
      ? value.map(withoutMarks)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [
              k,
              k === "url" ? directionEncoded(String(v)) : withoutMarks(v),
            ]),
          )
        : value) as T;

/** Saves the research on one company. `subject.brief` then holds it. */
export function saveBrief(subject: Subject, settings: Settings): ToolDef {
  const { company, contact } = subject;
  const input = z.strictObject({
    ...(contact ? { contact_id: z.number() } : {}),
    ...shared,
    ...(mayLookUp(contact, settings) ? forPerson : {}),
    ...(contact && subject.step > 0 ? forFollowUp : {}),
  });
  return defineTool({
    name: "save_brief",
    description: `Saves what you found out about the company, for the person who decides${contact ? " about the message" : ""}. Each finding needs the page it stands on, opened in this run, and the sentence that states it there; both are compared with the page. When something is wrong nothing is saved and you get the list of problems back: call this again with the whole corrected research.${contact ? " A message can be saved only after this." : ""}`,
    input,
    async run(raw, ctx) {
      const given = withoutMarks(raw as BriefInput);
      if (subject.closed) throw new ToolError(subject.closed);
      if (contact && given.contact_id !== contact.id)
        throw new ToolError(`This run is for contact ${contact.id}, not ${given.contact_id}.`);
      const pages = pagesOpened(ctx.web);
      if (!pages.size) {
        throw new ToolError(
          "Not saved: no page has been opened in this run, or only one where people are private or on LinkedIn, which is closed. Open the company's website with web_fetch first, and save what you read there.",
        );
      }

      // These texts say what may be written about them. A sentence about us must not become a fact that way.
      const names = ["linwerk", ctx.settings.facts.company].map((s) =>
        fold(s).trim().toLowerCase(),
      );
      const aboutUs = (text: string) => {
        const said = fold(text).toLowerCase();
        return names.some((name) => name && said.includes(name));
      };
      const named = mayLookUp(contact, ctx.settings);
      const namesIn = await namesOnRecord(company);
      const namesOneOf = (text: string) => namesIn(text).length > 0;
      const problems: string[] = [];
      const undated: string[] = [];
      const read = (list: FindingInput[], aboutPerson: boolean) =>
        readFindings(
          list,
          company,
          pages,
          ctx.web,
          problems,
          undated,
          // What the quotation may not say does not come in with the sentence around it. The agent is told in every
          // case that the findings about the company name nobody there, and most people are not on record, so the
          // capitals tell. They miss "April Sample" at Sample Works and a name in small letters, which the record knows.
          // Only a finding about the person who is written to may bring a name with its sentence.
          ({ sentence, added }, quote) =>
            !aboutUs(sentence) &&
            (aboutPerson ||
              (namesIn(sentence).every((name) => namesPerson(quote, name)) &&
                addsNoName(added, company.name))),
        );
      const findings = read(given.findings, false);
      const person = named ? read(given.person_findings ?? [], true) : null;

      const whatTheyDo = given.what_they_do.trim();
      if (!whatTheyDo) problems.push("what_they_do is empty");
      const texts = [...pages.values()].map((p) => p.text);
      for (const figure of missingFigures(whatTheyDo, texts))
        problems.push(`The figure "${figure}" in what_they_do is on no page you opened`);
      const certificates = certificatesIn(lawsInEnglish(texts.join("\n")));
      for (const [key, name] of certificatesIn(whatTheyDo))
        if (!certificates.has(key))
          problems.push(`"${name}" in what_they_do is on no page you opened`);

      const all = [...given.findings, ...(given.person_findings ?? [])];
      if (aboutUs(whatTheyDo) || all.some((f) => aboutUs(f.fact) || aboutUs(f.quote))) {
        problems.push(
          "what_they_do and the findings are about them, so they do not name Linwerk. What Linwerk could do goes into why_fit",
        );
      }
      problems.push(...nameProblems(given, named, namesOneOf));
      const notFound = given.not_found.map((s) => s.trim()).filter(Boolean);
      if (!all.length && !notFound.length)
        problems.push("There is no finding. Say in not_found what you looked for and did not find");

      const list = (all: string[]) => [...new Set(all)].map((p) => `- ${p}`).join("\n");
      if (problems.length) {
        subject.refusals = (subject.refusals ?? 0) + 1;
        const less =
          subject.refusals < REFUSALS_BEFORE_LESS
            ? ""
            : `\nThis was refused ${subject.refusals} times, and each time costs one of the few turns of this run. Leave out the findings named above, with every figure and name that was refused, and save the rest. Research with fewer findings is good enough; a run without any saved leaves nothing.`;
        throw new ToolError(
          `Not saved. Put these right and call save_brief again with the whole research:\n${list(problems)}${less}`,
        );
      }
      // What a follow-up lacks is a reason, and leaving something out does not give it one.
      if (contact && subject.step > 0) {
        const why = await reasonProblem(given, { contact, company }, [
          ...findings,
          ...(person ?? []),
        ]);
        if (why)
          throw new ToolError(
            `Not saved. Put this right and call save_brief again with the whole research:\n${list([why])}`,
          );
      }

      const followUp = contact !== null && subject.step > 0;
      const brief = await addBrief({
        company_id: company.id,
        contact_id: contact?.id,
        run_id: ctx.runId,
        what_they_do: whatTheyDo,
        findings,
        person: person?.length ? person : null,
        why_fit: given.why_fit.trim(),
        angle: given.angle.trim(),
        not_found: notFound,
        sources: sourcesOf(pages, given.source_titles),
        reason_to_write: followUp ? given.reason_to_write!.trim() : null,
        reason_from: followUp ? given.reason_from : null,
        owner_note: subject.ownerNote,
      }).catch((err: unknown) => {
        if (!(err instanceof ErasedContact)) throw err;
        subject.closed = `${err.message}.`;
        throw new ToolError(subject.closed);
      });
      subject.brief = brief;
      ctx.bump("briefs_saved");
      const saved = [...findings, ...(person ?? [])];
      const unread = saved.filter((f) => !f.checked);
      const unnamed = saved.filter((f) => f.unnamed);
      const facts = (some: Finding[]) => some.map((f) => `"${f.fact.slice(0, 80)}"`).join(", ");
      return {
        brief_id: brief.id,
        ...(undated.length ? { dates: undated } : {}),
        ...(unread.length
          ? {
              could_not_be_checked: `The page came without text, so nobody has compared these with it. A message may not repeat their figures or certificates, because nothing supports them. Take those from a page with text, or do without: ${facts(unread)}`,
            }
          : {}),
        ...(unnamed.length
          ? {
              may_be_another_company: `These stand on pages that do not name ${company.name}. Build on them only when you know that they are about this company. A message may not repeat their figures: ${facts(unnamed)}`,
            }
          : {}),
        next: contact ? "Now write the message, or skip." : "Finish with your closing words.",
      };
    },
  });
}

/** A brief as it is given to a model: what was read, with its date and its sentence, and what was made of it. */
export function briefView(b: ResearchBrief) {
  const found = ({ fact, date, quote, url, checked, unnamed }: Finding) => ({
    fact,
    date,
    quote,
    url,
    ...(checked ? {} : { note: "The page could not be read by the check" }),
    ...(unnamed
      ? { note: "The page does not name the company, so it may be about another one" }
      : {}),
  });
  return {
    what_they_do: b.what_they_do,
    findings: b.findings.map(found),
    ...(b.person?.length ? { about_the_person: b.person.map(found) } : {}),
    why_fit: b.why_fit,
    angle: b.angle,
    not_found: b.not_found,
    ...(b.reason_to_write
      ? { reason_to_write_again: b.reason_to_write, reason_from: b.reason_from }
      : {}),
  };
}
