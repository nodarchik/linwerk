import "server-only";
import type { PoolClient } from "pg";
import { isRoleAddress } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Email } from "@/lib/growth/types";
import { forgetAddresses } from "../sign-in-limit";
import { kvGet, kvSet, LONG_TIMEOUT_MS, one, q, tx } from "./db";
import { hasDemoData } from "./demo";
import { erasePeople, type Person } from "./erase";
import { stopContact } from "./mail/unsubscribe";
import { getContact, isSuppressed } from "./store/crm";
import { acquireLease, logEvent, releaseLease } from "./store/runs";
import { isKilled } from "./store/settings";

/* What happens to a person's record as time passes: details nobody needs any more are erased, the agents' old work
   records are deleted, and a person who asked for "later" is put in front of the team when later has come. All of it
   runs once a day, from the tick. */

const DAY = 86_400_000;

/** Unsubscribe links are checked against the stored address, and they must work for 30 days in the US and 60 in Canada. */
const MIN_AFTER_MESSAGE_DAYS = 60;

/** People erased in one transaction. Their traces are searched for together, so one pass over the tables serves all. */
const PEOPLE_AT_ONCE = 20;

/** Rows deleted by one statement, so that none of them holds the tables for long. */
const ROWS_AT_ONCE = 5000;

/**
 * How long the daily work may take in one tick. It stops between two portions, and the next tick goes on: sending and
 * the agents wait for it.
 */
const TIME_LIMIT_MS = 60_000;

/** Longer than the time limit and one last statement at its own limit, so that no other tick starts beside it. */
const LEASE_SECONDS = (TIME_LIMIT_MS + 2 * LONG_TIMEOUT_MS) / 1000;

export interface PurgeReport {
  /** People erased who were stored and never written to. */
  neverContacted: number;
  /** People erased who were written to and never answered, or asked to be left alone. */
  noResponse: number;
  /** People erased who had answered, long after the last message. Left out when there are none. */
  answered?: number;
  /** The time was up before all of it was done. The next tick goes on. */
  unfinished?: true;
  skipped?: string;
}

export interface ComeBackReport {
  /** People handed to the team because the time they asked for has come. */
  handoffs: number;
  unfinished?: true;
  skipped?: string;
}

function days(value: number, name: string): number {
  // Zero, or a field saved empty, would erase everyone at once, and that cannot be undone.
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`The setting retention.${name} must be at least 1 day; nothing was erased`);
  }
  return value;
}

/** What is older than these moments goes. Read as a whole before anything is erased, so that a slip stops all of it. */
function cutOffs({ retention }: Settings, now: Date) {
  const before = (n: number) => new Date(now.getTime() - n * DAY);
  return {
    neverContacted: before(days(retention.neverContactedDays, "neverContactedDays")),
    noResponse: before(
      Math.max(days(retention.noResponseDays, "noResponseDays"), MIN_AFTER_MESSAGE_DAYS),
    ),
    answered: before(
      Math.max(days(retention.answeredDays, "answeredDays"), MIN_AFTER_MESSAGE_DAYS),
    ),
    trace: before(days(retention.traceDays, "traceDays")),
  };
}
type CutOffs = ReturnType<typeof cutOffs>;

interface Due extends Person {
  why: "neverContacted" | "noResponse" | "answered";
}

/**
 * A company's shared address (info@) without a name belongs to the company, not to a person, and nobody's details
 * would be protected by erasing it. The address itself has to say so: an agent's label is not enough.
 */
const isSharedMailbox = (k: Due) =>
  !k.full_name && !k.linkedin_url && k.email !== null && isRoleAddress(k.email);

const PERSON = `k.id, k.company_id, c.name as company_name, k.full_name, k.first_name, k.linkedin_url, k.email`;

/**
 * People whose period is over. $1, $2 and $3 are the cut-off moments for those never written to, those who did not
 * answer and those who did; $4 is now.
 */
