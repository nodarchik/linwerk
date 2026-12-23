import { timingSafeEqual } from "node:crypto";
import { alertTeam } from "@/lib/server/alert";
import { db } from "@/lib/server/db";
import { expireMessages } from "@/lib/server/messages";
import { sendDue } from "@/lib/server/outbox";
import { forgetExpired } from "@/lib/server/rate-limit";

/** Seconds; the platform's own limit is five minutes. */
export const maxDuration = 60;

/**
 * The daily job (vercel.json): sends emails that are still waiting and deletes what is past its date. Vercel sends
 * CRON_SECRET with the call; without the variable the job is off. Messages are only counted, not deleted, until
 * RETENTION_DELETE=1.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected))
    return new Response("Not found", { status: 404 });
  try {
    const pool = await db();
    await forgetExpired();
    await pool.query("delete from admin_sessions where expires_at <= now()");
    await pool.query("delete from admin_log where at < now() - interval '1 year'");
    const remove = process.env.RETENTION_DELETE === "1";
    const expired = await expireMessages(remove);
    console.log(`retention: ${remove ? "deleted" : "would delete"} ${expired.length}`, expired);
    return Response.json({ emails: await sendDue(), expired: expired.length, deleted: remove });
  } catch (err) {
    console.error("cron: failed", err);
    await alertTeam("the daily job failed");
    return Response.json({ error: "server" }, { status: 500 });
  }
}
