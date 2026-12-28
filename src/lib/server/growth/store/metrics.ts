import "server-only";
import { KILL_SWITCH_STOP } from "@/lib/growth/types";
import { one, q } from "../db";

/** What happened between two moments. Every number is a count of rows, so each can be traced on its own page. */
export interface Totals {
  companies: number;
  qualified: number;
  contacts: number;
  drafted: number;
  sent: number;
  bounced: number;
  /** People who were sent at least one message. */
  contacted: number;
  /** People who wrote back (out-of-office and bounces not counted). */
  replied: number;
  /** People whose reply was interest, a question or a referral. */
  positive: number;
  unsubscribes: number;
  meetings: number;
  won: number;
  blog: number;
  linkedin: number;
  runs: number;
  failedRuns: number;
  spend: number;
}

export async function totals(from: Date, to: Date): Promise<Totals> {
  const row = await one<Totals>(
    `select
      (select count(*)::int from growth.companies where created_at >= $1 and created_at < $2) as companies,
      (select count(*)::int from growth.companies where created_at >= $1 and created_at < $2
         and fit_score is not null and stage <> 'disqualified') as qualified,
      (select count(*)::int from growth.contacts where created_at >= $1 and created_at < $2) as contacts,
      (select count(*)::int from growth.emails where direction = 'out' and created_at >= $1 and created_at < $2) as drafted,
      (select count(*)::int from growth.emails where direction = 'out' and status in ('sent', 'bounced')
         and sent_at >= $1 and sent_at < $2) as sent,
      (select count(*)::int from growth.emails where direction = 'out' and status = 'bounced'
         and sent_at >= $1 and sent_at < $2) as bounced,
      (select count(distinct contact_id)::int from growth.emails where direction = 'out'
         and status in ('sent', 'bounced') and sent_at >= $1 and sent_at < $2) as contacted,
      (select count(distinct contact_id)::int from growth.emails where direction = 'in' and kind = 'inbound'
         and received_at >= $1 and received_at < $2) as replied,
      (select count(distinct contact_id)::int from growth.emails where direction = 'in' and kind = 'inbound'
         and classification in ('interested', 'question', 'referral')
         and received_at >= $1 and received_at < $2) as positive,
      (select count(*)::int from growth.suppressions where reason = 'unsubscribed'
         and created_at >= $1 and created_at < $2) as unsubscribes,
      (select count(*)::int from growth.events where type = 'company.stage' and data->>'stage' = 'meeting'
         and created_at >= $1 and created_at < $2) as meetings,
      (select count(*)::int from growth.events where type = 'company.stage' and data->>'stage' = 'won'
         and created_at >= $1 and created_at < $2) as won,
      (select count(*)::int from growth.content where channel = 'blog' and status = 'published'
         and published_at >= $1 and published_at < $2) as blog,
      (select count(*)::int from growth.content where channel = 'linkedin' and status = 'published'
         and published_at >= $1 and published_at < $2) as linkedin,
      (select count(*)::int from growth.runs where started_at >= $1 and started_at < $2) as runs,
      (select count(*)::int from growth.runs where started_at >= $1 and started_at < $2
         and status in ('error', 'refused')) as "failedRuns",
      (select coalesce(sum(cost_usd), 0)::float8 from growth.runs where started_at >= $1 and started_at < $2) as spend`,
    [from, to],
  );
  return row!;
}

export interface DailyPoint {
  /** The day, as YYYY-MM-DD in the report time zone. */
  day: string;
  companies: number;
  sent: number;
  replies: number;
  positive: number;
  spend: number;
  runs: number;
}

