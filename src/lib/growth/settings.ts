import type { AgentId, Autonomy, Effort, Offer, Region } from "./types";

/**
 * Everything a person can tune about the growth system. The values live in one JSON row (growth.settings, key
 * "main") merged over DEFAULT_SETTINGS, so a new field gets its default without a migration. Secrets are never here:
 * API keys and mailbox passwords are environment variables.
 */

export interface AgentSettings {
  enabled: boolean;
  /**
   * review: every outward action waits for a person. auto: it goes out when the guards pass. The agents in
   * ALWAYS_REVIEWED are on review whatever is stored.
   */
  autonomy: Autonomy;
  /** A model for this agent only; null uses the default model. */
  model: string | null;
  effort: Effort | null;
}

/** A group of companies the scout looks for and the offer they are approached with. */
export interface Segment {
  key: string;
  name: string;
  enabled: boolean;
  offer: Offer;
  regions: Region[];
  /** Who the buyer is and how to recognise the company. */
  description: string;
  /** Job titles that own the decision. */
  titles: string[];
  /** Public events that say the company may need engineers now. */
  signals: string[];
  /** What to lead with. */
  angle: string;
}

export interface Pillar {
  key: string;
  name: string;
  description: string;
}

/** What the agents may say about Linwerk. Anything not here is not a fact they can use. */
export interface FactSheet {
  company: string;
  oneLiner: string;
  location: string;
  offers: { key: Offer; name: string; pitch: string }[];
  /** Statements an agent may make in an email, a post or an article. */
  approvedClaims: string[];
  /**
   * Statements that were taken off the website, or that nobody has confirmed. An agent must not make them until a
   * person has confirmed them and moved them up.
   */
  unverifiedClaims: string[];
  /**
   * Words and names that must never appear in outbound copy. A space in one also finds a hyphen, but not the other way
   * round: "risk free" finds "risk-free" too, and "lock-in" leaves "you can lock in the date" alone.
   */
  forbiddenTerms: string[];
  stack: string[];
  /** Where a prospect can book a call; empty when there is none. */
  calendarUrl: string;
}

export interface ModelPrice {
  /** US dollars per million tokens. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The dearer rate card of a model whose price depends on the prompt: it applies above `tokens` of prompt. */
  above?: { tokens: number; input: number; output: number; cacheRead: number; cacheWrite: number };
}

