import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { StopReasonField } from "@/components/admin/pipeline/stop-reason";
import type { ContactStatus, ReplyClass } from "@/lib/growth/types";
import { NO_OPT_OUT_PHRASE } from "@/lib/server/growth/admin/inbox";
import {
  comeBackAction,
  correctOptOutAction,
  interestedAction,
  notInterestedAction,
  stopWritingAction,
} from "@/app/(admin)/admin/(panel)/inbox/actions";
import { addSuppressionAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";

function Choice({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-4">
      <div className="text-sm">
        <h3 className="font-medium">{title}</h3>
        <p className="max-w-prose text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

/** What a person does when the inbox agent read a reply wrongly. Only what can still change is offered. */
export function Corrections({
  emailId,
  name,
  bounce,
  status,
  classification,
  interest,
  optOut,
  newAddress,
}: {
  emailId: number;
  name: string;
  /** A delivery failure notice: nobody said anything. */
  bounce: boolean;
  status: ContactStatus;
  classification: ReplyClass | null;
  /** It may be marked as interest. */
  interest: boolean;
  /** For someone who counts as having opted out: why that stands, or a null problem when it may be corrected. */
  optOut: { problem: string | null } | null;
  /** They have opted out and wrote from this address, which is not on the list yet. */
  newAddress: string | null;
}) {
  if (optOut && optOut.problem === null) return <MisreadOptOut emailId={emailId} name={name} />;
  const stopped = status === "unsubscribed" || status === "do_not_contact";
  if (stopped) {
    return (
      <Panel title="Correct the reading">
        <div className="flex flex-col items-start gap-3 text-sm">
          <p className="max-w-prose text-muted-foreground">
            {status === "do_not_contact"
              ? `${name} is marked Do not contact. If they have asked for it themselves, say so: the entry then stays for good, and nobody else at their company is written to until a person lifts that stop.`
              : newAddress
                ? `${name} has opted out, but wrote from ${newAddress}, which is not on the do-not-contact list.`
                : `${name} is on the do-not-contact list, so there is nothing left to change here.`}
            {optOut?.problem && ` The opt-out stands: ${optOut.problem}.`}
          </p>
          {status === "do_not_contact" && (
            <ConfirmAction
              action={stopWritingAction}
              hidden={{ id: emailId, why: "asked" }}
              destructive
              variant="outline"
              trigger="They asked us to stop"
              confirm={{
                title: `Did ${name} ask not to be contacted?`,
                description:
                  "The entry stays for good, and the rest of their company is left alone too.",
                label: "They asked us to stop",
              }}
            />
          )}
          {newAddress && (
            <ConfirmAction
              action={addSuppressionAction}
              hidden={{ value: newAddress, why: "asked" }}
              destructive
              variant="outline"
              trigger="Add this address to the list"
              confirm={{
                title: `Never write to ${newAddress}?`,
                description:
                  "They have opted out already. This address goes on the do-not-contact list as well, for good.",
                label: "Add to the list",
              }}
            />
          )}
        </div>
      </Panel>
    );
  }
  const canPause = !bounce && status !== "bounced";
  const notInterested = status === "not_interested" && classification === "not_interested";

  return (
    <Panel title="Correct the reading" description="For when the inbox agent got it wrong." flush>
      <div className="flex flex-col divide-y">
        {interest && (
          <Choice
            title="Interested"
            description="Puts the message in To do for a person to answer, and marks the person as interested and the company as engaged. Nothing is sent."
          >
            <ConfirmAction
              action={interestedAction}
              hidden={{ id: emailId }}
              trigger="Mark as interested"
              confirm={{
                title: `Is ${name} interested?`,
                description:
                  "Their message goes to To do, so that you or a colleague can answer it. No follow-ups are prepared for them, and nothing is sent.",
                label: "Mark as interested",
              }}
            />
          </Choice>
        )}
        {canPause && (
          <Choice
            title="Not now"
            description="No follow-ups are prepared for them, and the date to come back to them is noted. A follow-up that was not sent is withdrawn, and open follow-up to-dos are dismissed."
          >
            <ActionForm
              action={comeBackAction}
              hidden={{ id: emailId }}
              className="w-full max-w-56 items-start gap-2"
            >
              <TextField
                name="days"
                label="Come back in how many days?"
                type="number"
                min={1}
                max={730}
                step={1}
                required
                defaultValue={90}
                inputMode="numeric"
              />
              <SubmitButton
                variant="outline"
                size="sm"
                confirm={{
                  title: `Come back to ${name} later?`,
                  description:
                    "They are listed under Come back later and nothing is sent to them automatically.",
                  label: "Note the date",
                }}
              >
                Come back later
              </SubmitButton>
            </ActionForm>
          </Choice>
        )}
        {!bounce && !notInterested && (
          <Choice
            title="Not interested"
            description="Withdraws unsent emails to them and dismisses the follow-up to-dos."
          >
            <ConfirmAction
              action={notInterestedAction}
              hidden={{ id: emailId }}
              trigger="Mark as not interested"
              confirm={{
                title: `Mark ${name} as not interested?`,
                description:
                  "Emails to them that have not been sent are withdrawn, and open follow-up to-dos are dismissed.",
                label: "Mark as not interested",
              }}
            />
          </Choice>
        )}
        <Choice
          title="Stop contacting"
          description="Puts their address on the do-not-contact list."
        >
          <ConfirmAction
            action={stopWritingAction}
            hidden={{ id: emailId }}
            destructive
            trigger="Stop contacting them"
            confirm={{
              title: `Stop contacting ${name}?`,
              description:
                "Their address goes on the do-not-contact list and unsent emails are withdrawn.",
              label: "Stop contacting",
            }}
          >
            <StopReasonField />
          </ConfirmAction>
        </Choice>
      </div>
    </Panel>
  );
}

/**
 * A message was taken for an opt-out, by the inbox agent or by the rule that looks for its words, and nothing else on
 * record says that they opted out. A person may correct that, but has to read the message and say so in words: an
 * email to someone who did opt out breaks the law.
 */
function MisreadOptOut({ emailId, name }: { emailId: number; name: string }) {
  return (
    <Panel title="Correct the reading">
      <div className="flex flex-col items-start gap-3 text-sm">
        <p className="max-w-prose">
          This message was read as a request to be left alone, so {name} is on the do-not-contact
          list. If they asked for something else, correct it here. If you are not sure, leave it so.
        </p>
        <ConfirmAction
          action={correctOptOutAction}
          hidden={{ id: emailId }}
          destructive
          variant="outline"
          trigger="This was no opt-out"
          confirm={{
            title: `Did ${name} not ask to be left alone?`,
            description:
              "Read the message once more. If it can be understood as “do not write to me”, in whatever words, cancel. Otherwise their address comes off the do-not-contact list and the message goes to To do for a person to answer. Nothing is sent, and no follow-ups start again.",
            label: "Take them off the list",
          }}
        >
          <TextField
            name="typed"
            label={`Type "${NO_OPT_OUT_PHRASE}" to confirm`}
            autoComplete="off"
            maxLength={60}
            required
          />
        </ConfirmAction>
      </div>
    </Panel>
  );
}
