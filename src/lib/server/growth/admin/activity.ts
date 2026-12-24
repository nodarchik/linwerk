import "server-only";
import { links } from "@/lib/admin/links";
import type { GrowthEvent } from "@/lib/growth/types";
import { q } from "../db";
import { redact } from "../redact";
import { listEvents } from "../store/runs";

/** One line of <Timeline>. */
export interface Activity {
  id: number;
  at: Date;
  agent: string | null;
  summary: string;
  href: string | null;
}

const DIRECT: Record<string, (id: number) => string> = {
  company: links.company,
  content: links.contentItem,
  report: links.report,
  run: links.run,
  handoff: () => links.inbox,
  lesson: () => links.learning,
  playbook: () => links.learningView("playbooks"),
  experiment: () => links.learningView("experiments"),
};

/** Events as timeline lines. One about a person or an email links to the company, whose page has the conversation. */
export async function toActivity(events: GrowthEvent[]): Promise<Activity[]> {
  const ids = (type: string) => [
    ...new Set(events.filter((e) => e.ref_type === type && e.ref_id).map((e) => e.ref_id)),
  ];
  const contacts = ids("contact");
  const emails = ids("email");
  const companies = new Map<string, number>();
  if (contacts.length || emails.length) {
    const rows = await q<{ type: string; id: number; company_id: number }>(
      `select 'contact' as type, id, company_id from growth.contacts where id = any($1)
       union all
       select 'email', id, company_id from growth.emails where id = any($2) and company_id is not null`,
      [contacts, emails],
    );
    for (const r of rows) companies.set(`${r.type}/${r.id}`, r.company_id);
  }
  return events.map((e) => {
    const company = companies.get(`${e.ref_type}/${e.ref_id}`);
    const direct = e.ref_type && e.ref_id ? DIRECT[e.ref_type]?.(e.ref_id) : undefined;
    return {
      id: e.id,
      at: e.created_at,
      agent: e.agent,
      // New events are cleaned when they are stored, older ones were not.
      summary: redact(e.summary),
      href: company ? links.company(company) : (direct ?? null),
    };
  });
}

export async function recentActivity(limit: number): Promise<Activity[]> {
  return toActivity(await listEvents({ limit }));
}