export interface Settings {
  /** Stops every agent run and every send at once. */
  killSwitch: boolean;
  model: string;
  effort: Effort;
  /** Model spend allowed per UTC day; when it is reached the agents wait for the next day. */
  dailyBudgetUsd: number;
  /** IANA time zone the reports and the schedule are read in. */
  timezone: string;
  agents: Record<AgentId, AgentSettings>;
  sender: {
    name: string;
    title: string;
    company: string;
    /** A real postal address, in every commercial email: CAN-SPAM requires it, and it identifies the sender elsewhere. */
    postalAddress: string;
    website: string;
    /**
     * Which emails open with a line that says an AI assistant wrote them (EU AI Act, article 50). auto_only: those no
     * person approved. always: every email. never: none, a choice to take to a lawyer first.
     */
    aiDisclosure: "auto_only" | "always" | "never";
    /**
     * The sentence in the footer of first emails and follow-ups that says the message is commercial; {company} stands
     * for the company's name. Empty leaves it out. Answers to people who wrote to us never carry it.
     */
    commercialLine: string;
  };
  sending: {
    /** off: approved emails wait. dry_run: they are marked sent without leaving (for a rehearsal). live: they go out. */
    mode: "off" | "dry_run" | "live";
    /** Emails per mailbox per day once the warm-up is over. */
    dailyCapPerMailbox: number;
    /** The cap of the first week; it grows by warmupWeeklyStep each week until dailyCapPerMailbox. */
    warmupStartCap: number;
    warmupWeeklyStep: number;
    /** ISO date before which no mailbox begins its warm-up. Each mailbox counts from its own first live send. */
    warmupStartedAt: string | null;
    maxPerCompanyDomainPerDay: number;
    /** Hours of the recipient's local day between which an email may arrive. */
    windowStartHour: number;
    windowEndHour: number;
    weekdaysOnly: boolean;
    /** Seconds between two sends from one mailbox. */
    minGapSeconds: number;
    /** The site the unsubscribe link points to. Use the outreach domain once it is added to the Vercel project. */
    publicBaseUrl: string;
    /** Bounce rate over the last 7 days above which sending pauses itself. */
    pauseAtBounceRate: number;
  };
  regions: Record<Region, boolean>;
  segments: Segment[];
  scout: {
    companiesPerRun: number;
    runsPerDay: number;
    /** A company below this fit score is kept but never contacted. */
    minFitScore: number;
  };
  outreach: {
    /**
     * Whether named people may be researched, stored and written to. Off: only companies' general mailboxes are.
     * Georgia's Law on Personal Data Protection (article 12) requires consent for direct marketing to a natural
     * person whatever the source of the data, and it appears to cover a Georgian company wherever the recipient
     * lives. Turn it on only after a Georgian lawyer has confirmed that it may be; the country rules then decide.
     */
    namedContacts: boolean;
    /** Messages prepared by the timetable on a working day, 0 to 5. 0: only when a person asks for one. */
    preparedPerDay: number;
    /** Day offsets of the touches of one sequence, counted in days after the first email. */
    sequenceDays: number[];
    maxContactsPerCompany: number;
    /** Run the second-model review of every draft. */
    llmReview: boolean;
  };
  marketing: {
    blogPerWeek: number;
    linkedinPerWeek: number;
    pillars: Pillar[];
    /** Who the LinkedIn posts are written for: the company page, or a named person's profile. */
    linkedinVoice: string;
  };
  report: {
    /** Local hour (in `timezone`) the morning report is written. */
    hour: number;
    email: boolean;
    /** Empty uses the recipients of the website forms. */
    recipients: string[];
  };
  /** When personal details are erased. The page /privacy/prospects states these periods: change both together. */
  retention: {
    /** Days after a person was stored, when nobody has written to them. */
    neverContactedDays: number;
    /**
     * Days after the last message with a person who never answered, or who objected. Below 60 it counts as 60, because
     * opt-out links must work that long.
     */
    noResponseDays: number;
    /** Days after the last message with a person who answered and with whom nothing is open. */
    answeredDays: number;
    /** Days the agents' work records are kept in full: steps, the text of runs, finished jobs and events. */
    traceDays: number;
  };
  facts: FactSheet;
  prices: Record<string, ModelPrice>;
  webSearchUsdPer1000: number;
}

const agent = (autonomy: Autonomy = "review"): AgentSettings => ({
  enabled: true,
  autonomy,
  model: null,
  effort: null,
});

/**
 * An angle is what the writer leads with, so it may only use what the fact sheet below states: the approved claims,
 * the offers and the stack. The reviewer refuses anything else, and a draft that follows its own angle is blocked.
 */
