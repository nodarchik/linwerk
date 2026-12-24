import Link from "next/link";
import { count } from "@/lib/admin/format";
import { statusOf } from "@/lib/admin/status";
import { viewHref } from "@/lib/admin/view";
import { COMPANY_STAGES, type CompanyStage } from "@/lib/growth/types";
import { cn } from "@/lib/utils";

/**
 * The funnel as counts, in the order a company moves through it. Each is a link to that stage alone: the other filters
 * are dropped, so that the list holds as many companies as the number says.
 */
export function StageStrip({
  path,
  params,
  current,
  stages,
}: {
  path: string;
  params: Record<string, string>;
  current?: string;
  stages: Partial<Record<CompanyStage, number>>;
}) {
  const kept = Object.fromEntries(
    Object.entries(params).filter(([name]) => name === "sort" || name === "demo"),
  );
  return (
    <nav aria-label="Companies by stage">
      <ul className="grid grid-cols-4 overflow-hidden rounded-lg border bg-card lg:grid-cols-8">
        {COMPANY_STAGES.map((stage) => {
          const active = stage === current;
          const n = stages[stage] ?? 0;
          return (
            <li key={stage} className="-mr-px -mb-px min-w-0 border-r border-b">
              <Link
                href={viewHref(path, kept, { stage: active ? null : stage })}
                scroll={false}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex h-full flex-col gap-1 px-2 py-2.5 outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-3",
                  active && "bg-accent text-accent-foreground hover:bg-accent",
                )}
              >
                <span
                  className={cn(
                    "text-xl leading-none font-semibold tracking-tight",
                    !n && "text-muted-foreground",
                  )}
                >
                  {count(n)}
                </span>
                <span
                  className={cn("truncate text-xs", !active && "text-muted-foreground")}
                  title={statusOf("company", stage).label}
                >
                  {statusOf("company", stage).label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
