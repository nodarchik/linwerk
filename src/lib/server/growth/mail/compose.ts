import "server-only";
import { regionOf } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact } from "@/lib/growth/types";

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
      `${source} How we handle data: ${settings.sender.website.replace(/\/+$/, "")}/privacy`,
    );
  }
  return out.join("\n");
}

/** The email as it is sent: the approved text, then the footer. */
export function composeBody(body: string, foot: string): string {
  return `${body.trim()}\n\n${foot}`;
}