const DUE = `
  select ${PERSON}, w.why
  from growth.contacts k
  join growth.companies c on c.id = k.company_id
  cross join lateral (
    select
      -- A rehearsal's message is stored as sent, but it never reached anyone.
      -- A failed email has a sent_at only when its send was cut off: it may have arrived.
      max(e.sent_at) filter (where e.direction = 'out' and e.status in ('sent', 'bounced', 'failed')
        and e.transport is distinct from 'dry_run') as sent,
      -- Bounces and out-of-office notes are filed under other kinds: a machine's answer is not the person's.
      max(coalesce(e.received_at, e.created_at)) filter (where e.direction = 'in' and e.kind = 'inbound') as received
    from growth.emails e where e.contact_id = k.id
  ) mail
  cross join lateral (
    -- What a person writes themselves, on LinkedIn or from their own mailbox, shows only in the task they close as done.
    select max(h.closed_at) as at from growth.handoffs h
    where h.contact_id = k.id and h.kind in ('linkedin_touch', 'reply_needed', 'meeting') and h.status = 'done'
  ) by_hand
  cross join lateral (
    select greatest(mail.sent, mail.received, by_hand.at) as at,
      -- Whoever asked to be left alone is not somebody we are in touch with, however they said so.
      k.status not in ('unsubscribed', 'do_not_contact')
        and (mail.received is not null or k.status in ('replied', 'interested')) as answered
  ) last
  cross join lateral (
    select case when last.answered then 'answered' when last.at is null then 'neverContacted'
                else 'noResponse' end as why
  ) w
  where k.purged_at is null and not c.is_demo
    and case w.why when 'answered' then coalesce(last.at, k.created_at) <= $3
                   when 'neverContacted' then k.created_at <= $1
                   else last.at <= $2 end
    -- A client, and somebody who asked for "later". A date that has passed is raised by the come-backs within a day;
    -- one that never was, because the address has been blocked since, holds nobody back for ever.
    and not (last.answered and (c.stage = 'won' or coalesce(k.next_step_at > $4::timestamptz - interval '30 days', false)))
    -- A question or a request may be waiting in it. A LinkedIn note that nobody sent is only an unsent message.
    and not exists (select 1 from growth.handoffs h where h.contact_id = k.id and h.status = 'open'
                    and not (h.kind = 'linkedin_touch' and w.why = 'neverContacted'))
    -- The outcome of a message that is on its way is not known yet.
    and not exists (select 1 from growth.emails e
                    where e.contact_id = k.id and e.direction = 'out' and e.status = 'sending')`;

/**
 * The sender claims a message by updating its row. With the rows locked nothing more can be claimed, and a claim made
 * before shows in what is read afterwards.
 */
const lockEmails = (db: PoolClient, contactIds: number[]) =>
  db.query(`select id from growth.emails where contact_id = any($1) order by id for update`, [
    contactIds,
  ]);

/**
 * Erases the personal details of people whose retention period is over, and says whether it got through all of them.
 * The row stays, marked and in a status no queue reads, so counts and history hold.
 */
async function eraseDue(limits: CutOffs, now: Date, until: number) {
  const params = [limits.neverContacted, limits.noResponse, limits.answered, now];
  const counts = { neverContacted: 0, noResponse: 0, answered: 0 };
  for (let after = 0; ;) {
    const { seen, due } = await tx(
      async (db) => {
        const { rows: seen } = await db.query<Due>(
          `${DUE} and k.id > $5 order by k.id limit ${PEOPLE_AT_ONCE} for update of k skip locked`,
          [...params, after],
        );
        const ids = seen.filter((k) => !isSharedMailbox(k)).map((k) => k.id);
        if (!ids.length) return { seen, due: [] };
        await lockEmails(db, ids);
        const { rows: due } = await db.query<Due>(`${DUE} and k.id = any($5)`, [...params, ids]);
        await erasePeople(db, due, now);
        return { seen, due };
      },
      { timeoutMs: LONG_TIMEOUT_MS },
    );
    for (const { why } of due) counts[why] += 1;
    if (seen.length < PEOPLE_AT_ONCE) return { counts, finished: true };
    if (Date.now() >= until) return { counts, finished: false };
    after = seen[seen.length - 1].id;
  }
}

/**
 * Events that are the record itself, not only a line in the feed: the figures, the stage of a company and why, a stop of
 * sending and the change of a setting that ended it.
 */
const LASTING_EVENTS = [
  "company.stage",
  "company.stage.undone",
  "company.qualified",
  "company.disqualified",
  "company.reopened",
  "company.given_up",
  "sending.paused",
  "settings.changed",
];

/**
 * Deletes the agents' work records that are older than settings.retention.traceDays, and says whether it got through
 * all of them. The runs keep their row: what was spent, and how often a company was looked at, is counted from it. Only
 * their text goes.
 */
async function clearRecords(limits: CutOffs, until: number): Promise<boolean> {
  const old = limits.trace;
  const pick = (table: string, where: string) =>
    `(select id from growth.${table} where ${where} order by id limit ${ROWS_AT_ONCE})`;
  const work: [sql: string, params: unknown[]][] = [
    [`delete from growth.steps where id in ${pick("steps", "created_at < $1")}`, [old]],
    [
      `delete from growth.jobs where id in ${pick(
        "jobs",
        "coalesce(finished_at, created_at) < $1 and status in ('done', 'failed', 'cancelled')",
      )}`,
      [old],
    ],
    [
      `delete from growth.events where id in ${pick("events", "created_at < $1 and type <> all($2)")}`,
      [old, LASTING_EVENTS],
    ],
    [
      // Which companies a research run was about, by their domains, is read to tell how often each was tried.
      `update growth.runs set title = null, summary = null, error = null,
         input = case when input ? 'companies' then jsonb_build_object('companies', input->'companies') end
       where id in ${pick(
         "runs",
         `started_at < $1 and status <> 'running' and (title is not null or summary is not null or error is not null
            or (input is not null and not (input ? 'companies')))`,
       )}`,
      [old],
    ],
    [
      // An answer from somebody who is not on record, or to a company's shared mailbox. Erasing goes by person and would
      // never reach it, but it can name the people who write there, or a colleague they refer us to.
      `update growth.emails set subject = '', body_text = '', from_addr = null, updated_at = now()
       where id in ${pick(
         "emails",
         `direction = 'in' and coalesce(received_at, created_at) < $1
            and (body_text <> '' or subject <> '' or from_addr is not null)
            and (contact_id is null or exists (
              select 1 from growth.contacts k join growth.companies c on c.id = k.company_id
              where k.id = contact_id and k.purged_at is null and k.full_name is null and k.linkedin_url is null
                and c.stage <> 'won' and not c.is_demo))
            and not exists (select 1 from growth.handoffs h where h.email_id = growth.emails.id and h.status = 'open')`,
       )}`,
      [limits.answered],
    ],
    [
      // The same for what was noted about it.
      `update growth.handoffs set brief = '', draft = null
       where id in ${pick("handoffs", "status <> 'open' and closed_at < $1 and (brief <> '' or draft is not null)")}`,
      [limits.answered],
    ],
  ];
  for (const [sql, params] of work) {
    for (;;) {
      if (Date.now() >= until) return false;
      const { rowCount } = await tx((db) => db.query(sql, params), { timeoutMs: LONG_TIMEOUT_MS });
      if ((rowCount ?? 0) < ROWS_AT_ONCE) break;
    }
  }
  return true;
}

