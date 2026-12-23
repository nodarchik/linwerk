import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";

/** Seconds; the platform's own limit is five minutes. */
export const maxDuration = 60;

/** For an uptime monitor: 200 when the site can reach its database, 503 when it cannot. */
export async function GET() {
  try {
    await (await db()).query("select 1");
    return Response.json({ ok: true });
  } catch (err) {
    console.error("health: the database did not answer", err);
    return Response.json({ ok: false }, { status: 503 });
  }
}
