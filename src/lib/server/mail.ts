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

interface Email {
  to: string[];
  subject: string;
  text: string;
  html: string;
  replyTo: string;
  /** Resend sends one email per key, however often the request is repeated. */
  key: string;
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
      "Idempotency-Key": mail.key,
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
  if (!res.ok) throw new Error(`Resend answered ${res.status}`);
}

/** Emails a form message to the team. A CV is never attached: it stays in the panel, where it can be deleted. */
export async function sendNotice(m: Message) {
  const to = process.env.CONTACT_TO?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const lines: [string, string][] = [["Name", m.name], ["Email", m.email], ...m.details];
  const panel = `${SITE}/admin?q=${encodeURIComponent(m.email)}`;
  await send({
    to: to?.length ? to : TO,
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
