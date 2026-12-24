import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The facts of one record as label and value pairs, for detail pages. An item without a value is left out. */
export function DefinitionList({
  items,
  className,
}: {
  items: { label: string; value: ReactNode }[];
  className?: string;
}) {
  return (
    <dl className={cn("grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2", className)}>
      {items
        .filter((i) => i.value !== null && i.value !== undefined && i.value !== "")
        .map((i) => (
          <div key={i.label} className="min-w-0">
            <dt className="text-muted-foreground">{i.label}</dt>
            <dd className="mt-0.5 wrap-anywhere">{i.value}</dd>
          </div>
        ))}
    </dl>
  );
}
