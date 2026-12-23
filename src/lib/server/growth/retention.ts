import "server-only";
import { isRoleAddress } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Email } from "@/lib/growth/types";
import { kvGet, kvSet, one, q, tx } from "./db";
import { hasDemoData } from "./demo";
import { isSuppressed } from "./store/crm";
import { acquireLease, logEvent, releaseLease } from "./store/runs";
import { isKilled } from "./store/settings";

/* What happens to a person's record as time passes: details nobody needs any more are erased, and a person who asked
   for "later" is put in front of the team when later has come. Both run once a day, from the tick. */

const DAY = 86_400_000;

/** Unsubscribe links are checked against the stored address, and they must work for 30 days in the US and 60 in Canada. */
const MIN_AFTER_MESSAGE_DAYS = 60;

export interface PurgeReport {
  /** People erased who were stored and never written to. */
  neverContacted: number;
  /** People erased who were written to and never answered. */
  noResponse: number;
  skipped?: string;
}

export interface ComeBackReport {
  /** People handed to the team because the time they asked for has come. */
  handoffs: number;
  skipped?: string;
}

function days(value: number, name: string): number {
  // Zero, or a field saved empty, would erase everyone at once, and that cannot be undone.
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`The setting retention.${name} must be at least 1 day; nothing was erased`);
  }
  return value;
}

interface Due {
  id: number;
  /** Whether anybody ever wrote to them. */
  written: boolean;
  full_name: string | null;
  linkedin_url: string | null;
  email: string | null;
}

/**
 * A company's shared address (info@) without a name belongs to the company, not to a person, and nobody's details
 * would be protected by erasing it. The address itself has to say so: an agent's label is not enough.
 */
const isSharedMailbox = (k: Due) =>
  !k.full_name && !k.linkedin_url && k.email !== null && isRoleAddress(k.email);

/** People whose period is over. $1 and $2 are the two cut-off moments. */
const DUE = `
  select k.id, last.at is not null as written, k.full_name, k.linkedin_url, k.email
  from growth.contacts k
  join growth.companies c on c.id = k.company_id
  cross join lateral (
    select max(t.at) as at from (
      -- A rehearsal's message is stored as sent, but it never reached anyone.
      select e.sent_at as at from growth.emails e
      -- A failed email has a sent_at only when its send was cut off: it may have arrived.
      where e.contact_id = k.id and e.direction = 'out' and e.status in ('sent', 'bounced', 'failed')
        and e.transport is distinct from 'dry_run'
      union all
      -- A LinkedIn note is sent by a person, who closes its handoff as done.
      select h.closed_at from growth.handoffs h
      where h.contact_id = k.id and h.kind = 'linkedin_touch' and h.status = 'done'
    ) t
  ) last
  where k.purged_at is null and not c.is_demo
    and case when last.at is null then k.created_at <= $1 else last.at <= $2 end
    and k.status not in ('replied', 'interested')
    -- Bounces and out-of-office notes are filed under other kinds: a machine's answer is not the person's.
    and not exists (select 1 from growth.emails e
                    where e.contact_id = k.id and e.direction = 'in' and e.kind = 'inbound')
    and not exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open')
    -- The outcome of a message that is on its way is not known yet.
    and not exists (select 1 from growth.emails e
                    where e.contact_id = k.id and e.direction = 'out' and e.status = 'sending')`;

const ERASED = "[erased]";

/** The person's name, address and profile link taken out of a text that others also need. `k` is their contact. */
const without = (column: string) =>
  ["k.full_name", "k.email", "k.linkedin_url"].reduce(
    (sql, detail) => `replace(${sql}, coalesce(${detail}, ''), '${ERASED}')`,
    column,
  );

/**
 * Erases the personal details of people whose retention period is over. The row stays, marked and in a status no queue
 * reads, so counts and history hold; so does the text of what was sent to them. The suppression list is left alone,
 * because it is what keeps a person who objected from being written to again.
 */
