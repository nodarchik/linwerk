import "server-only";
import { db } from "@/lib/server/db";

/** A form message as the admin panel shows it. */
export interface Message {
  id: number;
  name: string;
  email: string;
  topic: string;
  /** What the sender wrote in their own words; may be empty. */
  message: string;
  /** The form's other answers, in order. */
  details: [string, string][];
  createdAt: Date;
  read: boolean;
  /** Whether the notification email went out. */
  emailed: boolean;
  /** Whether another attempt at the email is planned. */
  emailPending: boolean;
  /** The file name of the CV sent with a job application, when there is one. */
  cvName: string | null;
  consentAt: Date | null;
  deleteAfter: Date | null;
}

/** A form message to save; a job application also carries the CV file and the answer about keeping it. */
export type NewMessage = Pick<Message, "name" | "email" | "topic" | "message" | "details"> & {
  cv?: { name: string; data: Buffer };
  /** The words the applicant agreed to, when they ticked the box. */
  consent?: string;
};

export const PAGE_SIZE = 50;
export const MAX_ATTEMPTS = 6;

const COLUMNS = `id, name, email, topic, message, details, created_at, read, emailed, next_attempt_at, cv_name,
  consent_at, delete_after`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toMessage = (r: any): Message => ({
  id: Number(r.id),
  name: r.name,
  email: r.email,
  topic: r.topic,
  message: r.message,
  details: r.details ?? [],
  createdAt: r.created_at,
  read: r.read,
  emailed: r.emailed,
  emailPending: r.next_attempt_at !== null,
  cvName: r.cv_name,
  consentAt: r.consent_at,
  deleteAfter: r.delete_after,
});

/**
 * How many days a message is kept, as the privacy policy says. An application without consent has no fixed period
 * until APPLICATION_RETENTION_DAYS is set: null, and the panel shows it.
 */
function daysToKeep(m: NewMessage): number | null {
  if (m.topic !== "application") return 730;
  if (m.consent) return 365;
  const days = Number(process.env.APPLICATION_RETENTION_DAYS);
  return Number.isInteger(days) && days > 0 ? days : null;
}

/** Saves a message and puts its email in the queue. */
export async function addMessage(m: NewMessage): Promise<number> {
  const { rows } = await (
    await db()
  ).query(
    `insert into contact_messages
       (name, email, topic, message, details, cv_name, cv, consent_at, consent_text, delete_after, next_attempt_at)
     values ($1, $2, $3, $4, $5, $6, $7, case when $8::text is null then null else now() end, $8,
       now() + make_interval(days => $9::int), now())
     returning id`,
    [
      m.name,
      m.email,
      m.topic,
      m.message,
      JSON.stringify(m.details),
      m.cv?.name ?? null,
      m.cv?.data ?? null,
      m.consent ?? null,
      daysToKeep(m),
    ],
  );
  return Number(rows[0].id);
}

/**
 * Takes the messages whose email is due, and plans the next attempt before this one is made (5 minutes later, then
 * 20, 80 …): if this instance dies midway the email is still sent. Two instances never take the same message.
 */
export async function claimDue(limit = 10): Promise<(Message & { attempt: number })[]> {
  const { rows } = await (
    await db()
  ).query(
    `update contact_messages set
       email_attempts = email_attempts + 1,
       next_attempt_at = now() + interval '5 minutes' * power(4, email_attempts)
     where id in (
       select id from contact_messages where next_attempt_at <= now()
       order by next_attempt_at limit $1 for update skip locked)
     returning ${COLUMNS}, email_attempts`,
    [limit],
  );
  return rows.map((r) => ({ ...toMessage(r), attempt: r.email_attempts }));
}

export async function markEmailed(id: number) {
  await (
    await db()
  ).query(
    "update contact_messages set emailed = true, next_attempt_at = null, last_error = null where id = $1",
    [id],
  );
}

export async function markFailed(id: number, error: string, giveUp: boolean) {
  await (
    await db()
  ).query(
    `update contact_messages set last_error = $2,
       next_attempt_at = case when $3 then null else next_attempt_at end where id = $1`,
    [id, error.slice(0, 300), giveUp],
  );
}

/**
 * One page of messages, newest first; `q` matches a part of the name or email, `id` picks one message instead. `topic`
 * and `unread` narrow the list further.
 */
export async function listMessages(
  q: string,
  page: number,
  id = 0,
  {
    topic,
    unread = false,
    perPage = PAGE_SIZE,
  }: { topic?: string; unread?: boolean; perPage?: number } = {},
) {
  const where = `where ($2::bigint = 0 or id = $2) and
       ($1 = '' or strpos(lower(name), lower($1)) > 0 or strpos(lower(email), lower($1)) > 0) and
       ($3::text is null or topic = $3) and (not $4::boolean or not read)`;
  const params = [id ? "" : q, id, topic ?? null, unread];
  const pool = await db();
  const [list, count] = await Promise.all([
    pool.query(
      `select ${COLUMNS} from contact_messages ${where}
       order by created_at desc, id desc limit $5 offset $6`,
      [...params, perPage, (page - 1) * perPage],
    ),
    pool.query(
      `select count(*)::int as total, (count(*) filter (where not read))::int as unread
       from contact_messages ${where}`,
      params,
    ),
  ]);
  return {
    messages: list.rows.map(toMessage),
    total: count.rows[0].total as number,
    unread: count.rows[0].unread as number,
  };
}

/** The topics that have a message, for the filter of the list. */
export async function messageTopics(): Promise<string[]> {
  const { rows } = await (
    await db()
  ).query("select distinct topic from contact_messages order by topic");
  return rows.map((r) => r.topic);
}

export async function messageExists(id: number): Promise<boolean> {
  const { rowCount } = await (
    await db()
  ).query("select 1 from contact_messages where id = $1", [id]);
  return rowCount === 1;
}

/** Every message nobody has opened yet, job applications included: each of them waits for a person. */
export async function countUnread(): Promise<number> {
  const { rows } = await (
    await db()
  ).query("select count(*)::int as n from contact_messages where not read");
  return rows[0].n;
}

/** Everything held about one address, for a person who asks for their data. CV files are listed by name. */
export async function allFrom(email: string): Promise<Message[]> {
  const { rows } = await (
    await db()
  ).query(
    `select ${COLUMNS} from contact_messages where lower(email) = lower($1) order by created_at`,
    [email],
  );
  return rows.map(toMessage);
}

export async function eraseAllFrom(email: string) {
  await (await db()).query("delete from contact_messages where lower(email) = lower($1)", [email]);
}

/** The CV saved with a job application, or null when the message has none. */
export async function getCv(id: number): Promise<{ name: string; data: Buffer } | null> {
  const { rows } = await (
    await db()
  ).query("select cv_name, cv from contact_messages where id = $1 and cv is not null", [id]);
  return rows[0] ? { name: rows[0].cv_name, data: rows[0].cv } : null;
}

export async function setRead(id: number, read: boolean) {
  await (await db()).query("update contact_messages set read = $2 where id = $1", [id, read]);
}

export async function deleteMessage(id: number) {
  await (await db()).query("delete from contact_messages where id = $1", [id]);
}

/** The ids of messages past their deletion date; removes them only when `remove` is set. */
export async function expireMessages(remove: boolean): Promise<number[]> {
  const { rows } = await (
    await db()
  ).query(
    remove
      ? "delete from contact_messages where delete_after <= now() returning id"
      : "select id from contact_messages where delete_after <= now() order by id",
  );
  return rows.map((r) => Number(r.id));
}
