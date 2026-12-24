import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * A titled white box: the unit every page is laid out in. `flush` lets a table or a list run to the edges.
 * A box never goes inside another box.
 */
export function Panel({
  title,
  description,
  actions,
  flush = false,
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  /** A link or a small button at the right of the title. */
  actions?: ReactNode;
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={cn("min-w-0 gap-0 overflow-hidden rounded-lg py-0 shadow-none", className)}>
      {(title || actions) && (
        <div
          className={cn(
            "flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 pt-3.5",
            flush && "border-b pb-3",
          )}
        >
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {description && (
              <div className="mt-0.5 text-sm text-muted-foreground">{description}</div>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2 text-sm">{actions}</div>}
        </div>
      )}
      <div className={cn("min-w-0", !flush && "p-4", !flush && (title || actions) && "pt-3")}>
        {children}
      </div>
    </Card>
  );
}
