import "server-only";
import { MAX_PREPARED_PER_DAY, type Segment, type Settings } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId, type Job } from "@/lib/growth/types";
import { enabledSegments } from "../agents/shared";
import { kvGet, kvSet, one, q } from "../db";
import { contentSince } from "../store/content";
import { companiesLeftToEnrich, companiesToResearchAgain } from "../store/crm";
import { busyJobs, enqueueJob, type NewJob } from "../store/runs";

/*
 * The timetable. Every agent works at fixed local times of settings.timezone; what is due is worked out from the clock
 * alone, so a tick that comes late, twice or not at all cannot disturb it. The inbox agent has no slots: a job is queued
 * for each reply as it arrives (mail/inbound.ts).
 */

/** A slot seen later than this after its time is dropped. */
export const GRACE_HOURS = 4;

/** The agents that work by the clock. */
type Timed = Exclude<AgentId, "inbox">;

/**
 * Which slot goes first when several wait: the report, which is awaited, before research. All of them come after a
 * reply (10, mail/inbound.ts) and what a person asked for (MANUAL_PRIORITY).
 */
const PRIORITY: Record<Timed, number> = { chief: 6, outreach: 4, coach: 3, marketing: 2, scout: 1 };
export const MANUAL_PRIORITY = 9;

const HOUR = 60;
const SCOUT_DAY = { from: 6 * HOUR, to: 20 * HOUR };
/** When the last message of the day is prepared. The others go before it, an hour apart. */
const OUTREACH_LAST = 7 * HOUR + 30;
const COACH_TIME = 2 * HOUR;
/** In this order on a day that has several: what is written is taken from the ideas of the plan. */
const MARKETING_TIMES = { plan: 8 * HOUR + 30, blog: 9 * HOUR, linkedin: 10 * HOUR };

const [MON, TUE, WED, THU, FRI, SAT, SUN] = [1, 2, 3, 4, 5, 6, 0];
/** The days (Sunday is 0) for one to seven pieces a week. */
const WEEKDAYS = [
  [],
  [TUE],
  [TUE, THU],
  [MON, WED, FRI],
  [MON, TUE, THU, FRI],
  [MON, TUE, WED, THU, FRI],
  [MON, TUE, WED, THU, FRI, SAT],
  [MON, TUE, WED, THU, FRI, SAT, SUN],
];
const WORKDAYS = [MON, TUE, WED, THU, FRI];

/**
 * The days on which posts are written: each on its own, and as many as possible after the day of the first article, so
 * that one of them can be about it.
 */
function postDays(posts: number, articles: number): number[] {
  if (!articles) return WEEKDAYS[posts];
  const first = WORKDAYS.indexOf(WEEKDAYS[articles][0]);
  const after = WORKDAYS.slice(first + 1);
  if (posts > after.length)
    return [...after, ...WORKDAYS.slice(0, first + 1), SAT, SUN].slice(0, posts);
  // Spread over the days there are: two posts after a Tuesday go to Wednesday and Friday.
  const gap = posts > 1 ? (after.length - 1) / (posts - 1) : 0;
  return Array.from({ length: posts }, (_, i) => after[Math.round(i * gap)]);
}

/** How often in a week a piece that is still missing is tried again, beyond the days it was planned for. */
const EXTRA_TRIES = 2;

const clamp = (n: number, max: number) => Math.min(max, Math.max(0, Math.round(n) || 0));

// ---------------------------------------------------------------------------------------------------------------------
// Local time

/** The calendar day in a time zone, as YYYY-MM-DD. */
export const dayIn = (tz: string, at: Date) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short" }).format(at);

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** How far a zone's clocks are ahead of UTC at a moment, in milliseconds. */
function offsetAt(moment: number, tz: string): number {
  const wall = new Intl.DateTimeFormat("sv-SE", {
    timeZone: tz,
    dateStyle: "short",
    timeStyle: "medium",
  }).format(moment);
  return Date.parse(`${wall.replace(" ", "T")}Z`) - Math.floor(moment / 1000) * 1000;
}

