import "server-only";
import { exactTime } from "@/lib/admin/format";
import { STOPPED } from "@/lib/growth/compliance";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { kvGet, tx } from "../db";
import { checkRecipient } from "../guards";
import { heldByPlan } from "../mail/holds";
import { nextSendTime, unreadMail } from "../mail/sender";
import { masked } from "../mail/unsubscribe";
import { whyNot } from "../orchestrator/api";
import { getCompany, getContact } from "../store/crm";
import { earliestFollowUp, getEmail } from "../store/emails";
import { isBeingPrepared, spendToday } from "../store/runs";
import { getSettings } from "../store/settings";
import { BEING_PREPARED, stepOf, wayTo } from "../targets";
import { heldBack, standing } from "./emails";
import { Refusal } from "./perform";

/* Ending the wait of a person who is away, or whose server sent an email back, before its date comes. */

/**
 * Until when no follow-up goes to somebody, or null: the wait is over, or the rules let no follow-up go to them anyway.
 * The date can still be stored then, because a reply may turn out to be an absence note.
 */
export const holdAhead = (
  k: Pick<Contact, "hold_until" | "status">,
  now = new Date(),
): Date | null => (k.hold_until && k.hold_until > now && !STOPPED[k.status] ? k.hold_until : null);

/**
 * What the button hands back, so that a wait is only ended as it was on the screen. The date alone is not enough: a newer
 * note with an earlier return leaves it as it was. Whatever sets a hold also sets `updated_at`.
 */
export const holdKey = (k: Pick<Contact, "hold_until" | "updated_at">): string =>
  `${k.hold_until?.toISOString() ?? ""} ${k.updated_at.toISOString()}`;

/**
 * Ends the wait of one person, because somebody here knows that they are back. `seen` is the holdKey of what was on the
 * screen: with another one by now a newer note may have come in, and nothing is changed.
 *
 * The note also moved the follow-ups that wait, so they get the date they would have without it: the days between two
 * emails stay. When the agent plans to write the next one is left as it is, because other things move that date too.
 */
export async function endHold(contactId: number, seen: string): Promise<string> {
  const settings = await getSettings();
  const { name, waiting } = await tx(async (db) => {
    // The person before the emails, as createOutbound and a new note take them.
    const { rows } = await db.query<Contact & { company_country: Company["country"] }>(
      `select k.*, c.country as company_country from growth.contacts k
       join growth.companies c on c.id = k.company_id where k.id = $1 for update of k`,
      [contactId],
    );
    const contact = rows[0];
    if (!contact || contact.purged_at) throw new Refusal("This person is not on record any more.");
    if (!holdAhead(contact))
      throw new Refusal("No follow-up to them is held back now. Look again.");
    if (holdKey(contact) !== seen) {
      throw new Refusal(
        "Something about this person has changed since this page was loaded, so the wait was not ended. Look again.",
      );
    }
    await db.query(
      "update growth.contacts set hold_until = null, updated_at = now() where id = $1",
      [contactId],
    );

    const { rows: unsent } = await db.query<Pick<Email, "id" | "step" | "status">>(
      `select id, step, status from growth.emails
       where contact_id = $1 and direction = 'out' and kind = 'sequence' and step > 0
         and status in ('draft', 'blocked', 'pending_approval', 'approved') order by step, id for update`,
      [contactId],
    );
    const now = new Date();
    const dated: Waiting[] = [];
    for (const { id, step, status } of unsent) {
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
      dated.push({ id, status, date });
    }

    // Without an agent, because a person did it. Not the date: it says how long they were away.
    const who = contact.email ? masked(contact.email) : "somebody";
    await db.query(
      `insert into growth.events (type, summary, ref_type, ref_id, data)
       values ('contact.back', $1, 'contact', $2, $3::jsonb)`,
      [
        `Follow-ups to ${who} are no longer held back: a person in the panel said that they are back`,
        contactId,
        JSON.stringify({ moved: unsent.length }),
      ],
    );
    return { name: contact.full_name ?? contact.email ?? "this person", waiting: dated };
  });
  // Only now: these look at much else, and the person's row is not kept locked for it.
  const said = waiting.length
    ? await Promise.all(waiting.map((w) => aboutWaiting(w, contactId, settings)))
    : [await aboutNext(contactId, settings)];
  return [`The wait for ${name} is over.`, ...said].filter(Boolean).join(" ");
}

/** Reasons as the end of a sentence. The note of a country's rule brings a full stop of its own, wherever it stands. */
const closed = (reasons: string[]) => `${reasons.map((r) => r.replace(/\.$/, "")).join("; ")}.`;

