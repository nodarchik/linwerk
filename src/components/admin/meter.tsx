import { cn } from "@/lib/utils";

/** How much of a limit is used. It turns to the warning colour at 80% and to the danger colour at the limit. */
export function Meter({
  value,
  max,
  label,
  className,
}: {
  value: number;
  max: number;
  /** Said by a screen reader, for example "$1.62 of the $25.00 budget". Show the same words next to the meter. */
  label: string;
  className?: string;
}) {
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const [fill, track] =
    share >= 1
      ? ["bg-destructive", "bg-danger-soft"]
      : share >= 0.8
        ? ["bg-warning", "bg-warning-soft"]
        : ["bg-info", "bg-info-soft"];
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
      aria-valuetext={label}
      className={cn("h-1.5 w-full overflow-hidden rounded-full", track, className)}
    >
      <div className={cn("h-full rounded-full", fill)} style={{ width: `${share * 100}%` }} />
    </div>
  );
}
