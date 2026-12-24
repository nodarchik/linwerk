import "server-only";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Email } from "@/lib/growth/types";
import { q } from "../db";
import { firstLeft } from "../store/emails";

const CAMPAIGN_PAUSED = "The campaign is paused";

/**
 * What a person has paused: segments switched off in settings, and campaigns set to "paused". Each function gives the
 * reason in a sentence, or null when nothing there is paused.
 */
export async function pausedWork(settings: Settings) {
  const paused = await q<{ id: number; segment: string; offer: string }>(
    `select id, segment, offer from growth.campaigns where status = 'paused'`,
  );
  const ids = new Set(paused.map((c) => c.id));
  const stopped = new Map<string, string>();
  for (const s of settings.segments) {
    if (!s.enabled) stopped.set(s.key, `The segment "${s.name}" is switched off`);
    else if (paused.some((c) => c.segment === s.key && c.offer === s.offer))
      stopped.set(s.key, CAMPAIGN_PAUSED);
  }
  return {
    /** Nothing is paused, so there is no need to look at a single email. */
    none: !ids.size && !stopped.size,
    company: (c: Pick<Company, "segment">): string | null =>
      (c.segment !== null && stopped.get(c.segment)) || null,
    campaign: (id: number | null | undefined): string | null =>
      id != null && ids.has(id) ? CAMPAIGN_PAUSED : null,
  };
}

type Paused = Awaited<ReturnType<typeof pausedWork>>;

/** heldByPlan for one of many emails, with pausedWork looked up once for all of them. */
export async function planHold(
  { email, company }: { email: Email; company: Company },
  paused: Paused,
): Promise<string | null> {
  if (paused.none || email.kind === "reply") return null;
  const why = paused.company(company) ?? paused.campaign(email.campaign_id);
  if (why || !email.step || email.contact_id === null) return why;
  return paused.campaign((await firstLeft(email.contact_id))?.campaign_id);
}

/**
 * Why an approved email waits although its time has come: its segment is switched off or its campaign is paused. It
 * is held and not withdrawn, so it goes out when the plan is resumed. A follow-up also waits when the campaign of the
 * first email is paused, which is another one than today's when the segment's offer has changed since. An answer to
 * someone who wrote to us belongs to no plan and is never held.
 */
export const heldByPlan = async (
  target: { email: Email; company: Company },
  settings: Settings,
): Promise<string | null> => planHold(target, await pausedWork(settings));
