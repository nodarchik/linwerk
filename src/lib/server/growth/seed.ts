import "server-only";
import { z } from "zod";
import starterProspects from "@/data/growth/starter-prospects.json";
import { FREE_MAIL } from "@/lib/growth/compliance-rules";
import { DEFAULT_SEGMENTS } from "@/lib/growth/settings";
import { q } from "./db";
import { knownDomains, normalizeDomain, upsertCompany } from "./store/crm";
import { logEvent } from "./store/runs";

/**
 * The starter list: companies researched by hand before the system went live. Only company facts are taken; the
 * scout's "enrich" run scores them and finds the people, so nothing here is contacted on the strength of the file.
 */

const SEGMENT_KEYS = DEFAULT_SEGMENTS.map((s) => s.key);

// A researcher writes "" or leaves a field out as often as writing null.
const text = z
  .string()
  .trim()
  .nullish()
  .transform((v) => v || null);
// The admin panel renders these as links, so only web addresses are let in.
const link = z
  .union([
    z
      .string()
      .trim()
      .regex(/^https?:\/\/\S+\.\S+$/i),
    z.literal(""),
  ])
  .nullish()
  .transform((v) => v || null);

const signal = z.object({
  type: z.string().trim().min(1),
  detail: z.string().trim().min(1),
  url: link,
  date: z
    .union([z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/), z.literal("")])
    .nullish()
    .transform((v) => v || null),
});

const prospect = z.object({
  name: z.string().trim().min(1).max(200),
  domain: z
    .string()
    .transform(normalizeDomain)
    .refine((d) => d !== "" && !FREE_MAIL.has(d), "not a company's own domain"),
  website: link,
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    // "UK" is not an ISO code, and left alone it would fall outside every region.
    .transform((c) => (c.toUpperCase() === "UK" ? "GB" : c.toUpperCase())),
  city: text,
  industry: text,
  size: text,
  segment: z.string().refine((k) => SEGMENT_KEYS.includes(k), "unknown segment"),
  summary: text,
  signals: z
    .array(signal)
    .nullish()
    .transform((v) => v ?? []),
  source_url: link,
});

/**
 * Adds the starter list to the pipeline as unscored "new" companies. Safe to run again: a company that has since
 * been researched or moved on is left alone, because the file is older than what the system now knows.
 */
export async function importStarterProspects(
  records: readonly unknown[] = starterProspects,
): Promise<{ added: number; updated: number; skipped: number }> {
  const result = { added: 0, updated: 0, skipped: 0 };
  const valid = new Map<string, z.infer<typeof prospect>>();
  for (const record of records) {
    const parsed = prospect.safeParse(record);
    if (!parsed.success || valid.has(parsed.data.domain)) result.skipped += 1;
    else valid.set(parsed.data.domain, parsed.data);
  }
  if (!valid.size) return result;

  const domains = [...valid.keys()];
  const [{ suppressed }, researched] = await Promise.all([
    knownDomains(domains),
    q<{ domain: string }>(
      `select domain from growth.companies where domain = any($1) and (fit_score is not null or stage <> 'new')`,
      [domains],
    ),
  ]);
  const leave = new Set([...suppressed, ...researched.map((r) => r.domain)]);

  for (const p of valid.values()) {
    if (leave.has(p.domain)) {
      result.skipped += 1;
      continue;
    }
    const { created } = await upsertCompany({ ...p, source: "starter list" });
    result[created ? "added" : "updated"] += 1;
  }

  if (result.added) {
    await logEvent(
      "companies.imported",
      `Starter list: ${result.added} companies added, waiting for the scout to research them`,
      { data: result },
    );
  }
  return result;
}