export const DEFAULT_SEGMENTS: Segment[] = [
  {
    key: "scaleup-hiring",
    name: "Funded scale-ups hiring engineers",
    enabled: true,
    offer: "outstaffing",
    regions: ["EU", "UK", "US"],
    description:
      "Venture-backed product companies with roughly 30 to 500 staff whose roadmap is ahead of their hiring. They have engineering roles open for weeks, a stack Linwerk works in, and a leader who owns delivery dates.",
    titles: ["CTO", "VP Engineering", "Head of Engineering", "Engineering Director", "Co-founder"],
    signals: [
      "Funding round announced in the last 6 months",
      "Three or more engineering roles open, or one open for over 30 days",
      "A new CTO or VP Engineering in the last 90 days",
      "A public launch date, migration or new product line",
    ],
    angle:
      "Senior engineers inside their team in two weeks, with a trial period and no recruitment fee, while the permanent hires are still being interviewed.",
  },
  {
    key: "agency-overflow",
    name: "Agencies and consultancies short of capacity",
    enabled: true,
    offer: "outstaffing",
    regions: ["EU", "UK", "US"],
    description:
      "Digital agencies, product studios and IT consultancies with 20 to 300 staff that win more work than their bench can staff, and place engineers with their own clients under their own name.",
    titles: ["Managing Director", "CEO", "Delivery Director", "Head of Delivery", "CTO", "COO"],
    signals: [
      "A newly announced client or framework win",
      "Open roles for contractors or freelancers",
      "Case studies in a stack Linwerk works in",
    ],
    angle:
      "Vetted senior engineers who work under the agency's own management, with matched CVs in two business days and no recruitment fee, so it can say yes to the next project without hiring ahead of revenue.",
  },
  {
    key: "midmarket-modernisation",
    name: "Mid-market companies replacing old systems",
    enabled: true,
    offer: "delivery",
    regions: ["EU", "UK", "US"],
    description:
      "Established companies with 200 to 2,000 staff in finance, insurance, logistics, retail, manufacturing and healthcare whose core systems are old and whose in-house IT team is small.",
    titles: ["CIO", "CTO", "IT Director", "Head of Digital", "Chief Digital Officer", "COO"],
    signals: [
      "A digital transformation, ERP, e-commerce or cloud migration programme made public",
      "A new CIO or Head of Digital",
      "Job posts that mention legacy systems, migration or modernisation",
    ],
    angle:
      "A fixed-price or time-and-materials build with a 90-day warranty after launch, starting with one to two weeks of discovery; or an architecture and code audit first.",
  },
  {
    key: "ai-product",
    name: "Teams shipping AI features",
    enabled: true,
    offer: "delivery",
    regions: ["EU", "UK", "US", "MENA"],
    description:
      "Software companies and enterprises that have promised an AI feature (assistants, agents, retrieval, document processing) and lack engineers who have put one into production.",
    titles: ["CTO", "CPO", "Head of AI", "Head of Data", "VP Engineering"],
    signals: [
      "An AI feature or assistant announced or in beta",
      "Open roles for ML, LLM or AI engineers",
      "A leader writing publicly about evaluation, cost or reliability of AI features",
    ],
    angle:
      "The AI feature built end to end: discovery of one to two weeks, then a fixed-price or time-and-materials build with a 90-day warranty after launch, on a stack that includes PyTorch, LLMs and agents. Or a code audit first, with a written report in two weeks after the repository is shared.",
  },
  {
    key: "gulf-digital",
    name: "Gulf companies in digital programmes",
    enabled: true,
    offer: "delivery",
    // Which Gulf countries may be emailed is decided in compliance-rules.ts; the description has to agree with it.
    regions: ["MENA"],
    description:
      "Companies in the United Arab Emirates and Bahrain (fintech, e-commerce, logistics, real estate, government-linked) running digital programmes on tight national timelines, close to Tbilisi's time zone. They are written to at the general mailbox they publish. Saudi Arabia and Qatar are closed to unsolicited email: a company there can only be reached by a LinkedIn note that a teammate sends, and only while named contacts are switched on.",
    titles: ["CTO", "Chief Digital Officer", "Head of IT", "Head of Engineering", "Founder"],
    signals: [
      "A new platform, app or licence announced",
      "Funding or expansion into another Gulf market",
      "Engineering roles open for weeks",
    ],
    angle:
      "A team in Tbilisi, at UTC+4 like the UAE, that plans, builds and runs the whole product: a quote within two business days, discovery of one to two weeks, and a 90-day warranty after launch.",
  },
];

