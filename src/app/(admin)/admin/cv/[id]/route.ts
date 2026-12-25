import { currentSession } from "@/lib/server/admin-auth";
import { record } from "@/lib/server/admin-log";
import { getCv } from "@/lib/server/messages";

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** Downloads the CV of a job application; only for a signed-in admin. */
export async function GET(_: Request, { params }: RouteContext<"/admin/cv/[id]">) {
  const session = await currentSession();
  if (!session) return new Response("Not found", { status: 404 });
  const id = Number((await params).id);
  if (!Number.isSafeInteger(id)) return new Response("Not found", { status: 404 });
  const cv = await getCv(id);
  if (!cv) return new Response("Not found", { status: 404 });
  await record("opened a CV", session, id);
  const ext = cv.name.split(".").pop()?.toLowerCase() ?? "";
  return new Response(new Uint8Array(cv.data), {
    headers: {
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      "Content-Disposition": `attachment; filename="${cv.name.replace(/"/g, "")}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