/** One point per day for the last `days` days, in the given time zone, with empty days as zeros. */
export function daily(days: number, tz: string) {
  return q<DailyPoint>(
    `with d as (
       select generate_series(
         date_trunc('day', now() at time zone $2) - make_interval(days => $1 - 1),
         date_trunc('day', now() at time zone $2), interval '1 day') as day)
     select to_char(d.day, 'YYYY-MM-DD') as day,
       (select count(*)::int from growth.companies x
          where date_trunc('day', x.created_at at time zone $2) = d.day) as companies,
       (select count(*)::int from growth.emails x where x.direction = 'out' and x.status in ('sent', 'bounced')
          and date_trunc('day', x.sent_at at time zone $2) = d.day) as sent,
       (select count(*)::int from growth.emails x where x.direction = 'in' and x.kind = 'inbound'
          and date_trunc('day', x.received_at at time zone $2) = d.day) as replies,
       (select count(*)::int from growth.emails x where x.direction = 'in' and x.kind = 'inbound'
          and x.classification in ('interested', 'question', 'referral')
          and date_trunc('day', x.received_at at time zone $2) = d.day) as positive,
       (select coalesce(sum(x.cost_usd), 0)::float8 from growth.runs x
          where date_trunc('day', x.started_at at time zone $2) = d.day) as spend,
       (select count(*)::int from growth.runs x
          where date_trunc('day', x.started_at at time zone $2) = d.day) as runs
     from d order by d.day`,
    [days, tz],
  );
}

export function funnel() {
  return q<{ stage: string; n: number }>(
    `select stage, count(*)::int as n from growth.companies group by stage`,
  );
}

export interface Breakdown {
  key: string;
  contacted: number;
  replied: number;
  positive: number;
}

const BREAKDOWN = (expr: string, join = "") => `
  select coalesce(${expr}, 'none') as key,
    count(distinct o.contact_id)::int as contacted,
    count(distinct r.contact_id)::int as replied,
    count(distinct r.contact_id) filter (where r.classification in ('interested', 'question', 'referral'))::int as positive
  from growth.emails o ${join}
  left join growth.emails r on r.contact_id = o.contact_id and r.direction = 'in' and r.kind = 'inbound'
    and r.received_at >= o.sent_at
  where o.direction = 'out' and o.status in ('sent', 'bounced') and o.sent_at >= $1 and o.sent_at < $2
  group by 1 order by contacted desc`;

/** Replies by the segment of the company written to. */
export function bySegment(from: Date, to: Date) {
  return q<Breakdown>(
    BREAKDOWN("c.segment", "left join growth.companies c on c.id = o.company_id"),
    [from, to],
  );
}

/** Replies by the message variant the outreach agent labelled. Only first touches, where the variant is the test. */
export function byVariant(from: Date, to: Date) {
  return q<Breakdown>(
    BREAKDOWN("o.variant").replace("where o.direction", "where o.step = 0 and o.direction"),
    [from, to],
  );
}

/** Replies by the country of the person written to. */
export function byCountry(from: Date, to: Date) {
  return q<Breakdown>(
    BREAKDOWN(
      "coalesce(k.country, c.country)",
      "left join growth.contacts k on k.id = o.contact_id left join growth.companies c on c.id = o.company_id",
    ),
    [from, to],
  );
}

export interface AgentStat {
  agent: string;
  runs: number;
  ok: number;
  failed: number;
  spend: number;
  tokens: number;
  avg_seconds: number | null;
}

export function agentStats(from: Date) {
  return q<AgentStat>(
    `select agent, count(*)::int as runs,
       count(*) filter (where status = 'ok')::int as ok,
       count(*) filter (where status in ('error', 'refused'))::int as failed,
       coalesce(sum(cost_usd), 0)::float8 as spend,
       coalesce(sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens), 0)::float8 as tokens,
       avg(extract(epoch from (finished_at - started_at)))::float8 as avg_seconds
     from growth.runs where started_at >= $1 group by agent`,
    [from],
  );
}

/** What is waiting for a person. */
export interface Pending {
  emails: number;
  blocked: number;
  approved: number;
  content: number;
  /** New lessons, and lessons the coach wants to retire. */
  lessons: number;
  playbooks: number;
  /** Experiments the coach wants to start, and conclusions it wants to record. */
  experiments: number;
  handoffs: number;
  /** Emails that failed and that nobody has set aside. */
  failed: number;
}

