import "server-only";
import type { PoolClient } from "pg";
import { isRoleAddress } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { ContactStatus, Email } from "@/lib/growth/types";
import { kvGet, kvSet, LONG_TIMEOUT_MS, one, q, tx } from "./db";
import { hasDemoData } from "./demo";
import {
  ADDRESS,
  EMPTY_EMAIL,
  ERASED,
  erasePeople,
  idInPayload,
  personOfRun,
  type Person,
} from "./erase";
import { companyOptOut } from "./mail/unsubscribe";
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
 * A transaction that erases somebody. It first locks the person and then the rows that name them, among which are their
 * colleagues': two people of one company erased at the same moment would each wait for the other, and Postgres would
 * end one of them. So one erasure goes after the other. Another kind of work can still meet it the same way, such as
 * the stop of a whole company; nothing has been changed then, and it is tried again.
 */
async function erasing<T>(work: (db: PoolClient) => Promise<T>): Promise<T> {
  for (let left = 3; ; left -= 1) {
    try {
      return await tx(
        async (db) => {
          await db.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.erase'))");
          return work(db);
        },
        { timeoutMs: LONG_TIMEOUT_MS },
      );
    } catch (err) {
      if (!left || (err as { code?: string }).code !== "40P01") throw err;
    }
  }
}

/** SQL: the companies where a message to one of the people $1 waits for a decision or for its turn to leave. */
const WITH_A_MESSAGE = `
  select company_id from growth.emails
  where contact_id = any($1) and direction = 'out' and status in ('pending_approval', 'approved')
  union
  select company_id from growth.handoffs
  where contact_id = any($1) and kind = 'linkedin_touch' and status = 'open'`;

/**
 * Says that a message was withdrawn because the time was up for the person it was to. Somebody asked for it or was about
 * to read it, so it may not go in silence. Who the person was is not said: that has just been erased.
 */
const tellWithdrawn = (db: PoolClient, companyIds: number[]) =>
  db.query(
    `insert into growth.handoffs (kind, company_id, title, brief)
     select 'review', id, left('A message to ' || name || ' was withdrawn', 300),
       'The time for which we may keep the details of the person it was to is over. The details were erased, and the '
         || 'message with them. Nothing was sent. To write to this company, have it researched again on its page, or '
         || 'add a contact there.'
     from growth.companies where id = any($1) order by id`,
    [companyIds],
  );

/**
 * Erases the personal details of people whose retention period is over, and says whether it got through all of them.
 * The row stays, marked and in a status no queue reads, so counts and history hold.
 */