export async function purgeContacts(settings: Settings, now = new Date()): Promise<PurgeReport> {
  const { neverContactedDays, noResponseDays } = settings.retention;
  const before = (n: number) => new Date(now.getTime() - n * DAY);
  const cutOffs = [
    before(days(neverContactedDays, "neverContactedDays")),
    before(Math.max(days(noResponseDays, "noResponseDays"), MIN_AFTER_MESSAGE_DAYS)),
  ];

  const people = await tx(async (db) => {
    const { rows: found } = await db.query<Due>(
      `${DUE} order by k.id for update of k skip locked`,
      cutOffs,
    );
    const ids = found.filter((k) => !isSharedMailbox(k)).map((k) => k.id);
    if (!ids.length) return [];
    // The sender claims a message by updating its row. With the rows locked nothing more can be claimed, and a claim
    // made since the first look shows in the second.
    await db.query(`select id from growth.emails where contact_id = any($1) for update`, [ids]);
    const { rows: due } = await db.query<Due>(`${DUE} and k.id = any($3)`, [...cutOffs, ids]);
    const gone = [due.map((r) => r.id)];

    // The feed and the closed handoffs name people in their text. This comes first: it needs the names.
    await db.query(
      `with ref as (
         select 'contact' as type, k.id as ref_id, k.id as contact_id
         from growth.contacts k where k.id = any($1)
         union all select 'email', e.id, e.contact_id from growth.emails e where e.contact_id = any($1)
         union all select 'handoff', h.id, h.contact_id from growth.handoffs h where h.contact_id = any($1))
       update growth.events v set summary = ${without("v.summary")}
       from ref join growth.contacts k on k.id = ref.contact_id
       where v.ref_type = ref.type and v.ref_id = ref.ref_id`,
      gone,
    );
    await db.query(
      `update growth.handoffs h set title = ${without("h.title")}, brief = ${without("h.brief")}
       from growth.contacts k where k.id = h.contact_id and k.id = any($1)`,
      gone,
    );
    await db.query(
      `update growth.emails set to_addr = null,
         -- A mail server's refusal quotes the address.
         error = regexp_replace(error, '[^[:space:]<>"]+@[^[:space:]<>"]+', '${ERASED}', 'g'),
         reject_reason = case when status in ('draft', 'blocked', 'pending_approval', 'approved')
                              then 'The details of this person were erased' else reject_reason end,
         status = case when status in ('draft', 'blocked', 'pending_approval', 'approved')
                       then 'cancelled' else status end,
         updated_at = now()
       where contact_id = any($1) and direction = 'out'`,
      gone,
    );
    // All that is left in are automatic notices: a bounce quotes the address, an absence note holds a signature.
    await db.query(
      `update growth.emails set from_addr = null, subject = '', body_text = '', updated_at = now()
       where contact_id = any($1) and direction = 'in'`,
      gone,
    );
    await db.query(
      `update growth.contacts set full_name = null, first_name = null, title = null, email = null,
         email_source = null, linkedin_url = null, notes = null, next_step_at = null,
         status = case when status in ('new', 'queued', 'in_sequence') then 'finished' else status end,
         purged_at = $2, updated_at = now()
       where id = any($1)`,
      [...gone, now],
    );
    return due;
  });

  const noResponse = people.filter((p) => p.written).length;
  const neverContacted = people.length - noResponse;
  await logEvent(
    "contacts.purged",
    people.length
      ? `Erased the details of ${people.length} people: ${neverContacted} never written to, ${noResponse} who never answered`
      : "Checked the retention periods: nobody's details were due to be erased",
    { data: { neverContacted, noResponse } },
  );
  return { neverContacted, noResponse };
}

const QUOTE_LIMIT = 1500;

interface Returning {
  id: number;
  company_id: number;
  email: string | null;
  full_name: string | null;
  company_name: string;
  next_step_at: Date;
}

