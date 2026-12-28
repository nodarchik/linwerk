import "server-only";
import { createHash } from "node:crypto";
import { mailFailure } from "@/lib/admin/failure";
import { plural } from "@/lib/admin/format";
import { FREE_MAIL, isSharedDomain } from "@/lib/growth/compliance-rules";
import {
  asksInPassing,
  awayUntil,
  bounceDetails,
  copiedTo,
  fromMailSystem,
  isBulk,
  isDoubtfulAuto,
  MAX_HEADER,
  mayOptOut,
  namedIn,
  needsPerson,
  onlyOptsOut,
  optsOut,
  rawKind,
  returnedIds,
  speaksForNamed,
  stripQuoted,
  tokensIn,
  type RawMail,
} from "@/lib/growth/inbound";
import type { RefusalCause } from "@/lib/growth/refusals";
import type { Contact, ContactStatus, Email, Handoff } from "@/lib/growth/types";
import { kvGet, kvSet, one, q } from "../db";
import { clip, logFailure, messageOf, redact } from "../redact";
import {
  advanceCompanyStage,
  ASKS_TO_STOP,
  AUTO_TO_READ,
  domainCovered,
  emailDomain,
  getCompany,
  getContact,
  getContactByEmail,
  normalizeEmail,
  postponeContact,
  setContactStatus,
  setEmailStatus,
  stopColleagues,
  stoppedCompanyFor,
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
  reopenAnswerTasks,
  saveInbound,
  thread,
  updateHandoff,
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

type Mail = RawMail & {
  messageId: string;
  /** What a to-do about the message is remembered by, so that a second read of it asks nobody twice. */
  askedKey: string;
};

const askedKey = (id: string) => `asked:${hash(id)}`;

/**
 * The message with every value made fit for the database: Postgres refuses the NUL character, and one header holding
 * it, or one of unusual length, would stop its mailbox. A message without a Message-ID gets one made from its own
 * content, so that a second read is still recognised as the same message. `place` is where it lies: the mailbox and
 * its number there.
 */
function filable(m: RawMail, place?: string): Mail {
  const line = (s: string) => clip(s, MAX_HEADER);
  // A cut id would match nothing, so an over-long one that is only looked up is dropped.
  const known = (id: string | null) => (id && id.length <= MAX_ID ? line(id) || null : null);
  const own = line(m.messageId ?? "");
  const messageId =
    own.length > MAX_ID
      ? `<long-${hash(m.messageId!)}@linwerk.invalid>`
      : own ||
        `<missing-${hash([m.from, m.date.toISOString(), m.subject, m.text].join("\n"))}@linwerk.invalid>`;
  return {
    ...m,
    messageId,
    askedKey: askedKey(own ? messageId : (place ?? messageId)),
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
    ...(m.replyTo ? { replyTo: clip(m.replyTo, 320) } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Whom a message is about

interface Match {
  /** Null when only the company is known. Without an address when their details were erased. */
  contact: Contact | null;
  companyId: number;
  /** The sender only writes from a domain at which we wrote to this company, and which is not its own. */
  unsure?: boolean;
  /** What the words of the message name them by. */
  name?: { address?: string; domain: string };
  /**
   * The message does not name them, but may be about them. near: they are on record under a domain above or below the
   * named one. mailed: we wrote to them at an address with the named domain. copy: it holds an email of ours to them.
   */
  related?: "near" | "mailed" | "copy";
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
 * The company a domain belongs to, if we have written to it, and the person there the message can be taken to answer.
 * A provider of mailboxes for everybody says nothing about the sender's company, and neither does a domain that fits
 * several companies equally well. `named` is for a domain in a person's words: only a company's own counts then.
 */
async function matchDomain(domain: string, optOut: boolean, named = false): Promise<Match | null> {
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
  if (!fits.length || fits[1]?.rank === fits[0].rank || (named && fits[0].rank > 0)) return null;
  const companyId = fits[0].id;
  // They may write from a provider that is missing in FREE_MAIL, and belong to somebody else we wrote to.
  const unsure = fits[0].rank === 1;
  if (unsure && !optOut) return { contact: null, companyId, unsure };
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
  return { contact: contact ?? null, companyId, unsure };
}

/** The companies on record under a domain above or below this one to which we have written. */
const RELATIVES = `select c.domain from growth.companies c
  where not c.is_demo and c.domain <> $1
    and (${domainCovered("c.domain", "$1::text")} or ${domainCovered("$1::text", "c.domain")})
    and exists (select 1 from growth.emails e where e.company_id = c.id and ${LEFT})
  order by c.id limit 5`;

/** The companies to which an email left at an address with this domain, which need not be the one on record. */
const MAILED = `select e.company_id as id from growth.emails e join growth.companies c on c.id = e.company_id
  where not c.is_demo and ${LEFT} and lower(split_part(e.to_addr, '@', 2)) = $1
  group by e.company_id order by max(e.sent_at) desc nulls last, e.company_id limit 5`;

/**
 * Those of the names in a message that fit somebody on record or an email that left. One query for all of them, so that
 * a message full of names takes no longer than another.
 */
async function onFile(addresses: string[], domains: string[]): Promise<Set<string>> {
  if (!addresses.length && !domains.length) return new Set();
  const rows = await q<{ name: string }>(
    `select k.email as name from growth.contacts k where k.email = any($1::text[])
     union select lower(e.to_addr) from growth.emails e where lower(e.to_addr) = any($1::text[]) and ${LEFT}
     union select lower(split_part(e.to_addr, '@', 2)) from growth.emails e
       where lower(split_part(e.to_addr, '@', 2)) = any($2::text[]) and ${LEFT}
     union select d from unnest($2::text[]) d join growth.companies c
       on ${domainCovered("c.domain", "d")} or ${domainCovered("d", "c.domain")}`,
    [addresses, domains],
  );
  return new Set(rows.map((r) => r.name));
}

/**
 * Whom the words of a message name: the person or the company behind an address or a domain in them. Somebody who asks
 * us to stop from another mailbox than the one we wrote to says so ("please remove info@example.com"). It counts only
 * for such a request: that a message mentions an address does not make it theirs (see decides).
 */
async function matchNamed(m: RawMail, optOut: boolean): Promise<Match[]> {
  const ours = new Set(
    [m.to, ...readMailboxes().mailboxes.map((b) => b.address)].map(normalizeEmail),
  );
  const known = new Set([...ours].map(emailDomain));
  const { addresses, domains } = namedIn(m);
  const copied = copiedTo(m, known).filter((a) => !addresses.includes(a));
  const others = domains.filter((d) => !known.has(d) && !isSharedDomain(d));
  const filed = await onFile([...addresses, ...copied], others);
  const found: Match[] = [];
  const relatives: Match[] = [];
  for (const address of [...addresses, ...copied]) {
    if (!filed.has(address) || ours.has(address) || address === m.from) continue;
    const contact =
      (await getContactByEmail(address)) ??
      (await one<Contact>(
        `select k.* from growth.contacts k join growth.emails e on e.contact_id = k.id
         where lower(e.to_addr) = $1 and ${LEFT} order by e.sent_at desc nulls last limit 1`,
        [address],
      ));
    if (!contact) continue;
    const at = {
      contact,
      companyId: contact.company_id,
      name: { address, domain: emailDomain(address) },
    };
    if (copied.includes(address)) relatives.push({ ...at, related: "copy" });
    else found.push(at);
  }
  for (const domain of others) {
    if (!filed.has(domain)) continue;
    // An address there that we never wrote to names the company more plainly than its domain alone.
    const address = addresses.find((a) => emailDomain(a) === domain && a !== m.from);
    const name = { address, domain };
    const at = await matchDomain(domain, optOut, true);
    if (at) found.push({ ...at, name });
    for (const other of await q<{ domain: string }>(RELATIVES, [domain])) {
      if (isSharedDomain(other.domain)) continue;
      const near = await matchDomain(other.domain, optOut, true);
      if (near) relatives.push({ ...near, name, related: "near" });
    }
    // Only held and never stopped: the domain may be a mail provider that is missing in FREE_MAIL.
    for (const { id } of await q<{ id: number }>(MAILED, [domain]))
      relatives.push({ contact: null, companyId: id, name, related: "mailed" });
  }
  found.push(...relatives);
  // A person before the domain they are at, and whom a name fits before those it only comes near to.
  return found.filter((at, i) => found.findIndex((f) => f.companyId === at.companyId) === i);
}

/**
 * Who a message is about. Best is a link of ours in it, which names the person whatever address the answer comes from;
 * then the message it answers; then the sender's address; then whom a request names; and last the sender's company.
 */
async function match(
  m: RawMail,
  owner: TokenOwner | null,
  optOut: boolean,
  named: Match[],
): Promise<Match | null> {
  const byThread =
    (owner && (await getContact(owner.contactId))) ??
    (await threadContact([m.inReplyTo, ...m.references.toReversed()].filter((id) => id !== null)));
  // Someone whose details were erased may be on record again under the address they write from.
  const contact = byThread?.email ? byThread : ((await getContactByEmail(m.from)) ?? byThread);
  if (contact) return { contact, companyId: contact.company_id };
  // A newsletter from a company we wrote to is no answer, and one that begins with "Unsubscribe" is no request.
  if (isBulk(m) && !(optOut && onlyOptsOut(m))) return null;
  return named[0] ?? matchDomain(emailDomain(m.from), optOut);
}

/** Whether whom a message names is whom it is about: a request about their data, or an opt-out that speaks for them. */
const decides = (m: RawMail, optOut: boolean) =>
  optOut ? speaksForNamed(m) : needsPerson(m) === "data" && !isBulk(m);

/**
 * Whom a message may be about, when it comes from somebody we cannot place and names people we wrote to. No list of
 * words could tell which of these ask us to stop: "X has retired", "leave example.com alone", "no, thank you" above a
 * signature with their site. So the name is enough, whatever is said, and a person reads it. Now and then it is only a
 * customer or a former employer. The automatic answer of a ticket system that repeats where we wrote to is about nobody.
 */
function maybeMeant(m: RawMail, named: Match[]): Match[] {
  // Some people's mail goes out through a mailing tool. Only an address counts there, and only next to a request.
  if (isBulk(m)) return asksInPassing(m) ? named.filter((n) => n.name?.address) : [];
  if (!named.length) return [];
  const plain = rawKind(m) === "auto" && !isDoubtfulAuto(m);
  return plain && !mayOptOut(m) ? [] : named;
}

/** Those of them to whom something still goes by itself. Whoever is stopped already is left out. */
async function stillWrittenTo(meant: Match[]): Promise<Match[]> {
  const out: Match[] = [];
  for (const at of meant) {
    // Where the name itself fits a record that is written to, holding that one holds those near it.
    if (at.related === "near" && out.some((o) => !o.related && o.name?.domain === at.name?.domain))
      continue;
    const row = await one<{ domain: string; running: boolean }>(
      `select c.domain, c.outreach_stopped_at is null and not c.is_demo and exists (
         select 1 from growth.emails e where e.company_id = c.id and ${LEFT}) as running
       from growth.companies c where c.id = $1`,
      [at.companyId],
    );
    if (!row?.running || ["unsubscribed", "do_not_contact"].includes(at.contact?.status ?? ""))
      continue;
    if (!(await stoppedCompanyFor([row.domain], at.companyId))) out.push(at);
  }
  return out;
}

/** Whom the words of a message name, beside whom it is about. */
interface Named {
  named: Match[];
  /** Those it may be about as well, about whom a person has to decide. */
  meant: Match[];
  /** Whether a link, the thread or the sender's address tells who writes, and not only whom they name. */
  placed: boolean;
}

async function whomFor(
  m: RawMail,
  owner: TokenOwner | null,
  optOut: boolean,
): Promise<Named & { at: Match | null }> {
  const named = optOut || !isBulk(m) || asksInPassing(m) ? await matchNamed(m, optOut) : [];
  const fits = decides(m, optOut) ? named.filter((n) => !n.related) : [];
  const at = await match(m, owner, optOut, fits);
  const placed = owner !== null || (at !== null && !at.unsure && !fits.includes(at));
  const others = named.filter((n) => n.companyId !== at?.companyId);
  return { at, named, placed, meant: placed ? [] : maybeMeant(m, others) };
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

type Question = Omit<Parameters<typeof createHandoff>[0], "kind">;

/**
 * The person a to-do is tied to. Not one whose details were erased: a to-do about them is stored without its words, and
 * what they write to us after that, such as a request about their data, would be lost.
 */
const onRecord = (at: Match | null | undefined): number | null =>
  at?.contact && !at.contact.purged_at ? at.contact.id : null;

const askedBefore = async (keys: string[]) =>
  (
    await q<{ key: string; value: { handoff: number } }>(
      `select key, value from growth.kv where key = any($1)`,
      [keys],
    )
  ).map((r) => ({ key: r.key, handoff: r.value.handoff }));

async function rememberAsked(keys: string[], handoff: number) {
  await q(
    `insert into growth.kv (key, value) select unnest($1::text[]), $2::jsonb
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [keys, JSON.stringify({ handoff })],
  );
}

/**
 * Asks a person, once a message: one that is read a second time after a failure finds the first request by its key,
 * whether it was closed since or not. Two people may write the same words on the same day, so the words decide nothing.
 * A stop between the to-do and its key makes a second to-do, and never none. `about` tells two questions about one
 * message apart.
 */
async function ask(m: Mail, h: Question, about = ""): Promise<number> {
  const key = about ? `${m.askedKey}:${about}` : m.askedKey;
  const [asked] = await askedBefore([key]);
  if (asked) return asked.handoff;
  const { id } = await createHandoff({ ...h, kind: "review" });
  await rememberAsked([key], id);
  return id;
}

const received = (m: RawMail) => `It came to ${m.to} on ${longDate(m.date)}`;

/** The request about someone's data, or the words behind an opt-out, that would otherwise be read by nobody. */
async function askAboutData(
  m: Mail,
  who: string,
  why: "data" | "more",
  optedOut: boolean,
  at: Partial<Handoff>,
  also = "",
) {
  const by = longDate(answerBy(m.date));
  const stopped = optedOut
    ? "They opted out, and that is done: nothing more is sent to them. "
    : "";
  return ask(m, {
    contact_id: at.contact_id,
    company_id: at.company_id,
    title:
      why === "data"
        ? `${who}: request about their data or a complaint, answer by ${by}`
        : `${who} opted out and wrote more than that`,
    brief:
      why === "data"
        ? `${stopped}Their message mentions their personal data, the law or a complaint. ${received(m)}. If they ask what is stored about them, to have it corrected or to have it erased, the law gives one month for the answer: until ${by}. Nothing has been erased. To erase their details, use the button on their page.${also}`
        : `${stopped}Their message says more, which no agent reads, so read it. ${received(m)}. If it is a request about their personal data, answer it by ${by}. If they did not mean to opt out at all, ${at.contact_id ? "open their message in the Inbox and correct the reading there" : "lift the stop on the company's page"}.${also}`,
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
const store = (m: Mail, at: Match, as: Filed) =>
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
 * One person at a company has answered: nobody else on record there gets a first email or a follow-up any more. An
 * automated email to a colleague of someone who has just answered shows that nobody read the answer.
 */
async function pauseColleagues(
  at: Match,
  { why, reason }: { why: string; reason: string } = {
    why: "Somebody there answered",
    reason: "A colleague at the company has answered",
  },
) {
  const stopped = await stopColleagues(at.companyId, at.contact?.id ?? 0, reason);
  if (!stopped.contacts.length && !stopped.emails) return;
  // Without the person's name: this is an event of the company, which erasing the person would not find.
  const company = (await getCompany(at.companyId))?.name ?? "a company";
  await logEvent(
    "company.sequences_stopped",
    `${why}, so first emails and follow-ups end for everybody on record at ${company}: follow-ups stopped for ${plural(stopped.contacts.length, "person", "people")}, ${plural(stopped.emails, "unsent email", "unsent emails")} withdrawn. A person decides what happens next`,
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

/** What a to-do says about the hold (UNDECIDED in store/crm.ts) on a company where an unknown address has answered. */
const HELD =
  "Until this to-do is closed, nobody at the company gets a first email or a follow-up. Closing it does not start again what was stopped";

/** What a person has already said, or asked for. A new message is no reason to forget it. */
const KEPT: ContactStatus[] = ["unsubscribed", "do_not_contact", "interested", "not_interested"];

/** Nothing more goes by itself to someone who has written, until a person has decided. */
async function holdContact(contact: Contact, why: string) {
  await cancelUnsent(contact.id, why);
  // By what is stored now: they may have opted out, or been erased, since they were read.
  await q(
    `update growth.contacts set status = 'replied', next_step_at = null, updated_at = now()
     where id = $1 and purged_at is null and status <> all($2)`,
    [contact.id, KEPT],
  );
}

/** How a message from an address we do not know leads to a company. */
const LEADS_BY = {
  near: "names a web address close to theirs",
  mailed: "names the domain of an address at which we wrote to them",
  copy: "holds a copy of an email we sent them",
};

/**
 * Stops what runs by itself to people whom a message from somebody else may be about, and puts it before a person.
 * Nothing is stored or listed for them: the words are not theirs. Whoever is in a conversation with us keeps it. While
 * the to-do is open nobody at the company is written to, colleagues who are added later included (UNDECIDED in
 * store/crm.ts). `done` says what the same message has already led to.
 */
async function holdNamed(m: Mail, maybe: Match[], done = ""): Promise<number> {
  const meant = await stillWrittenTo(maybe);
  for (const at of meant) {
    const { companyId } = at;
    await holdMeant(at);
    const who = await whoIs(at);
    await ask(
      m,
      {
        contact_id: onRecord(at),
        company_id: companyId,
        title: `${ASKS_TO_STOP}${who}?`,
        brief: `A message from ${masked(m.from)}, an address we do not know, ${at.related ? LEADS_BY[at.related] : "names them"}. It may ask us to stop, say that somebody has left, or be an answer. ${received(m)}: read it in that mailbox. ${done}Until this to-do is closed, nobody there gets a first email or a follow-up${(await waitingAnswers(companyId)) ? "; an answer to somebody who wrote to us still leaves" : ""}. If it asks us to stop, stop writing to them on their company's page first. Then mark this done. That ends this hold, but what was stopped does not start again by itself: nobody who was on record there when this to-do was opened gets a first email or a follow-up any more. People added to the company later can be written to, unless you have stopped it or somebody there has replied to us before.`,
      },
      `names-${companyId}`,
    );
  }
  return meant.length;
}

/** Everybody at the company alike: whoever is named has not written to us, and must not look as if they had answered. */
const holdMeant = ({ companyId }: Match) =>
  pauseColleagues(
    { contact: null, companyId },
    {
      why: "A message from an address we do not know names them and may be an opt-out",
      reason: "A message that names them may be an opt-out",
    },
  );

/** Whether an address had been stopped before this message came, by an earlier one. */
const askedEarlier = async (m: Mail) =>
  (await one(
    `select 1 from growth.suppressions where kind = 'email' and value = $1 and reason in ('unsubscribed', 'complaint')
       and created_at < $2`,
    [normalizeEmail(m.from), m.date],
  )) !== null;

/** How many answers to people at a company are written and have not left. */
async function waitingAnswers(companyId: number): Promise<number> {
  const row = await one<{ answers: number }>(
    `select count(*)::int as answers from growth.emails where company_id = $1 and direction = 'out' and kind = 'reply'
       and status in ('draft', 'blocked', 'pending_approval', 'approved')`,
    [companyId],
  );
  return row?.answers ?? 0;
}

/** What an opt-out leaves running at a company where everybody we wrote to is in a conversation with us. */
async function stillRunning(companyId: number): Promise<string> {
  return (await waitingAnswers(companyId))
    ? `An answer to somebody else there, who wrote to us, is waiting and still leaves once it is approved. If it should not, reject or withdraw it in Outreach.`
    : `If somebody else there is in a conversation with us, this does not end it: decide whether you still answer them.`;
}

/**
 * An opt-out. It holds for the address it was sent from, whoever that is; for the address we wrote to, when a link,
 * the thread or their words name it; and for the company, when there is one.
 */
async function fileOptOut(
  m: Mail,
  owner: TokenOwner | null,
  at: Match | null,
  { named, meant, placed }: Named,
  r: InboundReport,
) {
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
    const earlier = await askedEarlier(m);
    const held = await holdNamed(m, meant, "Its sender gets nothing more. ");
    // A newsletter that goes on coming asks for nothing new. A plain no that comes a second time does, whatever its
    // headers say: some firms' mail systems mark everything they send.
    const newsletter = isBulk(m) && !(earlier && onlyOptsOut(m));
    if ((newsletter && earlier) || (await askedBefore([m.askedKey, whoKey(m)])).length) return;
    await logEvent(
      "address.unsubscribed",
      `${masked(m.from)} asked ${earlier ? "again " : ""}not to be contacted and is on the do-not-contact list. Nobody on record has this address`,
      { agent: "system", data: { mailbox: m.to, domain: emailDomain(m.from) } },
    );
    if (why === "data")
      await askAboutData(m, who, why, true, {}, earlier ? ` ${ASKED_EARLIER}.` : "");
    else if (!newsletter && !held) await askWhom(m, STRANGER_STOPPED, earlier ? ASKED_EARLIER : "");
    return;
  }

  const who = await whoIs(at);
  if (at.contact) await companyOptOut(at.contact, "reply");
  else await stopCompany(at.companyId, null, "reply");
  let handoff: number | null = null;
  if (at.contact) {
    const target = { contact_id: onRecord(at), company_id: at.companyId };
    if (why) handoff = await askAboutData(m, who, why, true, target);
  } else {
    const running = await stillRunning(at.companyId);
    if (why) await askAboutData(m, who, why, true, { company_id: at.companyId }, ` ${running}`);
    else
      await ask(m, {
        company_id: at.companyId,
        title: `${who} asked us not to write any more`,
        brief: `They wrote from ${masked(m.from)}, an address we never wrote to. ${received(m)}, and it is only in that mailbox. Nobody at the company gets a first email or a follow-up any more. ${running}`,
      });
  }
  if (at.unsure) {
    const company = await getCompany(at.companyId);
    await askWhom(
      m,
      STRANGER_STOPPED,
      `We stopped ${company?.name ?? "a company"}, because we wrote to it at an address with the same ending, but they may belong to another company`,
    );
  }
  // Whoever only named the first company has named these in the same way, and is no better known there.
  await holdNamed(m, meant, `The same message asked us to stop writing to ${who}, which is done. `);
  for (const other of placed
    ? named.filter((n) => n.companyId !== at.companyId && !n.related)
    : []) {
    const company = (await getCompany(other.companyId))?.name ?? "a company";
    await ask(
      m,
      {
        contact_id: onRecord(other),
        company_id: other.companyId,
        title: `An opt-out from ${who} also names ${company}`,
        brief: `${received(m)}. It is applied to the one who sent it. If they meant ${company} as well, stop the emails to them on their page: nothing has changed there.`,
      },
      `company-${other.companyId}`,
    );
  }
  // Without a person on record the message would be kept for good, since erasing goes by person. It is not needed.
  if (!at.contact?.email) return;
  const saved = await store(m, at, { kind: "inbound", classification: "unsubscribe" });
  if (saved && handoff) {
    await q(`update growth.handoffs set email_id = $2 where id = $1`, [handoff, saved.id]);
  }
}

const ASKED_EARLIER =
  "They had asked before, so they have probably been written to again at another address";

interface StrangerList {
  title: string;
  brief: string;
}

const STRANGER_STOPPED: StrangerList = {
  title: "Someone we cannot place asked not to be contacted",
  brief:
    "The address gets nothing from us any more, but it belongs to nobody on record. Look in the mailbox who it is. If we wrote to them at another address, or to their company, stop that as well.",
};

const STRANGER_MAYBE: StrangerList = {
  title: "Someone we cannot place may have asked not to be contacted",
  brief:
    "Nothing has been stopped: the address belongs to nobody on record, and the words are not clear enough for a rule. Read it in the mailbox. If they ask us to stop, put the address on the do-not-contact list, and whoever we wrote to in their place as well.",
};

const whoKey = (m: Mail) => `${m.askedKey}:who`;

/** A to-do names no more messages than this, the latest ones. */
const MAX_LINES = 40;

/**
 * Asks who somebody is whom nobody on record matches: they may be on record under another address, which would be
 * written to again. There is one open to-do, which gets a line for every further message. Whoever closes it has seen
 * them all, and the next message opens another.
 */
async function askWhom(m: Mail, list: StrangerList, note = "") {
  const key = whoKey(m);
  if ((await askedBefore([key])).length) return;
  const open = await one<Pick<Handoff, "id" | "brief">>(
    `select id, brief from growth.handoffs where title = $1 and status = 'open' order by id desc limit 1`,
    [list.title],
  );
  const lines = open?.brief.split("\n").filter((l) => l.startsWith("- ")) ?? [];
  lines.push(`- From ${masked(m.from)}. ${received(m)}.${note ? ` ${note}.` : ""}`);
  const count = (open ? Number(/^(\d+) messages/.exec(open.brief)?.[1] ?? 1) : 0) + 1;
  const brief = [
    count === 1 ? "One message:" : `${count} messages, each from an address we do not know:`,
    ...lines.slice(-MAX_LINES),
    "",
    list.brief,
  ].join("\n");
  if (open) await updateHandoff(open.id, { brief });
  const id = open?.id ?? (await createHandoff({ kind: "review", title: list.title, brief })).id;
  await rememberAsked([key], id);
}

/** A message nobody was found for. It is not stored, but one that asks for something is put before a person. */
async function fileUnplaced(m: Mail, meant: Match[], r: InboundReport) {
  r.unmatched += 1;
  const held = await holdNamed(m, meant);
  if (isBulk(m)) return;
  // The month the law gives runs whoever is held, and only this to-do names its last day.
  if (needsPerson(m) === "data")
    await askAboutData(m, `Someone at ${masked(m.from)}`, "data", false, {});
  else if (!held && mayOptOut(m)) await askWhom(m, STRANGER_MAYBE);
}

/** How long the next email waits when a server refused one for a reason that is not the address. */
const REFUSED_DAYS = 7;

/**
 * An email came back, but not because the address is wrong: our sending limit, a filter, a full mailbox. The person is
 * not suppressed, which would be for good. Their sequence is held back, since the next one would be refused as well.
 */
async function noteRefusal(m: Mail, contact: Contact, to: string, cause: RefusalCause) {
  // An answer may have gone to another address than the one on record, about which this says nothing.
  const onRecord = normalizeEmail(to) === contact.email;
  if (onRecord) {
    if (!["bounced", "invalid"].includes(contact.email_status))
      await setEmailStatus(contact.id, "risky");
    await postponeContact(contact.id, REFUSED_DAYS);
    await postponeUnsent(contact.id, new Date(Date.now() + REFUSED_DAYS * DAY));
  }
  const why =
    cause === "account"
      ? `because of our own mailbox ${m.to}: its provider limits or blocks what it sends`
      : "but not because of the address: a filter, a rule or a full mailbox there";
  const next = onRecord ? `, and the next email to them waits ${REFUSED_DAYS} days` : "";
  await logEvent(
    "contact.refused",
    `An email to ${masked(to)} came back, ${why}. The address stays in use${next}`,
    {
      agent: "system",
      refType: "contact",
      refId: contact.id,
      data: { cause, mailbox: m.to, domain: emailDomain(to) },
    },
  );
}

/** Whether somebody wrote to us from an address after a moment, which proves that it works. */
const wroteSince = async (address: string, at: Date | null) =>
  at !== null &&
  (await one(
    `select 1 from growth.emails where direction = 'in' and kind = 'inbound' and lower(from_addr) = $1
       and received_at > $2 limit 1`,
    [normalizeEmail(address), at],
  )) !== null;

/** How long after an email a notice that names only the address is taken to be about it. */
const NOTICE_DAYS = 7;

/**
 * A failure notice. Anybody can send one that names a person's address, and believing it would silence that person and
 * push up the bounce rate that switches sending off. So it counts in full only when it refers to a message of ours.
 * A mail system that returns nothing but the address is believed about an email we sent there in the last days, which
 * ends the sequence and no more. Anything else is for a person.
 *
 * Only a refusal of the address itself says that it does not work, and not even that when somebody has written from it
 * since: a general mailbox passes mail on, and a notice about one of those it goes to may come days later. The email
 * is marked as bounced in every case, so that the rate which switches sending off sees it.
 */
async function fileBounce(m: Mail, owner: TokenOwner | null, r: InboundReport) {
  const { addresses, permanent, cause } = bounceDetails(m);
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
      // An answer that came back leaves somebody waiting whose task was closed when it was approved.
      if (failed?.kind === "reply") await reopenAnswerTasks([failed.id]);
      if (to && failed && (await wroteSince(to, failed.sent_at))) {
        await logEvent(
          "contact.late_bounce",
          `A notice says that an email to ${masked(to)} did not arrive, but they have written to us from that address since. Only that email is marked`,
          { agent: "system", refType: "contact", refId: proven.id },
        );
      } else if (cause !== "address") await noteRefusal(m, proven, to ?? "", cause);
      else if (elsewhere) await suppress("email", elsewhere, "bounced", "delivery failure notice");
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
    (await one<{ sent_at: Date }>(
      `select e.sent_at from growth.emails e where e.contact_id = $1 and ${LEFT} and lower(e.to_addr) = $2
         and e.from_addr = $3 and e.sent_at > $4::timestamptz - make_interval(days => $5)
       order by e.sent_at desc limit 1`,
      [contact.id, contact.email.toLowerCase(), m.to, m.date, NOTICE_DAYS],
    ));
  const works = recent && permanent ? await wroteSince(contact.email, recent.sent_at) : false;
  if (works) {
    await logEvent(
      "contact.late_bounce",
      `A notice says that ${masked(contact.email)} does not work, but they have written to us from that address since. Nothing is changed`,
      { agent: "system", refType: "contact", refId: contact.id },
    );
  } else if (recent && permanent && cause !== "address") {
    await noteRefusal(m, contact, contact.email, cause);
  } else if (recent && permanent) {
    await setEmailStatus(contact.id, "bounced");
    // Whoever still waits for an answer has to be reached in another way.
    await cancelUnsent(contact.id, "A notice says that their address does not work", {
      reopen: true,
    });
    // They may have opted out while the notice was looked at.
    await setContactStatus(contact.id, "bounced", KEPT);
  } else if (!recent && !(await hasOpenHandoff(contact.id, "review"))) {
    await ask(m, {
      contact_id: contact.id,
      company_id: contact.company_id,
      title: `Delivery failure notice about ${await whoIs(at)} that matches no email`,
      brief: `A message to ${m.to} on ${longDate(m.date)} says that their address does not work, but it refers to no email we sent. It may be forged, so nothing was changed. If you know that the address is wrong, stop writing to it.`,
    });
  }
  r.bounces += 1;
  const saved = await store(m, at, { kind: "bounce", classification: "bounce" });
  if (saved && recent && permanent && !works && cause === "address") {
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
async function fileAuto(m: Mail, at: Match | null, meant: Match[], r: InboundReport) {
  const contact = at?.contact?.email ? at.contact : null;
  const doubtful = isDoubtfulAuto(m);
  if (!at) return fileUnplaced(m, meant, r);
  if (!contact && !doubtful) {
    r.unmatched += 1;
    return;
  }
  r.autoReplies += 1;
  if (!contact) {
    // Several people there were written to, and it may be a no from any of them.
    const who = await whoIs(at);
    await pauseColleagues(at);
    // Ticket systems mark what a person typed as automatic too, and the law's month runs all the same.
    if (needsPerson(m) === "data") {
      await askAboutData(m, who, "data", false, { company_id: at.companyId });
      return;
    }
    await ask(m, {
      company_id: at.companyId,
      title: `${AUTO_TO_READ}${who}`,
      brief: `It came from ${masked(m.from)} and is marked as automatic, but it is no plain absence note: it may be a no, an opt-out or news that someone has left. ${received(m)}, and it is only in that mailbox. ${HELD}: only people added to the company later can be written to, unless somebody there has replied to us before.`,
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
        : await ask(m, {
            ...target,
            title: `${AUTO_TO_READ}${who}`,
            brief: `It is marked as automatic, but it is no plain absence note: it may be a no, an opt-out or news that someone has left. ${received(m)}. Their follow-ups are stopped, and marking this done does not start them again. If they want no more emails, stop writing to them; if it makes sense to ask again later, note when to come back.`,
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

async function fileReply(m: Mail, at: Match | null, meant: Match[], r: InboundReport) {
  if (!at) return fileUnplaced(m, meant, r);
  const aboutData = needsPerson(m) === "data" && !isBulk(m);
  const contact = at.contact?.email ? at.contact : null;
  if (contact) await holdContact(contact, "They replied");
  await pauseColleagues(at);
  await advanceCompanyStage(at.companyId, "engaged");
  // Not tied to the message: the inbox agent dismisses what is, and the deadline must outlast its reading.
  if (aboutData)
    await askAboutData(m, await whoIs(at), "data", false, {
      contact_id: onRecord(at),
      company_id: at.companyId,
    });

  const saved = await store(m, at, { kind: "inbound", classification: null });
  if (!saved) return;
  r.replies += 1;
  // Their details may have been erased while the message was filed. Then it is stored as one from somebody at the
  // company, and nothing here may name them.
  const known = contact && saved.contact_id !== null ? contact : null;
  const who = await whoIs({ ...at, contact: known });
  await logEvent("email.reply", `Reply from ${who}: ${m.subject.slice(0, 120)}`, {
    agent: "inbox",
    refType: "email",
    refId: saved.id,
    // Shown to whoever approves the answer. It goes to the address they wrote from all the same: a forged header would
    // otherwise send it to somebody else.
    ...(m.replyTo && m.replyTo !== m.from ? { data: { reply_to: m.replyTo } } : {}),
  });
  if (known) {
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
    brief: `From ${m.from}. ${received(m)}. We have written to this company at other addresses, so the message may be an answer. ${HELD}, and the system writes no first email to anybody else there either.\n\nSubject: ${m.subject.slice(0, 200)}\n\n${(stripQuoted(m.text) || m.text).slice(0, 1500)}`,
  });
  await classify(saved.id, "other");
}

/**
 * Files one received message and applies what follows from it. A reply stops the person's sequence and those of their
 * colleagues at once and is queued for the inbox agent; a failure notice, an absence note and an opt-out are settled
 * here by rule.
 *
 * What follows is applied before the message is filed, so a failure in between is repaired by the next read: a
 * filed message is never acted on again, and an opt-out must not be lost. `place` names a message that has no
 * Message-ID: its mailbox and its number there.
 */
export async function ingest(raw: RawMail, report: InboundReport, place?: string): Promise<void> {
  const m = filable(raw, place);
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
  const optOut = kind === "unsubscribe";
  const { at, ...names } = await whomFor(m, owner, optOut);
  if (optOut) return fileOptOut(m, owner, at, names, report);
  // Before the message is filed, as everything that follows from it: whoever else it names.
  if (at) await holdNamed(m, names.meant);
  return kind === "auto"
    ? fileAuto(m, at, names.meant, report)
    : fileReply(m, at, names.meant, report);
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

const reasonOf = (err: unknown) => clip(redact(messageOf(err)), 300);

/** A message by where it lies. The numbers start again when the server gives the mailbox a new uidValidity. */
const placeOf = (box: Mailbox, cursor: Cursor, uid: number | string) =>
  `${box.address} ${cursor.uidValidity} ${uid}`;

/**
 * Messages the system passes over for good: a person has to read them, because one may be an opt-out. The mailbox is
 * not held until then, or one broken message would stop every email.
 */
async function skipped(
  box: Mailbox,
  places: string[],
  o: { summary: string; data: Record<string, unknown>; brief: string; at?: Match | null },
) {
  const keys = places.map((place) => `${askedKey(place)}:skipped`);
  if ((await askedBefore(keys)).length === keys.length) return;
  await logEvent("mailbox.skipped", o.summary, {
    agent: "inbox",
    data: { mailbox: box.address, ...o.data },
  });
  const { id } = await createHandoff({
    kind: "review",
    contact_id: onRecord(o.at),
    company_id: o.at?.companyId,
    title: `Read ${places.length === 1 ? "a message" : `${places.length} messages`} in ${box.address} that the system could not read`,
    brief: o.brief,
  });
  await rememberAsked(keys, id);
}

/**
 * What must not wait for a person in a message that cannot be filed. An opt-out is applied; when it is none, or cannot
 * be told, whoever it is from gets nothing more by itself until somebody has read it.
 */
async function settleUnfiled(m: RawMail): Promise<{ stopped: boolean; at: Match | null }> {
  const safe = filable({ ...m, messageId: m.messageId ?? "<unknown@linwerk.invalid>" });
  const stopped = optsOut(m);
  if (stopped) await stopAddress(safe.from, "reply");
  const owner = await ownerIn(safe).catch(() => null);
  if (stopped) {
    for (const address of [owner?.email, owner?.other]) {
      if (address) await stopAddress(address, "reply");
    }
  }
  const { at, meant } = await whomFor(safe, owner, stopped).catch(async () => ({
    at: await match(safe, owner, stopped, []).catch(() => null),
    meant: [],
  }));
  if (stopped) {
    if (at?.contact) await companyOptOut(at.contact, "reply");
    else if (at) await stopCompany(at.companyId, null, "reply");
  } else if (at?.contact?.email) {
    await holdContact(at.contact, "A message from them could not be read");
  }
  const held = await stillWrittenTo(meant);
  for (const maybe of held) await holdMeant(maybe);
  return { stopped, at: at ?? held[0] ?? null };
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
      await ingest(
        mail,
        report,
        mail.uid === undefined ? undefined : placeOf(box, cursor, mail.uid),
      );
    } catch (err) {
      // The messages after a failed one are still filed: one of them may be an opt-out.
      const id = String(mail.uid ?? mail.messageId ?? `${mail.from} ${mail.subject}`);
      reads[id] = (before[id] ?? 0) + 1;
      if (reads[id] < MAX_READS) holding ??= err;
      if (reads[id] !== MAX_READS) continue;
      logFailure(`[growth] message ${id} in ${box.address} is skipped`, err);
      const { stopped, at } = await settleUnfiled(mail).catch((e: unknown) => {
        logFailure(`[growth] message ${id} in ${box.address} could not be settled`, e);
        return { stopped: false, at: null };
      });
      const held = !stopped && at?.contact?.email;
      await skipped(box, [placeOf(box, cursor, id)], {
        summary: `A message in ${box.address} (UID ${mail.uid ?? "unknown"}) could not be filed ${MAX_READS} times and is skipped. ${stopped ? "It is an opt-out, and its sender is on the do-not-contact list. Read the rest in the mailbox" : "Read it in the mailbox: it may be a reply or an opt-out"}`,
        data: {
          uid: mail.uid ?? null,
          message_id: clip(mail.messageId ?? "", MAX_ID) || null,
          error: reasonOf(err),
        },
        brief: `It is from ${masked(mail.from)} (UID ${mail.uid ?? "unknown"}), was found on ${longDate(new Date())} and could not be filed. ${stopped ? "It is an opt-out, and that is done: nothing more is sent to them. Read whether it says more" : `Read it in the mailbox: it may be an answer or an opt-out.${held ? " The person gets no first email or follow-up any more, and closing this to-do does not change that" : ""}`}.`,
        at,
      });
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
      found.unreadable.map((uid) => placeOf(box, cursor, uid)),
      {
        summary: `${plural(found.unreadable.length, "message", "messages")} in ${box.address} (UID ${uids}) could not be read and ${found.unreadable.length === 1 ? "is skipped. Read it in the mailbox: it" : "are skipped. Read them in the mailbox: one"} may be a reply or an opt-out`,
        data: { uids: found.unreadable.slice(0, 100) },
        brief: `On ${longDate(new Date())} the system found ${plural(found.unreadable.length, "new message", "new messages")} that it cannot read or that ${found.unreadable.length === 1 ? "names" : "name"} no sender (UID ${uids}). Look through what came into that mailbox around then: one may be an answer, a delivery failure or an opt-out. Automated emails go on meanwhile, so if somebody asks us to stop, stop them on their page.`,
      },
    );
  }
  // Saved after the messages are filed: a crash in between re-reads them, and filing is idempotent.
  await kvSet(key, cursor);
}

/** Trouble with sending has an entry of its own (sender.ts), so that neither hides the other. */
const readTroubleKey = (address: string) => `mailbox:${address}:trouble:read`;

/** Notes that a mailbox cannot be read, and says so once, not on every tick. */
async function troubled(box: Mailbox, reason: string) {
  const key = readTroubleKey(box.address);
  const known = await kvGet<Trouble>(key);
  const now = Date.now();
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
    `${box.address} cannot be read: ${mailFailure(reason)}. Answers and opt-outs wait there unread until it works again`,
    { agent: "system", data: { mailbox: box.address, side: "read", reason } },
  );
}

async function recovered(box: Mailbox) {
  // Both sides once shared the second key. Reading says nothing about sending, so only trouble with reading ends here.
  const gone = await q<{ value: Trouble }>(
    `delete from growth.kv where key = $1 or (key = $2 and value->>'side' = 'read') returning value`,
    [readTroubleKey(box.address), `mailbox:${box.address}:trouble`],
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
    `${plural(arrived, "new message", "new messages")} in the spam folder of ${box.address}. The system does not read that folder: look for answers and opt-outs, and move them to the inbox`,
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
          logFailure(`[growth] reading ${box.address} failed`, err);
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
