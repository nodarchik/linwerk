import "server-only";
import { plural } from "@/lib/admin/format";
import { ruleFor } from "@/lib/growth/compliance-rules";
import { closedReason, usableChannel } from "@/lib/growth/compliance";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import type {
  AgentId,
  ArticleBlock,
  CompanyStage,
  ContentStatus,
  Email,
  Finding,
  GuardVerdict,
  Handoff,
  ReplyClass,
  ResearchBrief,
  RunStatus,
  Signal,
} from "@/lib/growth/types";
import { kvGet, kvSet, one, q, tx } from "./db";
import { checkRecipient, judgeStoredCopy } from "./guards";
import { composeBody, footer } from "./mail/compose";
import {
  createContent,
  editContent,
  markPublished,
  setContentStatus,
  setMetrics,
} from "./store/content";
import { addBrief, latestBrief } from "./store/briefs";
import {
  ensureCampaign,
  getCompany,
  getContact,
  setCompanyStage,
  setContactStatus,
  setEmailStatus,
  stopCompanyOutreach,
  suppress,
  upsertCompany,
  upsertContact,
} from "./store/crm";
import {
  advanceSequence,
  approveEmail,
  approveWithText,
  claimForSending,
  closeHandoff,
  createHandoff,
  createOutbound,
  markBounced,
  markCancelled,
  markFailed,
  markReplied,
  markSent,
  rejectEmail,
  saveInbound,
} from "./store/emails";
import {
  activePlaybook,
  addExperiment,
  addLesson,
  addPlaybook,
  concludeExperiment,
  proposeConclusion,
} from "./store/learning";
import { pending, totals } from "./store/metrics";
import { addReport, markEmailed } from "./store/reports";
import {
  acquireLease,
  addStep,
  createRun,
  finishRun,
  logEvent,
  releaseLease,
  saveRunProgress,
} from "./store/runs";
import { getSettings } from "./store/settings";
import { logFailure } from "./redact";

/**
 * A fictional pipeline, so that every screen of the admin panel can be seen working before the system is live.
 *
 * It follows the settings in force, as the system would: what waits for approval has passed the same checks as a real
 * draft, so that pressing Approve on it works, and people are in it only while named people are switched on.
 *
 * Every demo row says in itself that it is one (the marks below, companies.is_demo, or its link to a demo
 * company), written by the same statement that creates it. So a load that is cut off half way can still be removed
 * completely, and removal never has to guess which rows are real.
 */
const RUN_TRIGGER = "demo"; // runs.trigger
const AUTHOR = "Demo data"; // content.author
const CREATOR = "demo"; // playbooks.created_by
const SCOPE = "demo:"; // start of lessons.scope
const NOTE = "demo"; // suppressions.note
const CAMPAIGN = "Demo data:"; // start of campaigns.name
// experiments.variants[].demo, reports.metrics.demo and events.data.demo are true.

const STATE = "demo";
const MAILBOX = "rehearsal@linwerk-demo.example";
const SENDER = "Demo Sender";
const UNSUBSCRIBE = "https://linwerk-demo.example/unsubscribe/demo";
const DAY = 86_400_000;
const HOUR = 3_600_000;

