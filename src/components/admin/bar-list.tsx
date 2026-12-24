import Link from "next/link";
import type { ReactNode } from "react";
import { count } from "@/lib/admin/format";

/** Named amounts as horizontal bars on one baseline: stages, segments, countries. The number is always written out. */
export function BarList({
  items,
  label,
  format = count,
}: {
  items: { key: string; label: ReactNode; value: number; href?: string }[];
  /** What the list shows, for screen readers. */
  label: string;
  format?: (value: number) => string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="flex flex-col gap-0.5">
      {items.map((item) => {
        const row = (
          <>
            <span className="truncate text-muted-foreground group-hover:text-foreground">
              {item.label}
            </span>
            <span className="h-3 min-w-0">
              {item.value > 0 && (
                <span
                  className="block h-full min-w-1 rounded-r-[4px] bg-chart-1"
                  style={{ width: `${(item.value / max) * 100}%` }}
                />
              )}
            </span>
            <span className="text-right font-medium tabular-nums">{format(item.value)}</span>
          </>
        );
        const look =
          "group grid grid-cols-[minmax(5.5rem,30%)_1fr_auto] items-center gap-3 rounded-md px-1.5 py-1.5 text-sm";
        return (
          <li key={item.key}>
            {item.href ? (
              <Link
                href={item.href}
                className={`${look} outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50`}
              >
                {row}
              </Link>
            ) : (
              <div className={look}>{row}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
