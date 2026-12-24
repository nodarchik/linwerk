import { Badge } from "@/components/ui/badge";
import { statusOf, type StatusKind, type StatusValue, type Tone } from "@/lib/admin/status";
import { cn } from "@/lib/utils";

const TONES: Record<Tone, string> = {
  neutral: "bg-muted text-foreground/80",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-destructive",
};

/** A small coloured label. For a status use <StatusBadge>; this is for the rare label that is not one. */
export function ToneBadge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: React.ReactNode;
}) {
  return <Badge className={cn("rounded-md", TONES[tone], className)}>{children}</Badge>;
}

/** The status of anything in the growth system: <StatusBadge kind="email" value={email.status} />. */
export function StatusBadge<K extends StatusKind>({
  kind,
  value,
  className,
}: {
  kind: K;
  value: StatusValue<K>;
  className?: string;
}) {
  const { label, tone } = statusOf(kind, value);
  return (
    <ToneBadge tone={tone} className={className}>
      {label}
    </ToneBadge>
  );
}
