import "server-only";
import { createHash } from "node:crypto";
import { markdownToHtml } from "@/lib/growth/markdown";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import type { sendTeamEmail } from "@/lib/server/mail";

export type TeamSender = typeof sendTeamEmail;

/** Whether an email to the team can leave. A sender that was passed in needs no key. */
export const canMailTeam = (send?: TeamSender) => Boolean(send ?? process.env.RESEND_API_KEY);

/** The website's address without a slash at the end. */
export const siteOf = (settings: Settings) =>
  (settings.sender.website || DEFAULT_SETTINGS.sender.website).replace(/\/+$/, "");

/**
 * An email to the owners from a text in Markdown. The panel's own links have no host; in a mailbox they need one. `key`
 * names the message, so that a second try of one that had arrived after all is not delivered twice. What is
 * sent and to whom is part of the name, because Resend refuses a name it knows with another request.
 */
export function teamMail(settings: Settings, m: { subject: string; body: string; key: string }) {
  const site = siteOf(settings);
  const text = m.body.replace(/\]\((\/(?!\/)[^)\s]*)\)/g, (_, path: string) => `](${site}${path})`);
  const subject = `Linwerk growth: ${m.subject.replace(/\s+/g, " ").trim()}`;
  const to = settings.report.recipients;
  return {
    subject,
    text,
    html: `<div style="max-width:640px;margin:0 auto;padding:20px 16px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;color:#2b2130">
${markdownToHtml(text)}
${markdownToHtml(`---\n\n[Open the admin panel](${site}/admin)`)}
</div>`,
    to,
    key: `${m.key}-${createHash("sha256")
      .update(JSON.stringify([to, subject, text]))
      .digest("hex")
      .slice(0, 16)}`,
  };
}
