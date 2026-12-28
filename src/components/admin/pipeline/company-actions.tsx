import {
  Ban,
  CircleCheck,
  CirclePause,
  CirclePlay,
  RotateCcw,
  ThumbsDown,
  Trophy,
  X,
} from "lucide-react";
import {
  blockCompanyAction,
  moveStageAction,
  resumeOutreachAction,
  stopOutreachAction,
} from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import type { Company } from "@/lib/growth/types";
import {
  CLOSED_STAGES,
  type Objector,
  type StageMove,
  stopKey,
} from "@/lib/server/growth/admin/pipeline";
import { StopReasonField } from "./stop-reason";

type StageCompany = Pick<Company, "id" | "name" | "stage" | "fit_score">;

/**
 * Where a company stands, by a person's decision: ready for outreach or not a fit, won, lost and back. Each asks first,
 * and all but the yes ask why.
 */
export function CompanyActions({
  company,
  problem,
  minFitScore,
}: {
  company: Company;
  /** Why it cannot be qualified, or null. */
  problem: string | null;
  minFitScore: number;
}) {
  const undecided = company.stage === "new" || company.stage === "disqualified";
  return (
    <>
      {undecided && !problem && (
        <QualifyButton company={company} minFitScore={minFitScore} variant="default" />
      )}
      {(company.stage === "new" || company.stage === "qualified") && (
        <NotAFitButton company={company} />
      )}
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
          description="Follow-ups that have not been sent are cancelled, no new outreach is written, and dates to come back to someone there are cleared."
        />
      )}
      {CLOSED_STAGES.includes(company.stage) && (
        <StageButton
          company={company}
          move="back"
          label="Put back"
          icon={<RotateCcw aria-hidden />}
          title={`Put ${company.name} back into the pipeline?`}
          description="It returns to the stage it had reached and no longer counts as won, lost or not a fit. Follow-ups that were ended do not start again."
        />
      )}
    </>
  );
}

/** The two ways to leave a company alone, side by side, because they are easily taken for one another. */
export function LeaveAlonePanel({ company, listed }: { company: Company; listed: boolean }) {
  if (listed) return null;
  return (
    <Panel title="Leave them alone">
      <div className="flex flex-col gap-4 text-sm">
        {!company.outreach_stopped_at && (
          <div className="flex flex-col items-start gap-2">
            <p>
              A pause: nobody there is written to until you lift it. People who wrote to us still
              get their answer.
            </p>
            <ConfirmAction
              action={stopOutreachAction}
              hidden={{ id: company.id }}
              trigger={
                <>
                  <CirclePause aria-hidden />
                  Stop outreach
                </>
              }
              confirm={{
                title: `Stop outreach to ${company.name}?`,
                description:
                  "Unsent emails are cancelled, follow-ups end and nobody there is written to until you lift the stop on this page. If they must never hear from us again, use Never contact instead.",
                label: "Stop outreach",
              }}
            >
              <TextField name="reason" label="Reason" rows={2} maxLength={300} required />
            </ConfirmAction>
          </div>
        )}
        <div className="flex flex-col items-start gap-2">
          <p>
            For good: the whole domain goes on the do-not-contact list, and not even an answer
            leaves.
          </p>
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
              description: `${company.domain} goes on the do-not-contact list, and the scout does not add the company again. Unsent emails are cancelled, the people there are marked Do not contact and follow-ups to them end.`,
              label: "Never contact",
            }}
          >
            <StopReasonField />
          </ConfirmAction>
        </div>
      </div>
    </Panel>
  );
}

/** The yes that makes a company ready for outreach. */
export function QualifyButton({
  company,
  minFitScore,
  variant = "outline",
}: {
  company: StageCompany;
  minFitScore: number;
  variant?: "default" | "outline";
}) {
  const { fit_score: fit } = company;
  const but =
    fit === null
      ? " It has no fit score yet, so nobody is written to until the scout has researched it, unless you ask for a message."
      : fit < minFitScore
        ? ` Its fit of ${fit} is below the ${minFitScore} set in Settings, so nobody is written to until that changes, unless you ask for a message.`
        : "";
  return (
    <ConfirmAction
      action={moveStageAction}
      hidden={{ id: company.id, move: "qualify", seen: company.stage }}
      variant={variant}
      aria-label={`Qualify ${company.name}`}
      trigger={
        <>
          <CircleCheck aria-hidden />
          Qualify
        </>
      }
      confirm={{
        title: `Is ${company.name} worth writing to?`,
        description: `Qualifying makes it ready for outreach: the agent may research it and prepare a message, by itself or when you ask. You read every message before it is sent. Every rule is checked again before an email is written and before it is sent.${but}`,
        label: "Qualify",
      }}
    >
      <TextField name="reason" label="Reason (optional)" rows={2} maxLength={500} />
    </ConfirmAction>
  );
}

/** The no that sets a company aside before anyone has written to it. */
export function NotAFitButton({ company }: { company: StageCompany }) {
  return (
    <StageButton
      company={company}
      move="disqualify"
      label="Not a fit"
      icon={<ThumbsDown aria-hidden />}
      title={`Set ${company.name} aside as not a fit?`}
      description="Nobody there is written to, unsent emails are cancelled, and dates to come back to someone there are cleared. The company stays on record, so the scout does not bring it up as new. You can put it back."
    />
  );
}

/** Lifts a stop on outreach. It names whoever objected, because lifting it is what lets us write to their colleagues. */
export function ResumeButton({
  company,
  objectors,
  listed,
}: {
  company: Company;
  objectors: Objector[];
  /** The do-not-contact entry that covers the company's domain, which lifting the stop leaves in place. */
  listed: string | null;
}) {
  const names = (asked: boolean) =>
    objectors
      .filter((o) => o.asked === asked)
      .map((o) => o.name)
      .join(", ");
  const [asked, ours] = [names(true), names(false)];
  return (
    <ConfirmAction
      action={resumeOutreachAction}
      hidden={{ id: company.id, seen: stopKey(company, objectors) }}
      variant="outline"
      trigger={
        <>
          <CirclePlay aria-hidden />
          Lift the stop
        </>
      }
      confirm={{
        title: listed ? `Lift the stop on ${company.name}?` : `Write to ${company.name} again?`,
        description: (
          <div className="flex flex-col gap-2 wrap-anywhere">
            {listed && (
              <p className="font-medium text-warning">
                {listed} is on the do-not-contact list, so nothing is sent there, with or without
                this stop.
              </p>
            )}
            {asked && !listed && (
              <p className="font-medium text-warning">
                {asked} asked not to be contacted. Lifting the stop lets the system write to their
                colleagues, who may see that as ignoring a no.
              </p>
            )}
            {ours && <p>{ours}: marked Do not contact by us.</p>}
            {company.outreach_stopped_reason && (
              <p>Why it was stopped: {company.outreach_stopped_reason}</p>
            )}
            <p>
              Whoever is on the do-not-contact list stays on it. Follow-ups that were ended do not
              start again.
            </p>
          </div>
        ),
        label: "Lift the stop",
      }}
    />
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
  company: StageCompany;
  move: StageMove;
  label: string;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <ConfirmAction
      action={moveStageAction}
      hidden={{ id: company.id, move, seen: company.stage }}
      aria-label={`${label}: ${company.name}`}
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
