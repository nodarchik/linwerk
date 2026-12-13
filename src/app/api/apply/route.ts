import { CV_MAX_BYTES, EMAIL } from "@/lib/contact";
import { getJob } from "@/data/jobs";
import { accept, str } from "@/lib/server/intake";

/** The first bytes of a PDF, an old Word file and a .docx (a zip). */
const SIGNATURES: Record<string, number[]> = {
  pdf: [0x25, 0x50, 0x44, 0x46],
  doc: [0xd0, 0xcf, 0x11, 0xe0],
  docx: [0x50, 0x4b, 0x03, 0x04],
};

/** The careers apply form (multipart, with the CV): saved for the admin panel, then emailed with the CV attached. */
export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  if (str(form.get("website"), 200)) return Response.json({ ok: true });

  const job = getJob(str(form.get("role"), 200));
  const first = str(form.get("first"), 100);
  const last = str(form.get("last"), 100);
  const email = str(form.get("email"), 320);
  const phone = str(form.get("phone"), 40);
  const link = str(form.get("link"), 500);
  const note = str(form.get("note"), 5_000);
  const keep = form.get("keep") === "on";
  const cv = form.get("cv");
  if (!job || !first || !last || !EMAIL.test(email) || !(cv instanceof File))
    return Response.json({ error: "invalid" }, { status: 400 });
  if (phone && !/^[+\d\s().-]{7,40}$/.test(phone))
    return Response.json({ error: "invalid" }, { status: 400 });

  const ext = /\.(pdf|docx?)$/i.exec(cv.name)?.[1].toLowerCase();
  if (!ext || cv.size === 0 || cv.size > CV_MAX_BYTES)
    return Response.json({ error: "invalid" }, { status: 400 });
  const bytes = Buffer.from(await cv.arrayBuffer());
  if (!SIGNATURES[ext].every((b, i) => bytes[i] === b))
    return Response.json({ error: "invalid" }, { status: 400 });
  // keep only plain characters in the stored name; the extension is the checked one
  const base = cv.name.slice(0, cv.name.lastIndexOf(".")).replace(/[^\w.\- ]+/g, "_").slice(0, 80);
  const cvName = `${base || "cv"}.${ext}`;

  const name = `${first} ${last}`;
  const fields: [string, string][] = [
    ["Role", job.title],
    ["Name", name],
    ["Email", email],
  ];
  if (phone) fields.push(["Phone", phone]);
  if (link) fields.push(["Link", link]);
  fields.push(["Keep on file for 12 months", keep ? "Yes" : "No"]);

  // the panel already shows the name and email; the message holds the rest
  const details = [fields[0], ...fields.slice(3)].map(([k, v]) => `${k}: ${v}`).join("\n");

  return accept(
    "apply",
    {
      name,
      email,
      topic: "application",
      message: note ? `${details}\n\n${note}` : details,
      cv: { name: cvName, data: bytes },
    },
    {
      subject: `Job application: ${job.title} (${name})`,
      fields,
      body: note || undefined,
      replyTo: email,
      attachment: { filename: cvName, content: bytes },
    },
  );
}
