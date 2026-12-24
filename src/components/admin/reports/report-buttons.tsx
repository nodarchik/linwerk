import { Mail, PenLine } from "lucide-react";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { Button } from "@/components/ui/button";
import type { PanelAction } from "@/lib/admin/action-state";
import type { Settings } from "@/lib/growth/settings";

const WRITE = (
  <>
    <PenLine aria-hidden />
    Write today&apos;s report now
  </>
);

/** Asks the chief for this morning's report. `blocked` draws it greyed out; say why next to it, with <Reasons>. */
export function WriteToday({ action, blocked }: { action: PanelAction; blocked: boolean }) {
  if (blocked)
    return (
      <Button type="button" variant="outline" size="sm" disabled>
        {WRITE}
      </Button>
    );
  return (
    <ConfirmAction
      action={action}
      trigger={WRITE}
      confirm={{
        title: "Write today's report now?",
        description:
          "The chief of staff writes the report on yesterday, which takes a few minutes and model budget. Where report email is set up, it is also emailed to the team.",
        label: "Write the report",
      }}
    />
  );
}

export function EmailToTeam({
  action,
  blocked,
  id,
  title,
  settings,
}: {
  action: PanelAction;
  blocked: boolean;
  id: number;
  title: string;
  settings: Settings;
}) {
  const label = (
    <>
      <Mail aria-hidden />
      Email it to the team
    </>
  );
  if (blocked)
    return (
      <Button type="button" variant="outline" size="sm" disabled>
        {label}
      </Button>
    );
  const to = settings.report.recipients.filter((r) => r.trim());
  return (
    <ConfirmAction
      action={action}
      hidden={{ id }}
      trigger={label}
      confirm={{
        title: "Email this to the team?",
        description: (
          <span className="wrap-anywhere">
            “{title}” is sent to{" "}
            {to.length ? to.join(", ") : "the people who get the website's form messages"}.
          </span>
        ),
        label: "Send email",
      }}
    />
  );
}

/** Why buttons above are greyed out. The same reason for two of them is said once. */
export function Reasons({ reasons }: { reasons: (string | null)[] }) {
  return [...new Set(reasons.filter((r): r is string => Boolean(r)))].map((reason) => (
    <p key={reason} className="text-xs text-muted-foreground">
      {reason.replace(/\.$/, "")}.
    </p>
  ));
}