interface State {
  complete: boolean;
  /** The real outreach playbook in force when the demo was loaded, put back if the demo replaced it. */
  playbook: number | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The cast. Order matters only in that the same list gives the same demo every time.

type Row = [
  name: string,
  country: string,
  city: string,
  industry: string,
  size: string,
  segment: string,
  stage: CompanyStage,
  fit: number | null,
  /** For companies written to: days since the first email. */
  first?: number,
];

// prettier-ignore
const COMPANIES: Row[] = [
  ["Northwind Example Labs", "US", "Austin", "Developer tools", "51-200", "scaleup-hiring", "won", 92, 29],
  ["Harbourline Example Systems", "AE", "Dubai", "Logistics software", "201-500", "gulf-digital", "won", 88, 27],
  ["Cobalt Example Logistics", "GB", "Leeds", "Logistics", "501-1000", "midmarket-modernisation", "meeting", 86, 24],
  ["Marigold Example Health", "US", "Boston", "Health software", "51-200", "ai-product", "meeting", 84, 20],
  ["Fernbank Example Studio", "IE", "Dublin", "Digital agency", "51-200", "agency-overflow", "meeting", 81, 16],
  ["Quillstone Example Insurance", "GB", "Bristol", "Insurance", "501-1000", "midmarket-modernisation", "lost", 72, 26],
  ["Lanternfish Example Analytics", "US", "Denver", "Data platform", "51-200", "ai-product", "engaged", 90, 22],
  ["Juniper Example Payments", "GB", "London", "Fintech", "201-500", "scaleup-hiring", "engaged", 87, 15],
  ["Verdigris Example Retail", "FR", "Lyon", "Retail", "1001-5000", "midmarket-modernisation", "engaged", 78, 12],
  ["Saltmarsh Example Partners", "IE", "Galway", "IT consultancy", "51-200", "agency-overflow", "engaged", 76, 9],
  ["Dunescape Example Fintech", "AE", "Abu Dhabi", "Fintech", "51-200", "gulf-digital", "engaged", 83, 6],
  ["Polderwerk Example Software", "BE", "Antwerp", "Software", "201-500", "ai-product", "engaged", 74, 4],
  ["Basalt Example Robotics", "US", "Pittsburgh", "Robotics", "51-200", "scaleup-hiring", "contacted", 85, 19],
  ["Kestrel Example Mobility", "US", "Chicago", "Mobility", "201-500", "scaleup-hiring", "contacted", 79, 17],
  ["Bramble Example Commerce", "US", "Portland", "E-commerce", "51-200", "ai-product", "contacted", 77, 13],
  ["Tidewater Example Digital", "GB", "Glasgow", "Digital agency", "51-200", "agency-overflow", "contacted", 75, 11],
  ["Ashgrove Example Energy", "GB", "Aberdeen", "Energy software", "201-500", "midmarket-modernisation", "contacted", 73, 10],
  ["Lumenpath Example Learning", "GB", "Manchester", "Education software", "11-50", "scaleup-hiring", "contacted", 71, 8],
  ["Copperfield Example Foods", "IE", "Cork", "Food distribution", "501-1000", "midmarket-modernisation", "contacted", 69, 7],
  ["Aubepine Example Conseil", "FR", "Nantes", "IT consultancy", "51-200", "agency-overflow", "contacted", 70, 5],
  ["Fjellbris Example Cloud", "SE", "Gothenburg", "Cloud software", "51-200", "scaleup-hiring", "contacted", 82, 4],
  ["Windmolen Example Freight", "BE", "Bruges", "Freight", "501-1000", "midmarket-modernisation", "contacted", 68, 2],
  ["Oasisline Example Property", "AE", "Sharjah", "Real estate", "201-500", "gulf-digital", "contacted", 80, 1],
  ["Hopvine Example Media", "BE", "Ghent", "Media", "51-200", "ai-product", "contacted", 66, 1],
  ["Orchard Example Robotics", "US", "Seattle", "Robotics", "51-200", "scaleup-hiring", "qualified", 89],
  ["Pennywhistle Example Labs", "GB", "Cambridge", "Biotech software", "11-50", "ai-product", "qualified", 84],
  ["Mistral Gate Example Atelier", "FR", "Paris", "Product studio", "11-50", "agency-overflow", "qualified", 76],
  ["Cipresso Example Assicura", "SI", "Koper", "Insurance", "1001-5000", "midmarket-modernisation", "qualified", 73],
  ["Kupferberg Example Werke", "DE", "Stuttgart", "Manufacturing", "1001-5000", "midmarket-modernisation", "qualified", 81],
  ["Solmar Example Logistics", "US", "San Diego", "Logistics", "201-500", "midmarket-modernisation", "qualified", 70],
  ["Palmcrest Example Pay", "SA", "Riyadh", "Fintech", "201-500", "gulf-digital", "qualified", 86],
  ["Pearlbay Example Markets", "BH", "Manama", "E-commerce", "51-200", "gulf-digital", "qualified", 72],
  ["Sprocket Example Software", "US", "Miami", "Software", "11-50", "scaleup-hiring", "new", 58],
  ["Eisvogel Example Technik", "DE", "Hamburg", "Industrial software", "201-500", "ai-product", "new", 61],
  ["Wierzba Example Software", "PL", "Wrocław", "Software house", "51-200", "agency-overflow", "new", 55],
  ["Almhof Example Digital", "AT", "Graz", "Digital agency", "11-50", "agency-overflow", "new", 49],
  ["Leiedal Example Data", "BE", "Antwerp", "Data services", "51-200", "ai-product", "new", null],
  ["Granskog Example Apps", "SE", "Uppsala", "Mobile apps", "11-50", "scaleup-hiring", "new", null],
  ["Thimble Example Ventures", "GB", "Brighton", "Venture studio", "11-50", "scaleup-hiring", "disqualified", 31],
  ["Cardonal Example Sistemas", "ES", "Bilbao", "IT services", "11-50", "agency-overflow", "disqualified", 24],
];

const FIRST_NAMES =
  "Alex Bea Cato Dara Eli Fay Gus Hana Ivo Juno Kai Lea Milo Nia Oren Pia Quin Rafe Sana Tove Uli Vera Wim Zora".split(
    " ",
  );
// Obviously made up, so that no demo person can be mistaken for a real one.
const LAST_NAMES =
  "Sample Exemplar Placeholder Mockford Demson Testwell Fictman Specimen Dummett Pretend Makebelieve Nobody Invented".split(
    " ",
  );
const TITLES = ["CTO", "VP Engineering", "Head of Engineering", "IT Director", "Head of Delivery"];

interface Prose {
  signal: (n: number) => string;
  kind: Signal["type"];
  topic: string;
  /** What happened there after the first email, and again after the second: the reason for each follow-up. */
  since: [string, string];
}

const PROSE: Record<string, Prose> = {
  "scaleup-hiring": {
    kind: "hiring",
    signal: (n) => `${3 + n} engineering roles have been open for over a month`,
    topic: "your open engineering roles",
    since: ["the same roles were advertised again", "a new head of platform was announced"],
  },
  "agency-overflow": {
    kind: "client_win",
    signal: () => `a new client programme was announced this month`,
    topic: "capacity for the new programme",
    since: [
      "a start date for the new programme was published",
      "the opening of another office was announced",
    ],
  },
  "midmarket-modernisation": {
    kind: "programme",
    signal: () => `a programme to replace core systems was made public`,
    topic: "the system replacement",
    since: [
      "a tender for the data migration was published",
      "an end date for the old system was announced",
    ],
  },
  "ai-product": {
    kind: "launch",
    signal: () => `an AI assistant was announced as a beta`,
    topic: "getting the assistant into production",
    since: [
      "a waiting list for the assistant was opened",
      "a release date for the assistant was announced",
    ],
  },
  "gulf-digital": {
    kind: "launch",
    signal: () => `a new digital platform was announced`,
    topic: "the platform launch",
    since: [
      "registration for the platform was opened",
      "the next phase of the platform was announced",
    ],
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Time

/** A moment `days` ago at a working hour, moved off the weekend, and never in the future. */
function moment(now: Date, days: number, n = 0): Date {
  const d = new Date(now.getTime() - days * DAY);
  d.setUTCHours(6 + (n % 8), (n * 13) % 60, 0, 0);
  if (d.getUTCDay() === 6) d.setTime(d.getTime() - DAY);
  if (d.getUTCDay() === 0) d.setTime(d.getTime() - 2 * DAY);
  const latest = now.getTime() - HOUR - (n % 50) * 60_000;
  return d.getTime() > latest ? new Date(latest) : d;
}

const later = (now: Date, from: Date, hours: number) =>
  new Date(Math.min(now.getTime() - 5 * 60_000, from.getTime() + hours * HOUR));

async function event(
  at: Date,
  type: string,
  summary: string,
  o: { agent?: AgentId; refType?: string; refId?: number; data?: Record<string, unknown> } = {},
) {
  await logEvent(type, summary, { ...o, data: { ...o.data, demo: true, at: at.toISOString() } });
}

// ---------------------------------------------------------------------------------------------------------------------
// Runs: two weeks of every agent at work. Written first, so that drafts, articles and reports can point at them.

type RunIds = Record<AgentId, number[]>;

const WORK: Record<
  AgentId,
  {
    kind: string;
    title: string;
    tool: string;
    stat: string;
    usd: number;
    days: (d: number) => boolean;
  }
> = {
  scout: {
    kind: "prospect",
    title: "Looking for companies",
    tool: "save_company",
    stat: "companies_added",
    usd: 0.62,
    days: () => true,
  },
  outreach: {
    kind: "draft",
    title: "Preparing a message",
    tool: "save_draft",
    stat: "drafts",
    usd: 0.31,
    days: (d) => d % 7 < 5,
  },
  inbox: {
    kind: "replies",
    title: "Reading replies",
    tool: "classify_reply",
    stat: "replies",
    usd: 0.09,
    days: () => true,
  },
  marketing: {
    kind: "write",
    title: "Writing content",
    tool: "save_content",
    stat: "pieces",
    usd: 0.54,
    days: (d) => d % 3 === 0,
  },
  coach: {
    kind: "review",
    title: "Studying results",
    tool: "add_lesson",
    stat: "lessons",
    usd: 0.27,
    days: () => true,
  },
  chief: {
    kind: "daily",
    title: "Writing the morning report",
    tool: "save_report",
    stat: "reports",
    usd: 0.14,
    days: () => true,
  },
};

const TROUBLE: Record<string, { status: RunStatus; error: string }> = {
  "inbox:5": { status: "error", error: "Demo: the model service did not answer in time." },
  "scout:8": { status: "stopped", error: "Demo: the daily budget was reached." },
  "marketing:12": { status: "refused", error: "Demo: the model declined the request." },
};

async function seedRuns(now: Date, settings: Settings): Promise<RunIds> {
  const ids: RunIds = { scout: [], outreach: [], inbox: [], marketing: [], coach: [], chief: [] };
  const times: { id: number; at: Date; seconds: number }[] = [];
  const agents = Object.keys(WORK) as AgentId[];
  for (let d = 13; d >= 0; d--) {
    for (const [a, agent] of agents.entries()) {
      const w = WORK[agent];
      if (!w.days(d)) continue;
      const n = d * 7 + a;
      // Today's runs are the last hour's: at any time of day they have already happened.
      const at = d === 0 ? new Date(now.getTime() - (60 - a * 8) * 60_000) : moment(now, d, a);
      const run = await createRun({
        agent,
        kind: w.kind,
        trigger: RUN_TRIGGER,
        model: settings.model,
        title: `${w.title} (demo)`,
        input: { demo: true },
      });
      const trouble = TROUBLE[`${agent}:${d}`];
      // A run prepares one message.
      const count = agent === "outreach" ? 1 : 1 + (n % 4);
      await addStep(run.id, 1, {
        type: "model",
        output: { text: `${w.title}: planning the work.` },
        ms: 2100 + n * 17,
      });
      await addStep(run.id, 2, {
        type: "tool",
        name: w.tool,
        input: { demo: true },
        output: { saved: count },
        ms: 40 + n,
      });
      await addStep(
        run.id,
        3,
        trouble
          ? { type: "error", output: { message: trouble.error }, ok: false }
          : { type: "model", output: { text: `Done: ${count} saved.` }, ms: 1400 + n * 11 },
      );
      await saveRunProgress(run.id, {
        turns: 2,
        inputTokens: 4200 + n * 130,
        outputTokens: 900 + n * 37,
        cacheReadTokens: 11_000 + n * 210,
        cacheWriteTokens: 1500,
        webSearches: agent === "scout" ? 6 + (n % 5) : agent === "outreach" ? 2 + (n % 3) : 0,
        costUsd: Math.round(w.usd * (80 + (n % 9) * 6)) / 100,
      });
      await finishRun(run.id, {
        status: trouble?.status ?? "ok",
        summary: trouble ? undefined : `Demo run: ${w.title.toLowerCase()}, ${count} saved.`,
        error: trouble?.error,
        stats: trouble ? {} : { [w.stat]: count },
      });
      ids[agent].push(run.id);
      times.push({ id: run.id, at, seconds: 35 + (n % 11) * 14 });
    }
  }
  const params = [times.map((t) => t.id), times.map((t) => t.at), times.map((t) => t.seconds)];
  await q(
    `update growth.runs r set started_at = t.at, finished_at = t.at + make_interval(secs => t.seconds)
     from unnest($1::int[], $2::timestamptz[], $3::int[]) as t(id, at, seconds) where r.id = t.id`,
    params,
  );
  await q(
    `update growth.steps s set created_at = t.at + make_interval(secs => s.seq * t.seconds / 3)
     from unnest($1::int[], $2::timestamptz[], $3::int[]) as t(id, at, seconds) where s.run_id = t.id`,
    params,
  );
  return ids;
}

/** The newest run of an agent that did its work, for rows that say which run made them. */
const latest = (runs: RunIds, agent: AgentId) => runs[agent][runs[agent].length - 1];

// ---------------------------------------------------------------------------------------------------------------------
// Companies and people

interface Person {
  id: number;
  name: string | null;
  first: string | null;
  title: string | null;
  email: string | null;
}

interface Firm {
  id: number;
  name: string;
  short: string;
  domain: string;
  country: string;
  city: string;
  industry: string;
  segment: string;
  stage: CompanyStage;
  signal: string;
  first?: number;
  people: Person[];
}

/** A person with an address, a person known by a profile alone, or the general mailbox of this name. */
type How = "named" | "linkedin" | "hello" | "info";

async function seedCompanies(now: Date, runs: RunIds, settings: Settings): Promise<Firm[]> {
  const firms: Firm[] = [];
  let person = 0;
  for (const [i, row] of COMPANIES.entries()) {
    const [name, country, city, industry, size, segment, planned, fit, first] = row;
    // Research on a company that nobody may write to ends there: it is set aside with the reason.
    const channel = usableChannel(country, settings);
    const stage = !channel && planned === "qualified" ? "disqualified" : planned;
    const short = name.split(" Example ")[0];
    const domain = `${name
      .toLowerCase()
      .replace(" example ", "-")
      .replace(/[^a-z-]+/g, "-")}.example`;
    const prose = PROSE[segment];
    const signal = prose.signal(i % 4);
    const found = moment(now, first === undefined ? 1 + (i % 12) : first + 2 + (i % 4), i);
    const { company } = await upsertCompany({
      name,
      domain,
      country,
      city,
      industry,
      size,
      segment,
      is_demo: true,
      summary: `A fictional ${industry.toLowerCase()} company used as demo data. In this story, ${signal}.`,
      signals: [
        {
          type: prose.kind,
          detail: signal,
          url: `https://${domain}/news`,
          date: found.toISOString().slice(0, 10),
        },
      ],
      fit_score: fit,
      fit_reason:
        fit === null
          ? null
          : channel
            ? `Demo: ${signal}, and the stack is one Linwerk works in.`
            : `Demo: set aside. ${closedReason(country, settings)}.`,
      // Without its legal form on record nobody at a British company may be emailed.
      legal_form: country === "GB" ? "Private limited company (Ltd)" : null,
      legal_form_source: country === "GB" ? `https://${domain}/legal` : null,
      source: "demo",
      source_url: `https://${domain}/about`,
    });
    await setCompanyStage(company.id, stage);
    await q(`update growth.companies set created_at = $2, updated_at = $2 where id = $1`, [
      company.id,
      found,
    ]);
    const firm: Firm = {
      id: company.id,
      name,
      short,
      domain,
      country,
      city,
      industry,
      segment,
      stage,
      signal,
      first,
      people: [],
    };
    firms.push(firm);
    if (fit !== null) {
      await event(found, "company.found", `${name} (${country}, fit ${fit}): ${signal}`, {
        agent: "scout",
        refType: "company",
        refId: company.id,
      });
    }

    // Who the scout would have saved, by the same rules: general mailboxes, and people only where they are allowed.
    const named = settings.outreach.namedContacts;
    const policy = ruleFor(country).policy;
    const two: How[] = !channel
      ? []
      : !named
        ? ["hello", "info"]
        : policy === "allow"
          ? ["named", "named"]
          : policy === "role_only"
            ? ["hello", "linkedin"]
            : ["linkedin", "linkedin"];
    const plan =
      fit === null ? [] : planned === "new" || planned === "disqualified" ? two.slice(0, 1) : two;
    for (const [k, how] of plan.entries()) {
      const n = person++;
      const given = FIRST_NAMES[n % FIRST_NAMES.length];
      const mailbox = how === "hello" || how === "info";
      const full = mailbox ? null : `${given} ${LAST_NAMES[n % LAST_NAMES.length]}`;
      const slug = full?.toLowerCase().replace(" ", ".");
      const email = how === "linkedin" ? null : `${mailbox ? how : slug}@${domain}`;
      const { contact } = await upsertContact({
        company_id: company.id,
        full_name: full,
        title: full ? TITLES[(n + k) % TITLES.length] : null,
        email,
        email_kind: email ? (mailbox ? "role" : "named") : null,
        email_source: email ? `https://${domain}/contact` : null,
        email_status: email ? "valid" : "unverified",
        linkedin_url: full
          ? `https://www.linkedin.com/in/demo-${slug!.replace(".", "-")}-${n}`
          : null,
        country,
      });
      await q(`update growth.contacts set created_at = $2, updated_at = $2 where id = $1`, [
        contact.id,
        found,
      ]);
      firm.people.push({
        id: contact.id,
        name: full,
        first: full ? given : null,
        title: contact.title,
        email,
      });
    }
  }
  // The scout's runs are the ones the companies came from.
  await q(
    `update growth.companies set source = 'demo scout run ' || $1::text where is_demo and fit_score is not null`,
    [latest(runs, "scout")],
  );
  return firms;
}

// ---------------------------------------------------------------------------------------------------------------------
// Research

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** The company whose research rests on a scanned document as well, whose text no check can read. */
const SCANNED = "Pearlbay";

/**
 * Research as the outreach agent saves it before it writes: every fact with the sentence that states it and its page.
 * `step` is the email it is for (0 is the first), and a follow-up has a reason. `at` is when the message was written.
 */
async function research(
  firm: Firm,
  who: Person,
  step: number,
  run: number,
  at: Date,
  /** What the person who asked for the message wanted to say. */
  ownerNote: string | null = null,
): Promise<ResearchBrief> {
  const site = `https://${firm.domain}`;
  const { topic, since } = PROSE[firm.segment];
  const day = (before: number) => new Date(at.getTime() - before * DAY).toISOString().slice(0, 10);
  const found = (fact: string, url: string, date: string | null, checked = true): Finding => ({
    fact: capital(fact),
    date,
    quote: `${capital(fact)}.`,
    url,
    checked,
  });
  const news = since[Math.min(step, since.length) - 1];
  const findings = news
    ? [found(news, `${site}/news/latest`, day(1))]
    : [
        found(firm.signal, `${site}/news`, day(4)),
        firm.short === SCANNED
          ? found(
              "the annual report names software as a priority",
              `${site}/report.pdf`,
              null,
              false,
            )
          : found(`the main office is in ${firm.city}`, `${site}/about`, null),
      ];
  const person =
    who.name && who.title
      ? [
          {
            fact: `${who.name} is ${who.title}`,
            date: null,
            quote: `${who.name}, ${who.title}`,
            url: `${site}/team`,
            checked: true,
          },
        ]
      : null;
  const titles: Record<string, string> = {
    [`${site}/about`]: `About ${firm.short}`,
    [`${site}/report.pdf`]: `${firm.short}: annual report`,
    [`${site}/team`]: `The team at ${firm.short}`,
  };
  const pages = [`${site}/about`, ...[...findings, ...(person ?? [])].map((f) => f.url)];
  const brief = await addBrief({
    company_id: firm.id,
    contact_id: who.id,
    run_id: run,
    what_they_do: `${firm.name} is a fictional company in ${firm.city}. Its field is ${firm.industry.toLowerCase()}.`,
    findings,
    person,
    why_fit: `Demo: senior engineers could help with ${topic}.`,
    angle: news
      ? `Say that ${news}, and ask whether help is needed now.`
      : `Start with what they made public, then offer help with ${topic}.`,
    not_found: ["Whether they work with outside engineers today", "Who decides about it"],
    sources: [...new Set(pages)].map((url) => ({
      title: titles[url] ?? `News from ${firm.short}`,
      url,
    })),
    reason_to_write: news ? `Since the last email, ${news}.` : null,
    reason_from: news ? "research" : null,
    owner_note: ownerNote,
  });
  await q(`update growth.research_briefs set created_at = $2 where id = $1`, [
    brief.id,
    new Date(at.getTime() - 5 * 60_000),
  ]);
  return brief;
}

// ---------------------------------------------------------------------------------------------------------------------
// Email

/** What the checks say about an email as it is stored: the same two that a real draft and its approval go through. */
async function judge(email: Email, settings: Settings): Promise<GuardVerdict> {
  const contact = (await getContact(email.contact_id!))!;
  const company = (await getCompany(email.company_id!))!;
  const [recipient, copy] = await Promise.all([
    checkRecipient({ contact, company }, email.step ?? 0, settings, {
      isReply: email.kind === "reply",
    }),
    judgeStoredCopy(email, { contact, company }, settings),
  ]);
  return {
    ...recipient,
    ok: recipient.ok && copy.ok,
    blocks: [...recipient.blocks, ...copy.blocks],
    warnings: [...recipient.warnings, ...copy.warnings],
  };
}

const VARIANTS = ["signal-first", "offer-first"];

const QUESTION = "Would a 20-minute call next week be useful?";

function copy(firm: Firm, who: Person, step: number, variant: string) {
  const hello = who.first ? `Hi ${who.first},` : "Hello,";
  const { topic, since } = PROSE[firm.segment];
  const subject = step === 0 ? `${firm.short}: ${topic}` : `Re: ${firm.short}: ${topic}`;
  const saw = `I read that ${firm.signal} at ${firm.short}.`;
  const offer =
    "Linwerk is a software engineering company in Tbilisi (UTC+4). Senior engineers join your team within weeks, each starts with a trial period on the terms in the contract, and there is no recruitment fee.";
  const body = [
    hello,
    step === 0
      ? variant === "offer-first"
        ? `${offer}\n\n${saw}`
        : `${saw} That usually means a roadmap waiting on people.\n\n${offer}`
      : step === 1
        ? `I read that ${since[0]} at ${firm.short}, so I am coming back to ${topic}. We can send matched CVs within two business days, so you could compare them with the candidates you already have.`
        : `I read that ${since[1]} at ${firm.short}. This is my last note on ${topic}. If the timing is wrong, a short "later" is enough and I will not write again before then.`,
    ...(step === 2 ? [] : [QUESTION]),
  ].join("\n\n");
  return { subject, body };
}

interface Draft {
  firm: Firm;
  who: Person;
  campaign: number;
  run: number;
  step: number | null;
  status: "pending_approval" | "blocked" | "approved";
  subject: string;
  body: string;
  variant?: string | null;
  kind?: "sequence" | "reply";
  inReplyTo?: string | null;
  sendAfter?: Date | null;
  /** Set when a person asked for this message: what they wanted to say. */
  ownerNote?: string;
  /** A draft from before research was asked for. It waits and cannot be approved. */
  unresearched?: true;
  settings: Settings;
}

/** Stores a draft with what the checks say about it. One that is approved was approved by a person. */
async function draft(d: Draft, at: Date) {
  const approved = d.status === "approved";
  // No research is done for an answer. It is written with the newest there is.
  const brief = d.unresearched
    ? null
    : d.kind === "reply"
      ? await latestBrief(d.firm.id, d.who.id)
      : await research(d.firm, d.who, d.step ?? 0, d.run, at, d.ownerNote);
  const email = await createOutbound({
    contact_id: d.who.id,
    company_id: d.firm.id,
    campaign_id: d.campaign,
    run_id: d.run,
    kind: d.kind,
    step: d.step,
    variant: d.variant ?? null,
    subject: d.subject,
    body_text: d.body,
    to_addr: d.who.email!,
    status: d.status === "approved" ? "pending_approval" : d.status,
    research_brief_id: brief?.id ?? null,
    guard: { ok: true, blocks: [], warnings: [] },
    in_reply_to: d.inReplyTo,
    send_after: d.sendAfter,
  });
  const guard = await judge(email, d.settings);
  if (approved) await approveEmail(email.id, d.sendAfter ?? null);
  await q(
    `update growth.emails set guard = $3::jsonb, created_at = $2, updated_at = $2 where id = $1`,
    [email.id, at, JSON.stringify(guard)],
  );
  return { ...email, guard };
}

/** A draft that was approved and left: the same calls the sender makes, then moved into the past. */
async function send(d: Draft, at: Date) {
  const email = await draft({ ...d, status: "approved" }, new Date(at.getTime() - 3 * HOUR));
  const messageId = `<demo-${email.id}@linwerk-demo.example>`;
  // What leaves is the approved text with the footer.
  const sender = { ...d.settings.sender, name: d.settings.sender.name || SENDER };
  const foot = footer(
    { ...d.settings, sender },
    (await getContact(d.who.id))!,
    d.firm,
    UNSUBSCRIBE,
    email.kind,
  );
  const body = composeBody(email.body_text, foot);
  await markSent(email.id, { from: MAILBOX, transport: "demo", messageId, body });
  await q(`update growth.emails set sent_at = $2, updated_at = $2 where id = $1`, [email.id, at]);
  await event(
    at,
    "email.sent",
    `${d.kind === "reply" ? "Reply" : `Email ${(d.step ?? 0) + 1}`} to ${d.who.name ?? d.who.email} at ${d.firm.name}`,
    {
      agent: "outreach",
      refType: "email",
      refId: email.id,
      data: { mode: "demo" },
    },
  );
  return { id: email.id, messageId, at };
}

interface Reply {
  class: ReplyClass;
  /** The touch it answers. */
  after: number;
  text: string;
  /** What Linwerk wrote back, already sent. */
  answered?: string;
  /** An answer the inbox agent has drafted. */
  answer?: { status: "pending_approval" | "approved"; text: string };
}

/** Keyed by the company's short name; the first person there is the one who answers. */
const REPLIES: Record<string, Reply> = {
  Northwind: {
    class: "interested",
    after: 1,
    text: "This is well timed. We have two backend roles we cannot fill. Can we talk this week?",
    answered: "Gladly. Tell me two times that suit you and I will arrange the call.",
  },
  Harbourline: {
    class: "interested",
    after: 0,
    text: "Interested. Send me what a trial would look like.",
    answered:
      "Each engineer starts with a trial period on the terms set out in the contract. Shall we go through them on a call?",
  },
  Cobalt: {
    class: "interested",
    after: 1,
    text: "We are planning the warehouse system replacement now. A call would help. Thursday afternoon?",
    answered: "Thursday afternoon works. I will send an invitation.",
  },
  Marigold: {
    class: "interested",
    after: 0,
    text: "Yes, let us talk. Our beta has slipped twice.",
  },
  Fernbank: {
    class: "interested",
    after: 2,
    text: "Later than I meant to reply, but we did win more than we can staff. Can we meet?",
  },
  Quillstone: {
    class: "not_interested",
    after: 1,
    text: "We have decided to keep this in house. Please do not write to our company again.",
  },
  Lanternfish: {
    class: "question",
    after: 0,
    text: "Do your engineers work US hours at all? We need some overlap.",
    answer: {
      status: "pending_approval",
      text: "We are based in Tbilisi, at UTC+4. A colleague will confirm what overlap is possible for your team.",
    },
  },
  Juniper: {
    class: "question",
    after: 1,
    text: "What does the warranty cover on a fixed-price build?",
    answer: {
      status: "approved",
      text: "Delivered projects carry a 90-day warranty after launch, during which defects are fixed at no charge.",
    },
  },
  Verdigris: {
    class: "referral",
    after: 0,
    text: "This belongs to our IT director. I have forwarded your note.",
  },
  Saltmarsh: { class: "not_now", after: 1, text: "Not this quarter. Try again in the spring." },
  Dunescape: {
    class: "interested",
    after: 0,
    text: "We launch in ten weeks and are short of two engineers. What can you start?",
    answer: {
      status: "pending_approval",
      text: "Matched CVs within two business days, and engineers working in two weeks. Could we have a short call first?",
    },
  },
  Polderwerk: { class: "other", after: 0, text: "Received. Who gave you this address?" },
  Basalt: {
    class: "not_interested",
    after: 0,
    text: "No thank you, we are not working with outside teams.",
  },
  Kestrel: { class: "unsubscribe", after: 0, text: "Unsubscribe" },
  Tidewater: {
    class: "out_of_office",
    after: 0,
    text: "I am out of the office until Monday and will read your message then.",
  },
};

/** First emails that the recipient's server sent back. */
const BOUNCED = new Set(["Bramble", "Ashgrove", "Copperfield"]);

async function answer(
  now: Date,
  firm: Firm,
  who: Person,
  r: Reply,
  to: { id: number; messageId: string; at: Date },
  d: Omit<Draft, "status" | "subject" | "body" | "step">,
) {
  const at = later(now, to.at, 22);
  const subject = `Re: ${firm.short}: ${PROSE[firm.segment].topic}`;
  const auto = r.class === "out_of_office";
  const inbound = await saveInbound({
    contact_id: who.id,
    company_id: firm.id,
    kind: auto ? "auto" : "inbound",
    subject,
    body_text: r.text,
    from_addr: who.email!,
    to_addr: MAILBOX,
    message_id: `<demo-reply-${to.id}@${firm.domain}>`,
    in_reply_to: to.messageId,
    classification: r.class,
    received_at: at,
  });
  if (!inbound) return;
  await q(`update growth.emails set created_at = $2, updated_at = $2 where id = $1`, [
    inbound.id,
    at,
  ]);
  await event(
    at,
    "reply.received",
    `${who.name ?? who.email} at ${firm.name}: ${r.class.replaceAll("_", " ")}`,
    {
      agent: "inbox",
      refType: "email",
      refId: inbound.id,
    },
  );
  if (auto) return; // an out-of-office note does not stop the follow-ups

  await markReplied(to.id);
  await q(`update growth.emails set replied_at = $2, updated_at = $2 where id = $1`, [to.id, at]);
  await setContactStatus(
    who.id,
    r.class === "interested" || r.class === "not_interested"
      ? r.class
      : r.class === "unsubscribe"
        ? "unsubscribed"
        : "replied",
  );
  // The day to come back to them, as the inbox agent notes it: the view "Come back later" lists it.
  if (r.class === "not_now")
    await q(`update growth.contacts set next_step_at = $2 where id = $1`, [
      who.id,
      new Date(now.getTime() + 80 * DAY),
    ]);
  if (r.class === "unsubscribe") {
    await suppress("email", who.email!, "unsubscribed", NOTE);
    await q(`update growth.suppressions set created_at = $2 where value = $1`, [who.email, at]);
  }
  // Whoever speaks for the company like this ends it for everybody there.
  if (firm.short === "Quillstone")
    await stopCompanyOutreach(firm.id, "Demo: they asked us not to write to the company again");
  const response: Draft = {
    ...d,
    kind: "reply",
    step: null,
    variant: null,
    status: r.answer?.status ?? "approved",
    subject,
    body: `${who.first ? `Hi ${who.first},` : "Hello,"}\n\n${r.answer?.text ?? r.answered}`,
    inReplyTo: inbound.message_id,
  };
  if (r.answered) await send(response, later(now, at, 3));
  else if (r.answer) await draft(response, later(now, at, 1));
}

/** Companies whose second address is kept for an example in seedQueue. */
const QUEUED = new Set(["Lumenpath", "Aubepine"]);

/** The conversations already under way, with their replies, bounces and the follow-ups now waiting. */
async function seedSequences(
  now: Date,
  firms: Firm[],
  campaigns: Map<string, number>,
  run: number,
  settings: Settings,
) {
  const days = settings.outreach.sequenceDays;
  let n = 0;
  for (const [i, firm] of firms.entries()) {
    if (firm.first === undefined) continue;
    // Where nobody has answered, a second address is written to as well, two days after the first: an answer from one
    // of them would have stopped the other.
    const both =
      [undefined, "out_of_office"].includes(REPLIES[firm.short]?.class) && !QUEUED.has(firm.short);
    const people = firm.people.filter((p) => p.email).slice(0, both ? 2 : 1);
    for (const [k, who] of people.entries()) {
      const started = Math.max(1, firm.first - k * 2);
      const reply = k === 0 ? REPLIES[firm.short] : undefined;
      const bounced = k === 0 && BOUNCED.has(firm.short);
      // An out-of-office note does not stop the follow-ups; any other answer does, and so does a bounce.
      const stopsAt = bounced
        ? 0
        : reply && reply.class !== "out_of_office"
          ? reply.after
          : days.length - 1;
      const variant = VARIANTS[(i + k) % VARIANTS.length];
      const base = { firm, who, campaign: campaigns.get(firm.segment)!, run, variant, settings };
      const sent: Awaited<ReturnType<typeof send>>[] = [];

      for (let step = 0; step <= stopsAt; step++) {
        const ago = started - days[step];
        const { subject, body } = copy(firm, who, step, variant);
        const message: Draft = { ...base, step, subject, body, status: "approved" };
        if (ago < 1) {
          // The next touch is due: it waits for a person, as a new one would.
          await draft({ ...message, status: "pending_approval" }, moment(now, 0, n++));
          break;
        }
        const out = await send(message, moment(now, ago, n++));
        sent.push(out);
        const gap = step + 1 < days.length ? days[step + 1] - days[step] : null;
        const next = gap === null ? null : new Date(out.at.getTime() + gap * DAY);
        await advanceSequence(who.id, step, next);
        await q(
          `update growth.contacts set last_contacted_at = $2, updated_at = $2 where id = $1`,
          [who.id, out.at],
        );
      }

      const to = sent[reply ? Math.min(reply.after, sent.length - 1) : 0];
      if (bounced && to) {
        const at = later(now, to.at, 1);
        await markBounced(to.id);
        await saveInbound({
          contact_id: who.id,
          company_id: firm.id,
          kind: "bounce",
          subject: "Undeliverable",
          body_text: "Demo delivery failure notice: the mailbox does not exist.",
          from_addr: `mailer-daemon@${firm.domain}`,
          to_addr: MAILBOX,
          message_id: `<demo-bounce-${to.id}@${firm.domain}>`,
          in_reply_to: to.messageId,
          classification: "bounce",
          received_at: at,
        });
        await setEmailStatus(who.id, "bounced");
        await suppress("email", who.email!, "bounced", NOTE);
        await q(`update growth.suppressions set created_at = $2 where value = $1`, [who.email, at]);
        await setContactStatus(who.id, "bounced");
        await event(at, "contact.bounced", `An address at ${firm.name} bounced`, {
          refType: "contact",
          refId: who.id,
        });
      } else if (reply && to) {
        await answer(now, firm, who, reply, to, base);
      }
    }
  }
}

/** One example of every state an unsent email can be in. */
async function seedQueue(
  now: Date,
  firms: Firm[],
  campaigns: Map<string, number>,
  run: number,
  settings: Settings,
) {
  const byShort = new Map(firms.map((f) => [f.short, f]));
  const make = async (
    short: string,
    person: number,
    status: Draft["status"],
    o: { extra?: string; sendAfter?: Date; ownerNote?: string; unresearched?: true } = {},
  ) => {
    const firm = byShort.get(short)!;
    const who = firm.people.filter((p) => p.email)[person];
    const variant = VARIANTS[person % VARIANTS.length];
    const { subject, body } = copy(firm, who, 0, variant);
    return draft(
      {
        firm,
        who,
        campaign: campaigns.get(firm.segment)!,
        run,
        step: 0,
        status,
        subject,
        body: o.extra ? body.replace(QUESTION, `${o.extra}\n\n${QUESTION}`) : body,
        variant,
        sendAfter: o.sendAfter,
        ownerNote: o.ownerNote,
        unresearched: o.unresearched,
        settings,
      },
      moment(now, 0, person),
    );
  };
  const tomorrow = new Date(now.getTime() + DAY);

  await make("Orchard", 0, "pending_approval");
  // One from before research was asked for.
  await make("Orchard", 1, "pending_approval", { unresearched: true });
  // One that a person asked for.
  await make("Solmar", 0, "pending_approval", {
    ownerNote: "Ask whether a short call next week suits them.",
  });
  const solmar = byShort.get("Solmar")!;
  await q(`update growth.companies set chosen_at = $2 where id = $1`, [solmar.id, moment(now, 0)]);
  await event(moment(now, 0), "company.chosen", `A message to ${solmar.name} was asked for`, {
    refType: "company",
    refId: solmar.id,
  });
  await make("Pearlbay", 0, "pending_approval");
  // The finder was not sure of this address, which is what the warning on the draft is about.
  const unsure = byShort.get("Pennywhistle")!.people[0];
  await setEmailStatus(unsure.id, "risky");
  await make("Pennywhistle", 0, "pending_approval");
  await make("Pennywhistle", 1, "blocked", { extra: "We have 150+ engineers ready to start." });
  await make("Mistral Gate", 0, "approved", { sendAfter: tomorrow });
  const refused = await make("Mistral Gate", 1, "pending_approval");
  await rejectEmail(refused.id, "Demo: too generic, say what they announced.");

  const failed = await make("Lumenpath", 1, "approved");
  await claimForSending(failed.id);
  await markFailed(failed.id, "Demo: the mail server refused the connection.");
  const sending = await make("Aubepine", 1, "approved");
  await claimForSending(sending.id);
  const cancelled = await make("Cobalt", 1, "approved");
  await markCancelled(cancelled.id, "A colleague replied first");

  // A person's correction, which is what the coach learns from.
  const { id, subject, body_text: body, guard } = await make("Cipresso", 0, "pending_approval");
  const corrected = body.replace(QUESTION, "Is it worth 20 minutes next week?");
  await approveWithText(
    id,
    { subject, body },
    { subject, body: corrected, guard, sendAfter: tomorrow },
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Handoffs, stages reached

async function seedHandoffs(now: Date, firms: Firm[], run: number, settings: Settings) {
  const byShort = new Map(firms.map((f) => [f.short, f]));
  const hand = async (
    short: string,
    kind: Handoff["kind"],
    title: string,
    ago: number,
    o: {
      brief?: string;
      draft?: string;
      close?: "done" | "dismissed";
      person?: number;
      researched?: true;
    } = {},
  ) => {
    const firm = byShort.get(short)!;
    const who = firm.people[o.person ?? 0];
    const reply = await one<{ id: number }>(
      `select id from growth.emails where contact_id = $1 and direction = 'in' order by id desc limit 1`,
      [who.id],
    );
    const brief = o.researched ? await research(firm, who, 0, run, moment(now, ago)) : null;
    const handoff = await createHandoff({
      kind,
      contact_id: who.id,
      company_id: firm.id,
      email_id: reply?.id ?? null,
      title,
      brief: o.brief ?? `${firm.name}: ${firm.signal}. A demo entry.`,
      draft: o.draft,
      research_brief_id: brief?.id ?? null,
    });
    const at = moment(now, ago, handoff.id);
    if (o.close) await closeHandoff(handoff.id, o.close);
    await q(
      `update growth.handoffs set created_at = $2, closed_at = case when closed_at is null then null else $3::timestamptz end
       where id = $1`,
      [handoff.id, at, later(now, at, 26)],
    );
    await event(at, "handoff.created", title, {
      agent: "inbox",
      refType: "handoff",
      refId: handoff.id,
    });
  };

  await hand("Cobalt", "meeting", "Arrange the Thursday call with Cobalt", 2);
  await hand("Marigold", "reply_needed", "Marigold wants to talk: answer today", 1);
  await hand("Fernbank", "meeting", "Fernbank asks to meet", 1);
  await hand("Polderwerk", "other", "Polderwerk asks where we got their address", 1, {
    brief: "Tell them the address is published on their contact page, and offer to remove it.",
  });
  await hand(
    "Pennywhistle",
    "review",
    "A draft to Pennywhistle was blocked by the claim check",
    0,
    {
      person: 1,
    },
  );
  // Where email is not allowed a person can still ask to connect, once people may be recorded at all.
  for (const short of settings.outreach.namedContacts ? ["Kupferberg", "Palmcrest"] : []) {
    const who = byShort.get(short)!.people[0];
    await hand(short, "linkedin_touch", `LinkedIn note to ${who.name}`, 3, {
      draft: `Hi ${who.first}, I saw the news from ${short} and would be glad to connect.`,
      researched: true,
    });
  }
  await hand("Northwind", "meeting", "First call with Northwind", 18, { close: "done" });
  await hand("Harbourline", "reply_needed", "Harbourline asked about the trial", 20, {
    close: "done",
  });
  await hand("Windmolen", "review", "Check the research on Windmolen before the next email", 6, {
    close: "dismissed",
  });

  for (const firm of firms) {
    if (firm.stage !== "meeting" && firm.stage !== "won") continue;
    const reached = firm.stage === "won" ? ["meeting", "won"] : ["meeting"];
    for (const [k, stage] of reached.entries()) {
      await event(
        moment(now, Math.max(1, firm.first! - 12 - k * 6), firm.id),
        "company.stage",
        `${firm.name} is now "${stage}"`,
        {
          refType: "company",
          refId: firm.id,
          data: { stage },
        },
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Content

/** Long enough for the checks an article has to pass, or the panel would say "Stopped by a rule" about every piece. */
const article = (opening: string): ArticleBlock[] => [
  opening,
  "This is demo text. It stands where a real article would, so that the list, the preview and the editor can be seen working. Nobody can publish it, and it goes away with the rest of the demo data.",
  { h: "What to decide first" },
  "Most work goes wrong before it starts. Two people leave the same meeting with two different ideas of what was agreed, and nobody notices until something is shown. The cure is dull and cheap: write down what will be different when the work is done, in words that somebody outside the room can check. If that sentence is hard to write, the work is not ready to begin.",
  "Then decide who may say yes. A piece of work with three owners has none, and every question about it goes round in a circle. One person takes the decision, the others are asked, and all of them know which is which. It helps to agree on the day when the decision falls as well, because a question without a date is answered last.",
  { list: ["Who owns the outcome.", "What a good first month looks like.", "When to stop."] },
  { h: "Start with the part you know least about" },
  "It is tempting to begin with what is easy, because it shows progress. The risk stays where it was. Begin with the part that could change the plan: the old system nobody has opened for years, the data that comes from somebody else, the step that people do by hand and have never described. A few days there say more than a long estimate.",
  "Keep that first step small enough to throw away. Its purpose is an answer and not a product. When the answer is no, you have lost days and kept the budget. When it is yes, you know what the next step has to look like, and you can describe it to the people who will pay for it.",
  { quote: "A trial should answer one question you actually have." },
  { h: "Show the work every week" },
  "A report says that things are going well. A thing that runs shows whether they are. Ask for something you can open yourself, each week, on the same day, even when it is ugly. You will see misunderstandings while they are still cheap, and the people who build it will learn what you care about from what you look at first.",
  "Write down what surprised you, on both sides. A short list of surprises is worth more at the end of the month than a long list of finished tasks, because it tells you where the next ones will come from. If there were none at all, somebody is being polite.",
  { h: "Agree on how it ends" },
  "Every piece of work ends, and the end is easier to discuss at the start. Say what is handed over, in which form, and who will be able to work on it a year from now. Ask somebody who was not involved to follow the instructions on a clean machine. What they stumble over is the real list of open points.",
  "Decide in the same way what would make you stop early. It sounds unfriendly and it is the opposite. Two sides who know the conditions can talk about them calmly, and nobody has to pretend that a plan still holds when both can see that it does not.",
  { h: "Where to go from here" },
  "Take one piece of work that is about to begin and write the answers down before the first call: the change you want to see, the person who decides, the part you know least about, and the point at which you would stop. It fits on half a page. It makes the call shorter and the decision easier, and it gives everybody something to come back to when the plan has to change.",
  "Then keep the page. Read it again when the work is finished and mark what you would write differently today. After two or three rounds you will have a list of your own questions, and it will suit you better than any list from an article.",
];

const post = (opening: string) =>
  [
    `${opening}.`,
    "This is a demo post. It stands where a real one would, so that the list, the preview and the editor can be seen working. Nobody can publish it, and it goes away with the rest of the demo data.",
    "One habit that costs nothing: before the first call, write down what should be different when the work is done, and who decides whether it is. Half a page is enough.",
  ].join("\n\n");

interface Piece {
  channel: "blog" | "linkedin";
  status: ContentStatus;
  pillar: string;
  title: string;
  /** Days ago it was written. */
  age: number;
}

// prettier-ignore
const CONTENT: Piece[] = [
  { channel: "blog", status: "idea", pillar: "buyer-guides", title: "What to ask before you hand over a codebase", age: 1 },
  { channel: "blog", status: "draft", pillar: "delivery-craft", title: "Why estimates drift, and what discovery is for", age: 1 },
  { channel: "blog", status: "pending_approval", pillar: "ai-in-production", title: "Evaluating an AI feature before users do", age: 2 },
  { channel: "blog", status: "approved", pillar: "hiring-economics", title: "What a trial month should prove", age: 4 },
  { channel: "blog", status: "published", pillar: "delivery-craft", title: "Replacing a legacy system one seam at a time", age: 9 },
  { channel: "blog", status: "published", pillar: "buyer-guides", title: "Fixed price or time and materials", age: 23 },
  { channel: "blog", status: "rejected", pillar: "hiring-economics", title: "Ten reasons to outsource", age: 12 },
  { channel: "blog", status: "archived", pillar: "ai-in-production", title: "An early note on coding assistants", age: 28 },
  { channel: "linkedin", status: "idea", pillar: "buyer-guides", title: "The contract clause about code ownership", age: 0 },
  { channel: "linkedin", status: "draft", pillar: "delivery-craft", title: "A handover is a feature", age: 1 },
  { channel: "linkedin", status: "pending_approval", pillar: "hiring-economics", title: "Time to productivity, not time to hire", age: 1 },
  { channel: "linkedin", status: "pending_approval", pillar: "ai-in-production", title: "Review is where AI saves or costs time", age: 0 },
  { channel: "linkedin", status: "approved", pillar: "buyer-guides", title: "Questions worth asking on a first call", age: 2 },
  { channel: "linkedin", status: "published", pillar: "delivery-craft", title: "What we write down on day one", age: 3 },
  { channel: "linkedin", status: "published", pillar: "hiring-economics", title: "The notice period nobody plans for", age: 8 },
  { channel: "linkedin", status: "published", pillar: "ai-in-production", title: "Measure the cost of each answer", age: 15 },
  { channel: "linkedin", status: "published", pillar: "buyer-guides", title: "Ask to meet the engineers", age: 21 },
  { channel: "linkedin", status: "rejected", pillar: "delivery-craft", title: "Agile is dead", age: 6 },
  { channel: "linkedin", status: "archived", pillar: "buyer-guides", title: "A note we did not need", age: 26 },
];

const slugOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-");

async function seedContent(now: Date, run: number) {
  for (const [i, piece] of CONTENT.entries()) {
    const blog = piece.channel === "blog";
    const summary = `Demo ${blog ? "article" : "post"}: ${piece.title.toLowerCase()}. A real summary stands here.`;
    const written = moment(now, piece.age, i);
    const published = piece.status === "published";
    const approved = piece.status === "approved";
    const unpublished = approved || ["idea", "draft", "pending_approval"].includes(piece.status);
    const item = await createContent({
      run_id: run,
      channel: piece.channel,
      // A published piece passes through "approved", as a real one does.
      status: published
        ? "approved"
        : piece.status === "rejected" || piece.status === "archived"
          ? "draft"
          : piece.status,
      pillar: piece.pillar,
      title: piece.title,
      // The checks ask for a slug. A published one has none: the public blog shows published articles that have one, and
      // demo text must never appear there. (The queries for the blog and the publisher leave out the demo's author too.)
      slug: blog && unpublished ? `demo-${slugOf(piece.title)}` : null,
      summary,
      // An idea has no text yet: that is what tells it from a piece.
      body:
        piece.status === "idea"
          ? []
          : blog
            ? article(`${piece.title}: the short version for a busy buyer.`)
            : [post(piece.title)],
      tag: blog ? "Demo" : null,
      minutes: blog ? 4 + (i % 3) : null,
      author: AUTHOR,
      sources: blog ? [{ title: "Demo source", url: "https://research.example/notes" }] : [],
      guard: {
        ok: true,
        blocks: [],
        warnings:
          piece.status === "pending_approval" ? ["Demo: what the checks notice is shown here"] : [],
      },
      // Far ahead, so that a demo piece someone approves while looking around is not due and cannot be posted.
      scheduled_at: unpublished ? new Date(now.getTime() + 90 * DAY) : null,
    });
    if (approved && blog) {
      await editContent(item.id, {
        title: piece.title,
        summary,
        body: article(
          "A person rewrote this opening before approving it. That edit is what the coach reads.",
        ),
        guard: item.guard!,
      });
    }
    if (piece.status === "rejected") {
      await setContentStatus(item.id, "rejected", { reason: "Demo: this is not how we talk." });
    }
    if (piece.status === "archived") await setContentStatus(item.id, "archived");
    let at = written;
    if (published) {
      await markPublished(item.id, {
        externalId: blog ? null : `demo-post-${item.id}`,
        externalUrl: blog ? null : `https://social.example/demo-post-${item.id}`,
      });
      at = later(now, written, 20);
      await setMetrics(
        item.id,
        blog
          ? { views: 40 + piece.age * 11 }
          : {
              impressions: 300 + piece.age * 70,
              reactions: 6 + (i % 7),
              comments: i % 3,
              clicks: 4 + (i % 5),
            },
      );
      await event(at, "content.published", `Published: ${piece.title}`, {
        agent: "marketing",
        refType: "content",
        refId: item.id,
      });
    }
    await q(
      `update growth.content set created_at = $2, updated_at = $3, published_at = case when published_at is null then null else $3::timestamptz end
       where id = $1`,
      [item.id, written, at],
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// What the coach has learned

async function seedLearning(now: Date, run: number, realPlaybook: number | null) {
  type Lesson = [
    AgentId | "all",
    string,
    string,
    string,
    number,
    "proposed" | "active" | "retired",
  ];
  // prettier-ignore
  const lessons: Lesson[] = [
    ["outreach", "openings", "Open with the thing they announced, in one sentence.", "Demo: signal-first drew more replies than offer-first.", 0.8, "active"],
    ["outreach", "length", "Keep the first email under 120 words.", "Demo: shorter drafts were edited less.", 0.7, "active"],
    ["inbox", "questions", "Answer the question first, then propose the call.", "Demo: the team reordered two drafts.", 0.65, "active"],
    ["all", "tone", "Say what happens next, with a day.", "Demo: rejected drafts often ended vaguely.", 0.6, "active"],
    ["outreach", "gulf", "For Gulf companies, mention the shared working hours early.", "Demo: two warm replies asked about hours.", 0.55, "proposed"],
    ["marketing", "linkedin", "Posts that start with a concrete mistake are read further.", "Demo: impressions on four posts.", 0.5, "proposed"],
    ["scout", "fit", "An engineering role open for 30 days is a stronger signal than a funding round.", "Demo: reply rates by signal.", 0.45, "proposed"],
    ["outreach", "calls", "Offer two specific time slots.", "Demo: no measurable difference.", 0.3, "retired"],
  ];
  for (const [i, [agent, scope, lesson, evidence, confidence, status]] of lessons.entries()) {
    const row = await addLesson({
      agent,
      scope: `${SCOPE} ${scope}`,
      lesson,
      evidence,
      confidence,
      status,
      run_id: run,
    });
    await q(`update growth.lessons set created_at = $2, updated_at = $2 where id = $1`, [
      row.id,
      moment(now, 1 + i, i),
    ]);
  }

  // A real playbook in force stays in force: then the demo adds only an old version and a proposal.
  const versions = [
    {
      body: "Demo playbook. Lead with the offer, then the reason for writing.",
      change_note: "Demo: first version",
      activate: realPlaybook === null,
      ago: 20,
    },
    {
      body: "Demo playbook. Lead with what they announced, in one sentence. Then the offer. End with one question.",
      change_note: "Demo: lead with the signal",
      activate: false,
      ago: 1,
    },
  ];
  for (const [i, v] of versions.entries()) {
    const row = await addPlaybook({ agent: "outreach", created_by: CREATOR, ...v });
    await q(`update growth.playbooks set created_at = $2 where id = $1`, [
      row.id,
      moment(now, v.ago, i),
    ]);
    if (i === 0 && !v.activate)
      await q(`update growth.playbooks set status = 'retired' where id = $1`, [row.id]);
  }

  const running = await addExperiment({
    name: "Demo: how the first email opens",
    hypothesis:
      "Opening with their announcement draws more positive replies than opening with the offer.",
    metric: "positive_reply_rate",
    variants: VARIANTS.map((key) => ({
      key,
      description: `The ${key.replace("-", " ")} opening`,
      demo: true,
    })),
  });
  const concluded = await addExperiment({
    name: "Demo: question or statement as a subject",
    hypothesis: "A question in the subject line draws more replies.",
    metric: "reply_rate",
    variants: ["question", "statement"].map((key) => ({
      key,
      description: `A ${key}`,
      demo: true,
    })),
  });
  await concludeExperiment(concluded.id, "Demo: no clear difference; keeping statements.");
  const proposed = await addExperiment({
    name: "Demo: how the first email closes",
    hypothesis: "Offering to send matched CVs draws more answers than asking for a call.",
    metric: "reply_rate",
    variants: ["cvs", "call"].map((key) => ({
      key,
      description:
        key === "cvs" ? "Closes with the offer of CVs" : "Closes with the question about a call",
      demo: true,
    })),
    status: "proposed",
  });
  await q(`update growth.experiments set created_at = $2 where id = $1`, [
    proposed.id,
    moment(now, 1),
  ]);
  await proposeConclusion(
    running.id,
    "Demo: no clear difference so far; stop here and keep opening with the announcement.",
  );
  await q(`update growth.experiments set created_at = $2 where id = $1`, [
    running.id,
    moment(now, 8),
  ]);
  await q(`update growth.experiments set created_at = $2, concluded_at = $3 where id = $1`, [
    concluded.id,
    moment(now, 27),
    moment(now, 10),
  ]);
}

/** Written last, so that the figures in them are the ones the other screens show. */
async function seedReports(now: Date, run: number, timezone: string) {
  const stamp = (id: number, at: Date) =>
    q(`update growth.reports set created_at = $2 where id = $1`, [id, at]);
  const waiting = await pending();
  for (let ago = 2; ago >= 0; ago--) {
    // 04:00 UTC is the morning in Tbilisi; today's is written just now if that has not come yet.
    const at = new Date(now.getTime() - ago * DAY);
    at.setUTCHours(4, 0, 0, 0);
    if (at.getTime() > now.getTime()) at.setTime(now.getTime() - 60_000);
    // As the chief does: a report covers the local day before the one it is written on.
    const period = (await one<{ from: Date; to: Date; day: string }>(
      `select (d - interval '1 day') at time zone $2 as "from", d at time zone $2 as "to",
         to_char(d, 'YYYY-MM-DD') as day
       from (select date_trunc('day', $1::timestamptz at time zone $2) as d) x`,
      [at, timezone],
    ))!;
    const t = await totals(period.from, period.to);
    const report = await addReport({
      run_id: run,
      kind: "daily",
      title: `Demo morning report, ${period.day}`,
      body_md: [
        "This report is demo data.",
        `## Yesterday\n- ${plural(t.sent, "email", "emails")} sent, ${plural(t.replied, "reply", "replies")}, ${t.positive} of them positive\n- ${plural(t.companies, "company", "companies")} added\n- $${t.spend.toFixed(2)} spent on the model`,
        "## Needs you\n- Drafts are waiting for approval.\n- Warm replies are waiting for an answer.",
      ].join("\n\n"),
      // The same figures, under the same names, as the chief keeps on a real report.
      metrics: {
        companies: t.companies,
        sent: t.sent,
        replied: t.replied,
        positive: t.positive,
        bounced: t.bounced,
        meetings: t.meetings,
        failed_runs: t.failedRuns,
        spend: Math.round(t.spend * 100) / 100,
        waiting:
          waiting.emails + waiting.content + waiting.handoffs + waiting.lessons + waiting.playbooks,
        demo: true,
      },
      period_start: period.from,
      period_end: period.to,
    });
    if (ago > 0) await markEmailed(report.id);
    await stamp(report.id, at);
    if (ago > 0)
      await q(`update growth.reports set emailed_at = $2 where id = $1`, [report.id, at]);
  }
  const answerRow = await addReport({
    run_id: run,
    kind: "ask",
    title: "Which segment answers best?",
    question: "Which segment answers best so far?",
    body_md:
      "Demo answer. Compare positive replies by segment on the results page: with this few sends, treat the order as a hint and not a finding.",
    metrics: { demo: true },
  });
  await stamp(answerRow.id, moment(now, 3, 5));
}

// ---------------------------------------------------------------------------------------------------------------------

async function seed(now: Date, playbook: number | null, settings: Settings) {
  const runs = await seedRuns(now, settings);
  const firms = await seedCompanies(now, runs, settings);
  const campaigns = new Map<string, number>();
  for (const segment of settings.segments) {
    const campaign = await ensureCampaign(
      segment.key,
      segment.offer,
      `${CAMPAIGN} ${segment.name}`,
    );
    campaigns.set(segment.key, campaign.id);
  }
  await seedSequences(now, firms, campaigns, latest(runs, "outreach"), settings);
  await seedQueue(now, firms, campaigns, latest(runs, "outreach"), settings);
  await seedHandoffs(now, firms, latest(runs, "outreach"), settings);
  await seedContent(now, latest(runs, "marketing"));
  await seedLearning(now, latest(runs, "coach"), playbook);
  await q(
    `update growth.events set created_at = (data->>'at')::timestamptz where data->>'demo' = 'true'`,
  );
  await seedReports(now, latest(runs, "chief"), settings.timezone);
  return firms.length;
}

/** Deletes every demo row in one transaction, so a failure leaves the demo whole and it can be removed again. */
async function remove() {
  const state = await kvGet<State>(STATE);
  await tx(async (db) => {
    const ids = async (sql: string, params: unknown[] = []) =>
      (await db.query<{ id: number }>(sql, params)).rows.map((r) => r.id);

    const companies = await ids(`select id from growth.companies where is_demo`);
    const contacts = await ids(`select id from growth.contacts where company_id = any($1)`, [
      companies,
    ]);
    // What each kind of event points at, gathered before anything is gone.
    const gone: Record<string, number[]> = {
      company: companies,
      contact: contacts,
      email: await ids(
        `select id from growth.emails where company_id = any($1) or contact_id = any($2)`,
        [companies, contacts],
      ),
      handoff: await ids(
        `select id from growth.handoffs where company_id = any($1) or contact_id = any($2)`,
        [companies, contacts],
      ),
      run: await ids(`select id from growth.runs where trigger = $1`, [RUN_TRIGGER]),
      content: await ids(`select id from growth.content where author = $1`, [AUTHOR]),
      lesson: await ids(`select id from growth.lessons where starts_with(scope, $1)`, [SCOPE]),
      playbook: await ids(`select id from growth.playbooks where created_by = $1`, [CREATOR]),
      experiment: await ids(
        `select id from growth.experiments where variants @> '[{"demo": true}]'`,
      ),
      report: await ids(`select id from growth.reports where metrics->>'demo' = 'true'`),
    };

    await db.query(`delete from growth.events where data->>'demo' = 'true'`);
    for (const [type, list] of Object.entries(gone)) {
      await db.query(`delete from growth.events where ref_type = $1 and ref_id = any($2)`, [
        type,
        list,
      ]);
    }
    // Includes what a person did to demo people while looking around, such as unsubscribing one.
    await db.query(
      `delete from growth.suppressions s where s.note = $1 or exists (
         select 1 from growth.companies c where c.is_demo
           and c.domain = case s.kind when 'domain' then s.value else split_part(s.value, '@', 2) end)`,
      [NOTE],
    );
    const drop = (table: string, list: number[]) =>
      db.query(`delete from growth.${table} where id = any($1)`, [list]);
    await drop("handoffs", gone.handoff);
    await drop("emails", gone.email);
    await drop("contacts", contacts);
    await drop("companies", companies); // the research on them goes with them
    await drop("content", gone.content);
    await drop("reports", gone.report);
    await drop("lessons", gone.lesson);
    await drop("playbooks", gone.playbook);
    await drop("experiments", gone.experiment);
    await drop("runs", gone.run); // steps go with them
    await db.query(
      `delete from growth.campaigns c where starts_with(c.name, $1)
         and not exists (select 1 from growth.emails e where e.campaign_id = c.id)`,
      [CAMPAIGN],
    );
    if (state?.playbook) {
      await db.query(
        `update growth.playbooks p set status = 'active' where p.id = $1 and not exists (
           select 1 from growth.playbooks o where o.agent = p.agent and o.status = 'active')`,
        [state.playbook],
      );
    }
    await db.query(`delete from growth.kv where key = $1`, [STATE]);
  });
}

/**
 * The settings the demo is built with: those in force, but with the segments and regions its cast comes from. With
 * one of these switched off, whole screens would be empty.
 */
async function demoSettings(): Promise<Settings> {
  const settings = await getSettings();
  const { segments, regions } = DEFAULT_SETTINGS;
  return { ...settings, segments, regions: { ...settings.regions, ...regions } };
}

/** One load or removal at a time: a double click must not build the demo twice over itself. */
async function alone<T>(fn: () => Promise<T>): Promise<T> {
  const token = await acquireLease(STATE, 300);
  if (!token) {
    throw new Error("Demo data is already being loaded or removed. Try again in a minute.");
  }
  try {
    return await fn();
  } finally {
    await releaseLease(STATE, token);
  }
}

/** True from the first row of a load until the last is removed: the orchestrator stands still while it is. */
export async function hasDemoData(): Promise<boolean> {
  const row = await one<{ yes: boolean }>(
    `select exists (select 1 from growth.companies where is_demo)
       or exists (select 1 from growth.kv where key = $1) as yes`,
    [STATE],
  );
  return row!.yes;
}

/** Fills an empty pipeline with the demo. Does nothing when it is already there. */
export function loadDemoData(): Promise<{ companies: number }> {
  return alone(async () => {
    const real = await one(`select 1 from growth.companies where not is_demo limit 1`);
    if (real) {
      throw new Error(
        "There are real companies in the pipeline, so demo data cannot be loaded next to them.",
      );
    }
    const state = await kvGet<State>(STATE);
    if (state?.complete) {
      const row = await one<{ n: number }>(
        `select count(*)::int as n from growth.companies where is_demo`,
      );
      return { companies: row!.n };
    }
    // A load that was cut off is cleared away first.
    if (state) await remove();

    const playbook = (await activePlaybook("outreach"))?.id ?? null;
    await kvSet(STATE, { complete: false, playbook } satisfies State);
    try {
      const companies = await seed(new Date(), playbook, await demoSettings());
      await kvSet(STATE, { complete: true, playbook } satisfies State);
      return { companies };
    } catch (err) {
      await remove().catch((cleanup) =>
        logFailure("[growth] removing half-loaded demo data failed", cleanup),
      );
      throw err;
    }
  });
}

/** Removes the demo and nothing else. Safe when there is none. */
export function clearDemoData(): Promise<void> {
  return alone(remove);
}
