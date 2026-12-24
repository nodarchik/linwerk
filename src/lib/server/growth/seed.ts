import "server-only";
import { z } from "zod";
import starterProspects from "@/data/growth/starter-prospects.json";
import { usableChannel } from "@/lib/growth/compliance";
import { FREE_MAIL } from "@/lib/growth/compliance-rules";
import { DEFAULT_SEGMENTS, type Settings } from "@/lib/growth/settings";
import { q } from "./db";
import { knownDomains, normalizeDomain, relatedToStopped, upsertCompany } from "./store/crm";
import { logEvent } from "./store/runs";
import { getSettings } from "./store/settings";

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

type Prospect = z.infer<typeof prospect>;

interface Sorted {
  /** Not on record, in a segment that is switched on, and open to writing with the settings as they are. */
  take: Prospect[];
  /** On record already. Those that nobody has researched yet still take what the file says. */
  known: { prospect: Prospect; open: boolean }[];
  /** How many are left out because nobody in their country may be written to, by country code. */
  closed: Record<string, number>;
  /** How many more are left out only because their segment is switched off, by the segment's name. */
  segmentsOff: Record<string, number>;
  /** Invalid, listed twice, on the do-not-contact list, or another domain of a company that was stopped. */
  refused: number;
}

/** What an import does with each record. The preview and the import both go by this. */
async function sortProspects(records: readonly unknown[], settings: Settings): Promise<Sorted> {
  const out: Sorted = { take: [], known: [], closed: {}, segmentsOff: {}, refused: 0 };
  const valid = new Map<string, Prospect>();
  for (const record of records) {
    const parsed = prospect.safeParse(record);
    if (!parsed.success || valid.has(parsed.data.domain)) out.refused += 1;
    else valid.set(parsed.data.domain, parsed.data);
  }

  const domains = [...valid.keys()];
  const [{ suppressed }, related, onRecord] = await Promise.all([
    knownDomains(domains),
    relatedToStopped(domains),
    q<{ domain: string; open: boolean }>(
      `select domain, fit_score is null and stage = 'new' and outreach_stopped_at is null as open
       from growth.companies where domain = any($1)`,
      [domains],
    ),
  ]);
  const refused = new Set([...suppressed, ...related]);
  const record = new Map(onRecord.map((r) => [r.domain, r.open]));
  for (const p of valid.values()) {
    const open = record.get(p.domain);
    if (refused.has(p.domain)) out.refused += 1;
    else if (open !== undefined) out.known.push({ prospect: p, open });
    // The country first: what is counted under a segment is what switching it on would bring.
    else if (!usableChannel(p.country, settings))
      out.closed[p.country] = (out.closed[p.country] ?? 0) + 1;
    else {
      const off = switchedOff(p.segment, settings);
      if (off) out.segmentsOff[off] = (out.segmentsOff[off] ?? 0) + 1;
      else out.take.push(p);
    }
  }
  return out;
}

/**
 * The name of a segment that outreach leaves alone because it is not switched on, or null. The rule is that of the
 * first email: the segment's switch, and the region of the company's country, which usableChannel looks at. The
 * regions listed on a segment only say where the scout searches.
 */
function switchedOff(key: string, settings: Settings): string | null {
  const segment = settings.segments.find((s) => s.key === key);
  if (segment?.enabled) return null;
  return (segment ?? DEFAULT_SEGMENTS.find((s) => s.key === key))?.name ?? key;
}

/** What an import leaves out with the settings as they are: by country code, and by the name of a segment. */
interface LeftOut {
  closed: Record<string, number>;
  segmentsOff: Record<string, number>;
}

/**
 * What importing the starter list would do now: how many companies are new, how many are on record already, and how
 * many are left out because their country is closed or their segment is switched off.
 */
export async function starterPreview(
  settings: Settings,
): Promise<LeftOut & { take: number; known: number }> {
  const { take, known, closed, segmentsOff } = await sortProspects(starterProspects, settings);
  return { take: take.length, known: known.length, closed, segmentsOff };
}

/**
 * Adds the starter list to the pipeline as unscored "new" companies. Companies in a country where nobody may be
 * written to are left out and counted in `closed`, those of a segment that is switched off in `segmentsOff`:
 * researching them costs money and leads nowhere for now. Safe to run again, for example after a region or a segment
 * was switched on: a company that has since been researched or moved on is left alone, because the file is older than
 * what the system now knows.
 */
export async function importStarterProspects(
  records: readonly unknown[] = starterProspects,
  settings?: Settings,
): Promise<LeftOut & { added: number; updated: number; skipped: number }> {
  const { take, known, closed, segmentsOff, refused } = await sortProspects(
    records,
    settings ?? (await getSettings()),
  );
  const unresearched = known.filter((k) => k.open).map((k) => k.prospect);
  const result = {
    added: 0,
    updated: 0,
    skipped: refused + known.length - unresearched.length,
    closed,
    segmentsOff,
  };
  for (const p of [...take, ...unresearched]) {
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
