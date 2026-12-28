import "server-only";
import { plural } from "@/lib/admin/format";
import type { View } from "@/lib/admin/view";
import { claimProblems } from "@/lib/growth/quality";
import { AGENT_LABELS } from "@/lib/growth/settings";
import { taughtPrices } from "@/lib/growth/teaching";
import {
  AGENT_IDS,
  type AgentId,
  type Experiment,
  type Lesson,
  type Playbook,
} from "@/lib/growth/types";
import { one, q } from "../db";
import {
  activatePlaybook,
  activeLessons,
  activePlaybook,
  addPlaybook,
  decideConclusion,
  decideExperiment,
  decideRetire,
  LESSONS_IN_PROMPT,
  listPlaybooks,
  rejectPlaybook,
} from "../store/learning";
import { byVariant, type Breakdown } from "../store/metrics";
import { logEvent } from "../store/runs";
import { getSettings } from "../store/settings";
import { Refusal } from "./perform";

/* What the coach has learned, for the panel: lessons, playbooks and experiments. */

/** The same limits the coach is held to, so that what a person writes fits a prompt as well as what it writes. */
export const MAX_LESSON_CHARS = 300;
export const MAX_PLAYBOOK_CHARS = 6000;
/** Fewer people than this in a variant cannot show a difference at the reply rates first messages get. */
export const MIN_PEOPLE_PER_VARIANT = 50;
const MIN_REPLIES_TO_COMPARE = 5;

const whom = (agent: AgentId | "all") =>
  agent === "all" ? "Every agent" : AGENT_LABELS[agent].name;

/** A person's words go into an agent's prompt like the coach's do, so they pass the same check. */
async function refuseClaims(text: string): Promise<void> {
  const { facts } = await getSettings();
  const problems = [...claimProblems(text, facts), ...taughtPrices(text, facts)];
  if (problems.length)
    throw new Refusal(
      `Not saved: ${problems.join("; ")}. An agent repeats what it is taught. Change the wording, or add the fact to the approved facts in Settings.`,
    );
}

export interface Waiting {
  lessons: number;
  playbooks: number;
  experiments: number;
}

