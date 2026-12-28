import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { q } from "@/lib/server/growth/db";
import { MIGRATIONS } from "@/lib/server/growth/schema";
import {
  clearMailTables,
  contactOf,
  DAY,
  endMailTests,
  person,
  startMailTests,
} from "./mail-fixtures";

/** Guards of the hold on a person that no other test notices. */

before(startMailTests);
beforeEach(clearMailTables);
after(endMailTests);

test("migration 5 holds only somebody who still gets follow-ups, and only until a day ahead", async () => {
  const ahead = new Date(Date.now() + 9 * DAY);
  const over = new Date(Date.now() - DAY);
  /** Somebody written to five days ago who has said since that they are away. */
  const away = async (status: string, next: Date) => {
    const p = await person();
    await q(
      `update growth.contacts set status = $2, next_step_at = $3, last_contacted_at = now() - interval '5 days'
       where id = $1`,
      [p.contact.id, status, next],
    );
    await q(
      `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, classification, received_at)
       values ($1, $2, 'in', 'auto', 'Away', 'Away', 'received', 'out_of_office', now() - interval '1 day')`,
      [p.contact.id, p.company.id],
    );
    return p;
  };
  const waiting = await away("in_sequence", ahead);
  const answered = await away("replied", ahead);
  const missed = await away("in_sequence", over);

  // The schema is at its newest here, so only the part of the migration that fills the column is run again.
  const { sql } = MIGRATIONS.find((m) => m.id === 5)!;
  await q(sql.slice(sql.indexOf("update growth.contacts")));

  assert.deepEqual((await contactOf(waiting)).hold_until, ahead);
  assert.equal((await contactOf(answered)).hold_until, null, "they have answered since");
  assert.equal((await contactOf(missed)).hold_until, null, "a day that is over is not kept");
});