export async function pending(): Promise<Pending> {
  const row = await one<Pending>(
    `select
      (select count(*)::int from growth.emails where direction = 'out' and status = 'pending_approval') as emails,
      (select count(*)::int from growth.emails where direction = 'out' and status = 'blocked') as blocked,
      (select count(*)::int from growth.emails where direction = 'out' and status = 'approved') as approved,
      (select count(*)::int from growth.content where status = 'pending_approval') as content,
      (select count(*)::int from growth.lessons where status = 'proposed'
         or (status = 'active' and retire_proposed is not null)) as lessons,
      (select count(*)::int from growth.playbooks where status = 'proposed') as playbooks,
      (select count(*)::int from growth.experiments where status = 'proposed'
         or (status = 'running' and proposed_result is not null)) as experiments,
      (select count(*)::int from growth.handoffs where status = 'open') as handoffs,
      (select count(*)::int from growth.emails where direction = 'out' and status = 'failed'
         and settled_at is null) as failed`,
  );
  return row!;
}

/** What people changed or refused in the agents' work, and what else stopped it: the strongest signal the coach has. */
export interface Feedback {
  edited: {
    id: number;
    /** "sequence" for a first email or a follow-up (see step), "reply" for an answer. */
    kind: string;
    step: number | null;
    /** The agent's own subject; null when it is not on record. */
    original_subject: string | null;
    subject: string;
    original: string;
    final: string;
    segment: string | null;
  }[];
  rejected: {
    id: number;
    kind: string;
    step: number | null;
    subject: string;
    body: string;
    reason: string | null;
    segment: string | null;
  }[];
  /** LinkedIn notes a person turned down, with the reason, without the names of whom they were for. */
  notesRejected: { id: number; segment: string | null; body: string; reason: string }[];
  /** Drafts that the checks or the second reader stopped, with what they objected to. */
  blocked: {
    id: number;
    kind: string;
    step: number | null;
    segment: string | null;
    subject: string;
    issues: string[];
  }[];
  /** People the outreach agent decided not to write to. */
  skipped: { id: number; segment: string | null; reason: string }[];
  /** Companies a person marked as lost. */
  lost: { id: number; segment: string | null; from: string | null; reason: string }[];
  /** Companies a person set aside as not a fit, with the reason they gave. */
  notFit: { id: number; segment: string | null; reason: string }[];
  contentEdited: { id: number; channel: string; title: string }[];
  contentRejected: { id: number; channel: string; title: string; reason: string | null }[];
  /** Published pieces whose results a person has entered. */
  contentResults: {
    id: number;
    channel: string;
    pillar: string | null;
    title: string;
    metrics: Record<string, number>;
  }[];
}

interface Named {
  full_name: string | null;
  first_name: string | null;
  email: string | null;
  company: string | null;
  domain: string | null;
  /** The full names of everyone on record at the company, where a text is about the company and not one person. */
  people?: string[] | null;
}

/** For a text about no one company: only addresses and links are taken out. */
const NOBODY: Named = {
  full_name: null,
  first_name: null,
  email: null,
  company: null,
  domain: null,
};

/** SQL: what a text about a contact `k` or their company `c` may name them by. */
const NAMED = `k.full_name, k.first_name, k.email, c.name as company, c.domain`;

/** A reason in the words it was given in, without the person and the company it is about: a lesson has no use for them. */
function withoutNames(text: string, who: Named): string {
  const plain = text
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi, "[address]")
    .replace(/\bhttps?:\/\/\S+/gi, "[link]");
  const labels = new Map<string, string>();
  const label = (name: string | null | undefined, as: string) => {
    if (name && name.trim().length >= 2) labels.set(name.trim().toLowerCase(), as);
  };
  label(who.first_name, "[the person]");
  for (const name of [who.full_name, ...(who.people ?? [])]) {
    const [first, ...rest] = name?.trim().split(/\s+/) ?? [];
    label(name, "[the person]");
    label(first, "[the person]");
    // The surname by itself: "Ms Reyes is on leave".
    label(rest.join(" "), "[the person]");
  }
  label(who.company, "[the company]");
  label(who.domain, "[the company]");
  if (!labels.size) return plain;
  // All in one pass and the longest first, so that no name is looked for inside a label already put in.
  const names = [...labels.keys()]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return plain.replace(
    new RegExp(
      `\\[(?:address|link)\\]|(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`,
      "giu",
    ),
    (found) => labels.get(found.toLowerCase()) ?? found,
  );
}

const REASON_CHARS = 400;