async function eraseDue(limits: CutOffs, now: Date, until: number) {
  const params = [limits.neverContacted, limits.noResponse, limits.answered, now];
  const counts = { neverContacted: 0, noResponse: 0, answered: 0 };
  for (let after = 0; ;) {
    const { seen, due } = await erasing(async (db) => {
      const { rows: seen } = await db.query<Due>(
        `${DUE} and k.id > $5 order by k.id limit ${PEOPLE_AT_ONCE} for update of k skip locked`,
        [...params, after],
      );
      const ids = seen.filter((k) => !isSharedMailbox(k)).map((k) => k.id);
      if (!ids.length) return { seen, due: [] };
      await lockEmails(db, ids);
      const { rows: due } = await db.query<Due>(`${DUE} and k.id = any($5)`, [...params, ids]);
      const { rows: withdrawn } = await db.query<{ company_id: number }>(WITH_A_MESSAGE, [
        due.map((k) => k.id),
      ]);
      await erasePeople(db, due, now);
      if (withdrawn.length)
        await tellWithdrawn(
          db,
          withdrawn.map((w) => w.company_id),
        );
      return { seen, due };
    });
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

/** SQL: whether an email's contact is a company's shared mailbox, which is never due for erasure itself. */
const AT_SHARED_MAILBOX = `exists (
  select 1 from growth.contacts k join growth.companies c on c.id = k.company_id
  where k.id = emails.contact_id and k.purged_at is null and k.full_name is null and k.linkedin_url is null
    and c.stage <> 'won' and not c.is_demo)`;

/** SQL: whether whoever has an address asked to be left alone. One that only bounced did not. */
const objected = (address: string) => `exists (
  select 1 from growth.suppressions s where s.kind = 'email' and s.value = lower(btrim(${address}))
    and s.reason in ('unsubscribed', 'complaint', 'manual'))`;

/** SQL: whether an email's contact was erased. What still has text then was written while that happened. */
const ofErased = (table: string) =>
  `exists (select 1 from growth.contacts k where k.id = ${table}.contact_id and k.purged_at is not null)`;

/** SQL: whether the run `r` was about one person who has been erased. */
const RUN_OF_ERASED = `exists (
  select 1 from growth.contacts k where k.purged_at is not null and k.id = ${personOfRun("r")})`;

/** SQL: whether somebody still has to decide about a message that rests on this research, or it is about to leave. */
const BRIEF_IN_USE = `(exists (
  select 1 from growth.emails e where e.research_brief_id = research_briefs.id
    and e.status in ('draft', 'blocked', 'pending_approval', 'approved', 'sending'))
  or exists (select 1 from growth.handoffs h where h.research_brief_id = research_briefs.id and h.status = 'open'))`;

/** What stands in place of an old report. Its page would take an empty text for a question without an answer. */
const REPORT_GONE = "The text of this report was deleted because of its age.";

/** What somebody is when no follow-up goes to them again. */
const NO_MORE_FOLLOW_UPS: ContactStatus[] = [
  "unsubscribed",
  "do_not_contact",
  "not_interested",
  "bounced",
  "finished",
];

/**
 * SQL: people whose date of an absence serves nothing any more: it has passed ($1 is now), they were erased while a note
 * of theirs was filed, or no follow-up goes to them again. Somebody who has replied keeps it: the reply can turn out to
 * be an absence note, and then their follow-ups go on. So does somebody who is finished only by a rehearsal that can
 * still be undone (resetRehearsal): they then go back to where they really are, and the hold must still be there.
 */
const HOLD_IS_OVER = `hold_until is not null and (hold_until <= $1 or purged_at is not null
  or (status in (${NO_MORE_FOLLOW_UPS.map((s) => `'${s}'`).join()})
    and not (status = 'finished' and exists (
      select 1 from growth.emails e where e.contact_id = contacts.id and e.direction = 'out' and e.kind <> 'reply'
        and e.transport = 'dry_run' and e.status in ('sent', 'bounced')))))`;

/**
 * Deletes the agents' work records that are older than settings.retention.traceDays, and says whether it got through
 * all of them. The runs keep their row: what was spent, and how often a company was looked at, is counted from it. Only
 * their text goes.
 */
async function clearRecords(limits: CutOffs, now: Date, until: number): Promise<boolean> {
  const old = limits.trace;
  const pick = (table: string, where: string) =>
    `(select id from growth.${table} where ${where} order by id limit ${ROWS_AT_ONCE})`;
  const work: [sql: string, params: unknown[]][] = [
    [
      // When somebody is back says something about them, so it stays no longer than it holds their follow-ups.
      // The condition stands outside once more: a note filed at this moment changes the row after it was picked, and only
      // what stands outside is asked again of the changed row.
      `update growth.contacts set hold_until = null
       where id in ${pick("contacts", HOLD_IS_OVER)} and (${HOLD_IS_OVER})`,
      [now],
    ],
    [`delete from growth.steps where id in ${pick("steps", "created_at < $1")}`, [old]],
    [
      `delete from growth.jobs where id in ${pick(
        "jobs",
        "coalesce(finished_at, created_at) < $1 and status in ('done', 'failed', 'cancelled')",
      )}`,
      [old],
    ],
    [
      // Finished jobs are gone by now. What is left is a request that waited all this time, or one for somebody who was
      // erased in the moment it was made.
      `update growth.jobs set payload = payload - 'note'
       where id in ${pick(
         "jobs",
         `payload ? 'note' and (created_at < $1 or exists (select 1 from growth.contacts k where k.purged_at is not null
            and (k.id = ${idInPayload("jobs", "contactId")}
              or k.id = (select e.contact_id from growth.emails e where e.id = ${idInPayload("jobs", "email_id")}))))`,
       )}`,
      [old],
    ],
    [
      // Research that no message needs any more. What it says about the company may still help with the next message;
      // what it says about a person, and what somebody wanted to say to them, may not stay that long.
      `update growth.research_briefs set person = null, owner_note = null
       where id in ${pick(
         "research_briefs",
         `created_at < $1 and (person is not null or owner_note is not null) and not ${BRIEF_IN_USE}`,
       )}`,
      [old],
    ],
    [
      `delete from growth.research_briefs where id in ${pick(
        "research_briefs",
        `(created_at < $1 and not ${BRIEF_IN_USE}) or ${ofErased("research_briefs")}`,
      )}`,
      [limits.noResponse],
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
         `direction = 'in'
            and coalesce(received_at, created_at) < case
              when classification = 'unsubscribe' or ${objected("from_addr")} then $2::timestamptz else $1::timestamptz end
            and (body_text <> '' or subject <> '' or from_addr is not null)
            and (contact_id is null or ${AT_SHARED_MAILBOX})
            and not exists (select 1 from growth.handoffs h where h.email_id = emails.id and h.status = 'open')`,
       )}`,
      [limits.answered, limits.noResponse],
    ],
    [
      // Our answer to somebody behind a shared mailbox went to their own address, which is stored nowhere else.
      `update growth.emails set ${EMPTY_EMAIL}
       where status <> 'sending' and id in ${pick(
         "emails",
         `direction = 'out' and kind = 'reply' and status <> 'sending' and to_addr is not null
            and coalesce(sent_at, created_at) < case
              when ${objected("to_addr")} then $2::timestamptz else $1::timestamptz end
            and ${AT_SHARED_MAILBOX}
            and lower(btrim(to_addr)) is distinct from
              (select lower(btrim(k.email)) from growth.contacts k where k.id = emails.contact_id)`,
       )}`,
      [limits.answered, limits.noResponse],
    ],
    [
      // One that went to the shared address itself can greet whoever wrote from there by name. The address is the
      // company's and stays.
      `update growth.emails set subject = '', original_subject = null, body_text = '', original_body = null,
         approved_body = null, guard = null,
         settled_at = case when status = 'failed' then coalesce(settled_at, now()) else settled_at end
       where id in ${pick(
         "emails",
         `direction = 'out' and kind = 'reply'
            and status in ('sent', 'bounced', 'failed', 'cancelled', 'rejected', 'blocked')
            and coalesce(sent_at, created_at) < case
              when ${objected("to_addr")} then $2::timestamptz else $1::timestamptz end
            and ${AT_SHARED_MAILBOX}
            and (body_text <> '' or subject <> '' or guard is not null
              or coalesce(original_subject, original_body, approved_body) is not null)`,
       )}`,
      [limits.answered, limits.noResponse],
    ],
    [
      // An agent can be writing to a person while they are erased, and stores its text afterwards.
      `update growth.emails set ${EMPTY_EMAIL}
       where status <> 'sending' and id in ${pick(
         "emails",
         `status <> 'sending' and ${ofErased("emails")}
            and (body_text <> '' or subject <> '' or guard is not null
              or coalesce(original_subject, original_body, approved_body) is not null
              or (status = 'rejected' and reject_reason is not null)
              or case direction when 'out' then to_addr else from_addr end is not null)`,
       )}`,
      [],
    ],
    [
      // And for the trace of that work: what the model read and wrote about them until the run ended.
      `update growth.steps set input = null, output = null
       where id in ${pick(
         "steps",
         `(input is not null or output is not null) and run_id in (
            select r.id from growth.runs r where r.status <> 'running' and ${RUN_OF_ERASED})`,
       )}`,
      [],
    ],
    [
      `update growth.runs set title = null, summary = null, error = null
       where id in (select r.id from growth.runs r
         where r.status <> 'running' and (r.summary is not null or r.error is not null) and ${RUN_OF_ERASED}
         order by r.id limit ${ROWS_AT_ONCE})`,
      [],
    ],
    [
      // The same for what was noted about their messages, whose subject is part of it.
      `update growth.events set summary = $1, data = data - 'reply_to'
       where id in ${pick(
         "events",
         `type = 'email.reply' and ref_type = 'email' and summary <> $1 and exists (
            select 1 from growth.emails e join growth.contacts k on k.id = e.contact_id
            where e.id = events.ref_id and k.purged_at is not null)`,
       )}`,
      ["Reply from somebody whose details were erased"],
    ],
    [
      // A task without a run or a draft was made by a rule and names nobody, but it can be the person asking about
      // their data after the erasure. It stays until somebody has dealt with it.
      `update growth.handoffs set brief = '${ERASED}', draft = null, reject_reason = null,
         title = case when run_id is null and draft is null then title
                      else 'About a person whose details were erased' end,
         closed_at = coalesce(closed_at, now()),
         status = case when status = 'open' then 'dismissed' else status end
       where id in ${pick(
         "handoffs",
         `${ofErased("handoffs")} and (brief not in ('', '${ERASED}') or draft is not null or reject_reason is not null)
            and (status <> 'open' or run_id is not null or draft is not null)`,
       )}`,
      [],
    ],
    [
      // What was noted about a message goes with it, and in any case with those who answered.
      `update growth.handoffs set brief = '', draft = null, reject_reason = null, title = regexp_replace(title, '${ADDRESS}', '${ERASED}', 'g')
       where id in ${pick(
         "handoffs",
         `status <> 'open' and (brief not in ('', '${ERASED}') or draft is not null or reject_reason is not null or title ~ '${ADDRESS}')
            and (closed_at < $1 or exists (
              select 1 from growth.emails e
              where e.id = handoffs.email_id and e.direction = 'in' and e.from_addr is null and e.body_text = ''))`,
       )}`,
      [limits.answered],
    ],
    [
      // The address they asked to be answered at. Usually the event has gone long before the message.
      `update growth.events set data = data - 'reply_to'
       where id in ${pick(
         "events",
         `type = 'email.reply' and ref_type = 'email' and data ? 'reply_to' and exists (
            select 1 from growth.emails e where e.id = events.ref_id and e.from_addr is null and e.body_text = '')`,
       )}`,
      [],
    ],
    [
      // Which messages a task was made for already (mail/inbound.ts). None is read again after so long.
      `delete from growth.kv where key in (
         select key from growth.kv where starts_with(key, 'asked:') and updated_at < $1 order by key limit ${ROWS_AT_ONCE})`,
      [old],
    ],
    [
      // The reports may name people who have no record of their own, whom no erasure reaches. The figures stay. The
      // title of an answer is the beginning of the question, that of a morning report is its date.
      `update growth.reports set body_md = $2, question = null,
         title = case when kind = 'ask' then 'Answered question' else title end
       where id in ${pick("reports", "created_at < $1 and (body_md <> $2 or question is not null)")}`,
      [limits.answered, REPORT_GONE],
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
  const done = finished && (await clearRecords(limits, now, until));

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
 * recorded first, for their company as well, like every opt-out, and it holds even when the erasure has to wait.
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
  if (o.suppress) await companyOptOut(contact, "asked to be erased");

  const outcome = await erasing(async (db): Promise<{ erased: boolean; why?: string }> => {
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
  });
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
 * email would turn "not now" into follow-ups they never agreed to.
 */
export async function raiseComeBacks(
  settings: Settings,
  now = new Date(),
): Promise<ComeBackReport> {
  const people = await q<Returning>(
    `select k.id, k.company_id, k.email, k.full_name, c.name as company_name, k.next_step_at
     from growth.contacts k join growth.companies c on c.id = k.company_id
     where k.status = 'replied' and k.next_step_at <= $1 and k.purged_at is null and not c.is_demo
       -- Somebody else there may have asked for the whole company since.
       and c.outreach_stopped_at is null
     order by k.next_step_at, k.id`,
    [now],
  );
  const day = (at: Date) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, dateStyle: "long" }).format(at);

  let handoffs = 0;
  for (const p of people) {
    // The address itself, or all of its domain, may have been listed since.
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
