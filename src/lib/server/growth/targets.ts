import "server-only";
import { regionLabel, stageProblem, STOPPED } from "@/lib/growth/compliance";
import { regionOf } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { one } from "./db";
import { checkRecipient, stoppedFamily } from "./guards";
import { pausedWork } from "./mail/holds";
import { contactedAtCompany, knownDomains, type Target } from "./store/crm";
import { firstLeft } from "./store/emails";
import { isBeingPrepared } from "./store/runs";

/**
 * Whether a person may be written to, first or again, and how. The run that writes and the panel that offers it ask
 * here, so both say the same. Not for answers: whoever wrote to us is judged by checkRecipient with isReply.
 */

export interface Way {
  channel: "email" | "linkedin";
  /** The touch to write: 0 is the first message. */
  step: number;
  /** Why a rule forbids it, in sentences; empty when none does. */
  stops: string[];
  /** A message of this step that exists already, so a second one could not be stored. */
  inTheWay: { kind: "email" | "note"; id: number; status: string; text: string } | null;
}

export interface WayOptions {
  /** A person chose the company: its fit score then does not count. */
  chosen?: boolean;
  /** The draft or note that is about to be rejected, so it is not in the way of the next. */
  except?: { emailId?: number; handoffId?: number };
}

const NO_ADDRESS = "There is no email address on record";

/** The touch a person is waiting for. */
export const stepOf = (contact: Pick<Contact, "status" | "sequence_step">) =>
  contact.status === "in_sequence" ? contact.sequence_step : 0;

/** Why nothing is written to where a person and their company are, in sentences. */
export const regionStops = (
  contact: Pick<Contact, "country">,
  company: Pick<Company, "country">,
  settings: Settings,
): string[] =>
  [...new Set([contact.country || company.country, company.country].map(regionOf))]
    .filter((region) => !settings.regions[region])
    .map((region) => `The region ${regionLabel(region)} is switched off in settings`);

/**
 * Why no LinkedIn note may be written to a person, in sentences. The rules for email do not apply to a note a person
 * sends by hand, so a country closed to email is open here. A region that is off, a no, and the limit per company hold.
 */
export async function noteStops(target: Target, settings: Settings): Promise<string[]> {
  const { contact, company } = target;
  const [{ suppressed }, related, others] = await Promise.all([
    knownDomains([company.domain]),
    stoppedFamily(contact, company),
    // Their own notes do not count, or nobody could be written another one.
    contactedAtCompany(company.id, contact.id, { drafts: true, notes: true }),
  ]);
  const stops: string[] = [];
  if (!settings.outreach.namedContacts)
    stops.push('"Contacting named people" is switched off in Settings');
  if (STOPPED[contact.status]) stops.push(STOPPED[contact.status]);
  if (company.outreach_stopped_at) stops.push("Outreach to this company has been stopped");
  if (suppressed.length) stops.push(`${company.domain} is on the suppression list`);
  if (related) {
    stops.push(
      `Outreach to ${related.name} has been stopped, and by its web address this is the same company`,
    );
  }
  stops.push(...regionStops(contact, company, settings));
  const limit = settings.outreach.maxContactsPerCompany;
  if (others >= limit) {
    stops.push(
      `${others} people at this company have already been contacted (the limit is ${limit})`,
    );
  }
  const stage = stageProblem(company.stage);
  if (stage) stops.push(stage);
  return stops;
}

const WAITS = "A message to them is waiting under Outreach already.";

/** What a person can do about an email of the same step. */
function aboutEmail(e: Pick<Email, "status" | "sent_at">): string {
  if (e.status === "blocked")
    return "A message to them was blocked by a rule. Open it under Outreach, Blocked, and ask for it again or reject it.";
  if (e.status === "failed" && !e.sent_at)
    return "An email to them failed and never left. Choose Try again under Outreach, Failed; it then waits under Needs approval, where you can have it written again.";
  if (["failed", "sent", "bounced"].includes(e.status))
    return "The last email to them may have arrived, so it is not written a second time.";
  return WAITS;
}

/** The email that createOutbound would take for a duplicate: the same step, whatever became of it. */
async function emailInTheWay(contactId: number, step: number, except?: number) {
  const row = await one<Pick<Email, "id" | "status" | "sent_at">>(
    `select id, status, sent_at from growth.emails
     where contact_id = $1 and direction = 'out' and kind = 'sequence' and step = $2
       and status not in ('rejected', 'cancelled') and ($3::int is null or id <> $3) order by id desc limit 1`,
    [contactId, step, except ?? null],
  );
  return row && { kind: "email" as const, id: row.id, status: row.status, text: aboutEmail(row) };
}

