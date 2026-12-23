import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { emailDomain, getContact, setContactStatus, suppress } from "../store/crm";
import { cancelUnsent } from "../store/emails";
import { logEvent } from "../store/runs";

const secret = () => process.env.GROWTH_SECRET ?? "";

/** Unsubscribe links are signed with GROWTH_SECRET; without it no outreach email may leave. */
export const hasSecret = () => secret().length >= 16;

const sign = (contactId: number, email: string) =>
  createHmac("sha256", secret())
    .update(`unsubscribe.${contactId}.${email.toLowerCase()}`)
    .digest("base64url");

/** The token in a person's unsubscribe link. It names the contact and proves the link came from us. */
export function unsubscribeToken(contactId: number, email: string): string {
  if (!hasSecret()) throw new Error("GROWTH_SECRET is not set (at least 16 characters)");
  return `${contactId}.${sign(contactId, email)}`;
}

export function unsubscribeUrl(baseUrl: string, contactId: number, email: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/unsubscribe?t=${unsubscribeToken(contactId, email)}`;
}

/** The address a token is for, or null when the token is not one of ours. Changes nothing. */
export async function readToken(
  token: string,
): Promise<{ contactId: number; email: string } | null> {
  if (!hasSecret()) return null;
  const [, id, mac] = /^(\d{1,10})\.([\w-]+)$/.exec(token) ?? [];
  const contactId = Number(id);
  // Above the column's range the query would fail instead of finding nobody.
  if (!mac || contactId <= 0 || contactId > 2_147_483_647) return null;
  const contact = await getContact(contactId);
  if (!contact?.email) return null;
  const want = Buffer.from(sign(contactId, contact.email));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { contactId, email: contact.email };
}

/**
 * Stops all email to a person: their address goes on the suppression list, anything not yet sent is withdrawn and
 * the sequence ends. Safe to call twice.
 */
export async function stopContact(
  contactId: number,
  email: string,
  reason: "unsubscribed" | "bounced" | "complaint" | "manual",
  how: string,
) {
  await suppress("email", email, reason, how);
  const cancelled = await cancelUnsent(contactId, reason);
  await setContactStatus(
    contactId,
    reason === "bounced" ? "bounced" : reason === "manual" ? "do_not_contact" : "unsubscribed",
  );
  await logEvent(`contact.${reason}`, `${email.replace(/^[^@]*/, "***")} ${reason} (${how})`, {
    refType: "contact",
    refId: contactId,
    data: { cancelled, domain: emailDomain(email) },
  });
}

/** Handles a click on an unsubscribe link. Returns false when the token is not valid. */
export async function unsubscribeByToken(token: string, how: string): Promise<boolean> {
  const who = await readToken(token);
  if (!who) return false;
  await stopContact(who.contactId, who.email, "unsubscribed", how);
  return true;
}