/** The daily clean-up: people whose period is over, then the old work records, for as long as `limitMs` allows. */
export async function purgeContacts(
  settings: Settings,
  now = new Date(),
  limitMs = TIME_LIMIT_MS,
): Promise<PurgeReport> {
  const until = Date.now() + limitMs;
  const limits = cutOffs(settings, now);
  const { counts, finished } = await eraseDue(limits, now, until);
  const { neverContacted, noResponse, answered } = counts;
  const total = neverContacted + noResponse + answered;
  const done = finished && (await clearRecords(limits, until));
  if (done) await forgetAddresses();

  const groups = [
    `${neverContacted} never written to`,
    `${noResponse} who never answered or objected`,
    ...(answered ? [`${answered} who had answered long ago`] : []),
  ];
  const data = { neverContacted, noResponse, ...(answered ? { answered } : {}) };
  await logEvent(
    "contacts.purged",
    total
      ? `Erased the details of ${total} ${total === 1 ? "person" : "people"}: ${groups.join(", ")}`
      : "Checked the retention periods: nobody's details were due to be erased",
    { data },
  );
  return { ...data, ...(done ? {} : { unfinished: true as const }) };
}

/**
 * Erases one person now, for a request to be forgotten. With `suppress` they also asked not to be contacted: that is
 * recorded first, and it holds even when the erasure has to wait.
 */
export async function erasePerson(
  contactId: number,
  o: { suppress: boolean },
): Promise<{ erased: boolean; why?: string }> {
  const contact = await getContact(contactId);
  if (!contact) return { erased: false, why: "This person is not on record any more." };
  if (contact.purged_at) {
    return { erased: false, why: "The details of this person were erased already." };
  }
  if (o.suppress) await stopContact(contactId, contact.email, "unsubscribed", "asked to be erased");

  const outcome = await tx(
    async (db): Promise<{ erased: boolean; why?: string }> => {
      const { rows } = await db.query<Person>(
        `select ${PERSON} from growth.contacts k join growth.companies c on c.id = k.company_id
         where k.id = $1 and k.purged_at is null for update of k`,
        [contactId],
      );
      if (!rows.length) {
        return { erased: false, why: "The details of this person were erased already." };
      }
      await lockEmails(db, [contactId]);
      const { rows: going } = await db.query(
        `select 1 from growth.emails where contact_id = $1 and status = 'sending' limit 1`,
        [contactId],
      );
      if (going.length) {
        return {
          erased: false,
          why: "An email to this person is being sent right now. Try again in a few minutes.",
        };
      }
      await erasePeople(db, rows, new Date());
      return { erased: true };
    },
    { timeoutMs: LONG_TIMEOUT_MS },
  );
  if (outcome.erased) {
    await logEvent("contacts.purged", "Erased the details of one person, as a person asked for", {
      refType: "contact",
      refId: contactId,
      data: { onRequest: true },
    });
  }
  return outcome;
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
 * succeeded, so one that failed or ran out of time is taken up by the next tick; the lease keeps overlapping ticks
 * apart.
 */
async function onceADay<T extends { unfinished?: true }>(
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
  const lease = await acquireLease(key, LEASE_SECONDS);
  if (!lease) return { ...idle, skipped: "Another tick is doing it" };
  try {
    // Another tick may have finished between the first look and the lease.
    if (await isDone()) return done;
    const result = await run();
    if (!result.unfinished) await kvSet(key, today);
    return result;
  } finally {
    await releaseLease(key, lease);
  }
}

export const purgeDaily = (
  settings: Settings,
  now = new Date(),
  limitMs?: number,
): Promise<PurgeReport> =>
  onceADay<PurgeReport>("purge", settings, now, { neverContacted: 0, noResponse: 0 }, () =>
    purgeContacts(settings, now, limitMs),
  );

export const comeBacksDaily = (settings: Settings, now = new Date()): Promise<ComeBackReport> =>
  onceADay("come-backs", settings, now, { handoffs: 0 }, () => raiseComeBacks(settings, now));
