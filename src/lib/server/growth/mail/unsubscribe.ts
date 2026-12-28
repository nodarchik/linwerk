import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { plural } from "@/lib/admin/format";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Contact } from "@/lib/growth/types";
import {
  emailDomain,
  getCompany,
  getContact,
  getContactByEmail,
  normalizeEmail,
  setContactStatus,
  stopColleagues,
  stopCompanyOutreach,
  suppress,
} from "../store/crm";
import { cancelUnsent } from "../store/emails";
import { hasEvent, logEvent } from "../store/runs";

const secret = () => process.env.GROWTH_SECRET ?? "";

/** Unsubscribe links are signed with GROWTH_SECRET; without it no outreach email may leave. */
export const hasSecret = () => secret().length >= 16;

const sign = (text: string) => createHmac("sha256", secret()).update(text).digest("base64url");

function matches(mac: string, text: string): boolean {
  const want = Buffer.from(sign(text));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Whom an unsubscribe link is for. `other` is the address an answer went to when it was not the one on record. */
export interface TokenOwner {
  contactId: number;
  email: string;
  other?: string;
}

/** Longer than any token made here. Whatever is longer is not looked at. */
const MAX_TOKEN = 1000;

/** The contact a token names, or null when no row can have that number: a query with it would fail. */
function contactNumber(id: string): number | null {
  const n = Number(id);
  return n > 0 && n <= 2_147_483_647 ? n : null;
}

/**
 * The token in a person's unsubscribe link: the contact, the address or addresses to stop, and a signature that proves
 * the link came from us. The addresses are in it because the link has to work for as long as the email exists, also
 * after the person's details were erased here. They are encoded, not encrypted: whoever has the link can read them,
 * so a token is never written to a log.
 */
export function unsubscribeToken(contactId: number, email: string, other?: string): string {
  if (!hasSecret()) throw new Error("GROWTH_SECRET is not set (at least 16 characters)");
  const addresses = [...new Set([email, ...(other ? [other] : [])].map(normalizeEmail))];
  const body = `${contactId}.${Buffer.from(addresses.join("\n")).toString("base64url")}`;
  return `${body}.${sign(`unsubscribe.2.${body}`)}`;
}

/** The link in an email. Without `baseUrl` it leads to the site's own address. */
export function unsubscribeUrl(contactId: number, email: string, other?: string): string;
export function unsubscribeUrl(
  baseUrl: string,
  contactId: number,
  email: string,
  other?: string,
): string;
export function unsubscribeUrl(
  ...args: [number, string, string?] | [string, number, string, string?]
): string {
  const [base, id, email, other] =
    typeof args[0] === "string"
      ? (args as [string, number, string, string?])
      : [DEFAULT_SETTINGS.sending.publicBaseUrl, ...(args as [number, string, string?])];
  return `${base.replace(/\/+$/, "")}/unsubscribe?t=${unsubscribeToken(id, email, other)}`;
}

/** What a token says, or null when it is not one of ours. Needs no database and changes nothing. */
export function readToken(token: string): TokenOwner | null {
  if (!hasSecret() || token.length > MAX_TOKEN) return null;
  const [, id, addresses, mac] = /^(\d{1,10})\.([\w-]+)\.([\w-]+)$/.exec(token) ?? [];
  const contactId = id ? contactNumber(id) : null;
  if (!contactId || !matches(mac, `unsubscribe.2.${id}.${addresses}`)) return null;
  const [email, other] = Buffer.from(addresses, "base64url").toString().split("\n");
  return { contactId, email, ...(other ? { other } : {}) };
}

/**
 * The same, for the first form of the token as well. That one holds no address, so it can be read only while the
 * contact is on record with the address it was made for.
 */
export async function findToken(token: string): Promise<TokenOwner | null> {
  const owner = readToken(token);
  if (owner || !hasSecret() || token.length > MAX_TOKEN) return owner;
  const [, id, mac] = /^(\d{1,10})\.([\w-]+)$/.exec(token) ?? [];
  const contactId = id ? contactNumber(id) : null;
  if (!contactId) return null;
  const email = (await getContact(contactId))?.email;
  if (!email || !matches(mac, `unsubscribe.${contactId}.${email.toLowerCase()}`)) return null;
  return { contactId, email };
}

/** An address as the activity feed shows it: the domain says enough, and the feed is also read by agents. */
export const masked = (email: string) => email.replace(/^[^@]*/, "***");

/**
 * Stops all email to a person: their address goes on the suppression list, anything not yet sent is withdrawn and
 * the sequence ends. Safe to call twice. The address is null for someone whose details were erased.
 */
export async function stopContact(
  contactId: number,
  email: string | null,
  reason: "unsubscribed" | "bounced" | "complaint" | "manual",
  how: string,
) {
  const before = (await getContact(contactId))?.status;
  if (email) await suppress("email", email, reason, how);
  // Whoever still waits for an answer has to be reached in another way when the address does not work.
  const cancelled = await cancelUnsent(contactId, reason, { reopen: reason === "bounced" });
  // An email that comes back late says nothing against an objection, which the status is read for as well.
  if (reason === "bounced")
    await setContactStatus(contactId, "bounced", ["unsubscribed", "do_not_contact"]);
  else await setContactStatus(contactId, reason === "manual" ? "do_not_contact" : "unsubscribed");
  const who = email ? masked(email) : "Someone whose details were erased";
  const what = reason === "manual" ? "is not contacted any more" : reason;
  const summary = `${who} ${what} (${how})`;
  // A link can be pressed without end, and each time would fill the feed with the same line. Replies are all logged:
  // the panel counts them before it takes back an opt-out that was read into one (optOutProblem in admin/inbox.ts).
  if (before === reason && reason === "unsubscribed" && how !== "reply" && !cancelled) {
    if (await hasEvent("contact.unsubscribed", "contact", contactId, summary)) return;
  }
  await logEvent(`contact.${reason}`, summary, {
    // An event without an agent is shown as done by a person, which only the manual stop is.
    ...(reason === "manual" ? {} : { agent: "system" }),
    refType: "contact",
    refId: contactId,
    data: { cancelled, ...(email ? { domain: emailDomain(email) } : {}) },
  });
}

/**
 * Ends outreach to a company because someone there asked for it: no follow-up is written, no unsent first email or
 * follow-up leaves, and nobody there is offered to the outreach agent again until a person lifts the stop. An answer to a colleague who
 * wrote to us is not outreach and still goes out. `exceptContactId` is who asked, when they are on record.
 */
export async function stopCompany(companyId: number, exceptContactId: number | null, how: string) {
  const isNew = await stopCompanyOutreach(
    companyId,
    `Someone there asked not to be contacted (${how})`,
  );
  const stopped = await stopColleagues(
    companyId,
    exceptContactId ?? 0,
    "Someone at the company asked not to be contacted",
  );
  const ended = stopped.contacts.length > 0 || stopped.emails > 0;
  if (!isNew && !ended) return;
  const company = await getCompany(companyId);
  await logEvent(
    "company.sequences_stopped",
    `Someone at ${company?.name ?? "a company"} asked not to be contacted, so nobody else there gets a first email or a follow-up any more${ended ? `: follow-ups stopped for ${plural(stopped.contacts.length, "person", "people")}, ${plural(stopped.emails, "unsent email", "unsent emails")} withdrawn` : ""}`,
    {
      agent: "system",
      refType: "company",
      refId: companyId,
      data: { asked_by: exceptContactId, stopped: stopped.contacts, emails: stopped.emails },
    },
  );
}

/**
 * An opt-out, however it arrived. It speaks for the whole company: we write to general mailboxes, whose readers answer
 * for everyone there, and an email to the next address after a no is the one that gets reported.
 */
export async function companyOptOut(contact: Contact, how: string): Promise<void> {
  await stopContact(contact.id, contact.email, "unsubscribed", how);
  await stopCompany(contact.company_id, contact.id, how);
}

/** Stops an address that asked for it, and whoever is on record with it. */
export async function stopAddress(email: string, how: string): Promise<void> {
  const contact = await getContactByEmail(email);
  if (contact) await stopContact(contact.id, email, "unsubscribed", how);
  else await suppress("email", email, "unsubscribed", how);
}

/** Applies the opt-out of whoever holds a link. The addresses in it are stopped even when their contact is gone. */
export async function optOutOwner(owner: TokenOwner, how: string): Promise<void> {
  const contact = await getContact(owner.contactId);
  // The addresses first: they are what must not be written to again if the rest fails.
  for (const address of [owner.email, owner.other]) {
    if (address && address !== contact?.email) await stopAddress(address, how);
  }
  if (contact) await companyOptOut(contact, how);
}

/** Handles a click on an unsubscribe link. Returns false when the token is not valid. */
export async function unsubscribeByToken(token: string, how: string): Promise<boolean> {
  const owner = await findToken(token);
  if (!owner) return false;
  await optOutOwner(owner, how);
  return true;
}
