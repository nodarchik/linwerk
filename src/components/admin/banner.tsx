import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { Tone } from "@/lib/admin/status";
import { cn } from "@/lib/utils";

const LOOKS = {
  info: { icon: Info, look: "border-info/25 bg-info-soft text-accent-foreground" },
  success: { icon: CircleCheck, look: "border-success/25 bg-success-soft text-success" },
  warning: { icon: TriangleAlert, look: "border-warning/25 bg-warning-soft text-warning" },
  danger: { icon: CircleX, look: "border-destructive/25 bg-danger-soft text-destructive" },
};

/** A notice in the page about its state: why something is off, what to set. Not for the result of an action. */
export function Banner({
  tone,
  title,
  actions,
  className,
  children,
}: {
  tone: Exclude<Tone, "neutral">;
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const { icon: Icon, look } = LOOKS[tone];
  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-x-4 gap-y-2 rounded-lg border px-4 py-2.5 text-sm",
        look,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 basis-60 gap-2.5">
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0">
          <p className="font-medium wrap-anywhere">{title}</p>
          {children && <div className="mt-0.5 wrap-anywhere">{children}</div>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2 font-medium">{actions}</div>}
    </div>
  );
}
