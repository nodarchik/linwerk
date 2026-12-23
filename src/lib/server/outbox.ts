import "server-only";
import { alertTeam } from "@/lib/server/alert";
import { sendNotice, sendReceipt } from "@/lib/server/mail";
import { claimDue, markEmailed, markFailed, MAX_ATTEMPTS } from "@/lib/server/messages";
import { allow, keyed } from "@/lib/server/rate-limit";

/**
 * Sends the emails that are due. Runs after every saved message and from the daily job, so a message that failed is
 * tried again with the next visitor at the latest, or the next day.
 */
export async function sendDue(): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const m of await claimDue()) {
    try {
      await sendNotice(m);
      await markEmailed(m.id);
      sent++;
    } catch (err) {
      failed++;
      const giveUp = m.attempt >= MAX_ATTEMPTS;
      const reason = err instanceof Error ? err.message : "unknown error";
      await markFailed(m.id, reason, giveUp);
      if (m.attempt === 1 || giveUp)
        await alertTeam(
          `the email for message ${m.id} failed (${reason}); ${giveUp ? "no more attempts, read it in the panel" : "it will be tried again"}`,
        );
      continue;
    }
    // a courtesy: when it fails the team still has the message, so it is not tried again
    // One a day per address: the form must not be a way to fill a stranger's inbox.
    try {
      if (await allow(`receipt:${keyed(m.email.toLowerCase())}`, 1, 86_400)) await sendReceipt(m);
    } catch (err) {
      console.error(`receipt for message ${m.id} failed`, err);
    }
  }
  return { sent, failed };
}
