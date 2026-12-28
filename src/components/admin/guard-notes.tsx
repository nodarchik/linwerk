import { CircleCheck, CircleX, Eye, TriangleAlert, type LucideIcon } from "lucide-react";
import { policyText } from "@/lib/admin/words";
import type { GuardVerdict } from "@/lib/growth/types";
import { cn } from "@/lib/utils";
import { Linkified } from "./text-link";

function Notes({
  icon: Icon,
  title,
  items,
  look,
}: {
  icon: LucideIcon;
  title: string;
  items: string[];
  look: string;
}) {
  if (!items.length) return null;
  return (
    <div className="flex gap-2.5">
      <Icon className={cn("mt-0.5 size-4 shrink-0", look)} aria-hidden />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <ul className="mt-0.5 flex flex-col gap-1 text-muted-foreground">
          {items.map((item, i) => (
            <li key={i} className="whitespace-pre-line wrap-anywhere">
              <Linkified>{item}</Linkified>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** What the guards said about an email or a piece of content: what stopped it, what to look at, why a person decides. */
export function GuardNotes({
  guard,
  className,
}: {
  guard: GuardVerdict | null;
  className?: string;
}) {
  if (!guard)
    return <p className={cn("text-sm text-muted-foreground", className)}>Not checked yet.</p>;
  const clean = guard.ok && !guard.blocks.length && !guard.warnings.length;
  return (
    <div className={cn("flex flex-col gap-3 text-sm", className)}>
      <Notes
        icon={CircleX}
        title="Stopped by a rule"
        items={guard.blocks}
        look="text-destructive"
      />
      <Notes icon={TriangleAlert} title="Check this" items={guard.warnings} look="text-warning" />
      {clean && (
        <p className="flex gap-2.5">
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          Passed every check
        </p>
      )}
      {(guard.policy || guard.needsReview) && (
        <Notes
          icon={Eye}
          // A person approves every email whatever the country, so a country's rule is no reason of its own.
          title={guard.policy ? "Recipient rule" : "Always needs a person"}
          items={[
            (guard.policy && policyText(guard.policy)) ||
              "This may never go out without a person's approval",
          ]}
          look="text-info"
        />
      )}
    </div>
  );
}
