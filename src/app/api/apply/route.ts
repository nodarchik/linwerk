import { CONSENT, CV_MAX_BYTES, EMAIL } from "@/lib/contact";
import { getJob } from "@/data/jobs";
import { accept, isTrap, readFields, refuse, str, thank } from "@/lib/server/intake";

/** The first bytes of a PDF and a .docx (a zip). The old .doc is not taken: it can carry macros unseen. */
const SIGNATURES: Record<string, number[]> = {
  pdf: [0x25, 0x50, 0x44, 0x46],
  docx: [0x50, 0x4b, 0x03, 0x04],
};

/** Seconds; the platform's own limit is five minutes. */
export const maxDuration = 60;

/** The careers apply form (multipart, with the CV): saved for the admin panel, then the team is told by email. */
export async function POST(request: Request) {
  const fields = await readFields(request, CV_MAX_BYTES + 128 * 1024);
  if (typeof fields === "string") return refuse(request, fields);
  if (isTrap(fields)) return thank(request);

  const job = getJob(str(fields.role, 200));
  const first = str(fields.first, 100);
  const last = str(fields.last, 100);
  const email = str(fields.email, 320);
  const phone = str(fields.phone, 40);
  const link = str(fields.link, 500);
  const note = str(fields.note, 5_000);
  const keep = fields.keep === "on";
  const { cv } = fields;
  if (!job || !first || !last || !EMAIL.test(email) || !(cv instanceof File))
    return refuse(request, "invalid");
  if (phone && !/^[+\d\s().-]{7,40}$/.test(phone)) return refuse(request, "invalid");

  const ext = /\.(pdf|docx)$/i.exec(cv.name)?.[1].toLowerCase();
  if (!ext || cv.size === 0 || cv.size > CV_MAX_BYTES) return refuse(request, "invalid");
  const bytes = Buffer.from(await cv.arrayBuffer());
  if (!SIGNATURES[ext].every((b, i) => bytes[i] === b)) return refuse(request, "invalid");
  // a zip lists its files by name: this one has to be a Word document, and one without macros
  if (ext === "docx" && (!bytes.includes("word/document.xml") || bytes.includes("vbaProject")))
    return refuse(request, "invalid");
  // keep only plain characters in the stored name; the extension is the checked one
  const base = cv.name
    .slice(0, cv.name.lastIndexOf("."))
    .replace(/[^\w.\- ]+/g, "_")
    .slice(0, 80);

  const details: [string, string][] = [["Role", job.title]];
  if (phone) details.push(["Phone", phone]);
  if (link) details.push(["Link", link]);
  details.push(["Keep on file for 12 months", keep ? "Yes" : "No"]);

  return accept(request, fields, {
    name: `${first} ${last}`,
    email,
    topic: "application",
    message: note,
    details,
    cv: { name: `${base || "cv"}.${ext}`, data: bytes },
    consent: keep ? CONSENT : undefined,
  });
}
