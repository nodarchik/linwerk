import { createHash, timingSafeEqual } from "node:crypto";
import { tick } from "@/lib/server/growth/orchestrator/tick";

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
 * token; without that variable the route refuses to work at all, because it spends money and sends mail.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "CRON_SECRET is not set" }, { status: 503 });
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`)))
    return Response.json({ error: "unauthorised" }, { status: 401 });

  const report = await tick({ budgetMs: (maxDuration - RESERVE_SECONDS) * 1000 });
  // A tick that could not start at all is shown as a failed run in Vercel.
  return Response.json(report, { status: report.steps.setup?.error ? 500 : 200 });
}
