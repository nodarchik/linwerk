import { countryName as nameOfCountry } from "@/lib/admin/words";
import type { Segment } from "@/lib/growth/settings";

export { signalDate } from "@/lib/admin/words";

/** "DE" as "Germany", for a place that always says something. */
export const countryName = (code: string | null | undefined): string =>
  nameOfCountry(code) ?? "Unknown country";

export function segmentName(segments: Segment[], key: string | null | undefined): string {
  if (!key || key === "none") return "No segment";
  return segments.find((s) => s.key === key)?.name ?? key;
}

/** Where a company came from, as recorded by whoever added it. */
export function sourceLabel(source: string | null): { text: string; run: number | null } {
  const scout = /^scout run (\d+)$/.exec(source ?? "");
  if (scout) return { text: "Scout", run: Number(scout[1]) };
  if (source?.startsWith("demo")) return { text: "Demo data", run: null };
  if (source === "starter list") return { text: "Starter list", run: null };
  return { text: source ?? "", run: null };
}
