import { isSignedIn } from "@/lib/server/admin-auth";
import { allFrom } from "@/lib/server/messages";

/** Everything held about one address, for a person who asks for their data; only for a signed-in admin. */
export async function GET(request: Request) {
  if (!(await isSignedIn())) return new Response("Not found", { status: 404 });
  const email = new URL(request.url).searchParams.get("email") ?? "";
  return new Response(JSON.stringify(await allFrom(email), null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="linwerk-data.json"',
      "Cache-Control": "private, no-store",
    },
  });
}
