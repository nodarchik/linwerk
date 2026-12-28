import type { Settings } from "@/lib/growth/settings";
import {
  KILL_SWITCH_STOP,
  type Campaign,
  type CompanyStage,
  type Contact,
  type ContactStatus,
  type ContentStatus,
  type Email,
  type EmailStatus,
  type Experiment,
  type Handoff,
  type JobStatus,
  type Lesson,
  type Playbook,
  type ReplyClass,
  type RunStatus,
} from "@/lib/growth/types";

/**
 * Every status in the growth system, as a label and a tone. The tones mean the same on every screen:
 * neutral: nothing to do, waiting or over. info: under way. success: went well. warning: a person should look or act.
 * danger: failed or refused.
 */
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export interface Status {
  label: string;
  tone: Tone;
}

const s = (label: string, tone: Tone): Status => ({ label, tone });

const email: Record<EmailStatus, Status> = {
  draft: s("Draft", "neutral"),
  blocked: s("Blocked", "danger"),
  pending_approval: s("Needs approval", "warning"),
  approved: s("Scheduled", "info"),
  sending: s("Sending", "info"),
  sent: s("Sent", "success"),
  failed: s("Failed", "danger"),
  rejected: s("Rejected", "neutral"),
  cancelled: s("Cancelled", "neutral"),
  bounced: s("Bounced", "danger"),
  received: s("Received", "info"),
};

/** Who approved an email. Now only a person can; the other two stand on emails from before that rule. */
const approval: Record<NonNullable<Email["approved_by"]>, Status> = {
  person: s("Approved by a person", "success"),
  bulk: s("Approved together with others, unread", "warning"),
  auto: s("Approved by the checks alone", "neutral"),
};

const contact: Record<ContactStatus, Status> = {
  new: s("New", "neutral"),
  queued: s("Queued", "neutral"),
  in_sequence: s("Follow-ups running", "info"),
  replied: s("Replied", "info"),
  interested: s("Interested", "success"),
  not_interested: s("Not interested", "neutral"),
  unsubscribed: s("Unsubscribed", "neutral"),
  bounced: s("Bounced", "danger"),
  do_not_contact: s("Do not contact", "danger"),
  finished: s("Follow-ups over", "neutral"),
};

/** Whether an address can be written to. */
const address: Record<Contact["email_status"], Status> = {
  unverified: s("Not verified", "neutral"),
  valid: s("Verified", "success"),
  risky: s("Risky", "warning"),
  invalid: s("Invalid", "danger"),
  bounced: s("Bounced", "danger"),
};

const company: Record<CompanyStage, Status> = {
  new: s("New", "neutral"),
  qualified: s("Qualified", "info"),
  contacted: s("Contacted", "info"),
  engaged: s("Engaged", "info"),
  meeting: s("Meeting", "success"),
  won: s("Won", "success"),
  lost: s("Lost", "neutral"),
  disqualified: s("Not a fit", "neutral"),
};

const content: Record<ContentStatus, Status> = {
  idea: s("Idea", "neutral"),
  draft: s("Draft", "neutral"),
  pending_approval: s("Needs approval", "warning"),
  approved: s("Approved", "info"),
  published: s("Published", "success"),
  rejected: s("Rejected", "neutral"),
  archived: s("Archived", "neutral"),
};

const job: Record<JobStatus, Status> = {
  queued: s("Queued", "neutral"),
  running: s("Running", "info"),
  done: s("Done", "success"),
  failed: s("Failed", "danger"),
  cancelled: s("Cancelled", "neutral"),
};

/** How a run stands: its status, with the runs the kill switch ended told apart from those that met a limit. */
export type RunState = RunStatus | "killed";
export const runState = (run: { status: RunStatus; error: string | null }): RunState =>
  run.status === "stopped" && run.error === KILL_SWITCH_STOP ? "killed" : run.status;

const run: Record<RunState, Status> = {
  running: s("Running", "info"),
  ok: s("Done", "success"),
  error: s("Failed", "danger"),
  stopped: s("Stopped at a limit", "warning"),
  killed: s(KILL_SWITCH_STOP, "neutral"),
  refused: s("Refused by the model", "danger"),
};

const handoff: Record<Handoff["status"], Status> = {
  open: s("Needs you", "warning"),
  done: s("Done", "success"),
  dismissed: s("Dismissed", "neutral"),
};

const handoffKind: Record<Handoff["kind"], Status> = {
  reply_needed: s("Reply needed", "warning"),
  meeting: s("Wants a meeting", "success"),
  linkedin_touch: s("LinkedIn note", "info"),
  review: s("Needs a look", "warning"),
  other: s("Other", "neutral"),
};

const lesson: Record<Lesson["status"], Status> = {
  proposed: s("Proposed", "warning"),
  active: s("Active", "success"),
  retired: s("Retired", "neutral"),
};

const playbook: Record<Playbook["status"], Status> = {
  ...lesson,
  rejected: s("Rejected", "neutral"),
};

const experiment: Record<Experiment["status"], Status> = {
  proposed: s("Proposed", "warning"),
  running: s("Running", "info"),
  concluded: s("Concluded", "neutral"),
  rejected: s("Rejected", "neutral"),
};

const campaign: Record<Campaign["status"], Status> = {
  active: s("Active", "success"),
  paused: s("Paused", "neutral"),
};

/** What a reply was read as. */
const reply: Record<ReplyClass, Status> = {
  interested: s("Interested", "success"),
  question: s("Question", "success"),
  referral: s("Referral", "success"),
  not_now: s("Not now", "warning"),
  not_interested: s("Not interested", "neutral"),
  unsubscribe: s("Unsubscribe", "neutral"),
  out_of_office: s("Out of office", "neutral"),
  bounce: s("Bounce", "danger"),
  other: s("Other", "neutral"),
};

const sending: Record<Settings["sending"]["mode"], Status> = {
  off: s("Sending off", "neutral"),
  dry_run: s("Dry run", "info"),
  live: s("Sending live", "success"),
};

export const STATUSES = {
  email,
  approval,
  contact,
  address,
  company,
  content,
  job,
  run,
  handoff,
  handoffKind,
  lesson,
  playbook,
  experiment,
  campaign,
  reply,
  sending,
};

export type StatusKind = keyof typeof STATUSES;
export type StatusValue<K extends StatusKind> = keyof (typeof STATUSES)[K] & string;

/** The label and tone of a status. A value the panel does not know is shown as it is, never hidden. */
export function statusOf<K extends StatusKind>(kind: K, value: StatusValue<K>): Status {
  const known = (STATUSES[kind] as Record<string, Status>)[value];
  return known ?? { label: String(value).replaceAll("_", " "), tone: "neutral" };
}

/** The statuses of a kind as { value, label } pairs, for a filter. */
export function statusOptions(kind: StatusKind): { value: string; label: string }[] {
  return Object.entries(STATUSES[kind]).map(([value, status]) => ({ value, label: status.label }));
}