/** A note that waits, or one that was sent. One that was turned down is not in the way of another. */
async function noteInTheWay(contactId: number, settings: Settings, except?: number) {
  const row = await one<{ id: number; status: string; closed_at: Date | null }>(
    `select id, status, closed_at from growth.handoffs
     where contact_id = $1 and kind = 'linkedin_touch' and status in ('open', 'done')
       and ($2::int is null or id <> $2)
     order by status = 'open' desc, id desc limit 1`,
    [contactId, except ?? null],
  );
  if (!row) return null;
  const { id, status, closed_at } = row;
  const on =
    closed_at &&
    new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, dateStyle: "long" }).format(
      closed_at,
    );
  const text =
    status === "open"
      ? "A LinkedIn note to them is waiting in the Inbox already."
      : `A LinkedIn note was sent to them${on ? ` on ${on}` : ""}, so no second one is written.`;
  return { kind: "note" as const, id, status, text };
}

/** What a person has paused or still has to decide, and demo data. `followUpTo` is somebody who has had an email. */
async function heldBack(
  company: Company,
  settings: Settings,
  followUpTo?: number,
): Promise<string[]> {
  const work = await pausedWork(settings);
  // The first email may belong to another offer than the segment has now: the sender holds a follow-up for that one too.
  const paused =
    work.company(company) ??
    (followUpTo === undefined ? null : work.campaign((await firstLeft(followUpTo))?.campaign_id));
  return [
    ...(company.is_demo ? ["This company is demo data, so nothing is written to it"] : []),
    ...(paused ? [paused] : []),
  ];
}

/**
 * How a person would be written to now, and what stands against it. An address on record means an email; without one a
 * LinkedIn profile means a note, while named people may be contacted.
 */
export async function wayTo(target: Target, settings: Settings, o: WayOptions = {}): Promise<Way> {
  const { contact } = target;
  const company = o.chosen
    ? { ...target.company, chosen_at: target.company.chosen_at ?? new Date() }
    : target.company;
  const step = stepOf(contact);
  if (contact.email) {
    const [verdict, held, inTheWay] = await Promise.all([
      checkRecipient({ contact, company }, step, settings),
      heldBack(company, settings, step > 0 ? contact.id : undefined),
      emailInTheWay(contact.id, step, o.except?.emailId),
    ]);
    return { channel: "email", step, stops: [...verdict.blocks, ...held], inTheWay };
  }
  if (contact.linkedin_url && settings.outreach.namedContacts) {
    const [stops, held, inTheWay] = await Promise.all([
      noteStops({ contact, company }, settings),
      heldBack(company, settings),
      noteInTheWay(contact.id, settings, o.except?.handoffId),
    ]);
    return { channel: "linkedin", step, stops: [...stops, ...held], inTheWay };
  }
  return {
    channel: "email",
    step,
    stops: [NO_ADDRESS, ...(await heldBack(company, settings))],
    inTheWay: null,
  };
}

/** Reasons in one line. Some are whole sentences, and the line ends with a full stop of its own. */
export const joined = (reasons: string[]) => reasons.map((r) => r.replace(/\.$/, "")).join("; ");

export const BEING_PREPARED = "A message to them is being prepared already.";

/** Whether another message can be written in place of one that is there, and where it would appear. */
export interface Another {
  /** Why none can be, in a sentence, or null. */
  problem: string | null;
  /** The rules among those reasons, one by one, as the checks of a draft have them. */
  stops: string[];
  channel: Way["channel"];
}

/**
 * Looks at whether a message can be written in place of the one given in `except`. To ask for it is to choose the
 * company: the run takes it so, and an approval must not refuse the new message for its fit score. The page that offers
 * it and the action ask here.
 */
export async function anotherMessage(
  { contact, company }: { contact: Contact | null; company: Company | null },
  settings: Settings,
  except: WayOptions["except"],
): Promise<Another> {
  if (!contact || contact.purged_at || !company)
    return {
      problem: "The person is no longer on record, so no new message is written.",
      stops: [],
      channel: "email",
    };
  const { stops, inTheWay, channel } = await wayTo({ contact, company }, settings, {
    chosen: true,
    except,
  });
  const problem = stops.length
    ? `No new message can be written: ${joined(stops)}.`
    : (inTheWay?.text ?? ((await isBeingPrepared(contact.id)) ? BEING_PREPARED : null));
  return { problem, stops, channel };
}

/** Why no message can be written in place of the one given in `except`, in a sentence, or null. */
export const againProblem = async (...of: Parameters<typeof anotherMessage>) =>
  (await anotherMessage(...of)).problem;
