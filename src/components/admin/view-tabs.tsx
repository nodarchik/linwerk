import Link from "next/link";
import { count } from "@/lib/admin/format";
import { cn } from "@/lib/utils";
import { TabStrip } from "./tab-strip";

/** The views of one page as links, so that each has its own address: "Needs approval 13 · Scheduled 3 · Sent". */
export function ViewTabs({
  label,
  tabs,
  current,
}: {
  /** What is being chosen, for screen readers. */
  label: string;
  tabs: { value: string; label: string; href: string; count?: number }[];
  current: string;
}) {
  return (
    <TabStrip label={label} current={current}>
      <ul className="flex w-max min-w-full gap-1 border-b">
        {tabs.map((tab) => {
          const active = tab.value === current;
          return (
            <li key={tab.value}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "-mb-px flex items-center gap-1.5 rounded-t-sm border-b-2 border-transparent px-3 py-2 text-sm whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset",
                  active && "border-foreground font-medium text-foreground",
                )}
              >
                {tab.label}
                {tab.count !== undefined && (
                  <span className="rounded-md bg-muted px-1.5 text-xs text-foreground/80 tabular-nums">
                    {count(tab.count)}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </TabStrip>
  );
}

/** A small either-or choice in the address, such as the period of the numbers below it. */
export function ViewSwitch({
  label,
  options,
  current,
}: {
  label: string;
  options: { value: string; label: string; href: string }[];
  current: string;
}) {
  return (
    <nav aria-label={label} className="flex w-fit rounded-md border bg-card p-0.5">
      {options.map((o) => (
        <Link
          key={o.value}
          href={o.href}
          scroll={false}
          aria-current={o.value === current ? "true" : undefined}
          className={cn(
            "rounded-sm px-2.5 py-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
            o.value === current && "bg-accent font-medium text-accent-foreground",
          )}
        >
          {o.label}
        </Link>
      ))}
    </nav>
  );
}
