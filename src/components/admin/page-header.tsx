import type { ReactNode } from "react";

/** The top of every page: its one h1, a line that says what the page is for, and the page's actions on the right. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight wrap-anywhere">{title}</h1>
        {description && (
          <div className="mt-1 max-w-prose text-sm text-muted-foreground">{description}</div>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          {actions}
        </div>
      )}
    </div>
  );
}