/**
 * Hands to the team each person who asked for "later" and whose date has come. A person writes to them: an automatic
 * email would turn "not now" into a sequence they never agreed to.
 */
export async function raiseComeBacks(
  settings: Settings,
  now = new Date(),
): Promise<ComeBackReport> {
  const people = await q<Returning>(
    `select k.id, k.company_id, k.email, k.full_name, c.name as company_name, k.next_step_at
     from growth.contacts k join growth.companies c on c.id = k.company_id
     where k.status = 'replied' and k.next_step_at <= $1 and k.purged_at is null and not c.is_demo
     order by k.next_step_at, k.id`,
    [now],
  );
  const day = (at: Date) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, dateStyle: "long" }).format(at);

  let handoffs = 0;
  for (const p of people) {
    // Their whole company may have asked to be left alone since.
    if (p.email && (await isSuppressed(p.email))) continue;
    const said = await one<Email>(
      `select * from growth.emails where contact_id = $1 and direction = 'in' and kind = 'inbound'
       order by (classification = 'not_now') desc nulls last, received_at desc, id desc limit 1`,
      [p.id],
    );
    const text = said?.body_text.trim() ?? "";
    const quote = text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT)}...` : text;
    const brief = [
      said && `On ${day(said.received_at ?? said.created_at)} they wrote:\n"${quote}"`,
      `The date noted for coming back to them was ${day(p.next_step_at)}, and it has come. Nothing is sent to them automatically: write to them yourself if it still makes sense.`,
    ]
      .filter(Boolean)
      .join("\n\n");
    const who = `${p.full_name ?? "the person who replied"} at ${p.company_name}`;
    // One statement, so the date is used up exactly when the handoff exists. Closing it does not bring it back.
    const raised = await one(
      `with due as (
         update growth.contacts k set next_step_at = null, updated_at = now()
         where k.id = $1 and k.status = 'replied' and k.next_step_at <= $2
           and not exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open')
         returning k.id, k.company_id)
       insert into growth.handoffs (kind, contact_id, company_id, email_id, title, brief)
       select 'reply_needed', id, company_id, $3, $4, $5 from due returning id`,
      [p.id, now, said?.id ?? null, `Come back to ${who}`.slice(0, 200), brief],
    );
    if (raised) handoffs += 1;
  }
  return { handoffs };
}

/**
 * Runs a task on the first tick of each day in the report's time zone. The day is noted only when the task has
 * succeeded, so one that failed is tried again by the next tick; the lease keeps overlapping ticks apart.
 */
async function onceADay<T extends object>(
  task: string,
  settings: Settings,
  now: Date,
  idle: T,
  run: () => Promise<T>,
): Promise<T & { skipped?: string }> {
  const key = `daily:${task}`;
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: settings.timezone,
    dateStyle: "short",
  }).format(now);
  const isDone = async () => (await kvGet<string>(key)) === today;
  const done = { ...idle, skipped: "Already done today" };

  if (await isDone()) return done;
  // The tick checked both when it began, but reading the mail and sending can take minutes.
  if (await isKilled()) return { ...idle, skipped: "The kill switch is on" };
  if (await hasDemoData()) return { ...idle, skipped: "Demo data is loaded" };
  if (!(await acquireLease(key, 300))) return { ...idle, skipped: "Another tick is doing it" };
  try {
    // Another tick may have finished between the first look and the lease.
    if (await isDone()) return done;
    const result = await run();
    await kvSet(key, today);
    return result;
  } finally {
    await releaseLease(key);
  }
}

export const purgeDaily = (settings: Settings, now = new Date()): Promise<PurgeReport> =>
  onceADay("purge", settings, now, { neverContacted: 0, noResponse: 0 }, () =>
    purgeContacts(settings, now),
  );

export const comeBacksDaily = (settings: Settings, now = new Date()): Promise<ComeBackReport> =>
  onceADay("come-backs", settings, now, { handoffs: 0 }, () => raiseComeBacks(settings, now));
