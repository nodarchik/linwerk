import "server-only";
import type { Email, Job } from "@/lib/growth/types";
import { one, q } from "../db";
import { ANSWERED, hasAnswer } from "../agents/inbox";
import { clearNoAnswer } from "../agents/no-answer";
import { NotNow, requestAnswer, requestMessage, requestRun, whyNot } from "../orchestrator/api";
import { logFailure } from "../redact";
import { getCompany, getContact } from "../store/crm";
import { findByMessageId, getEmail, rejectEmail } from "../store/emails";
import { isBeingPrepared, logEvent } from "../store/runs";
import { getSettings } from "../store/settings";
import { wayTo, type WayOptions } from "../targets";
import { CHANGED, decided, mustBe, reopenTask, standing, textKey, type EmailItem } from "./emails";
import { openNote, rejectNote } from "./inbox";
import { explain, Refusal, refuseWhileStopped } from "./perform";
import { mayResearch, messageTargets, requestState, whenItStarts, whyItWaits } from "./pipeline";

/* What a person asks the outreach agent for: a message to somebody they chose, one written again, or research alone.
   Each only queues a job. The action starts it once its answer has gone out, and what is written waits for a person
   like every message. */

export { messageTargets, requestState, type MessageTarget, type RequestState } from "./pipeline";

/** A job that was queued, and what to tell the person who asked for it. */
export interface Requested {
  jobId: number;
  message: string;
}

const BEING_PREPARED = "A message to them is being prepared already.";

/** Throws when the agent cannot run now, so that nothing is changed for a request nobody would work on. */
async function mustRun(agent: "outreach" | "inbox"): Promise<void> {
  await refuseWhileStopped();
  const why = await whyNot(agent);
  if (why) throw new Refusal(`${why}.`);
}

/** Queues the message. It looks once more whether one is being prepared, together with any other request for them. */
async function queueMessage(payload: Parameters<typeof requestMessage>[0]): Promise<Job> {
  const job = await requestMessage(payload);
  if (!job) throw new Refusal(BEING_PREPARED);
  return job;
}

/** Notes that a person asked for a message to this company, so that its fit score holds nothing up from then on. */
const choose = (companyId: number) =>
  q(`update growth.companies set chosen_at = now(), updated_at = now() where id = $1`, [companyId]);

/**
 * Asks for a message to one person at a company. The company counts as chosen from then on, so its fit score holds
 * nothing up. Every other rule does, and is checked before the job is queued.
 */
export async function prepareMessage(
  companyId: number,
  contactId: number,
  note = "",
): Promise<Requested> {
  const company = await getCompany(companyId);
  if (!company) throw new Refusal("This company is not on record any more.");
  await mustRun("outreach");
  const targets = await messageTargets(companyId);
  const target = targets.find((t) => t.contactId === contactId);
  if (!target) throw new Refusal(`This person is not on record at ${company.name}.`);
  if (target.stops.length) {
    const who = targets.some((t) => !t.stops.length)
      ? `${target.name} at ${company.name} cannot`
      : `Nobody at ${company.name} can`;
    throw new Refusal(`${who} be written to: ${target.stops.join("; ")}.`);
  }
  if (target.inTheWay) throw new Refusal(target.inTheWay.text);
  if (await isBeingPrepared(contactId)) throw new Refusal(BEING_PREPARED);

  await choose(companyId);
  const wish = note.trim();
  const job = await queueMessage({ contactId, ...(wish && { note: wish }) });
  await logEvent("company.chosen", `A message to ${company.name} was asked for`, {
    refType: "company",
    refId: companyId,
    data: { contact_id: contactId },
  });
  return {
    jobId: job.id,
    message: await whenItStarts(
      "outreach",
      `The outreach agent is researching ${company.name} now. The message appears ${target.channel === "linkedin" ? "in the Inbox" : "under Outreach"} in a few minutes.`,
    ),
  };
}

