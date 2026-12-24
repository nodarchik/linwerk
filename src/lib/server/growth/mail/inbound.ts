import "server-only";
import { createHash } from "node:crypto";
import { FREE_MAIL } from "@/lib/growth/compliance-rules";
import {
  awayUntil,
  bounceDetails,
  fromMailSystem,
  isBulk,
  isDoubtfulAuto,
  MAX_HEADER,
  needsPerson,
  optsOut,
  rawKind,
  returnedIds,
  stripQuoted,
  tokensIn,
  type RawMail,
} from "@/lib/growth/inbound";
import type { Contact, ContactStatus, Email, Handoff } from "@/lib/growth/types";
import { kvGet, kvSet, one, q } from "../db";
import { clip, redact } from "../redact";
import {
  advanceCompanyStage,
  emailDomain,
  getCompany,
  getContact,
  getContactByEmail,
  isSuppressed,
  normalizeEmail,
  postponeContact,
  setContactStatus,
  setEmailStatus,
  stopColleagues,
  suppress,
} from "../store/crm";
import {
  cancelUnsent,
  classify,
  createHandoff,
  findByMessageId,
  hasOpenHandoff,
  markBounced,
  postponeUnsent,
  saveInbound,
  thread,
} from "../store/emails";
import { acquireLease, enqueueJob, logEvent, releaseLease } from "../store/runs";
import { fetchNew, type Cursor, type Fetched } from "./imap";
import { readMailboxes, type Mailbox } from "./mailboxes";
import {
  companyOptOut,
  findToken,
  masked,
  stopAddress,
  stopCompany,
  stopContact,
  type TokenOwner,
} from "./unsubscribe";

export interface InboundReport {
  read: number;
  replies: number;
  bounces: number;
  autoReplies: number;
  unsubscribes: number;
  /** Mail that belongs to no one in the pipeline. It is not stored. */
  unmatched: number;
  errors: string[];
  /** Mailboxes with mail left for the next tick, because this one ran out of time. */
  unfinished?: string[];
  skipped?: string;
}

const DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------------------------------
// A message as it is filed

/** The longest Message-ID kept as it is. The column has a unique index, which refuses very long values. */
const MAX_ID = 500;

/** References looked up per message. The ones at the end are the nearest. */
const MAX_REFERENCES = 20;

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/**
 * The message with every value made fit for the database: Postgres refuses the NUL character, and one header holding
 * it, or one of unusual length, would stop its mailbox. A message without a Message-ID gets one made from its own
 * content, so that a second read is still recognised as the same message.
 */