export const DEFAULT_PILLARS: Pillar[] = [
  {
    key: "hiring-economics",
    name: "The real cost and speed of engineering capacity",
    description:
      "Honest numbers and trade-offs between hiring, freelancers, agencies and an embedded team: time to productivity, notice periods, what a trial should prove.",
  },
  {
    key: "delivery-craft",
    name: "How senior teams actually deliver",
    description:
      "Field notes on estimates, discovery, migrations, legacy replacement, handovers and warranties, written from the work.",
  },
  {
    key: "ai-in-production",
    name: "Building with AI in production",
    description:
      "What it takes to ship AI features and to use AI in the engineering process: evaluation, cost, review, where it helps and where it does not.",
  },
  {
    key: "buyer-guides",
    name: "Guides for the buyer",
    description:
      "Plain answers to what a CTO or founder searches before choosing a partner: contracts, IP, security questions, pricing models, how to run a trial, how to audit a codebase.",
  },
];

export const DEFAULT_SETTINGS: Settings = {
  // Shipped stopped: a new installation runs no agent and sends nothing until a person releases the switch in Settings.
  // The schedule that drives the agents can start with a deployment, before anybody has opened the panel.
  killSwitch: true,
  model: "claude-opus-5-6",
  effort: "medium",
  dailyBudgetUsd: 25,
  timezone: "Asia/Tbilisi",
  agents: {
    scout: agent("auto"),
    outreach: agent("review"),
    inbox: agent("review"),
    marketing: agent("review"),
    coach: agent("review"),
    chief: agent("auto"),
  },
  sender: {
    name: "",
    title: "",
    company: "Linwerk",
    postalAddress: "",
    website: "https://linwerk.com",
    aiDisclosure: "auto_only",
    commercialLine: "This is a business enquiry from {company}; you can opt out below.",
  },
  sending: {
    mode: "off",
    dailyCapPerMailbox: 30,
    warmupStartCap: 5,
    warmupWeeklyStep: 5,
    warmupStartedAt: null,
    maxPerCompanyDomainPerDay: 1,
    windowStartHour: 8,
    windowEndHour: 16,
    weekdaysOnly: true,
    minGapSeconds: 240,
    publicBaseUrl: "https://linwerk.com",
    pauseAtBounceRate: 0.03,
  },
  regions: { EU: true, UK: true, US: true, MENA: true, OTHER: false },
  segments: DEFAULT_SEGMENTS,
  scout: { companiesPerRun: 6, runsPerDay: 4, minFitScore: 65 },
  outreach: {
    namedContacts: false,
    preparedPerDay: 3,
    sequenceDays: [0, 4, 10],
    maxContactsPerCompany: 2,
    llmReview: true,
  },
  marketing: {
    blogPerWeek: 1,
    linkedinPerWeek: 3,
    pillars: DEFAULT_PILLARS,
    linkedinVoice: "the Linwerk company page",
  },
  report: { hour: 8, email: true, recipients: [] },
  retention: { neverContactedDays: 30, noResponseDays: 365, answeredDays: 730, traceDays: 90 },
  facts: {
    company: "Linwerk",
    oneLiner:
      "A software engineering company in Tbilisi, Georgia. Senior engineers join a client's team within weeks, or Linwerk plans, builds and runs the whole product.",
    location: "Tbilisi, Georgia (UTC+4)",
    offers: [
      {
        key: "outstaffing",
        name: "Engineers in your team",
        pitch:
          "Vetted senior engineers who work under the client's management. Matched CVs in two business days, working in two weeks. Each engineer starts with a trial period on the terms set out in the contract. No recruitment fee.",
      },
      {
        key: "delivery",
        name: "A product built end to end",
        pitch:
          "Discovery of one to two weeks, then a fixed-price or time-and-materials build. Delivered work carries a 90-day warranty after launch, during which defects are fixed at no charge.",
      },
      {
        key: "audit",
        name: "Consulting and audit",
        pitch:
          "An architecture review or code audit with a written report in two weeks after the repository is shared.",
      },
    ],
    approvedClaims: [
      "Senior engineers join the client's team within weeks.",
      "Matched CVs within two business days; engineers working in two weeks.",
      "Each engineer starts with a trial period, on the terms set out in the contract.",
      "There is no recruitment fee.",
      "Delivered projects carry a 90-day warranty after launch.",
      "A quote for a project within two business days.",
      "A code audit report in two weeks after the repository is shared.",
      "Linwerk is based in Tbilisi, Georgia, at UTC+4.",
    ],
    unverifiedClaims: [
      "Founded in 2021",
      "150+ specialists",
      "300 projects delivered",
      "80 clients in 20+ countries",
      "95% client retention",
      "70% senior engineers",
      "ISO 27001, SOC 2 Type II, ISO 9001 and Cyber Essentials certifications",
      "AWS, Google Cloud, Microsoft and Shopify partnerships",
      "Clutch and GoodFirms awards",
      "Awwwards",
      "The Manifest",
      "Work for LVMH group brands (Bulgari (Bvlgari), Dior, Hennessy, Louis Vuitton, Moët & Chandon, Sephora, TAG Heuer, Tiffany & Co.)",
      // In small letters on purpose: a capitalised word of a claim here counts as a name the agents may not use.
      "8% annual staff turnover",
      "40+ experts in one industry",
      "risk-free trial",
      "code and intellectual property are the client’s from day one",
      "no lock-in",
    ],
    forbiddenTerms: [
      "guarantee",
      "guaranteed",
      "cheapest",
      "best in class",
      "world class",
      "rockstar",
      "ninja",
      "synergy",
      "risk free",
      "lock-in",
    ],
    stack: [
      "React, Next.js, TypeScript",
      "Node.js, Go, Java and Spring",
      "PostgreSQL, Kafka",
      "Swift, Kotlin, React Native",
      "AWS, Google Cloud, Kubernetes, Terraform",
      "PyTorch, LLMs and agents",
      "Spark, dbt",
      "Playwright, Cypress",
    ],
    calendarUrl: "",
  },
  prices: {
    "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
    "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
    // Never chosen here, but the API may answer with one of these two when the model asked for declines.
    "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    "claude-haiku-5-5": {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
      above: { tokens: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
    },
  },
  webSearchUsdPer1000: 10,
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Lays `over` on `base`: objects merge key by key, everything else (arrays included) is replaced. */
export function mergeSettings<T>(base: T, over: unknown): T {
  if (!isObject(base) || !isObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    out[k] = k in base ? mergeSettings((base as Record<string, unknown>)[k], v) : v;
  }
  return out as T;
}

/** The agents that write to people outside. A person reads every message of theirs, and no setting changes that. */
export const ALWAYS_REVIEWED: AgentId[] = ["outreach", "inbox"];

/** The most messages the timetable prepares on one day. */
export const MAX_PREPARED_PER_DAY = 5;

/**
 * The settings in force: the defaults with the stored changes laid over them. A stored value that would let a message
 * leave unread does not count, wherever it came from: an older version of the system, or a backup.
 */
export function settingsInForce(stored: unknown): Settings {
  const s = mergeSettings(DEFAULT_SETTINGS, stored);
  const agents = { ...s.agents };
  for (const id of ALWAYS_REVIEWED) agents[id] = { ...agents[id], autonomy: "review" };
  const perDay = s.outreach.preparedPerDay;
  const preparedPerDay = Number.isFinite(perDay)
    ? Math.min(MAX_PREPARED_PER_DAY, Math.max(0, Math.round(perDay)))
    : DEFAULT_SETTINGS.outreach.preparedPerDay;
  return { ...s, agents, outreach: { ...s.outreach, preparedPerDay } };
}

export const AGENT_LABELS: Record<AgentId, { name: string; role: string }> = {
  scout: { name: "Scout", role: "Finds companies that fit and the people to talk to" },
  outreach: {
    name: "Outreach",
    role: "Researches a company, then prepares a message for you to read",
  },
  inbox: { name: "Inbox", role: "Reads replies, answers and hands warm leads to you" },
  marketing: { name: "Marketing", role: "Plans and writes the blog and LinkedIn" },
  coach: { name: "Coach", role: "Studies results every night and improves the others" },
  chief: { name: "Chief of staff", role: "Writes the morning report and answers your questions" },
};
