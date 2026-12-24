import "server-only";

/** Who is told about a new message from any form; CONTACT_TO (comma-separated) replaces the list. */
const TO = ["nodaritchikadze@linwerk.com", "temur.rekhviashvili@linwerk.com"];
/** The sender must be on a domain verified in Resend. */
const FROM = "Linwerk website <website@linwerk.com>";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\r?\n/g, "<br>");

export interface Notice {
  subject: string;
  /** Labelled lines shown at the top, such as Name and Email. */
  fields: [string, string][];
  /** Free text from the sender, shown below the fields. */
  body?: string;
  /** Where a reply goes: the person who filled in the form. */
  replyTo: string;
  attachment?: { filename: string; content: Buffer };
}

/** The people the website writes to: CONTACT_TO when it is set, else the list above. */
export function teamRecipients(): string[] {
  const to = process.env.CONTACT_TO?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return to?.length ? to : TO;
}

/** `idempotencyKey`: Resend delivers one message per key within a day, so a second try cannot arrive twice. */
async function resend(payload: Record<string, unknown>, idempotencyKey?: string) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not set");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }),
    },
    body: JSON.stringify({ from: process.env.CONTACT_FROM || FROM, ...payload }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok)
    throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 500)}`);
}

/** Emails a form message to the team through Resend. Throws when it is not sent. */
export async function sendNotice(n: Notice) {
  const lines = n.fields.map(([k, v]) => `${k}: ${v}`).join("\n");
  const htmlLines = n.fields.map(([k, v]) => `<b>${esc(k)}:</b> ${esc(v)}`).join("<br>");
  await resend({
    to: teamRecipients(),
    reply_to: n.replyTo,
    subject: n.subject,
    text: `${lines}\n${n.body ? `\n${n.body}\n` : ""}`,
    html: `<p>${htmlLines}</p>${n.body ? `<p>${esc(n.body)}</p>` : ""}`,
    ...(n.attachment && {
      attachments: [
        { filename: n.attachment.filename, content: n.attachment.content.toString("base64") },
      ],
    }),
  });
}

/**
 * Emails the team itself (the morning report, an alert). Only ever to our own people: Resend's terms forbid cold
 * outreach, so nothing addressed to a prospect goes through here.
 */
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
  await resend(
    {
      to: to?.length ? to : teamRecipients(),
      subject: m.subject,
      text: m.text,
      html: m.html,
    },
    m.key,
  );
}
