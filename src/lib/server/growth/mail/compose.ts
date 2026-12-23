import "server-only";
import { regionOf } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";

/**
 * The text that goes under every outreach email: who is writing, a postal address and how to stop the emails (all
 * three are legal requirements in the US, the UK and the EU). Recipients in Europe are also told where their
 * address came from, as the GDPR asks on first contact.
 */
export function footer(
  settings: Settings,
  contact: Pick<Contact, "email_source" | "country">,
  company: Pick<Company, "country">,
  unsubscribeUrl: string,
): string {
  const s = settings.sender;
  const region = regionOf(contact.country ?? company.country);
  const lines = [s.name, [s.title, s.company].filter(Boolean).join(", "), s.postalAddress];
  const at = contact.email_source;
  const host = at?.startsWith("http") && URL.canParse(at) ? new URL(at).hostname : null;
  const source = host
    ? `I found this address on ${host.replace(/^www\./, "")}.`
    : "I found this address in public business sources.";
  const out = [
    lines.filter(Boolean).join("\n"),
    "",
    `Not relevant? Reply "unsubscribe" or use ${unsubscribeUrl} and I will not write again.`,
  ];
  if (region === "EU" || region === "UK") {
    out.push(
      `${source} How we handle data: ${settings.sender.website.replace(/\/+$/, "")}/privacy/prospects`,
    );
  }
  return out.join("\n");
}

/**
 * The line that opens an email an AI assistant wrote, or null when this one carries none. The EU AI Act (article 50)
 * asks that people know they are being written to by an AI system, and the Commission's guidelines show the label at
 * the top of the email. An email a person approved is that person's, unless the setting asks for the line on all.
 */
export function disclosure(settings: Settings, approvedBy: Email["approved_by"]): string | null {
  const { aiDisclosure, company, name } = settings.sender;
  if (aiDisclosure === "never" || (aiDisclosure === "auto_only" && approvedBy !== "auto"))
    return null;
  return `This email was written by an AI assistant working for ${company.trim() || name.trim()}. A person reads the replies.`;
}

/** A sent email without that line, for whoever reads the thread as a model: it would learn to write the line itself. */
export const withoutDisclosure = (text: string) =>
  text.replace(/^This email was written by an AI assistant working for [^\n]*\n\n/, "");

/** The email as it is sent: the disclosure where one is due, the approved text, then the footer. */
export function composeBody(body: string, foot: string, opening: string | null = null): string {
  return [opening, body.trim(), foot].filter((part) => part !== null).join("\n\n");
}
