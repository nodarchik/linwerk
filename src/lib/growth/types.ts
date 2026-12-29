/**
 * Types shared by the growth system's server code and the admin panel. Row types keep the database's column names
 * (snake_case), so a row is used as it comes from Postgres.
 */

export const AGENT_IDS = ["scout", "outreach", "inbox", "marketing", "coach", "chief"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const REGIONS = ["EU", "UK", "US", "MENA", "OTHER"] as const;
export type Region = (typeof REGIONS)[number];

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type Autonomy = "review" | "auto";
export type Offer = "outstaffing" | "delivery" | "audit";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type RunStatus = "running" | "ok" | "error" | "stopped" | "refused";
/** The reason kept on a run that the kill switch ended. It shares the status "stopped" with the runs that met a limit. */
export const KILL_SWITCH_STOP = "Stopped by the kill switch";

export const COMPANY_STAGES = [
  "new",
  "qualified",
  "contacted",
  "engaged",
  "meeting",
  "won",
  "lost",
  "disqualified",
] as const;
export type CompanyStage = (typeof COMPANY_STAGES)[number];

export type ContactStatus =
  | "new"
  | "queued"
  | "in_sequence"
  | "replied"
  | "interested"
  | "not_interested"
  | "unsubscribed"
  | "bounced"
  | "do_not_contact"
  | "finished";

export type EmailStatus =
  | "draft"
  | "blocked"
  | "pending_approval"
  | "approved"
  | "sending"
  | "sent"
  | "failed"
  | "rejected"
  | "cancelled"
  | "bounced"
  | "received";

export const REPLY_CLASSES = [
  "interested",
  "question",
  "referral",
  "not_now",
  "not_interested",
  "unsubscribe",
  "out_of_office",
  "bounce",
  "other",
] as const;
export type ReplyClass = (typeof REPLY_CLASSES)[number];

export type ContentStatus =
  "idea" | "draft" | "pending_approval" | "approved" | "published" | "rejected" | "archived";

export interface Signal {
  type: string;
  detail: string;
  url: string | null;
  date: string | null;
}

export interface Job {
  id: number;
  agent: AgentId | "system";
  kind: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  trigger: string;
  priority: number;
  run_after: Date;
  attempts: number;
  max_attempts: number;
  locked_at: Date | null;
  last_error: string | null;
  dedupe_key: string | null;
  created_at: Date;
  finished_at: Date | null;
  /** When a tick looked at what became of a job a person had asked for. */
  settled_at: Date | null;
}

export interface Run {
  id: number;
  job_id: number | null;
  agent: AgentId;
  kind: string;
  trigger: string;
  status: RunStatus;
  model: string | null;
  /** The effort the model was asked for; null for runs from before it was recorded. */
  effort: string | null;
  title: string | null;
  summary: string | null;
  input: Record<string, unknown> | null;
  stats: Record<string, number>;
  turns: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  web_searches: number;
  cost_usd: number;
  error: string | null;
  started_at: Date;
  finished_at: Date | null;
}

export interface Step {
  id: number;
  run_id: number;
  seq: number;
  type: "model" | "tool" | "server_tool" | "guard" | "note" | "error";
  name: string | null;
  input: unknown;
  output: unknown;
  ok: boolean;
  ms: number | null;
  created_at: Date;
}

export interface Company {
  id: number;
  name: string;
  domain: string;
  website: string | null;
  country: string | null;
  /** Where the country came from: the page research read it on, "starter list", or "person" for an edit by hand. */
  country_source: string | null;
  region: Region | null;
  city: string | null;
  industry: string | null;
  size: string | null;
  /** As found by research, for example "Ltd", "LLP" or "GmbH": UK rules treat a company and a sole trader differently. */
  legal_form: string | null;
  /** The page the legal form was read on. */
  legal_form_source: string | null;
  summary: string | null;
  segment: string | null;
  signals: Signal[];
  fit_score: number | null;
  fit_reason: string | null;
  stage: CompanyStage;
  source: string | null;
  source_url: string | null;
  notes: string | null;
  /** Set when the company as a whole is not to be written to any more, because someone there asked for it. */
  outreach_stopped_at: Date | null;
  outreach_stopped_reason: string | null;
  /** When a person asked for the company to be researched again, and when that was last done. */
  research_requested_at: Date | null;
  researched_again_at: Date | null;
  /** When a person asked for a message to this company. The fit score does not hold up a company a person chose. */
  chosen_at: Date | null;
  is_demo: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface Contact {
  id: number;
  company_id: number;
  full_name: string | null;
  first_name: string | null;
  title: string | null;
  email: string | null;
  email_kind: "named" | "role" | null;
  email_source: string | null;
  email_status: "unverified" | "valid" | "risky" | "invalid" | "bounced";
  linkedin_url: string | null;
  country: string | null;
  status: ContactStatus;
  sequence_step: number;
  last_contacted_at: Date | null;
  next_step_at: Date | null;
  /** No follow-up goes to them before this: they are away, or a server sent the last email back. */
  hold_until: Date | null;
  notes: string | null;
  /** When the person's details were erased under the retention rule. */
  purged_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface GuardVerdict {
  ok: boolean;
  /** What stopped the message; empty when ok. */
  blocks: string[];
  /** Things a reviewer should look at; they do not stop the message. */
  warnings: string[];
  /** The rule that decided whether this recipient may be emailed at all. */
  policy?: string;
  /**
   * True when the text or the rule for the recipient's country asks for special care. An article or a post then waits
   * for a person, whatever the agent's autonomy. Every email waits for one anyway, so there it only marks the care.
   */
  needsReview?: boolean;
}

export interface Email {
  id: number;
  contact_id: number | null;
  company_id: number | null;
  campaign_id: number | null;
  run_id: number | null;
  direction: "out" | "in";
  kind: "sequence" | "reply" | "inbound" | "bounce" | "auto";
  step: number | null;
  variant: string | null;
  subject: string;
  body_text: string;
  /** The agent's own subject and text, before anyone edited them. */
  original_subject: string | null;
  original_body: string | null;
  /** The text as it was approved, without the footer and the AI line that sending adds to body_text. */
  approved_body: string | null;
  from_addr: string | null;
  to_addr: string | null;
  status: EmailStatus;
  /**
   * Null until approved. "person": read and approved in the admin panel; nothing else is written now. Emails sent
   * earlier may carry "bulk" (approved there with others, unread) or "auto" (approved by the agent itself).
   */
  approved_by: "person" | "auto" | "bulk" | null;
  /** How many times sending was tried. */
  attempts: number;
  guard: GuardVerdict | null;
  classification: ReplyClass | null;
  transport: string | null;
  provider_id: string | null;
  message_id: string | null;
  in_reply_to: string | null;
  reject_reason: string | null;
  error: string | null;
  send_after: Date | null;
  sent_at: Date | null;
  received_at: Date | null;
  replied_at: Date | null;
  /** When a person set a failed email aside, so that it no longer counts as waiting for them. */
  settled_at: Date | null;
  /** The research it was written with. Null for an answer without any, and for emails from before it was kept. */
  research_brief_id: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface Handoff {
  id: number;
  kind: "reply_needed" | "meeting" | "linkedin_touch" | "review" | "other";
  contact_id: number | null;
  company_id: number | null;
  email_id: number | null;
  run_id: number | null;
  title: string;
  brief: string;
  draft: string | null;
  status: "open" | "done" | "dismissed";
  /** The research a LinkedIn note was written with. */
  research_brief_id: number | null;
  /** Why a person rejected a LinkedIn note. */
  reject_reason: string | null;
  created_at: Date;
  closed_at: Date | null;
}

/** One block of a blog article: a paragraph, a heading, a list or a quote. The same model as src/data/articles.ts. */
export type ArticleBlock = string | { h: string } | { list: string[] } | { quote: string };

export interface ContentSource {
  title: string;
  url: string;
}

/** One thing read on a page before a message was written. */
export interface Finding {
  fact: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD; null when the page gives none. */
  date: string | null;
  /** The sentence on the page that says it. */
  quote: string;
  /** The whole sentence on the page around the quote, as the check found it. Absent in research saved before it was stored, and for a page that came without text. */
  sentence?: string;
  /** Set when the quote is only a part of its sentence on the page and the sentence was not stored. The card then tells the owner to read the page. */
  longer?: true;
  url: string;
  /** Whether code found the quote on the page. False for a page that came without text, such as a scanned PDF. */
  checked: boolean;
  /** Set when the page is not on the company's own site and names neither the company nor its web address. */
  unnamed?: true;
}

/**
 * What an agent found out about a company, and about a person there, before it wrote to them. A row is never changed
 * after it is saved, except to take a person out of it.
 */
export interface ResearchBrief {
  id: number;
  company_id: number;
  contact_id: number | null;
  run_id: number | null;
  what_they_do: string;
  findings: Finding[];
  /** The same about the person; null when nobody was looked up. */
  person: Finding[] | null;
  why_fit: string;
  angle: string;
  /** What was looked for and not found. */
  not_found: string[];
  /** The pages the run opened. */
  sources: ContentSource[];
  /** For a follow-up: why write again, and whether the reason comes from research or from their own words. */
  reason_to_write: string | null;
  reason_from: "research" | "thread" | null;
  /** What the person who asked wanted to say; empty when they said nothing, null when nobody asked. */
  owner_note: string | null;
  created_at: Date;
}

export interface ContentItem {
  id: number;
  run_id: number | null;
  channel: "blog" | "linkedin";
  status: ContentStatus;
  pillar: string | null;
  title: string;
  slug: string | null;
  summary: string | null;
  /** Blog: the article's blocks. LinkedIn: a single string, the post. */
  body: ArticleBlock[];
  original_body: ArticleBlock[] | null;
  tag: string | null;
  minutes: number | null;
  img: string | null;
  keyword: string | null;
  author: string | null;
  sources: ContentSource[];
  guard: GuardVerdict | null;
  external_id: string | null;
  external_url: string | null;
  metrics: Record<string, number>;
  reject_reason: string | null;
  scheduled_at: Date | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface Lesson {
  id: number;
  agent: AgentId | "all";
  scope: string;
  lesson: string;
  evidence: string;
  confidence: number;
  status: "proposed" | "active" | "retired";
  /** Why the coach wants to retire it; null when it does not. The lesson stays in force until a person decides. */
  retire_proposed: string | null;
  run_id: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface Playbook {
  id: number;
  agent: AgentId;
  version: number;
  body: string;
  change_note: string;
  /** retired: it was in force once and can be gone back to. rejected: a person turned the proposal down. */
  status: "proposed" | "active" | "retired" | "rejected";
  created_by: string;
  created_at: Date;
}

export interface Experiment {
  id: number;
  name: string;
  hypothesis: string;
  metric: string;
  variants: { key: string; description: string }[];
  status: "proposed" | "running" | "concluded" | "rejected";
  result: string | null;
  /** The conclusion the coach wants to record; null when there is none. It runs on until a person decides. */
  proposed_result: string | null;
  created_at: Date;
  concluded_at: Date | null;
}

export interface Report {
  id: number;
  run_id: number | null;
  kind: "daily" | "ask";
  title: string;
  question: string | null;
  body_md: string;
  metrics: Record<string, unknown>;
  period_start: Date | null;
  period_end: Date | null;
  emailed_at: Date | null;
  created_at: Date;
}

export interface GrowthEvent {
  id: number;
  type: string;
  agent: string | null;
  summary: string;
  ref_type: string | null;
  ref_id: number | null;
  data: Record<string, unknown>;
  created_at: Date;
}

export interface Campaign {
  id: number;
  name: string;
  segment: string;
  offer: Offer;
  brief: string;
  status: "active" | "paused";
  created_at: Date;
  updated_at: Date;
}
