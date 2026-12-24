import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Something that opens under its own line: an earlier message, the edit form of a row. It works without any script. */
export function Disclosure({
  label,
  open,
  strong = false,
  className,
  children,
}: {
  label: ReactNode;
  /** Open from the start. */
  open?: boolean;
  /** For a line that starts an action, such as "Edit": the others are quiet. */
  strong?: boolean;
  /** For what opens. */
  className?: string;
  children: ReactNode;
}) {
  return (
    <details open={open} className="min-w-0">
      <summary
        className={cn(
          "flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden",
          strong
            ? "font-medium hover:underline hover:underline-offset-4"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        {/* The state of its own details only: a chevron inside an open one must not turn with it. */}
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground transition-transform [details[open]>summary>&]:rotate-90"
          aria-hidden
        />
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </summary>
      <div className={cn("mt-2 min-w-0", className)}>{children}</div>
    </details>
  );
}
