import type { ReactNode } from "react";
import { count, usd } from "@/lib/admin/format";
import { cn } from "@/lib/utils";

/** The change against an earlier period: "+12", coloured only when more is clearly better or worse. */
function Delta({
  now,
  before,
  unit,
  better,
}: {
  now: number;
  before: number;
  unit: "count" | "usd";
  better: "up" | "down" | "neither";
}) {
  const diff = now - before;
  const shown = unit === "usd" ? usd(Math.abs(diff)) : count(Math.abs(diff));
  if (Math.abs(diff) < (unit === "usd" ? 0.005 : 1)) return <span>no change</span>;
  const good = better === "neither" ? null : diff > 0 === (better === "up");
  return (
    <span
      className={cn(
        "font-medium",
        good === null ? "text-foreground" : good ? "text-success" : "text-destructive",
      )}
    >
      {diff > 0 ? "+" : "−"}
      {shown}
    </span>
  );
}

/** One number with its label. Put tiles in a <StatGrid>. */
export function StatTile({
  label,
  value,
  unit = "count",
  before,
  beforeLabel,
  better = "up",
  hint,
  children,
}: {
  label: string;
  /** A number is formatted by `unit`; pass a string for anything else. */
  value: number | string;
  unit?: "count" | "usd";
  /** The same number for the period before; shows the change. */
  before?: number;
  /** What `before` is, for example "the 7 days before". */
  beforeLabel?: string;
  /** Whether more is better. "neither" leaves the change uncoloured. */
  better?: "up" | "down" | "neither";
  hint?: ReactNode;
  /** For a <Meter> under the number. */
  children?: ReactNode;
}) {
  return (
    <div className="-mr-px -mb-px flex min-w-0 flex-col gap-1 border-r border-b p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-1">
        <span className="text-2xl font-semibold tracking-tight">
          {typeof value === "string" ? value : unit === "usd" ? usd(value) : count(value)}
        </span>
        {before !== undefined && typeof value === "number" && (
          <span className="text-xs text-muted-foreground">
            <Delta now={value} before={before} unit={unit} better={better} />
            {beforeLabel && ` vs ${beforeLabel}`}
          </span>
        )}
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        {children}
      </dd>
    </div>
  );
}

/** Tiles side by side with hairlines between them: two in a row on a phone, four on a desktop. */
export function StatGrid({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <dl
      className={cn(
        "grid grid-cols-2 overflow-hidden rounded-lg border bg-card lg:grid-cols-4",
        className,
      )}
    >
      {children}
    </dl>
  );
}
