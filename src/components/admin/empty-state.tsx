import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

/** What an empty list shows: that there is nothing, and what will fill it. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon?: LucideIcon;
  title: string;
  /** What puts something here, and when: "The scout adds companies at 06:00". */
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Empty className="gap-4 px-4 py-10 md:py-12">
      <EmptyHeader>
        {Icon && (
          <EmptyMedia variant="icon" className="mb-1">
            <Icon aria-hidden className="size-5 text-muted-foreground" />
          </EmptyMedia>
        )}
        <EmptyTitle className="text-base">{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
