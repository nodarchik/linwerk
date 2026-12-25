import "server-only";
import { topicLabel } from "@/lib/contact";
import type { Message } from "@/lib/server/messages";
import { SITE } from "@/lib/site";

/** Who is told about a new message from any form; CONTACT_TO (comma-separated) replaces the list. */
const TO = ["nodaritchikadze@linwerk.com", "temur.rekhviashvili@linwerk.com"];
/** The sender must be on a domain verified in Resend. */
const FROM = "Linwerk website <website@linwerk.com>";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\r?\n/g, "<br>");

/*
 * Resend carries mail to the team, and one receipt to a person who has just used a form. Its terms forbid cold
 * outreach, so nothing addressed to a prospect ever goes through here.
 */

interface Email {
  to: string[];
  subject: string;
  text: string;
  html: string;
  replyTo?: string;
  /** Resend sends one email per key, however often the request is repeated. */
  key?: string;
  /** Puts Resend's own words into the error. They can repeat an address, so never for mail about a visitor. */
  explain?: boolean;
}

/** The people the website writes to: CONTACT_TO when it is set, else the list above. */
export function teamRecipients(): string[] {
  const to = process.env.CONTACT_TO?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return to?.length ? to : TO;
}

/** Sends through Resend. Throws when the email is not accepted. */
async function send(mail: Email) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const res = await fetch(process.env.RESEND_API_URL || "https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(mail.key && { "Idempotency-Key": mail.key }),
    },
    body: JSON.stringify({
      from: process.env.CONTACT_FROM || FROM,
      to: mail.to,
      reply_to: mail.replyTo,
      subject: mail.subject.replace(/\s+/g, " "),
      text: mail.text,
      html: mail.html,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const why = mail.explain ? `: ${(await res.text()).slice(0, 500)}` : "";
    throw new Error(`Resend answered ${res.status}${why}`);
  }
}

/** Emails a form message to the team. A CV is never attached: it stays in the panel, where it can be deleted. */
export async function sendNotice(m: Message) {
  const lines: [string, string][] = [["Name", m.name], ["Email", m.email], ...m.details];
  const panel = `${SITE}/admin/messages?m=${m.id}`;
  await send({
    to: teamRecipients(),
    subject: `${topicLabel(m.topic)}: ${m.name}`,
    replyTo: m.email,
    key: `notice-${m.id}-${m.createdAt.getTime()}`,
    text: `${lines.map(([k, v]) => `${k}: ${v}`).join("\n")}\n${m.message ? `\n${m.message}\n` : ""}\nIn the panel: ${panel}\n`,
    html: `<p>${lines.map(([k, v]) => `<b>${esc(k)}:</b> ${esc(v)}`).join("<br>")}</p>${
      m.message ? `<p>${esc(m.message)}</p>` : ""
    }<p><a href="${esc(panel)}">${m.cvName ? "Open the panel for the CV" : "Open in the panel"}</a></p>`,
  });
}

/**
 * Tells the sender their message arrived. It repeats nothing they typed: otherwise anyone could use the form to
 * send their own words to somebody else's address.
 */
export async function sendReceipt(m: Message) {
  const application = m.topic === "application";
  const text = application
    ? "Thank you for applying to Linwerk. Your application has arrived. We reply to every applicant within five business days."
    : "Thank you for writing to Linwerk. Your message has arrived. We reply within two business days.";
  const tail = "If you did not send it, ignore this email or tell us at info@linwerk.com.";
  await send({
    to: [m.email],
    subject: application ? "We have your application" : "We have your message",
    replyTo: "info@linwerk.com",
    key: `receipt-${m.id}-${m.createdAt.getTime()}`,
    text: `${text}\n\n${tail}\n`,
    html: `<p>${text}</p><p>${tail}</p>`,
  });
}

/** Emails the team itself: the morning report, an alert. */
export async function sendTeamEmail(m: {
  subject: string;
  text: string;
  html: string;
  to?: string[];
  /** Names this message, so that sending it again after an unclear failure does not deliver it twice. */
  key?: string;
}) {
  // A blank entry in the settings would make Resend refuse the whole message.
  const to = m.to?.map((s) => s.trim()).filter(Boolean);
  await send({
    to: to?.length ? to : teamRecipients(),
    subject: m.subject,
    text: m.text,
    html: m.html,
    key: m.key,
    explain: true,
  });
}
