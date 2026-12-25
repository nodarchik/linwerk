import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { hasCronSecret } from "@/lib/server/growth/orchestrator/api";
import { startTick } from "@/lib/server/growth/orchestrator/tick";

/**
 * Vercel's limit for this function in seconds. 800 is the most the Pro plan gives without the beta for longer runs. It
 * must also stay well under the 20 minutes after which recoverStuck takes a running job for a dead one.
 */
export const maxDuration = 800;

/** Kept back for starting up, and for what follows the last run: mailing the report and storing the outcome. */
const RESERVE_SECONDS = 45;

// Hashing first gives both sides one length, so the comparison takes the same time whatever was sent.
const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * One turn of the growth system. Vercel calls it every five minutes (vercel.json) and sends CRON_SECRET as a bearer
 * token; without that variable, or with one that could be guessed, the route refuses to work at all, because it spends
 * money and sends mail. Whoever is refused gets the same 404 as from /api/cron: that the secret is missing or short is
 * for the log and the panel (Settings, Health), not for strangers, because the same secret opens the daily job.
 *
 * It answers as soon as the mail is read and what was due has been sent and published. Next refreshes the pages of a
 * new article only when a route has answered, and the agents' runs, which follow, can take many minutes.
 */
export async function GET(request: Request) {
  if (!hasCronSecret()) {
    console.error("growth tick: refused, CRON_SECRET is not set or shorter than 16 characters");
    return new Response("Not found", { status: 404 });
  }
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${process.env.CRON_SECRET}`)))
    return new Response("Not found", { status: 404 });

  // The budget covers both parts: what runs after the answer shares this function's limit.
  const { report, finish } = await startTick({ budgetMs: (maxDuration - RESERVE_SECONDS) * 1000 });
  if (!report.stopped) after(finish);
  // A tick that could not start at all is shown as a failed run in Vercel.
  return Response.json(report, { status: report.steps.setup?.error ? 500 : 200 });
}