/** Asks for research on a company without a message, for example before answering somebody there. */
export async function researchCompany(companyId: number): Promise<Requested> {
  const company = await mayResearch(companyId, "outreach");
  if ((await requestState(companyId)).research?.running)
    throw new Refusal(`${company.name} is being researched already.`);
  const job = await requestRun("outreach", "brief", { companyId });
  return {
    jobId: job.id,
    message: await whenItStarts(
      "outreach",
      `The outreach agent is researching ${company.name} now. What it finds appears here in a few minutes.`,
    ),
  };
}

/** What is done again: the research and the message, or the message alone. */
export const AGAIN = ["research", "draft"] as const;

export interface AskAgain {
  kind: "email" | "note";
  id: number;
  /** The textKey or noteKey of what was on the screen. */
  seen: string;
  /** Not used for an answer, which is written from the conversation. */
  again: (typeof AGAIN)[number];
  /** What should be different, or "". */
  wish?: string;
}

const reasonFor = (wish: string) => (wish ? `Asked for again: ${wish}` : "Asked for again");

/**
 * Turns a draft or a LinkedIn note down and asks for another one. Everything that could stand against the new one is
 * looked at first, so a refusal leaves the draft as it was.
 */
export async function askAgain({ kind, id, seen, again, wish = "" }: AskAgain): Promise<Requested> {
  const said = wish.trim();
  if (kind === "note") return noteAgain(id, seen, again, said);
  const item = await mustBe(id, ["pending_approval", "blocked"]);
  if (textKey(item.email) !== seen) throw new Refusal(CHANGED);
  return item.email.kind === "reply" ? answerAgain(item, said) : emailAgain(item, again, said);
}

/**
 * Whether another message to this person could be stored, once the one given in `except` is out of the way. To ask for
 * it is to choose the company: the run takes it so, and an approval must not refuse the new message for its fit score.
 */
async function mayWriteAgain(
  contactId: number | null,
  companyId: number | null,
  except: WayOptions["except"],
): Promise<{ contactId: number; companyId: number }> {
  const [contact, company, settings] = await Promise.all([
    contactId ? getContact(contactId) : null,
    companyId ? getCompany(companyId) : null,
    getSettings(),
  ]);
  if (!contact || contact.purged_at || !company)
    throw new Refusal("The person is no longer on record, so no new message is written.");
  const { stops, inTheWay } = await wayTo({ contact, company }, settings, {
    chosen: true,
    except,
  });
  if (stops.length) throw new Refusal(`No new message can be written: ${stops.join("; ")}.`);
  if (inTheWay) throw new Refusal(inTheWay.text);
  if (await isBeingPrepared(contact.id)) throw new Refusal(BEING_PREPARED);
  return { contactId: contact.id, companyId: company.id };
}

/** What the run is given. Without research to keep there is only new research. */
const payloadFor = (
  contactId: number,
  again: AskAgain["again"],
  briefId: number | null,
  wish: string,
) => ({
  contactId,
  ...(wish && { note: wish }),
  ...(again === "draft" && briefId !== null ? { again, briefId } : { again: "research" }),
});

async function emailAgain(
  { email }: EmailItem,
  again: AskAgain["again"],
  wish: string,
): Promise<Requested> {
  await mustRun("outreach");
  const { contactId, companyId } = await mayWriteAgain(email.contact_id, email.company_id, {
    emailId: email.id,
  });
  if (!(await rejectEmail(email.id, reasonFor(wish)))) throw decided(await getEmail(email.id));
  return afterRejecting("outreach", "Use Prepare a message on the company's page.", async () => {
    await choose(companyId);
    return queueMessage(payloadFor(contactId, again, email.research_brief_id, wish));
  });
}

async function noteAgain(
  id: number,
  seen: string,
  again: AskAgain["again"],
  wish: string,
): Promise<Requested> {
  const note = await openNote(id, seen);
  await mustRun("outreach");
  const { contactId, companyId } = await mayWriteAgain(note.contact_id, note.company_id, {
    handoffId: id,
  });
  await rejectNote(id, seen, reasonFor(wish));
  return afterRejecting("outreach", "Use Prepare a message on the company's page.", async () => {
    await choose(companyId);
    return queueMessage(payloadFor(contactId, again, note.research_brief_id, wish));
  });
}