/** The moment at which the clocks of a zone show a time of day, given as minutes after midnight. */
export function momentAt(day: string, minutes: number, tz: string): Date {
  const wall = Date.parse(`${day}T00:00:00Z`) + minutes * 60_000;
  // The offset is needed to find the moment, and the moment to know the offset: the second pass gets the hours around
  // a clock change right. A time the change skips becomes one an hour off, so its slot is not lost.
  const near = wall - offsetAt(wall, tz);
  return new Date(wall - offsetAt(near, tz));
}

// ---------------------------------------------------------------------------------------------------------------------
// Slots

export interface Slot {
  agent: Timed;
  /** The kind of job. A scout slot is planned as "prospect" and becomes "enrich" while companies wait for research. */
  kind: string;
  at: Date;
  /**
   * Names the slot by its day and number, not by its time: when a setting moves today's slots, one that has been used
   * is not used a second time.
   */
  key: string;
  /** For the plan, articles and posts: how many the timetable asks for from Monday up to this day. */
  piece?: number;
  /** A day on which nothing is planned, but on which a piece that is still missing is tried again. */
  extra?: true;
}

type Weekly = "plan" | "blog" | "linkedin";
const isWeekly = (kind: string): kind is Weekly => kind in MARKETING_TIMES;

/** Monday first. */
const dayOfWeek = (weekday: number) => (weekday + 6) % 7;

/** The slots of one day for what is due by the week: the planned ones, and from then on each workday as a second go. */
function weeklySlots(day: string, settings: Settings): Slot[] {
  const { agents, timezone, marketing } = settings;
  if (!agents.marketing.enabled) return [];
  const weekday = weekdayOf(day);
  const blog = clamp(marketing.blogPerWeek, 7);
  const linkedin = clamp(marketing.linkedinPerWeek, 7);
  const days: Record<Weekly, number[]> = {
    plan: blog + linkedin > 0 ? [MON] : [],
    blog: WEEKDAYS[blog],
    linkedin: postDays(linkedin, blog),
  };
  return (Object.keys(days) as Weekly[]).flatMap((kind): Slot[] => {
    const planned = days[kind].includes(weekday);
    const piece = days[kind].filter((d) => dayOfWeek(d) <= dayOfWeek(weekday)).length;
    if (!piece || (!planned && !WORKDAYS.includes(weekday))) return [];
    return [
      {
        agent: "marketing",
        kind,
        at: momentAt(day, MARKETING_TIMES[kind], timezone),
        key: `slot:marketing:${kind}:${day}:1`,
        piece,
        ...(planned ? {} : { extra: true }),
      },
    ];
  });
}

/**
 * Every slot of one local day, in no particular order, those for a second go included. An agent that is switched off
 * has none.
 */
export function slotsOn(day: string, settings: Settings): Slot[] {
  const { agents, timezone, scout, outreach, report } = settings;
  const weekday = weekdayOf(day);
  const slots: Slot[] = [];
  const add = (agent: Timed, kind: string, times: number[]) => {
    if (!agents[agent].enabled) return;
    times.forEach((minutes, i) =>
      slots.push({
        agent,
        kind,
        at: momentAt(day, minutes, timezone),
        key: `slot:${agent}:${kind}:${day}:${i + 1}`,
      }),
    );
  };

  const scoutRuns = clamp(scout.runsPerDay, 24);
  const step = (SCOUT_DAY.to - SCOUT_DAY.from) / Math.max(1, scoutRuns);
  add(
    "scout",
    "prospect",
    Array.from({ length: scoutRuns }, (_, i) => SCOUT_DAY.from + Math.floor(i * step)),
  );

  if (weekday !== SAT && weekday !== SUN) {
    const messages = clamp(outreach.preparedPerDay, MAX_PREPARED_PER_DAY);
    add(
      "outreach",
      "draft",
      Array.from({ length: messages }, (_, i) => OUTREACH_LAST - (messages - 1 - i) * HOUR),
    );
  }

  add("coach", "nightly", [COACH_TIME]);
  add("chief", "daily", [clamp(report.hour, 23) * HOUR]);
  return [...slots, ...weeklySlots(day, settings)];
}