/**
 * From the company page the reason is on the event. From the Inbox it is the closing note of the to-do, and the event
 * of the company holds only a fixed sentence (admin/inbox.ts). A company that was put back since was a fit after all.
 * A brief may quote the message it is about: where that has the mark itself, its words could pass for a person's.
 */
async function notFitReasons(from: Date, limit: number): Promise<Feedback["notFit"]> {
  const rows = await q<Feedback["notFit"][number] & Named>(
    `select v.id, c.segment, left(r.reason, ${REASON_CHARS}) as reason,
       null as full_name, null as first_name, null as email, c.name as company, c.domain,
       array(select x.full_name from growth.contacts x where x.company_id = c.id and x.full_name is not null) as people
     from growth.events v
       left join growth.handoffs h on v.ref_type = 'handoff' and h.id = v.ref_id
       left join growth.emails m on m.id = h.email_id
       join growth.companies c on c.id = case v.ref_type when 'company' then v.ref_id else h.company_id end
       cross join lateral (select case v.type when 'company.disqualified' then v.data->>'reason'
         else substring(h.brief from '.*\\n\\nClosing note: (.*)$') end as reason) r
     where (v.type = 'company.disqualified' and v.data->>'reason' <> 'Closed as not a fit in the Inbox'
         or v.type = 'handoff.closed' and v.data->>'outcome' = 'not_a_fit'
           and position('Closing note: ' in coalesce(m.body_text, '')) = 0)
       and r.reason <> '' and c.stage = 'disqualified' and v.created_at >= $1
     order by v.created_at desc, v.id desc limit $2`,
    [from, limit],
  );
  return rows.map((r) => ({ id: r.id, segment: r.segment, reason: withoutNames(r.reason, r) }));
}

