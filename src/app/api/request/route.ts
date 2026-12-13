import { EMAIL, INDUSTRIES, SIZES } from "@/lib/contact";
import { accept, str } from "@/lib/server/intake";

/** The request-engineers form: saved for the admin panel as an "Engineer request", then emailed to the team. */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }
  if (str(body.website, 200)) return Response.json({ ok: true });

  const company = str(body.company, 200);
  const industry = str(body.industry, 100);
  const size = str(body.size, 100);
  const email = str(body.email, 320);
  if (!company || !INDUSTRIES.includes(industry) || !SIZES.includes(size) || !EMAIL.test(email))
    return Response.json({ error: "invalid" }, { status: 400 });

  return accept(
    "request",
    {
      name: company,
      email,
      topic: "request",
      message: `Industry: ${industry}\nCompany size: ${size}`,
    },
    {
      subject: `Engineer request: ${company}`,
      fields: [
        ["Company", company],
        ["Email", email],
        ["Industry", industry],
        ["Company size", size],
      ],
      replyTo: email,
    },
  );
}