/** A follow-up that was not sent yet, with the date it has now. */
type Waiting = Pick<Email, "id" | "status"> & { date: Date | null };

/** What becomes of a follow-up that is written already. */
async function aboutWaiting(
  { id, status, date }: Waiting,
  contactId: number,
  settings: Settings,
): Promise<string> {
  const at = date && exactTime(date, settings.timezone);
  if (status !== "approved")
    return `A follow-up to them waits for your decision${at ? ` and is not sent before ${at}` : ""}.`;
  // True in every state. What may still keep it from leaving comes after it, one reason at most.
  const next = await whatKeepsIt(id, contactId, settings);
  return `The follow-up you approved is no longer held back for them. ${
    next ?? (date! > new Date() ? `It goes out from ${at}.` : "It may go out now.")
  }`;
}

/** Why an approved follow-up does not leave although nothing holds the person, in a sentence, or null. */
async function whatKeepsIt(
  id: number,
  contactId: number,
  settings: Settings,
): Promise<string | null> {
  // The person first: a send in between then shows in the status of the email, and not as a rule against it.
  const contact = await getContact(contactId);
  const email = await getEmail(id);
  const company = email?.company_id ? await getCompany(email.company_id) : null;
  if (!email || !contact || !company) return null;
  // A tick has taken it since the wait ended, or somebody here has decided on it.
  if (email.status !== "approved") return "Outreach says what became of it.";
  // The sender does not look at the fit score of somebody who has had an email, so it is no reason here either.
  const chosen = { ...company, chosen_at: company.chosen_at ?? new Date() };
  const { stops, fixes } = await standing({ email, contact, company: chosen }, settings);
  if (stops.length || fixes.length) return `It will not be sent: ${closed([...stops, ...fixes])}`;
  const held = heldBack(settings, company.is_demo);
  if (held) return held;
  const paused = await heldByPlan({ email, company }, settings);
  if (paused) return `${paused}, so it waits until that is changed.`;
  // Sending is live here: heldBack has a reason for everything else.
  if (await unreadMail())
    return "Mail to us lies unread, so it waits until every mailbox has been read. The top of the Outreach page says more.";
  return null;
}

/**
 * Whether the outreach agent has left somebody out because it skipped them too often on the same record (skipPerson in
 * agents/outreach.ts). A changed record makes it their turn again, but the mark stays, so it does not say which it is.
 */
const wasLeftOut = async (contactId: number) =>
  (await kvGet(`outreach:aside:${contactId}`)) !== null;

/** What comes next for somebody to whom no follow-up is written yet, in the order in which it would stop one. */
async function aboutNext(contactId: number, settings: Settings): Promise<string | null> {
  const contact = await getContact(contactId);
  const company = contact && (await getCompany(contact.company_id));
  // Somebody who is not between two emails has no next one planned.
  if (!company || contact.status !== "in_sequence") return null;
  const { stops, inTheWay } = await wayTo({ contact, company }, settings, { chosen: true });
  if (stops.length) return `No follow-up is written to them: ${closed(stops)}`;
  if (inTheWay?.status === "sending") return "Their follow-up is being sent at this moment.";
  if (inTheWay) return inTheWay.text;

  const planned = contact.next_step_at;
  if (!planned) return null;
  const ahead = planned > new Date();
  const next = `The next follow-up is ${ahead ? `planned for ${exactTime(planned, settings.timezone)}` : "due"}`;
  // What only the timetable minds, and a request does not: the fit score of a company nobody chose, a timetable without
  // messages, and a person whom the agent has left out.
  const { blocks } = await checkRecipient({ contact, company }, stepOf(contact), settings);
  if (!settings.outreach.preparedPerDay) blocks.push('"Messages prepared a day" is 0 in Settings');
  const unasked = blocks.length
    ? `No follow-up is written to them unless you ask for it: ${closed(blocks)}`
    : (await wasLeftOut(contactId))
      ? `The outreach agent has found nothing to write to them three times. ${next}, but it is written only if what is on record about the company has changed since.`
      : null;
  const why =
    (await whyNot("outreach")) ??
    ((await spendToday()) >= settings.dailyBudgetUsd ? "Today's model budget is used up" : null);
  if (why)
    return unasked
      ? `${unasked} Nothing is written now: ${why}.`
      : `${next}, but nothing is written now: ${why}.`;
  if (await isBeingPrepared(contactId)) return BEING_PREPARED;
  if (unasked) return `${unasked} To have one written, use Prepare a message.`;
  return ahead ? `${next}. To write sooner, use Prepare a message.` : `${next}.`;
}
