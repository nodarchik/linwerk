import Link from "next/link";
import type { ReactNode } from "react";
import { AgentBadge } from "./agent-badge";
import { FailureText } from "./failure-text";
import { Time } from "./time";

export interface TimelineItem {
  id: number | string;
  at: Date;
  /** An agent id, or null when a person did it. */
  agent: string | null;
  summary: ReactNode;
  href?: string | null;
}

/** What happened, newest first. Feed it with recentActivity() or toActivity() from the server's admin/activity.ts. */
export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="flex flex-col">
      {items.map(({ summary: text, ...item }) => {
        const summary = typeof text === "string" ? <FailureText text={text} /> : text;
        return (
          <li key={item.id} className="flex items-start gap-3 border-b py-2.5 last:border-0">
            <AgentBadge agent={item.agent} iconOnly />
            <div className="flex min-w-0 flex-1 flex-col gap-x-4 text-sm sm:flex-row sm:justify-between">
              <span className="min-w-0 pt-0.5 wrap-anywhere">
                {item.href ? (
                  <Link
                    href={item.href}
                    className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    {summary}
                  </Link>
                ) : (
                  summary
                )}
              </span>
              <Time
                at={item.at}
                className="shrink-0 pt-0.5 text-xs whitespace-nowrap text-muted-foreground"
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
