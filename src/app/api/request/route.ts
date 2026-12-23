import { EMAIL, SENIORITY, START } from "@/lib/contact";
import { accept, isTrap, readFields, refuse, str, thank } from "@/lib/server/intake";

/** Seconds; the platform's own limit is five minutes. */
export const maxDuration = 60;

/** The request-engineers form: saved for the admin panel as an "Engineer request", then emailed to the team. */
export async function POST(request: Request) {
  const fields = await readFields(request, 64 * 1024);
  if (typeof fields === "string") return refuse(request, fields);
  if (isTrap(fields)) return thank(request);

  const name = str(fields.name, 200);
  const email = str(fields.email, 320);
  const role = str(fields.role, 300);
  const count = Number(str(fields.count, 4));
  const seniority = str(fields.seniority, 40);
  const start = str(fields.start, 40);
  const company = str(fields.company, 200);
  const note = str(fields.note, 5_000);
  if (!name || !EMAIL.test(email) || !role || !Number.isInteger(count) || count < 1 || count > 999)
    return refuse(request, "invalid");
  if ((seniority && !SENIORITY.includes(seniority)) || (start && !START.includes(start)))
    return refuse(request, "invalid");

  const details: [string, string][] = [
    ["Role or stack", role],
    ["Engineers", String(count)],
  ];
  if (seniority) details.push(["Seniority", seniority]);
  if (start) details.push(["Start", start]);
  if (company) details.push(["Company", company]);
  return accept(request, fields, { name, email, topic: "request", message: note, details });
}