export async function feedback(from: Date, limit = 12): Promise<Feedback> {
  const [edited, rejected, blocked, skipped, lost, contentEdited, contentRejected, contentResults] =
    await Promise.all([
      q<Feedback["edited"][number]>(
        // Sending adds the footer to body_text, so from then on what was approved is compared where it is on record.
        // Without it, a draft counts as edited when the agent's text is no longer in the one that stands.
        `select e.id, e.kind, e.step, e.original_subject, e.subject, e.original_body as original,
         coalesce(a.text, e.body_text) as final, c.segment
       from growth.emails e left join growth.companies c on c.id = e.company_id
         cross join lateral (select case when e.status = 'approved' then e.body_text else e.approved_body end as text) a
       where e.direction = 'out' and e.updated_at >= $1 and e.original_body is not null
         and e.status in ('approved', 'sending', 'sent', 'bounced')
         and (btrim(e.original_subject) <> btrim(e.subject)
           or case when a.text is not null then btrim(a.text) <> btrim(e.original_body)
                   else position(e.original_body in e.body_text) = 0 end)
       order by e.updated_at desc limit $2`,
        [from, limit],
      ),
      q<Feedback["rejected"][number]>(
        `select e.id, e.kind, e.step, e.subject, e.body_text as body, e.reject_reason as reason, c.segment
       from growth.emails e left join growth.companies c on c.id = e.company_id
       where e.direction = 'out' and e.status = 'rejected' and e.updated_at >= $1
       order by e.updated_at desc limit $2`,
        [from, limit],
      ),
      q<Omit<Feedback["blocked"][number], "issues"> & Named & { issues: string[] | null }>(
        `select e.id, e.kind, e.step, c.segment, e.subject, e.guard->'blocks' as issues, ${NAMED}
       from growth.emails e left join growth.contacts k on k.id = e.contact_id
         left join growth.companies c on c.id = e.company_id
       where e.direction = 'out' and e.status = 'blocked' and e.updated_at >= $1
       order by e.updated_at desc limit $2`,
        [from, limit],
      ),
      q<Feedback["skipped"][number] & Named>(
        `select v.id, c.segment, left(v.data->>'reason', ${REASON_CHARS}) as reason, ${NAMED}
       from growth.events v left join growth.contacts k on v.ref_type = 'contact' and k.id = v.ref_id
         left join growth.companies c on c.id = k.company_id
       where v.type = 'contact.skipped' and v.created_at >= $1 and v.data->>'reason' <> ''
       order by v.created_at desc, v.id desc limit $2`,
        [from, limit],
      ),
      q<Feedback["lost"][number] & Named>(
        `select v.id, c.segment, v.data->>'from' as "from", left(v.data->>'reason', ${REASON_CHARS}) as reason,
         null as full_name, null as first_name, null as email, c.name as company, c.domain,
         array(select x.full_name from growth.contacts x where x.company_id = c.id and x.full_name is not null) as people
       from growth.events v join growth.companies c on v.ref_type = 'company' and c.id = v.ref_id
       where v.type = 'company.stage' and v.data->>'stage' = 'lost' and v.data->>'reason' <> ''
         and v.created_at >= $1
       order by v.created_at desc, v.id desc limit $2`,
        [from, limit],
      ),
      q<Feedback["contentEdited"][number]>(
        `select id, channel, title from growth.content
       where updated_at >= $1 and original_body is not null and original_body <> body
         and status in ('approved', 'published') order by updated_at desc limit $2`,
        [from, limit],
      ),
      q<Feedback["contentRejected"][number]>(
        `select id, channel, title, reject_reason as reason from growth.content
       where status = 'rejected' and updated_at >= $1 order by updated_at desc limit $2`,
        [from, limit],
      ),
      q<Feedback["contentResults"][number]>(
        `select id, channel, pillar, title, metrics from growth.content
       where status = 'published' and metrics <> '{}'::jsonb and updated_at >= $1
       order by updated_at desc limit $2`,
        [from, limit],
      ),
    ]);
  const [notFit, notesRejected] = await Promise.all([
    notFitReasons(from, limit),
    q<Feedback["notesRejected"][number] & Named>(
      `select h.id, c.segment, coalesce(h.draft, '') as body, left(h.reject_reason, ${REASON_CHARS}) as reason, ${NAMED}
       from growth.handoffs h left join growth.contacts k on k.id = h.contact_id
         left join growth.companies c on c.id = h.company_id
       where h.kind = 'linkedin_touch' and h.status = 'dismissed' and h.reject_reason <> '' and h.closed_at >= $1
       order by h.closed_at desc, h.id desc limit $2`,
      [from, limit],
    ),
  ]);
  return {
    edited,
    rejected,
    notesRejected: notesRejected.map((n) => ({
      id: n.id,
      segment: n.segment,
      body: withoutNames(n.body, n),
      reason: withoutNames(n.reason, n),
    })),
    blocked: blocked.map((b) => ({
      id: b.id,
      kind: b.kind,
      step: b.step,
      segment: b.segment,
      subject: withoutNames(b.subject, b),
      issues: (b.issues ?? []).slice(0, 6).map((i) => withoutNames(i, b).slice(0, REASON_CHARS)),
    })),
    skipped: skipped.map((s) => ({
      id: s.id,
      segment: s.segment,
      reason: withoutNames(s.reason, s),
    })),
    lost: lost.map((l) => ({
      id: l.id,
      segment: l.segment,
      from: l.from,
      reason: withoutNames(l.reason, l),
    })),
    notFit,
    contentEdited,
    contentRejected,
    contentResults,
  };
}

/** A proposal of the coach that a person turned down. */
export interface Declined {
  type: "lesson.kept" | "experiment.rejected" | "experiment.goes_on";
  /** The lesson or the experiment it was about. */
  ref_id: number;
  /** The lesson's text or the experiment's name. */
  subject: string;
  /** Why the lesson was to go, or the conclusion that was proposed. */
  proposal: string | null;
  created_at: Date;
}

/**
 * What a person declined since a moment, newest first: to retire a lesson, to start an experiment, to accept a
 * conclusion. The proposal itself is cleared when it is answered, so without this the coach would make it again. Left
 * out is what has been settled since: a lesson that was retired after all, an experiment that has ended.
 */
