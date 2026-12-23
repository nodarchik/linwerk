import { cookies } from "next/headers";
import { currentSession } from "@/lib/server/admin-auth";
import { record } from "@/lib/server/admin-log";
import { allFrom } from "@/lib/server/messages";

/** Everything held about the address searched for, for a person who asks for their data; only for a signed-in admin. */
export async function GET() {
  const session = await currentSession();
  const email = (await cookies()).get("lw_q")?.value;
  if (!session || !email) return new Response("Not found", { status: 404 });
  await record("exported a person's data", session);
  return new Response(JSON.stringify(await allFrom(email), null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="linwerk-data.json"',
      "Cache-Control": "private, no-store",
    },
  });
}