/**
 * The slots to act on now: of each kind of job the latest whose time has come, if that is not too long ago. The ones
 * before it are gone, so a function that was down for a day does one round of work when it returns, not a day's.
 */
export function dueSlots(settings: Settings, now: Date): Slot[] {
  const day = dayIn(settings.timezone, now);
  const latest = new Map<string, Slot>();
  for (const slot of [...slotsOn(addDays(day, -1), settings), ...slotsOn(day, settings)]) {
    const age = now.getTime() - slot.at.getTime();
    if (age < 0 || age >= GRACE_HOURS * 3_600_000) continue;
    const series = `${slot.agent}/${slot.kind}`;
    const held = latest.get(series);
    if (!held || slot.at > held.at) latest.set(series, slot);
  }
  return [...latest.values()];
}

/** The next slot of each agent, for display. Null for one that is switched off or, like inbox, has no timetable. */
export function schedulePreview(
  settings: Settings,
  now = new Date(),
): Record<AgentId, { kind: string; at: Date } | null> {
  const day = dayIn(settings.timezone, now);
  // A weekly slot is at most seven days away.
  const ahead = Array.from({ length: 8 }, (_, i) => slotsOn(addDays(day, i), settings))
    .flat()
    .filter((s) => s.at > now && !s.extra)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const next = (agent: AgentId) => {
    const slot = ahead.find((s) => s.agent === agent);
    return slot ? { kind: slot.kind, at: slot.at } : null;
  };
  return Object.fromEntries(AGENT_IDS.map((a) => [a, next(a)])) as ReturnType<
    typeof schedulePreview
  >;
}

// ---------------------------------------------------------------------------------------------------------------------
// Jobs

/** What the plan depends on besides the clock and the settings. */
export interface PlanState {
  /** Jobs waiting or running, as "agent/kind". */
  busy: string[];
  /** Whether this scout slot goes to research: see researchIsDue. */
  toEnrich: boolean;
  /** The segment the last prospecting run was for. */
  lastSegment: string | null;
  /** What this week has brought so far of the work that is planned by the week. */
  week: Record<Weekly, WeekState>;
}

export interface WeekState {
  /** How many pieces exist. A plan counts as one. */
  have: number;
  /** How many jobs the timetable has queued for it this week. */
  tries: number;
}

/** The segment after the last one in the order of the settings, leaving out those that are switched off. */
export function nextSegment(settings: Settings, last: string | null): Segment | null {
  const on = new Set(enabledSegments(settings));
  // Counted over all segments, so that switching one off does not send the rotation back to the start.
  const from = settings.segments.findIndex((s) => s.key === last) + 1;
  const order = [...settings.segments.slice(from), ...settings.segments.slice(0, from)];
  return order.find((s) => on.has(s)) ?? null;
}

/** The jobs to queue now. */
export function planDue(settings: Settings, now: Date, state: PlanState): NewJob[] {
  return dueSlots(settings, now).flatMap((slot): NewJob[] => {
    const job = {
      agent: slot.agent,
      kind: slot.kind,
      trigger: "schedule",
      priority: PRIORITY[slot.agent],
      dedupeKey: slot.key,
    };
    if (slot.agent === "scout") {
      // Both kinds of scouting share the slots, so either one still under way holds up the next.
      if (state.busy.some((b) => b.startsWith("scout/"))) return [];
      if (state.toEnrich) return [{ ...job, kind: "enrich" }];
      const segment = nextSegment(settings, state.lastSegment);
      return segment ? [{ ...job, payload: { segment: segment.key } }] : [];
    }
    // Not a second one on top of one that is still waiting. The slot is looked at again until its grace is over.
    if (state.busy.includes(`${slot.agent}/${slot.kind}`)) return [];
    if (!isWeekly(slot.kind) || slot.piece === undefined) return [job];
    // The question is whether the piece exists, not whether a job for it ran: a run can end with nothing saved, and
    // an article can be rejected. What is missing gets another go on a later day, but not without end.
    const { have, tries } = state.week[slot.kind];
    if (have >= slot.piece || tries >= slot.piece + EXTRA_TRIES) return [];
    return [slot.kind === "linkedin" ? { ...job, payload: { slot: slot.piece } } : job];
  });
}

