import "server-only";
import { exactTime } from "@/lib/admin/format";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { tx } from "../db";
import { nextSendTime } from "../mail/sender";
import { masked } from "../mail/unsubscribe";
import { NO_MORE_FOLLOW_UPS } from "../retention";
import { earliestFollowUp } from "../store/emails";
import { getSettings } from "../store/settings";
import { Refusal } from "./perform";

/* Ending the wait of a person who is away, or whose server sent an email back, before its date comes. */

/** Until when no follow-up goes to somebody, or null: the wait is over, or no follow-up goes to them anyway. */
export const holdAhead = (
  k: Pick<Contact, "hold_until" | "status">,
  now = new Date(),
): Date | null =>
  k.hold_until && k.hold_until > now && !NO_MORE_FOLLOW_UPS.includes(k.status)
    ? k.hold_until
    : null;

/**
 * Ends the wait of one person, because somebody here knows that they are back. `seen` is the date that was on the
 * screen: with another one stored by now a newer note has come in, and nothing is changed.
 *
 * The note also moved the follow-ups that wait, so they get the date they would have without it: the days between two
 * emails stay. When the agent plans to write the next one is left as it is, because other things move that date too.
 */
export async function endHold(contactId: number, seen: string): Promise<string> {
  const settings = await getSettings();
  return tx(async (db) => {
    // The person before the emails, as createOutbound and a new note take them.
    const { rows } = await db.query<Contact & { company_country: Company["country"] }>(
      `select k.*, c.country as company_country from growth.contacts k
       join growth.companies c on c.id = k.company_id where k.id = $1 for update of k`,
      [contactId],
    );
    const contact = rows[0];
    if (!contact || contact.purged_at) throw new Refusal("This person is not on record any more.");
    const hold = holdAhead(contact);
    if (!hold) throw new Refusal("Follow-ups to them are not held back any more. Look again.");
    if (hold.toISOString() !== seen) {
      throw new Refusal(
        "The date until which they are held back has changed since this page was loaded. Look again.",
      );
    }
    await db.query(
      "update growth.contacts set hold_until = null, updated_at = now() where id = $1",
      [contactId],
    );

    const waiting = await db.query<Pick<Email, "id" | "step" | "status">>(
      `select id, step, status from growth.emails
       where contact_id = $1 and direction = 'out' and kind = 'sequence' and step > 0
         and status in ('draft', 'blocked', 'pending_approval', 'approved') order by step, id for update`,
      [contactId],
    );
    const now = new Date();
    const at = (date: Date) => exactTime(date, settings.timezone);
    const said: string[] = [];
    for (const { id, step, status } of waiting.rows) {
      const earliest = await earliestFollowUp(contactId, step!, settings.outreach.sequenceDays, db);
      // Approved ones are planned for the working hours there, as an approval does it.
      const date =
        status === "approved"
          ? nextSendTime(settings, contact.country ?? contact.company_country, earliest ?? now)
          : earliest;
      await db.query("update growth.emails set send_after = $2, updated_at = now() where id = $1", [
        id,
        date,
      ]);
      said.push(
        status === "approved"
          ? date! > now
            ? `The follow-up you approved goes out from ${at(date!)}.`
            : "The follow-up you approved may go out now."
          : `A follow-up to them waits for your decision${date ? ` and is not sent before ${at(date)}` : ""}.`,
      );
    }
    if (!said.length && contact.status === "in_sequence" && contact.next_step_at! > now) {
      said.push(
        `The next follow-up is planned for ${at(contact.next_step_at!)}. To write sooner, use Prepare a message.`,
      );
    }

    // Without an agent, because a person did it. Not the date: it says how long they were away.
    const who = contact.email ? masked(contact.email) : "somebody";
    await db.query(
      `insert into growth.events (type, summary, ref_type, ref_id, data)
       values ('contact.back', $1, 'contact', $2, $3::jsonb)`,
      [
        `Follow-ups to ${who} are no longer held back: a person in the panel said that they are back`,
        contactId,
        JSON.stringify({ moved: waiting.rows.length }),
      ],
    );
    const name = contact.full_name ?? contact.email ?? "this person";
    return [`The wait for ${name} is over.`, ...said].join(" ");
  });
}
