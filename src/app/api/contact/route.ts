import { EMAIL, TOPICS } from "@/lib/contact";
import { accept, isTrap, readFields, refuse, str, thank } from "@/lib/server/intake";

/** Seconds; the platform's own limit is five minutes. */
export const maxDuration = 60;

/** The contact form: saved for the admin panel, then emailed to the team. */
export async function POST(request: Request) {
  const fields = await readFields(request, 64 * 1024);
  if (typeof fields === "string") return refuse(request, fields);
  if (isTrap(fields)) return thank(request);

  const name = str(fields.name, 200);
  const email = str(fields.email, 320);
  const topic = str(fields.topic, 40);
  const message = str(fields.message, 10_000);
  if (!name || !EMAIL.test(email) || !Object.hasOwn(TOPICS, topic) || !message)
    return refuse(request, "invalid");

  return accept(request, fields, { name, email, topic, message, details: [] });
}
