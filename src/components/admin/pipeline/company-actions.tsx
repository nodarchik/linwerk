import { Ban, RotateCcw, Trophy, X } from "lucide-react";
import { blockCompanyAction, moveStageAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import type { Company } from "@/lib/growth/types";
import { CLOSED_STAGES, type StageMove } from "@/lib/server/growth/admin/pipeline";

/** Won, lost, back and "never again": what a person decides about a whole company. Each asks, and the first three why. */
export function CompanyActions({ company, listed }: { company: Company; listed: boolean }) {
  return (
    <>
      {company.stage !== "won" && (
        <StageButton
          company={company}
          move="won"
          label="Mark won"
          icon={<Trophy aria-hidden />}
          title={`Mark ${company.name} as won?`}
          description="Follow-ups that have not been sent are cancelled and no new outreach is written."
        />
      )}
      {company.stage !== "lost" && (
        <StageButton
          company={company}
          move="lost"
          label="Mark lost"
          icon={<X aria-hidden />}
          title={`Mark ${company.name} as lost?`}
          description="Follow-ups that have not been sent are cancelled and no new outreach is written."
        />
      )}
      {CLOSED_STAGES.includes(company.stage) && (
        <StageButton
          company={company}
          move="back"
          label="Put back"
          icon={<RotateCcw aria-hidden />}
          title={`Put ${company.name} back into the pipeline?`}
          description="It returns to the stage it had reached and no longer counts as won or lost. Sequences that were ended do not start again."
        />
      )}
      {!listed && (
        <ConfirmAction
          action={blockCompanyAction}
          hidden={{ id: company.id }}
          destructive
          trigger={
            <>
              <Ban aria-hidden />
              Never contact
            </>
          }
          confirm={{
            title: `Never contact ${company.name} again?`,
            description: `${company.domain} goes on the do-not-contact list. Unsent emails are cancelled, the people there are marked Do not contact and their sequences end.`,
            label: "Never contact",
          }}
        />
      )}
    </>
  );
}

function StageButton({
  company,
  move,
  label,
  icon,
  title,
  description,
}: {
  company: Company;
  move: StageMove;
  label: string;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <ConfirmAction
      action={moveStageAction}
      hidden={{ id: company.id, move }}
      trigger={
        <>
          {icon}
          {label}
        </>
      }
      confirm={{ title, description, label }}
    >
      <TextField name="reason" label="Reason" rows={3} maxLength={500} required />
    </ConfirmAction>
  );
}