function filable(m: RawMail): RawMail & { messageId: string } {
  const line = (s: string) => clip(s, MAX_HEADER);
  // A cut id would match nothing, so an over-long one that is only looked up is dropped.
  const known = (id: string | null) => (id && id.length <= MAX_ID ? line(id) || null : null);
  const own = line(m.messageId ?? "");
  return {
    ...m,
    messageId:
      own.length > MAX_ID
        ? `<long-${hash(m.messageId!)}@linwerk.invalid>`
        : own ||
          `<missing-${hash([m.from, m.date.toISOString(), m.subject, m.text].join("\n"))}@linwerk.invalid>`,
    inReplyTo: known(m.inReplyTo),
    references: m.references
      .slice(-MAX_REFERENCES)
      .map(known)
      .filter((id): id is string => id !== null),
    from: clip(m.from, 320),
    fromName: line(m.fromName),
    subject: line(m.subject),
    text: m.text.replaceAll("\0", "").toWellFormed(),
    headers: Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k, line(v)])),
    ...(m.returned ? { returned: m.returned.replaceAll("\0", "").toWellFormed() } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Whom a message is about

interface Match {
  /** Null when only the company is known. Without an address when their details were erased. */
  contact: Contact | null;
  companyId: number;
}

/** SQL: whether the email `e` left a mailbox. A rehearsal and the demo data did not. */
const LEFT = `e.direction = 'out' and coalesce(e.transport, 'smtp') not in ('dry_run', 'demo')
  and (e.status in ('sent', 'bounced') or (e.status = 'failed' and e.sent_at is not null))`;

/** The first of these messages that we hold and know the person of. */
async function threadContact(ids: string[]): Promise<Contact | null> {
  if (!ids.length) return null;
  const rows = await q<Pick<Email, "message_id" | "contact_id">>(
    `select message_id, contact_id from growth.emails where message_id = any($1) and contact_id is not null`,
    [ids],
  );
  const known = new Map(rows.map((r) => [r.message_id, r.contact_id!]));
  const id = ids.map((i) => known.get(i)).find((c) => c !== undefined);
  return id === undefined ? null : getContact(id);
}

/** Someone in a conversation with us. A colleague's opt-out stops the company, but it is not their own. */
const IN_CONVERSATION: ContactStatus[] = ["replied", "interested", "not_interested"];

/**
 * The company a sender's domain belongs to, if we have written to it, and the person there the message can be taken to
 * answer. A provider of mailboxes for everybody says nothing about the sender's company, and neither does a domain
 * that fits several companies equally well.
 */
async function matchDomain(address: string, optOut: boolean): Promise<Match | null> {
  const domain = emailDomain(address);
  if (!domain || FREE_MAIL.has(domain)) return null;
  const fits = await q<{ id: number; rank: number }>(
    `select c.id, case when c.domain = $1 then 0 when exact.yes then 1 else 2 end as rank
     from growth.companies c
     cross join lateral (select exists (
       select 1 from growth.emails e where e.company_id = c.id and ${LEFT}
         and lower(split_part(e.to_addr, '@', 2)) = $1) as yes) exact
     where not c.is_demo
       and exists (select 1 from growth.emails e where e.company_id = c.id and ${LEFT})
       and (c.domain = $1 or exact.yes or right($1, length(c.domain) + 1) = '.' || c.domain
         or right(c.domain, length($1) + 1) = '.' || $1)
     order by rank, c.id limit 2`,
    [domain],
  );
  if (!fits.length || fits[1]?.rank === fits[0].rank) return null;
  const companyId = fits[0].id;
  const people = await q<Contact>(
    `select k.* from growth.contacts k
     join (select e.contact_id, max(e.sent_at) as at from growth.emails e where e.company_id = $1 and ${LEFT}
           group by e.contact_id) w on w.contact_id = k.id
     where k.email is not null order by w.at desc nulls last, k.id`,
    [companyId],
  );
  const contact = optOut
    ? people.find((k) => !IN_CONVERSATION.includes(k.status))
    : people.length === 1
      ? people[0]
      : undefined;
  return { contact: contact ?? null, companyId };
}

/**
 * Who a message is about. Best is a link of ours in it, which names the person whatever address the answer comes from;
 * then the message it answers; then the sender's address; and last the sender's company.
 */
async function match(m: RawMail, owner: TokenOwner | null, optOut: boolean): Promise<Match | null> {
  const byThread =
    (owner && (await getContact(owner.contactId))) ??
    (await threadContact([m.inReplyTo, ...m.references.toReversed()].filter((id) => id !== null)));
  // Someone whose details were erased may be on record again under the address they write from.
  const contact = byThread?.email ? byThread : ((await getContactByEmail(m.from)) ?? byThread);
  if (contact) return { contact, companyId: contact.company_id };
  // A newsletter from a company we wrote to is no answer.
  return isBulk(m) && !optOut ? null : matchDomain(m.from, optOut);
}

async function ownerIn(m: RawMail): Promise<TokenOwner | null> {
  for (const token of tokensIn(m)) {
    const owner = await findToken(token);
    if (owner) return owner;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// What a person has to look at

const longDate = (d: Date) =>
  d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** One month after a request about personal data came in, which is how long the law gives for the answer. */
export function answerBy(received: Date): Date {
  const [y, m, d] = [received.getUTCFullYear(), received.getUTCMonth() + 1, received.getUTCDate()];
  // A month without that day ends sooner.
  return new Date(Date.UTC(y, m, Math.min(d, new Date(Date.UTC(y, m + 1, 0)).getUTCDate())));
}

async function whoIs({ contact, companyId }: Match): Promise<string> {
  const company = await getCompany(companyId);
  return `${contact?.full_name ?? "Someone"} at ${company?.name ?? "a company"}`;
}

/**
 * Asks a person, once: a message that is read a second time after a failure finds the first request, which was made
 * before the message was filed. The same words about the same person mean the same message, since they hold its date.
 */
async function ask(h: Parameters<typeof createHandoff>[0]): Promise<number> {
  const same = await one<{ id: number }>(
    `select id from growth.handoffs where title = $1 and brief = $2 and contact_id is not distinct from $3
       and company_id is not distinct from $4 limit 1`,
    [h.title.slice(0, 200), h.brief, h.contact_id ?? null, h.company_id ?? null],
  );
  return same?.id ?? (await createHandoff(h)).id;
}

const received = (m: RawMail) => `It came to ${m.to} on ${longDate(m.date)}`;

/** The request about someone's data, or the words behind an opt-out, that would otherwise be read by nobody. */
async function askAboutData(
  m: RawMail,
  who: string,
  why: "data" | "more",
  optedOut: boolean,
  at: Partial<Handoff>,
) {
  const by = longDate(answerBy(m.date));
  const stopped = optedOut
    ? "They opted out, and that is done: nothing more is sent to them. "
    : "";
  return ask({
    kind: "review",
    contact_id: at.contact_id,
    company_id: at.company_id,
    title:
      why === "data"
        ? `${who}: request about their data or a complaint, answer by ${by}`
        : `${who} opted out and wrote more than that`,
    brief:
      why === "data"
        ? `${stopped}Their message mentions their personal data, the law or a complaint. ${received(m)}. If they ask what is stored about them, to have it corrected or to have it erased, the law gives one month for the answer: until ${by}. Nothing has been erased. To erase their details, use the button on their page.`
        : `${stopped}Their message says more, which no agent reads. ${received(m)}. If it is a request about their personal data, answer it by ${by}.`,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Filing

const queueTriage = (emailId: number) =>
  enqueueJob({
    agent: "inbox",
    kind: "triage",
    payload: { email_id: emailId },
    trigger: "reply",
    priority: 10,
    dedupeKey: `triage:${emailId}`,
  });

type Filed = Pick<Email, "kind" | "classification">;

/** Stores the message. Null when another read has filed it in the meantime. */
const store = (m: RawMail & { messageId: string }, at: Match, as: Filed) =>
  saveInbound({
    contact_id: at.contact?.email ? at.contact.id : null,
    company_id: at.companyId,
    kind: as.kind as "inbound" | "bounce" | "auto",
    subject: m.subject,
    body_text: as.kind === "bounce" ? m.text.slice(0, 3000) : stripQuoted(m.text) || m.text,
    from_addr: m.from,
    to_addr: m.to,
    message_id: m.messageId,
    in_reply_to: m.inReplyTo,
    classification: as.classification,
    received_at: m.date,
  });

/**
 * One person at a company has answered: nobody else there is written to by the system any more. An automated email to
 * a colleague of someone who has just answered shows that nobody read the answer.
 */
async function pauseColleagues(at: Match, name: string) {
  const stopped = await stopColleagues(
    at.companyId,
    at.contact?.id ?? 0,
    "A colleague at the company has answered",
  );
  if (!stopped.contacts.length && !stopped.emails) return;
  await logEvent(
    "company.sequences_stopped",
    `${name} answered, so the system writes to nobody else there: ${stopped.contacts.length} sequence(s) stopped, ${stopped.emails} unsent email(s) withdrawn. A person decides what happens next`,
    {
      agent: "inbox",
      refType: "company",
      refId: at.companyId,
      data: {
        answered_by: at.contact?.id ?? null,
        stopped: stopped.contacts,
        emails: stopped.emails,
      },
    },
  );
}

/** What a person has already said, or asked for. A new message is no reason to forget it. */
const KEPT: ContactStatus[] = ["unsubscribed", "do_not_contact", "interested", "not_interested"];

/** Nothing more goes to someone by itself until a person has decided. */
async function holdContact(contact: Contact, why: string) {
  await cancelUnsent(contact.id, why);
  if (!KEPT.includes(contact.status)) await setContactStatus(contact.id, "replied");
}

type Mail = RawMail & { messageId: string };

/**
 * An opt-out. It holds for the address it was sent from, whoever that is; for the address we wrote to, when a link or
 * the thread names it; and for the company, when there is one.
 */
async function fileOptOut(m: Mail, owner: TokenOwner | null, at: Match | null, r: InboundReport) {
  const listed = await isSuppressed(m.from);
  // The addresses first: they are certain, and whatever fails after them is made good by the next read.
  for (const address of new Set([m.from, owner?.email, owner?.other])) {
    if (address && address !== at?.contact?.email) await stopAddress(address, "reply");
  }
  r.unsubscribes += 1;
  const why = needsPerson(m);

  if (!at) {
    const who = `Someone at ${masked(m.from)}`;
    if (owner) {
      // Someone who is no longer on record, and whose link still named the address. Their request still counts.
      if (why === "data") await askAboutData(m, who, why, true, {});
      return;
    }
    r.unmatched += 1;
    if (!listed) {
      await logEvent(
        "address.unsubscribed",
        `${masked(m.from)} asked not to be contacted and is on the do-not-contact list. Nobody on record has this address`,
        { agent: "system", data: { mailbox: m.to, domain: emailDomain(m.from) } },
      );
    }
    if (why === "data") await askAboutData(m, who, why, true, {});
    else if (!listed && !isBulk(m)) await askWhom(m);
    return;
  }

  if (at.contact) await companyOptOut(at.contact, "reply");
  else await stopCompany(at.companyId, null, "reply");
  const handoff =
    why &&
    (await askAboutData(m, await whoIs(at), why, true, {
      contact_id: at.contact?.id,
      company_id: at.companyId,
    }));
  // Without a person on record the message would be kept for good, since erasing goes by person. It is not needed.
  if (!at.contact?.email) return;
  const saved = await store(m, at, { kind: "inbound", classification: "unsubscribe" });
  if (saved && handoff) {
    await q(`update growth.handoffs set email_id = $2 where id = $1`, [handoff, saved.id]);
  }
}

const WHOM = "Someone we cannot place asked not to be contacted";

/**
 * The address is stopped, but the person may be on record under another one, which would be written to again. One
 * open request is enough: whoever takes it looks through the mailbox.
 */
async function askWhom(m: RawMail) {
  if (
    await one(`select 1 from growth.handoffs where title = $1 and status = 'open' limit 1`, [WHOM])
  )
    return;
  await createHandoff({
    kind: "review",
    title: WHOM,
    brief: `The message is from ${masked(m.from)}. ${received(m)}. That address gets nothing from us any more, but it belongs to nobody on record. Look in the mailbox who it is. If we wrote to them at another address, or to their company, stop that as well.`,
  });
}

/** How long after an email a notice that names only the address is taken to be about it. */
const NOTICE_DAYS = 7;

/**
 * A failure notice. Anybody can send one that names a person's address, and believing it would silence that person and
 * push up the bounce rate that switches sending off. So it counts in full only when it refers to a message of ours.
 * A mail system that returns nothing but the address is believed about an email we sent there in the last days, which
 * ends the sequence and no more. Anything else is for a person.
 */
async function fileBounce(m: Mail, owner: TokenOwner | null, r: InboundReport) {
  const { addresses, permanent } = bounceDetails(m);
  const sent = await one<Email>(
    `select e.* from growth.emails e where e.message_id = any($1) and e.direction = 'out'
       and e.contact_id is not null and e.status <> 'cancelled' limit 1`,
    [returnedIds(m).slice(0, 50)],
  );
  const proven = await getContact(sent?.contact_id ?? owner?.contactId ?? 0);
  if (proven) {
    const at = { contact: proven, companyId: proven.company_id };
    // An answer may have gone to another address than the one on record, which then may well work.
    const to = sent?.to_addr ?? owner?.other ?? proven.email;
    const elsewhere = to && proven.email && normalizeEmail(to) !== proven.email ? to : null;
    if (permanent) {
      const failed =
        sent ??
        (await thread(proven.id))
          // One whose sending was interrupted has a time of sending, and has arrived somewhere if it bounced.
          .filter(
            (e) =>
              e.direction === "out" &&
              (e.status === "sent" || (e.status === "failed" && e.sent_at !== null)),
          )
          .filter((e) => !elsewhere || e.to_addr === elsewhere)
          .pop();
      if (failed) await markBounced(failed.id);
      if (elsewhere) await suppress("email", elsewhere, "bounced", "delivery failure notice");
      else {
        await setEmailStatus(proven.id, "bounced");
        await stopContact(proven.id, proven.email, "bounced", "delivery failure notice");
      }
    } else if (!elsewhere && !["bounced", "invalid"].includes(proven.email_status)) {
      await setEmailStatus(proven.id, "risky");
    }
    r.bounces += 1;
    if (!proven.email) return;
    const saved = await store(m, at, { kind: "bounce", classification: "bounce" });
    if (saved && !permanent) {
      await logEvent(
        "contact.soft_bounce",
        `A message to ${masked(elsewhere ?? proven.email)} was delayed`,
        {
          agent: "system",
          refType: "contact",
          refId: proven.id,
        },
      );
    }
    return;
  }

  let contact: Contact | null = null;
  for (const address of addresses.slice(0, 5)) contact ??= await getContactByEmail(address);
  if (!contact?.email) {
    r.unmatched += 1;
    return;
  }
  const at = { contact, companyId: contact.company_id };
  const recent =
    fromMailSystem(m) &&
    (await one(
      `select 1 from growth.emails e where e.contact_id = $1 and ${LEFT} and lower(e.to_addr) = $2 and e.from_addr = $3
         and e.sent_at > $4::timestamptz - make_interval(days => $5) limit 1`,
      [contact.id, contact.email.toLowerCase(), m.to, m.date, NOTICE_DAYS],
    ));
  if (recent && permanent) {
    await setEmailStatus(contact.id, "bounced");
    await cancelUnsent(contact.id, "A notice says that their address does not work");
    if (!KEPT.includes(contact.status)) await setContactStatus(contact.id, "bounced");
  } else if (!recent && !(await hasOpenHandoff(contact.id, "review"))) {
    await ask({
      kind: "review",
      contact_id: contact.id,
      company_id: contact.company_id,
      title: `Delivery failure notice about ${await whoIs(at)} that matches no email`,
      brief: `A message to ${m.to} on ${longDate(m.date)} says that their address does not work, but it refers to no email we sent. It may be forged, so nothing was changed. If you know that the address is wrong, stop writing to it.`,
    });
  }
  r.bounces += 1;
  const saved = await store(m, at, { kind: "bounce", classification: "bounce" });
  if (saved && recent && permanent) {
    await logEvent(
      "contact.address_failed",
      `A notice says that ${masked(contact.email)} does not work. It does not name the email, so it is not counted as a bounce`,
      { agent: "system", refType: "contact", refId: contact.id },
    );
  }
}

/** Without a date in the note, how long the next email waits. */
const AWAY_DAYS = 5;

/** An automatic answer: an absence holds the sequence back; one that may mean "leave us alone" goes to a person. */
async function fileAuto(m: Mail, at: Match | null, r: InboundReport) {
  const contact = at?.contact?.email ? at.contact : null;
  const doubtful = isDoubtfulAuto(m);
  if (!at || (!contact && !doubtful)) {
    r.unmatched += 1;
    return;
  }
  r.autoReplies += 1;
  if (!contact) {
    // Several people there were written to, and it may be a no from any of them.
    const who = await whoIs(at);
    await pauseColleagues(at, who);
    await ask({
      kind: "review",
      company_id: at.companyId,
      title: `Read the automatic answer from ${who}`,
      brief: `It came from ${masked(m.from)} and is marked as automatic, but it is no plain absence note: it may be a no, an opt-out or news that someone has left. ${received(m)}, and it is only in that mailbox. Nobody at the company gets another email from the system until you decide.`,
    });
    return;
  }
  if (doubtful) {
    await holdContact(contact, "Their automatic answer has to be read first");
    const why = needsPerson(m);
    const who = await whoIs(at);
    const target = { contact_id: contact.id, company_id: at.companyId };
    const handoff =
      why === "data"
        ? await askAboutData(m, who, why, false, target)
        : await ask({
            ...target,
            kind: "review",
            title: `Read the automatic answer from ${who}`,
            brief: `It is marked as automatic, but it is no plain absence note: it may be a no, an opt-out or news that someone has left. ${received(m)}. Their sequence is stopped until you decide: stop writing to them, or note when to come back.`,
          });
    const saved = await store(m, at, { kind: "auto", classification: "other" });
    if (saved) {
      await q(`update growth.handoffs set email_id = $2 where id = $1`, [handoff, saved.id]);
    }
    return;
  }
  const back = awayUntil(m);
  if (back) {
    const next = Math.max(contact.next_step_at?.getTime() ?? 0, Date.now());
    const days = Math.ceil((back.getTime() - next) / DAY);
    if (days > 0) await postponeContact(contact.id, days);
  } else {
    await postponeContact(contact.id, AWAY_DAYS);
  }
  await postponeUnsent(contact.id, back ?? new Date(Date.now() + AWAY_DAYS * DAY));
  await store(m, at, { kind: "auto", classification: "out_of_office" });
}

async function fileReply(m: Mail, at: Match | null, r: InboundReport) {
  const aboutData = needsPerson(m) === "data" && !isBulk(m);
  if (!at) {
    r.unmatched += 1;
    if (aboutData) await askAboutData(m, `Someone at ${masked(m.from)}`, "data", false, {});
    return;
  }
  const contact = at.contact?.email ? at.contact : null;
  const who = await whoIs(at);
  if (contact) await holdContact(contact, "They replied");
  await pauseColleagues(at, who);
  await advanceCompanyStage(at.companyId, "engaged");
  // Not tied to the message: the inbox agent dismisses what is, and the deadline must outlast its reading.
  if (aboutData)
    await askAboutData(m, who, "data", false, {
      contact_id: at.contact?.id,
      company_id: at.companyId,
    });

  const saved = await store(m, at, { kind: "inbound", classification: null });
  if (!saved) return;
  r.replies += 1;
  await logEvent("email.reply", `Reply from ${who}: ${m.subject.slice(0, 120)}`, {
    agent: "inbox",
    refType: "email",
    refId: saved.id,
  });
  if (contact) {
    await queueTriage(saved.id);
    return;
  }
  // The agent works on a person's thread, and here there is none. Until the class is set the message counts as
  // unread, and the end of the tick hands it over should this be cut off.
  await createHandoff({
    kind: "reply_needed",
    company_id: at.companyId,
    email_id: saved.id,
    title: `${who} wrote to us from an address we do not know`,
    brief: `From ${m.from}. ${received(m)}. We have written to this company at other addresses, so the message may be an answer. Nobody there gets another email from the system until you decide.\n\nSubject: ${m.subject.slice(0, 200)}\n\n${(stripQuoted(m.text) || m.text).slice(0, 1500)}`,
  });
  await classify(saved.id, "other");
}

/**
 * Files one received message and applies what follows from it. A reply stops the person's sequence and those of their
 * colleagues at once and is queued for the inbox agent; a failure notice, an absence note and an opt-out are settled
 * here by rule.
 *
 * What follows is applied before the message is filed, so a failure in between is repaired by the next read: a
 * filed message is never acted on again, and an opt-out must not be lost.
 */
export async function ingest(raw: RawMail, report: InboundReport): Promise<void> {
  const m = filable(raw);
  const filed = await findByMessageId(m.messageId);
  if (filed) {
    // Only the job can be missing after a cut-off read; its key keeps it from being added twice.
    if (
      filed.direction === "in" &&
      filed.kind === "inbound" &&
      filed.contact_id &&
      !filed.classification
    ) {
      await queueTriage(filed.id);
    }
    return;
  }

  const kind = rawKind(m);
  const owner = await ownerIn(m);
  if (kind === "bounce") return fileBounce(m, owner, report);
  const at = await match(m, owner, kind === "unsubscribe");
  if (kind === "unsubscribe") return fileOptOut(m, owner, at, report);
  return kind === "auto" ? fileAuto(m, at, report) : fileReply(m, at, report);
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the mailboxes

const emptyReport = (): InboundReport => ({
  read: 0,
  replies: 0,
  bounces: 0,
  autoReplies: 0,
  unsubscribes: 0,
  unmatched: 0,
  errors: [],
});

/** A message that fails to be filed on this many reads is set aside. */
const MAX_READS = 2;

/** No further batch is read once this much time has passed. */
const READ_MS = 120_000;

/** Longer than READ_MS by what the batch under way may take. */
const LEASE_SECONDS = 240;

/** When a mailbox that could not be read is tried again: with the next tick. */
const RETRY_MS = 5 * 60_000;

/** How often the messages after a mailbox's cursor have failed to be filed, by UID. */
interface FailedReads {
  uidValidity: string;
  reads: Record<string, number>;
}

/** Why a mailbox does not work, as mailboxTrouble() reads it. Null in the store when it does. */
interface Trouble {
  since: string;
  reason: string;
  nextTry: string;
  side: "read" | "send";
}

const readKey = (address: string) => `imap:${address}:read_at`;

/**
 * When a mailbox was last read to its end, with every message in it filed or knowingly set aside. Null before the
 * first time. Nothing should be sent from a mailbox whose mail has not been read lately: an opt-out may wait in it.
 */
export async function mailboxReadAt(address: string): Promise<Date | null> {
  const at = await kvGet<string>(readKey(address));
  return at ? new Date(at) : null;
}

const reasonOf = (err: unknown) =>
  clip(redact(err instanceof Error ? err.message : String(err)), 300);

const skipped = (box: Mailbox, summary: string, data: Record<string, unknown>) =>
  logEvent("mailbox.skipped", summary, { agent: "inbox", data: { mailbox: box.address, ...data } });

/** The one thing in a message that cannot be filed that must not wait for a person: an opt-out. */
async function stopIfAsked(m: RawMail): Promise<boolean> {
  if (!optsOut(m)) return false;
  const safe = filable({ ...m, messageId: m.messageId ?? "<unknown@linwerk.invalid>" });
  await stopAddress(safe.from, "reply");
  const owner = await ownerIn(safe).catch(() => null);
  for (const address of [owner?.email, owner?.other]) {
    if (address) await stopAddress(address, "reply");
  }
  const at = await match(safe, owner, true).catch(() => null);
  if (at?.contact) await companyOptOut(at.contact, "reply");
  else if (at) await stopCompany(at.companyId, null, "reply");
  return true;
}

/**
 * Files what one read of a mailbox brought. A message that cannot be filed keeps the cursor where it is, so that it is
 * read again: it may be an opt-out. After MAX_READS it is set aside, because the cursor would otherwise never move and
 * everything behind the message would stay unread; a person is told where to find it.
 */
async function fileAll(box: Mailbox, found: Fetched, report: InboundReport): Promise<void> {
  const { mails, cursor } = found;
  const key = `imap:${box.address}`;
  const stored = await kvGet<FailedReads>(`${key}:failed`);
  const before = stored?.uidValidity === cursor.uidValidity ? stored.reads : {};
  const reads: Record<string, number> = {};
  let holding: unknown;
  for (const mail of mails) {
    report.read += 1;
    try {
      await ingest(mail, report);
    } catch (err) {
      // The messages after a failed one are still filed: one of them may be an opt-out.
      const id = String(mail.uid ?? mail.messageId ?? `${mail.from} ${mail.subject}`);
      reads[id] = (before[id] ?? 0) + 1;
      if (reads[id] < MAX_READS) holding ??= err;
      if (reads[id] !== MAX_READS) continue;
      console.error(`[growth] message ${id} in ${box.address} is skipped`, err);
      const stopped = await stopIfAsked(mail).catch(() => false);
      await skipped(
        box,
        `A message in ${box.address} (UID ${mail.uid ?? "unknown"}) could not be filed ${MAX_READS} times and is skipped. ${stopped ? "It is an opt-out, and its sender is on the do-not-contact list. Read the rest in the mailbox" : "Read it in the mailbox: it may be a reply or an opt-out"}`,
        {
          uid: mail.uid ?? null,
          message_id: clip(mail.messageId ?? "", MAX_ID) || null,
          error: reasonOf(err),
        },
      );
    }
  }
  if (stored || Object.keys(reads).length) {
    const failed: FailedReads = {
      uidValidity: cursor.uidValidity,
      reads: holding ? reads : {},
    };
    await kvSet(`${key}:failed`, failed);
  }
  if (holding) throw holding;
  if (found.unreadable?.length) {
    const uids = found.unreadable.slice(0, 20).join(", ");
    await skipped(
      box,
      `${found.unreadable.length} message(s) in ${box.address} (UID ${uids}) could not be read and are skipped. Read them in the mailbox: one may be a reply or an opt-out`,
      { uids: found.unreadable.slice(0, 100) },
    );
  }
  // Saved after the messages are filed: a crash in between re-reads them, and filing is idempotent.
  await kvSet(key, cursor);
}

/** Notes that a mailbox cannot be read, and says so once, not on every tick. */
async function troubled(box: Mailbox, reason: string) {
  const key = `mailbox:${box.address}:trouble`;
  const known = await kvGet<Trouble>(key);
  const now = Date.now();
  // One the sender noted holds the time of its next try, and mostly the same reason. It is told already.
  if (known?.side === "send") return;
  const trouble: Trouble = {
    since: known ? known.since : new Date(now).toISOString(),
    reason,
    nextTry: new Date(now + RETRY_MS).toISOString(),
    side: "read",
  };
  await kvSet(key, trouble);
  if (known) return;
  await logEvent(
    "mailbox.error",
    `${box.address} cannot be read: ${reason}. Answers and opt-outs wait there unread until it works again`,
    { agent: "system", data: { mailbox: box.address, side: "read", reason } },
  );
}

async function recovered(box: Mailbox) {
  // Reading says nothing about whether sending works, so only trouble with reading ends here.
  const gone = await q<{ value: Trouble }>(
    `delete from growth.kv where key = $1 and value->>'side' = 'read' returning value`,
    [`mailbox:${box.address}:trouble`],
  );
  if (!gone.length) return;
  await logEvent("mailbox.recovered", `${box.address} can be read again`, {
    agent: "system",
    data: { mailbox: box.address, side: "read", since: gone[0].value.since },
  });
}

/**
 * Says, at most once a day, that mail has landed in the spam folder. The system does not read it, and an answer or an
 * opt-out that a filter put there is seen by nobody else.
 */
async function warnOfJunk(box: Mailbox, junk: NonNullable<Fetched["junk"]>) {
  const key = `imap:${box.address}:junk`;
  const known = await kvGet<{ path: string; uidNext: number; at: string | null }>(key);
  if (!known || known.path !== junk.path || junk.uidNext < known.uidNext) {
    await kvSet(key, { ...junk, at: null });
    return;
  }
  const arrived = junk.uidNext - known.uidNext;
  if (!arrived || (known.at && Date.now() - Date.parse(known.at) < DAY)) return;
  await logEvent(
    "mailbox.junk",
    `${arrived} new message(s) in the spam folder of ${box.address}. The system does not read that folder: look for answers and opt-outs, and move them to the inbox`,
    { agent: "system", data: { mailbox: box.address, folder: junk.path, messages: arrived } },
  );
  await kvSet(key, { ...junk, at: new Date().toISOString() });
}

/** Files the next messages of a mailbox. Returns whether more wait behind them. */
async function readOnce(
  box: Mailbox,
  fetch: typeof fetchNew,
  report: InboundReport,
): Promise<boolean> {
  // What arrives during the read is not in it, so the mailbox was read up to now and not up to when this ends.
  const at = new Date().toISOString();
  const cursor = await kvGet<Cursor>(`imap:${box.address}`);
  const found = await fetch(box, cursor);
  await fileAll(box, found, report);
  if (found.more) {
    if (cursor?.uidValidity === found.cursor.uidValidity && cursor.lastUid >= found.cursor.lastUid)
      throw new Error("Reading does not get any further");
    return true;
  }
  await kvSet(readKey(box.address), at);
  await recovered(box);
  if (found.junk) await warnOfJunk(box, found.junk);
  return false;
}

/**
 * Reads every outreach mailbox to its end, a batch from each in turn, until the time is up. One mailbox failing does
 * not stop the others.
 */
export async function pollInboxes(
  o: { mailboxes?: Mailbox[]; fetch?: typeof fetchNew; budgetMs?: number } = {},
): Promise<InboundReport> {
  const report = emptyReport();
  const boxes = (o.mailboxes ?? readMailboxes().mailboxes).filter((b) => b.imap);
  if (!boxes.length) return { ...report, skipped: "No mailbox with IMAP is configured" };
  const lease = await acquireLease("inbound", LEASE_SECONDS);
  if (!lease) return { ...report, skipped: "Another tick is reading the mailboxes" };
  const until = Date.now() + (o.budgetMs ?? READ_MS);
  try {
    // The one that has waited longest comes first, so that a slow mailbox cannot keep the same others waiting.
    const waited = await Promise.all(
      boxes.map(async (box) => ({ box, at: (await mailboxReadAt(box.address))?.getTime() ?? 0 })),
    );
    let queue = waited.sort((a, b) => a.at - b.at).map((w) => w.box);
    while (queue.length) {
      const left: Mailbox[] = [];
      for (const box of queue) {
        if (Date.now() >= until) {
          left.push(box);
          continue;
        }
        try {
          if (await readOnce(box, o.fetch ?? fetchNew, report)) left.push(box);
        } catch (err) {
          const reason = reasonOf(err);
          report.errors.push(`${box.address}: ${reason}`);
          console.error(`[growth] reading ${box.address} failed`, err);
          await troubled(box, reason);
        }
      }
      queue = left;
      if (queue.length && Date.now() >= until) {
        report.unfinished = queue.map((box) => box.address);
        break;
      }
    }
  } finally {
    await releaseLease("inbound", lease);
  }
  return report;
}