export async function declinedSince(from: Date, limit = 12): Promise<Declined[]> {
  const rows = await q<Declined>(
    `select v.type, v.ref_id, coalesce(l.lesson, e.name) as subject, left(v.data->>'proposal', 1000) as proposal,
       v.created_at
     from growth.events v
       left join growth.lessons l on v.type = 'lesson.kept' and l.id = v.ref_id and l.status = 'active'
       left join growth.experiments e on v.type <> 'lesson.kept' and e.id = v.ref_id
         and (v.type = 'experiment.rejected' or e.status = 'running')
     where v.type in ('lesson.kept', 'experiment.rejected', 'experiment.goes_on') and v.created_at >= $1
       and coalesce(l.lesson, e.name) is not null
     order by v.created_at desc, v.id desc limit $2`,
    [from, limit],
  );
  return rows.map((r) => ({
    ...r,
    subject: withoutNames(r.subject, NOBODY),
    proposal: r.proposal && withoutNames(r.proposal, NOBODY),
  }));
}

/** Recent replies with the message they answered, for the coach to read. */
export function replySamples(from: Date, limit = 15) {
  return q<{
    classification: string | null;
    reply: string;
    subject: string;
    sent: string | null;
    segment: string | null;
  }>(
    `select r.classification, left(r.body_text, 600) as reply, r.subject,
       (select left(coalesce(o.approved_body, o.body_text), 900) from growth.emails o where o.contact_id = r.contact_id and o.direction = 'out'
          and o.status = 'sent' and o.sent_at <= r.received_at order by o.sent_at desc limit 1) as sent,
       c.segment
     from growth.emails r left join growth.companies c on c.id = r.company_id
     where r.direction = 'in' and r.kind = 'inbound' and r.received_at >= $1
     order by r.received_at desc limit $2`,
    [from, limit],
  );
}

/** The moments a span of local days starts and ends: from midnight of `fromDay` to midnight after `toDay` (YYYY-MM-DD). */
export async function localPeriod(
  fromDay: string,
  toDay: string,
  tz: string,
): Promise<{ from: Date; to: Date }> {
  const row = await one<{ from: Date; to: Date }>(
    `select ($1::date::timestamp at time zone $3) as "from",
       (($2::date + 1)::timestamp at time zone $3) as "to"`,
    [fromDay, toDay, tz],
  );
  return row!;
}

/** agentStats for a closed period, with the runs that a limit or the kill switch ended counted apart from failures. */
export function agentStatsBetween(from: Date, to: Date) {
  return q<{
    agent: string;
    runs: number;
    ok: number;
    stopped_by_a_limit: number;
    stopped_by_kill_switch: number;
    failed: number;
    spend: number;
  }>(
    `select agent, count(*)::int as runs,
       count(*) filter (where status = 'ok')::int as ok,
       count(*) filter (where status = 'stopped' and error is distinct from $3)::int as stopped_by_a_limit,
       count(*) filter (where status = 'stopped' and error = $3)::int as stopped_by_kill_switch,
       count(*) filter (where status in ('error', 'refused'))::int as failed,
       coalesce(sum(cost_usd), 0)::float8 as spend
     from growth.runs where started_at >= $1 and started_at < $2 group by agent order by agent`,
    [from, to, KILL_SWITCH_STOP],
  );
}

/** How many of the messages counted as sent were a rehearsal and never left. */
export async function dryRunSent(from: Date, to: Date): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.emails where direction = 'out' and status in ('sent', 'bounced')
       and transport = 'dry_run' and sent_at >= $1 and sent_at < $2`,
    [from, to],
  );
  return row?.n ?? 0;
}

/**
 * What is due to happen before a moment: approved emails, approved content to publish, and the people whose
 * follow-up is due. A follow-up is written only for a new reason, so there may be fewer of them, or none.
 */
export async function dueBefore(
  until: Date,
): Promise<{ emails: number; followUps: number; content: number }> {
  const row = await one<{ emails: number; followUps: number; content: number }>(
    `select
      (select count(*)::int from growth.emails where direction = 'out' and status = 'approved'
         and coalesce(send_after, now()) < $1) as emails,
      (select count(*)::int from growth.contacts k where k.status = 'in_sequence' and k.next_step_at < $1
         and not exists (select 1 from growth.emails e where e.contact_id = k.id and e.direction = 'out'
                           and e.status in ('draft', 'blocked', 'pending_approval', 'approved', 'sending'))) as "followUps",
      (select count(*)::int from growth.content where status = 'approved'
         and coalesce(scheduled_at, now()) < $1) as content`,
    [until],
  );
  return row!;
}
