import { EMAIL, TOPICS, type Topic } from "@/lib/contact";
import { accept, str } from "@/lib/server/intake";

/** The contact form: the message is saved for the admin panel, then emailed to the team. */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  // a field people never see; only a bot fills it, and it is told all went well
  if (str(body.website, 200)) return Response.json({ ok: true });

  const name = str(body.name, 200);
  const email = str(body.email, 320);
  const topic = str(body.topic, 40);
  const message = str(body.message, 10_000);
  if (!name || !EMAIL.test(email) || !(topic in TOPICS) || !message)
    return Response.json({ error: "invalid" }, { status: 400 });

  const label = TOPICS[topic as Topic];
  return accept(
    "contact",
    { name, email, topic, message },
    {
      subject: `Contact form: ${label} (${name})`,
      fields: [
        ["Name", name],
        ["Email", email],
        ["Topic", label],
      ],
      body: message,
      replyTo: email,
    },
  );
}
