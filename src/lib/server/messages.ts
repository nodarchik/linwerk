import "server-only";
import { Pool } from "pg";

/** A contact-form message as the admin panel shows it. */
export interface Message {
  id: number;
  name: string;
  email: string;
  topic: string;
  message: string;
  createdAt: Date;
  read: boolean;
  /** Whether the notification email went out. */
  emailed: boolean;
  /** The file name of the CV sent with a job application, when there is one. */
  cvName: string | null;
}

/** A form message to save; a job application also carries the CV file. */
export type NewMessage = Pick<Message, "name" | "email" | "topic" | "message"> & {
  cv?: { name: string; data: Buffer };
};

let pool: Pool | undefined;
let ready: Promise<unknown> | undefined;

/** The database, with the table made on first use. Throws when DATABASE_URL is not set. */
async function db(): Promise<Pool> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  pool ??= new Pool({ connectionString: url, max: 3 });
  ready ??= pool
    .query(
      `create table if not exists contact_messages (
        id bigint generated always as identity primary key,
        name text not null,
        email text not null,
        topic text not null,
        message text not null,
        created_at timestamptz not null default now(),
        read boolean not null default false,
        emailed boolean not null default false
      );
      alter table contact_messages add column if not exists cv_name text;
      alter table contact_messages add column if not exists cv bytea`,
    )
    .catch((err) => {
      ready = undefined; // try again on the next request
      throw err;
    });
  await ready;
  return pool;
}

export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

export async function addMessage(m: NewMessage): Promise<number> {
  const { rows } = await (
    await db()
  ).query(
    `insert into contact_messages (name, email, topic, message, cv_name, cv)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [m.name, m.email, m.topic, m.message, m.cv?.name ?? null, m.cv?.data ?? null],
  );
  return Number(rows[0].id);
}

/** How many messages arrived in the last hour: the form's flood limit. */
export async function recentCount(): Promise<number> {
  const { rows } = await (
    await db()
  ).query(
    "select count(*)::int as n from contact_messages where created_at > now() - interval '1 hour'",
  );
  return rows[0].n;
}

export async function markEmailed(id: number) {
  await (await db()).query("update contact_messages set emailed = true where id = $1", [id]);
}

export async function listMessages(): Promise<Message[]> {
  const { rows } = await (
    await db()
  ).query(
    `select id, name, email, topic, message, created_at, read, emailed, cv_name
     from contact_messages order by created_at desc limit 500`,
  );
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    email: r.email,
    topic: r.topic,
    message: r.message,
    createdAt: r.created_at,
    read: r.read,
    emailed: r.emailed,
    cvName: r.cv_name,
  }));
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
