import type { Email, EmailStatus, ResearchBrief } from "@/lib/growth/types";
import type { NewBrief } from "@/lib/server/growth/store/briefs";
import type { DraftInput } from "@/lib/server/growth/store/emails";

/* Messages as they come to be stored in the app: with research unless they are answers, and approved by a person. */

/** Invented research on a company, for a message to one person. `over` replaces parts of it. */
export async function briefFor(
  p: { contact_id?: number | null; company_id: number },
  over: Partial<NewBrief> = {},
): Promise<ResearchBrief> {
  const { addBrief } = await import("@/lib/server/growth/store/briefs");
  return addBrief({
    contact_id: p.contact_id,
    company_id: p.company_id,
    what_they_do: "Sells software to support teams.",
    findings: [
      {
        fact: "The careers page lists open roles in the support team",
        date: null,
        quote: "Open roles in our support team",
        url: "https://news.example/roles",
        checked: true,
      },
    ],
    sources: [{ title: "Roles", url: "https://news.example/roles" }],
    ...over,
  });
}

export type ToStore = Omit<DraftInput, "status" | "research_brief_id"> & {
  /** "approved": a person approved it. Any state after that is set by hand. */
  status?: EmailStatus;
  /** Left out: a first email or a follow-up gets research of its own, an answer none. */
  research_brief_id?: number | null;
};

/** Stores a message in a state. Without one it waits for approval. */
export async function storeEmail({
  status = "pending_approval",
  research_brief_id,
  ...d
}: ToStore): Promise<Email> {
  const { approveEmail, createOutbound, getEmail } =
    await import("@/lib/server/growth/store/emails");
  const { q } = await import("@/lib/server/growth/db");
  if (research_brief_id === undefined)
    research_brief_id = d.kind === "reply" ? null : (await briefFor(d)).id;
  const email = await createOutbound({
    ...d,
    research_brief_id,
    status: status === "blocked" ? "blocked" : "pending_approval",
  });
  if (status === email.status) return email;
  if (status === "approved") await approveEmail(email.id, email, d.send_after ?? null);
  else await q(`update growth.emails set status = $2 where id = $1`, [email.id, status]);
  return (await getEmail(email.id))!;
}