/**
 * Whoever wrote to us counts as "replied" or "interested", which rightly ends the first emails and follow-ups. So an
 * answer is judged as it is before an approval, not by wayTo.
 */
async function answerAgain(item: EmailItem, wish: string): Promise<Requested> {
  const { email } = item;
  await mustRun("inbox");
  const { stops } = await standing(item, await getSettings());
  if (stops.length) throw new Refusal(`No other answer can be written: ${stops.join("; ")}.`);
  const theirs = email.in_reply_to ? await findByMessageId(email.in_reply_to) : null;
  if (theirs?.direction !== "in")
    throw new Refusal("The message this answers is not on record, so no other answer is written.");
  if (!(await rejectEmail(email.id, reasonFor(wish)))) throw decided(await getEmail(email.id));
  // An earlier approval may have closed the task: until the new answer is there, a person has to see their message.
  await reopenTask(email);
  return afterRejecting("inbox", "Their message is in the Inbox.", async () => {
    const job = await requestRun("inbox", "answer", {
      email_id: theirs.id,
      ...(wish && { note: wish }),
    });
    await clearNoAnswer(theirs.id);
    return job;
  });
}

/**
 * Asks for another answer to a message whose last one was turned down, when nothing came of the request, or none was
 * made. There is no draft to name, so this takes the message (`theirs`), as its to-do has it.
 */
export async function askForAnother(theirsId: number, wish = ""): Promise<Requested> {
  const theirs = await getEmail(theirsId);
  if (theirs?.direction !== "in" || !theirs.message_id)
    throw new Refusal("This message is not on record any more, so no answer is written.");
  await mustRun("inbox");
  if (!theirs.classification || !ANSWERED.includes(theirs.classification))
    throw new Refusal("No answer is written to a message that was read like this one.");
  if (await hasAnswer(theirs))
    throw new Refusal("There is an answer to this message already. It is under Outreach.");
  const last = await one<Pick<Email, "id">>(
    `select id from growth.emails where contact_id = $1 and direction = 'out' and kind = 'reply'
       and status = 'rejected' and in_reply_to = $2 order by id desc limit 1`,
    [theirs.contact_id, theirs.message_id],
  );
  if (!last) throw new Refusal("No answer to this message was turned down.");
  // Judged like the answer before it, which would have gone to the same person.
  const { stops } = await standing(await mustBe(last.id, ["rejected"]), await getSettings());
  if (stops.length) throw new Refusal(`No other answer can be written: ${stops.join("; ")}.`);
  const said = wish.trim();
  const job = await requestAnswer({ email_id: theirs.id, ...(said && { note: said }) });
  if (!job) throw new Refusal("Another answer to this message is on its way already.");
  await clearNoAnswer(theirs.id);
  return {
    jobId: job.id,
    message: await whenItStarts("inbox", "Another answer is being written."),
  };
}

/** Queues the new one. The old one is rejected by now, so a failure says so and what to do instead. */
async function afterRejecting(
  agent: "outreach" | "inbox",
  otherwise: string,
  queue: () => Promise<Job>,
): Promise<Requested> {
  let job: Job;
  try {
    job = await queue();
  } catch (err) {
    if (!(err instanceof NotNow || err instanceof Refusal))
      logFailure("[admin] a new draft could not be asked for", err);
    const reason = explain(err).replace(/\.$/, "");
    throw new Refusal(
      `The draft was rejected, but no new one could be asked for: ${reason}. ${otherwise}`,
    );
  }
  const why = await whyItWaits(agent);
  return {
    jobId: job.id,
    message: why
      ? `Rejected, and a new one is queued: ${why.charAt(0).toLowerCase()}${why.slice(1)}`
      : "Rejected. A new one is being prepared.",
  };
}
