import "server-only";
import { regionOf } from "@/lib/growth/compliance-rules";
import { holds } from "@/lib/growth/fold";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { ERASED } from "../erase";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Whether a subject can stand over further emails: not when somebody it named has been erased since. */
export const reusable = (subject: string) => !subject.includes(ERASED);

/** The subject a follow-up goes out under: that of the thread's first email, or its own when that has a hole in it. */
export const threadSubject = (first: string, own: string) =>
  reusable(first) ? `Re: ${first.replace(/^re:\s*/i, "")}` : own;

/** What the opt-out line starts with, in every wording it has had. withoutFooter finds the footer of old emails by it. */
const OPT_OUT = 'Not relevant? Reply "unsubscribe"';

/** The sentence that says an email is commercial, or null when the setting is empty. */
const commercialLine = (settings: Settings) =>
  oneLine(settings.sender.commercialLine.replaceAll("{company}", settings.sender.company.trim())) ||
  null;

/**
 * The text that goes under every outreach email: who is writing, a postal address and how to stop the emails (all
 * three are legal requirements in the US, the UK and the EU). Recipients in Europe are also told where their
 * address came from, as the GDPR asks on first contact. An email of a sequence says that it is commercial; an answer
 * to someone who wrote to us (`kind` "reply") does not. With `theyWrote` it goes to the address they wrote from, which
 * is not the one on record: we found it nowhere.
 *
 * Two paragraphs, always: the signature, then the rest. withoutFooter relies on that.
 */
export function footer(
  settings: Settings,
  contact: Pick<Contact, "email_source" | "country">,
  company: Pick<Company, "country">,
  unsubscribeUrl: string,
  kind: Email["kind"] = "sequence",
  theyWrote = false,
): string {
  const s = settings.sender;
  const region = regionOf(contact.country ?? company.country);
  // An address may be typed over several lines; an empty one among them would end the paragraph.
  const address = s.postalAddress.trim().replace(/\s*\n\s*/g, "\n");
  const lines = [
    oneLine(s.name),
    [s.title, s.company].map(oneLine).filter(Boolean).join(", "),
    address,
  ];
  const at = contact.email_source;
  const host = at?.startsWith("http") && URL.canParse(at) ? new URL(at).hostname : null;
  const source = theyWrote
    ? "You wrote to us from this address."
    : host
      ? `I found this address on ${host.replace(/^www\./, "")}.`
      : "I found this address in public business sources.";
  const out = [
    lines.filter(Boolean).join("\n"),
    "",
    ...(kind === "reply" ? [] : [commercialLine(settings)]),
    `${OPT_OUT} or use ${unsubscribeUrl} and I will not write again.`,
  ];
  if (region === "EU" || region === "UK") {
    out.push(
      `${source} How we handle data: ${settings.sender.website.replace(/\/+$/, "")}/privacy/prospects`,
    );
  }
  return out.filter((line) => line !== null).join("\n");
}

/** How the line about the assistant starts, in every wording it has had. */
const WRITTEN_BY_AI = "This email was written by an AI assistant working for ";

/**
 * The line that opens an email an AI assistant wrote, or null when this one carries none. The EU AI Act (article 50)
 * asks that people know they are being written to by an AI system, and the Commission's guidelines show the label at
 * the top of the email. An email a person approved is that person's, unless the setting asks for the line on all; one
 * approved in bulk was read by nobody and carries it like one the agent sent on its own.
 */
export function disclosure(settings: Settings, approvedBy: Email["approved_by"]): string | null {
  const { aiDisclosure, company, name } = settings.sender;
  const unread = approvedBy === "auto" || approvedBy === "bulk";
  if (aiDisclosure === "never" || (aiDisclosure === "auto_only" && !unread)) return null;
  return `${WRITTEN_BY_AI}${company.trim() || name.trim()}. A person is responsible for what it sends.`;
}

/** A sent email without that line, for whoever reads the thread as a model: it would learn to write the line itself. */
export const withoutDisclosure = (text: string) =>
  text.replace(new RegExp(`^${WRITTEN_BY_AI}[^\\n]*\\n\\n`), "");

/** The email as it is sent: the disclosure where one is due, the approved text, then the footer. */
export function composeBody(body: string, foot: string, opening: string | null = null): string {
  return [opening, body.trim(), foot].filter((part) => part !== null).join("\n\n");
}

/**
 * A sent email as it was written, without anything composeBody adds: an example with a signature and an unsubscribe
 * line in it would teach a model to write them. The footer is the last two paragraphs, of which the last holds the
 * opt-out line, whatever stands before or after it there. A text that does not end like that is returned whole.
 */
export function withoutFooter(text: string): string {
  const body = withoutDisclosure(text);
  const last = body.trimEnd().lastIndexOf("\n\n");
  const signature = last < 0 ? -1 : body.lastIndexOf("\n\n", last - 1);
  const isFooter = body
    .slice(last + 2)
    .split("\n")
    .some((line) => line.startsWith(OPT_OUT));
  return last < 0 || signature < 0 || !isFooter ? body : body.slice(0, signature).trim();
}

/** What the system adds to every email. In an agent's draft it is a mistake to fix, not a warning to wave through. */
export function addedBySystem(body: string, settings: Settings): string[] {
  const out: string[] = [];
  const { name, title, company, postalAddress } = settings.sender;
  const plain = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\d ]/gu, "")
      .trim();
  const last = body.trim().split("\n").slice(-3).map(plain).filter(Boolean);
  const signatures = [
    name,
    name.split(/\s+/)[0],
    title,
    company,
    `${company} team`,
    `the ${company} team`,
  ]
    .map(plain)
    .filter(Boolean);
  if (last.some((line) => signatures.includes(line))) {
    out.push(
      "The body ends with a signature. Name, title and company are added when it is sent; end on your last sentence",
    );
  }
  const whole = plain(oneLine(body));
  const address = plain(oneLine(postalAddress));
  if (address && whole.includes(address)) {
    out.push("The body contains the postal address, which is added when it is sent");
  }
  if (holds(body, /\bunsubscribe\b|\bopt(?:ing)?[-\s]out\b/i)) {
    out.push("The body mentions unsubscribing. The opt-out line is added when it is sent");
  }
  if (whole.includes(plain(WRITTEN_BY_AI))) {
    out.push("The body says that an AI assistant wrote it. That line is added when it is due");
  }
  const commercial = plain(commercialLine(settings) ?? "");
  if (commercial && whole.includes(commercial)) {
    out.push("The body says that the email is commercial. That line is added when it is sent");
  }
  return out;
}
