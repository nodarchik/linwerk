import "server-only";
import { one, q } from "../db";

/* What came in through the forms on the website, as numbers. The messages themselves are for people: no agent is given
   a name, an address or a text from here. The table belongs to src/lib/server/messages.ts, which makes it when the first
   message arrives: until then it does not exist, and that means "none". */

const noTable = (err: unknown) =>
  typeof err === "object" && err !== null && "code" in err && err.code === "42P01";

export async function orNone<T>(query: Promise<T>, none: T): Promise<T> {
  try {
    return await query;
  } catch (err) {
    if (noTable(err)) return none;
    throw err;
  }
}

/** Every message nobody has opened yet, job applications included: each of them waits for a person. */
export async function countUnread(): Promise<number> {
  const row = await orNone(
    one<{ n: number }>("select count(*)::int as n from contact_messages where not read"),
    null,
  );
  return row?.n ?? 0;
}

/** One line per local day and topic that had any. A job application is no enquiry of a customer and is left out. */
export function enquiries(from: Date, to: Date, tz: string) {
  return orNone(
    q<{ day: string; topic: string; n: number }>(
      `select to_char(created_at at time zone $3, 'YYYY-MM-DD') as day, topic, count(*)::int as n
       from contact_messages where created_at >= $1 and created_at < $2 and topic <> 'application'
       group by 1, 2 order by 1, 2`,
      [from, to, tz],
    ),
    [],
  );
}

export type Enquiries = Awaited<ReturnType<typeof enquiries>>;

export const enquiryCount = (rows: Enquiries) => rows.reduce((sum, r) => sum + r.n, 0);
