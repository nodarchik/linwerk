import "server-only";
import type { Email, ResearchBrief } from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { ErasedContact } from "./emails";

/** The research done before a message is written. Each save is a new row, so an approval can name the one it saw. */

export interface NewBrief {
  company_id: number;
  /** Whom it was done for. */
  contact_id?: number | null;
  run_id?: number | null;
  what_they_do: string;
  findings?: ResearchBrief["findings"];
  person?: ResearchBrief["person"];
  why_fit?: string;
  angle?: string;
  not_found?: string[];
  sources?: ResearchBrief["sources"];
  reason_to_write?: string | null;
  reason_from?: ResearchBrief["reason_from"];
  owner_note?: string | null;
}

/**
 * Stores what was found out. Throws ErasedContact when the person is no longer on record: their details were read
 * before a model worked for minutes, and no clean-up looks at them again.
 */
export function addBrief(b: NewBrief): Promise<ResearchBrief> {
  return tx(async (client) => {
    if (b.contact_id) {
      // The person's row is the lock, as in createOutbound: an erasure is over, or waits until this row is there.
      const { rows } = await client.query<{ purged_at: Date | null }>(
        `select purged_at from growth.contacts where id = $1 for update`,
        [b.contact_id],
      );
      if (!rows.length || rows[0].purged_at) throw new ErasedContact();
    }
    const { rows } = await client.query<ResearchBrief>(
      `insert into growth.research_briefs
         (company_id, contact_id, run_id, what_they_do, findings, person, why_fit, angle, not_found, sources,
          reason_to_write, reason_from, owner_note)
       values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13) returning *`,
      [
        b.company_id,
        b.contact_id ?? null,
        b.run_id ?? null,
        b.what_they_do,
        JSON.stringify(b.findings ?? []),
        b.person ? JSON.stringify(b.person) : null,
        b.why_fit ?? "",
        b.angle ?? "",
        JSON.stringify(b.not_found ?? []),
        JSON.stringify(b.sources ?? []),
        b.reason_to_write ?? null,
        b.reason_from ?? null,
        b.owner_note ?? null,
      ],
    );
    return rows[0];
  });
}

export function getBrief(id: number): Promise<ResearchBrief | null> {
  return one<ResearchBrief>(`select * from growth.research_briefs where id = $1`, [id]);
}

/** What is known about one person does not stand next to a message to another. */
const seenFor = (brief: ResearchBrief | null, contactId: number | null): ResearchBrief | null =>
  brief?.person && brief.contact_id !== contactId ? { ...brief, person: null } : brief;

/**
 * The newest research on a company. With `contactId` (null: somebody who is not on record), what it says about a person
 * is left out when that is somebody else. Without it nobody in particular is asked about, and all of it is given.
 */
export async function latestBrief(
  companyId: number,
  contactId?: number | null,
): Promise<ResearchBrief | null> {
  const brief = await one<ResearchBrief>(
    `select * from growth.research_briefs where company_id = $1 order by id desc limit 1`,
    [companyId],
  );
  return contactId === undefined ? brief : seenFor(brief, contactId);
}

export async function briefsByIds(ids: number[]): Promise<Map<number, ResearchBrief>> {
  if (!ids.length) return new Map();
  const rows = await q<ResearchBrief>(`select * from growth.research_briefs where id = any($1)`, [
    [...new Set(ids)],
  ]);
  return new Map(rows.map((b) => [b.id, b]));
}

/** The research a message was written with. An answer without any gets the newest research on the company. */
export async function briefForEmail(e: Email): Promise<ResearchBrief | null> {
  if (e.research_brief_id !== null)
    return seenFor(await getBrief(e.research_brief_id), e.contact_id);
  if (e.kind !== "reply" || e.company_id === null) return null;
  return latestBrief(e.company_id, e.contact_id);
}