const ROTATION = "scout:segment";

/** The segment for the next prospecting run. The rotation moves on once the job for it is queued. */
export const upcomingSegment = async (settings: Settings) =>
  nextSegment(settings, await kvGet<string>(ROTATION));

export const rememberSegment = (key: string) => kvSet(ROTATION, key);

/** What the current week has brought so far. */
async function weekSoFar(settings: Settings, now: Date): Promise<PlanState["week"]> {
  const today = dayIn(settings.timezone, now);
  const monday = addDays(today, -dayOfWeek(weekdayOf(today)));
  const since = momentAt(monday, 0, settings.timezone);
  const [blog, linkedin, plan, tries] = await Promise.all([
    contentSince("blog", since),
    contentSince("linkedin", since),
    // A plan is there when a run saved ideas, or when a job found that enough of them were open and asked no model.
    one<{ found: boolean }>(
      `select exists (select 1 from growth.runs where agent = 'marketing' and kind = 'plan' and started_at >= $1
                        and (stats->>'ideas_saved')::int > 0)
           or exists (select 1 from growth.jobs j where agent = 'marketing' and kind = 'plan' and status = 'done'
                        and created_at >= $1 and not exists (select 1 from growth.runs r where r.job_id = j.id)) as found`,
      [since],
    ),
    // By the day in the key, which is the one the slot belongs to.
    q<{ kind: string; n: number }>(
      `select kind, count(*)::int as n from growth.jobs
       where agent = 'marketing' and status <> 'cancelled' and dedupe_key like 'slot:marketing:%'
         and split_part(dedupe_key, ':', 4) >= $1 group by kind`,
      [monday],
    ),
  ]);
  const triesOf = (kind: Weekly) => tries.find((t) => t.kind === kind)?.n ?? 0;
  return {
    plan: { have: plan?.found ? 1 : 0, tries: triesOf("plan") },
    blog: { have: blog, tries: triesOf("blog") },
    linkedin: { have: linkedin, tries: triesOf("linkedin") },
  };
}

/**
 * Whether the next scout slot goes to companies on record instead of looking for new ones. Imported ones take every
 * slot until they are done. Those worth a second look (after a setting changed, or to fill a gap in the record) take
 * turns with the search, since there may be hundreds of them. With no segment to search in there is nothing to take
 * turns with, and they get every slot.
 */
async function researchIsDue(settings: Settings): Promise<boolean> {
  if ((await companiesLeftToEnrich(1, { settings })).length) return true;
  if (nextSegment(settings, null)) {
    const last = await one<{ kind: string }>(
      `select kind from growth.jobs where agent = 'scout' and trigger = 'schedule' order by id desc limit 1`,
    );
    if (last?.kind === "enrich") return false;
  }
  return (await companiesToResearchAgain(settings, 1)).length > 0;
}

/** Queues the jobs that are due and returns those that were not queued before. */
export async function planJobs(settings: Settings, now = new Date()): Promise<Job[]> {
  const [busy, toEnrich, lastSegment, week] = await Promise.all([
    busyJobs(),
    researchIsDue(settings),
    kvGet<string>(ROTATION),
    weekSoFar(settings, now),
  ]);
  const queued: Job[] = [];
  const state: PlanState = { busy, toEnrich, lastSegment, week };
  for (const due of planDue(settings, now, state)) {
    // Null when another tick has queued this slot already.
    const job = await enqueueJob(due);
    if (!job) continue;
    queued.push(job);
    if (job.kind === "prospect") await rememberSegment(String(job.payload.segment));
  }
  return queued;
}