/** The counts on the three tabs: what waits for a person, by the same measure as pending() in store/metrics.ts. */
export async function learningCounts(): Promise<Waiting> {
  const row = await one<Waiting>(
    `select
      (select count(*)::int from growth.lessons where status = 'proposed'
         or (status = 'active' and retire_proposed is not null)) as lessons,
      (select count(*)::int from growth.playbooks where status = 'proposed') as playbooks,
      (select count(*)::int from growth.experiments where status = 'proposed'
         or (status = 'running' and proposed_result is not null)) as experiments`,
  );
  return row!;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lessons

export const LESSON_FILTERS = {
  agent: [...AGENT_IDS, "all"],
  status: ["proposed", "active", "retired"],
} as const;

/** What waits for a person first (new lessons, then those to retire), then active, strongest first. An agent's list holds the lessons for every agent too. */
export async function findLessons(
  view: View<"agent" | "status">,
): Promise<{ rows: Lesson[]; total: number }> {
  const params = [view.filters.agent ?? null, view.filters.status ?? null];
  // "all" as a filter means the lessons written for everyone, which the same condition gives.
  const where = `where ($1::text is null or agent = $1 or agent = 'all') and ($2::text is null or status = $2)`;
  const [rows, total] = await Promise.all([
    q<Lesson>(
      `select * from growth.lessons ${where}
       order by case when status = 'proposed' then 0 when status = 'active' and retire_proposed is not null then 1
         when status = 'active' then 2 else 3 end, confidence desc, id desc
       limit $3 offset $4`,
      [...params, view.perPage, view.offset],
    ),
    one<{ n: number }>(`select count(*)::int as n from growth.lessons ${where}`, params),
  ]);
  return { rows, total: total!.n };
}

const DECIDED = "This lesson has been decided already. The list shows where it stands now.";

async function lessonById(id: number): Promise<Lesson> {
  const lesson = await one<Lesson>(`select * from growth.lessons where id = $1`, [id]);
  if (!lesson) throw new Refusal("This lesson has been deleted.");
  return lesson;
}

/** Changes a lesson only while it is still in the state the person saw, in one statement. */
async function moveLesson(
  id: number,
  from: Lesson["status"],
  to: Lesson["status"],
  text: string | null = null,
): Promise<Lesson> {
  // Whatever a person does with a lesson answers a proposal to retire it.
  const row = await one<Lesson>(
    `update growth.lessons set status = $3, lesson = coalesce($4, lesson), retire_proposed = null, updated_at = now()
     where id = $1 and status = $2 returning *`,
    [id, from, to, text],
  );
  if (!row) throw new Refusal(DECIDED);
  return row;
}

async function note(
  type: string,
  what: string,
  lesson: Lesson,
  data: Record<string, unknown> = {},
) {
  await logEvent(type, `${what} for ${whom(lesson.agent).toLowerCase()}: ${lesson.lesson}`, {
    refType: "lesson",
    refId: lesson.id,
    data,
  });
}

/** Says when the agent uses it, and warns when the prompt is full, because then it may not be used at all. */
async function inUse(lesson: Lesson, said: string): Promise<string> {
  const agents = lesson.agent === "all" ? AGENT_IDS : [lesson.agent];
  const counts = await Promise.all(agents.map((a) => activeLessons(a, 1000)));
  const when =
    lesson.agent === "all"
      ? "Every agent uses it from its next run."
      : `${AGENT_LABELS[lesson.agent].name} uses it from its next run.`;
  return counts.some((c) => c.length > LESSONS_IN_PROMPT)
    ? `${said}. Only the ${LESSONS_IN_PROMPT} active lessons with the highest confidence are used, so some are left out.`
    : `${said}. ${when}`;
}

export async function acceptLesson(id: number): Promise<string> {
  const lesson = await lessonById(id);
  if (lesson.status !== "proposed") throw new Refusal(DECIDED);
  // The approved facts may have changed since the coach wrote it.
  await refuseClaims(lesson.lesson);
  const accepted = await moveLesson(id, "proposed", "active");
  await note("lesson.accepted", "Lesson accepted", accepted);
  return inUse(accepted, "Accepted");
}

/** New wording. A proposed lesson is accepted with it; an active one stays active. */
export async function rewordLesson(id: number, wording: string): Promise<string> {
  // A lesson is one bullet in a prompt; a line break would let it start a section of its own.
  const text = wording.replace(/\s+/g, " ").trim();
  if (!text) throw new Refusal("Write the lesson first.");
  const lesson = await lessonById(id);
  if (lesson.status === "retired") throw new Refusal(DECIDED);
  await refuseClaims(text);
  const saved = await moveLesson(id, lesson.status, "active", text);
  const accepted = lesson.status === "proposed";
  await note(
    accepted ? "lesson.accepted" : "lesson.edited",
    accepted ? "Lesson reworded and accepted" : "Lesson reworded",
    saved,
  );
  return inUse(saved, accepted ? "Saved and accepted" : "Saved");
}

export async function rejectLesson(id: number): Promise<string> {
  const lesson = await moveLesson(id, "proposed", "retired");
  await note("lesson.rejected", "Lesson rejected", lesson);
  return "Rejected";
}

export async function retireLesson(id: number): Promise<string> {
  const lesson = await moveLesson(id, "active", "retired");
  await note("lesson.retired", "Lesson retired", lesson);
  return "Retired. It is out of use from the next run.";
}

/** Answers the coach's proposal to take a lesson out of use. */
export async function answerRetire(id: number, accept: boolean): Promise<string> {
  const lesson = await lessonById(id);
  if (!(await decideRetire(id, accept))) throw new Refusal(DECIDED);
  await note(
    accept ? "lesson.retired" : "lesson.kept",
    accept ? "Lesson retired" : "Lesson kept",
    lesson,
    // The answer clears the proposal; the coach is told later what was declined.
    accept ? {} : { proposal: lesson.retire_proposed },
  );
  return accept ? "Retired. It is out of use from the next run." : "Kept. It stays in force.";
}

export async function restoreLesson(id: number): Promise<string> {
  const lesson = await lessonById(id);
  if (lesson.status !== "retired") throw new Refusal(DECIDED);
  await refuseClaims(lesson.lesson);
  const restored = await moveLesson(id, "retired", "active");
  await note("lesson.restored", "Lesson brought back", restored);
  return inUse(restored, "Brought back");
}

// ---------------------------------------------------------------------------------------------------------------------
// Playbooks

export interface AgentPlaybooks {
  agent: AgentId;
  /** Every version, newest first. */
  versions: Playbook[];
  active: Playbook | null;
  /** Versions waiting for a person, newest first. */
  proposed: Playbook[];
}

/** Every agent's playbooks, in the agents' usual order, also those that have none yet. */
export async function playbooksByAgent(): Promise<AgentPlaybooks[]> {
  const all = await listPlaybooks();
  return AGENT_IDS.map((agent) => {
    const versions = all.filter((p) => p.agent === agent);
    return {
      agent,
      versions,
      active: versions.find((p) => p.status === "active") ?? null,
      proposed: versions.filter((p) => p.status === "proposed"),
    };
  });
}

async function versionById(id: number): Promise<Playbook> {
  const playbook = await one<Playbook>(`select * from growth.playbooks where id = $1`, [id]);
  if (!playbook) throw new Refusal("This version has been deleted.");
  return playbook;
}

async function logVersion(type: string, what: string, p: Playbook) {
  await logEvent(type, `${what}: ${AGENT_LABELS[p.agent].name} playbook version ${p.version}`, {
    refType: "playbook",
    refId: p.id,
  });
}

const rejected = (p: Playbook) =>
  `Version ${p.version} has been rejected by a colleague in the meantime, so it cannot be put in force.`;

/** Puts a proposed version in force, or an earlier one again. */
export async function activateVersion(id: number): Promise<string> {
  const playbook = await versionById(id);
  if (playbook.status === "active") throw new Refusal("This version is in force already.");
  if (playbook.status === "rejected") throw new Refusal(rejected(playbook));
  await refuseClaims(playbook.body);
  if (!(await activatePlaybook(id))) throw new Refusal(rejected(playbook));
  await logVersion("playbook.activated", "Activated", playbook);
  return `Version ${playbook.version} is in force. ${AGENT_LABELS[playbook.agent].name} works by it from its next run.`;
}

export async function rejectVersion(id: number): Promise<string> {
  const playbook = await versionById(id);
  // Asked again in the statement itself: a colleague may have activated it since it was read.
  if (playbook.status !== "proposed" || !(await rejectPlaybook(id)))
    throw new Refusal("This version has been decided already. The page shows where it stands now.");
  await logVersion("playbook.rejected", "Rejected", playbook);
  return `Version ${playbook.version} is rejected`;
}

/** A playbook written by hand: saved as the next version, which is returned, and put in force. */
export async function saveByHand(o: {
  agent: AgentId;
  body: string;
  note: string;
  /** The version that was in force when the person began to write; 0 when there was none. */
  base: number;
}): Promise<number> {
  const body = o.body.trim();
  if (!body) throw new Refusal("The playbook is empty.");
  const current = await activePlaybook(o.agent);
  if ((current?.version ?? 0) !== o.base)
    throw new Refusal(
      `Version ${current?.version ?? o.base} came into force while you were writing. Compare it with your text, then save again to replace it.`,
    );
  if (current?.body.trim() === body)
    throw new Refusal("Nothing is changed from the version in force.");
  await refuseClaims(body);
  const saved = await addPlaybook({
    agent: o.agent,
    body,
    change_note: o.note || "Edited by hand",
    created_by: "person",
    activate: true,
  });
  await logVersion("playbook.written", "Written by hand", saved);
  return saved.version;
}

// ---------------------------------------------------------------------------------------------------------------------
// Experiments

export interface ExperimentResult {
  experiment: Experiment;
  /** One row per variant, in the experiment's order, with zeros for one nobody has been sent yet. */
  variants: (Breakdown & { description: string })[];
  /** First emails counted above that were a dry run and never left. */
  rehearsed: number;
  /** Why the numbers cannot be compared yet, or null. */
  caution: string | null;
}

/** Why a difference between the variants would mean nothing so far. */
function tooSmall(e: Experiment, rows: Breakdown[]): string | null {
  const fewest = Math.min(...rows.map((r) => r.contacted));
  if (rows.length < 2 || fewest < MIN_PEOPLE_PER_VARIANT)
    return `Too few people to compare: the smallest variant has ${plural(rows.length < 2 ? 0 : fewest, "person", "people")}, and fewer than ${MIN_PEOPLE_PER_VARIANT} cannot show a difference.`;
  const count = (r: Breakdown) => (e.metric === "positive_reply_rate" ? r.positive : r.replied);
  if (Math.max(...rows.map(count)) < MIN_REPLIES_TO_COMPARE)
    return "Too few replies to compare: a handful of answers either way would change the order.";
  return null;
}

async function resultsOf(experiment: Experiment, now: Date): Promise<ExperimentResult> {
  const until = experiment.concluded_at ?? now;
  const keys = experiment.variants.map((v) => v.key);
  const [counted, dry] = await Promise.all([
    byVariant(experiment.created_at, until),
    one<{ n: number }>(
      `select count(distinct contact_id)::int as n from growth.emails
       where direction = 'out' and step = 0 and status in ('sent', 'bounced') and transport = 'dry_run'
         and variant = any($1) and sent_at >= $2 and sent_at < $3`,
      [keys, experiment.created_at, until],
    ),
  ]);
  const variants = experiment.variants.map(({ key, description }) => ({
    ...(counted.find((r) => r.key === key) ?? { key, contacted: 0, replied: 0, positive: 0 }),
    description,
  }));
  return { experiment, variants, rehearsed: dry!.n, caution: tooSmall(experiment, variants) };
}

/** One page of experiments with their results: the proposed ones first, then the running one. */
export async function findExperiments(
  view: View,
  now = new Date(),
): Promise<{ rows: ExperimentResult[]; total: number }> {
  const [experiments, total] = await Promise.all([
    q<Experiment>(
      `select * from growth.experiments order by case status when 'proposed' then 0 when 'running' then 1 else 2 end,
         created_at desc, id desc
       limit $1 offset $2`,
      [view.perPage, view.offset],
    ),
    one<{ n: number }>(`select count(*)::int as n from growth.experiments`),
  ]);
  return { rows: await Promise.all(experiments.map((e) => resultsOf(e, now))), total: total!.n };
}

async function experimentById(id: number): Promise<Experiment> {
  const experiment = await one<Experiment>(`select * from growth.experiments where id = $1`, [id]);
  if (!experiment) throw new Refusal("This experiment has been deleted.");
  return experiment;
}

const logExperiment = (
  type: string,
  summary: string,
  e: Experiment,
  data: Record<string, unknown> = {},
) => logEvent(type, `${summary}: ${e.name}`, { refType: "experiment", refId: e.id, data });

const EXPERIMENT_DECIDED =
  "This has been decided already. The page shows where the experiment stands now.";

/** Answers the coach's proposal to start an experiment. Only one runs at a time, or neither would show anything. */
export async function answerExperiment(id: number, accept: boolean): Promise<string> {
  const experiment = await experimentById(id);
  if (!(await decideExperiment(id, accept))) {
    const now = await experimentById(id);
    if (now.status !== "proposed") throw new Refusal(EXPERIMENT_DECIDED);
    throw new Refusal("Another experiment is running. Conclude it first, then start this one.");
  }
  if (!accept) {
    await logExperiment("experiment.rejected", "Experiment rejected", experiment);
    return "Rejected. It does not run";
  }
  await logExperiment("experiment.started", "Experiment started", experiment);
  return "Started. The outreach agent tries the variants from its next run";
}

/** Answers the coach's proposal to end an experiment with the conclusion it has written. */
export async function answerConclusion(id: number, accept: boolean): Promise<string> {
  const experiment = await experimentById(id);
  if (!(await decideConclusion(id, accept))) throw new Refusal(EXPERIMENT_DECIDED);
  if (!accept) {
    await logExperiment(
      "experiment.goes_on",
      "Conclusion rejected, the experiment goes on",
      experiment,
      { proposal: experiment.proposed_result },
    );
    return "Rejected. The experiment goes on";
  }
  await logExperiment("experiment.concluded", "Experiment concluded", experiment);
  return "Experiment concluded";
}

/** Ends an experiment with what a person makes of it. The counts are kept with the words, as the coach does. */
export async function concludeByHand(id: number, result: string): Promise<string> {
  const experiment = await experimentById(id);
  if (experiment.status === "proposed") {
    throw new Refusal("This experiment has not started. Reject it instead.");
  }
  const gone = "This experiment has been concluded already.";
  if (experiment.status !== "running") throw new Refusal(gone);
  const { variants } = await resultsOf(experiment, new Date());
  const tally = variants
    .map((v) => `${v.key}: ${v.contacted} contacted, ${v.replied} replied, ${v.positive} positive`)
    .join("; ");
  const done = await one(
    `update growth.experiments set status = 'concluded', result = $2, proposed_result = null, concluded_at = now()
     where id = $1 and status = 'running' returning id`,
    [id, `${result.trim()}\n\nCounts when it ended: ${tally}.`],
  );
  if (!done) throw new Refusal(gone);
  await logExperiment("experiment.concluded", "Experiment concluded", experiment);
  return "Experiment concluded";
}
