import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import type { ContactStatus, ReplyClass } from "@/lib/growth/types";
import {
  comeBackAction,
  notInterestedAction,
  stopWritingAction,
} from "@/app/(admin)/admin/(panel)/inbox/actions";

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
}: {
  emailId: number;
  name: string;
  /** A delivery failure notice: nobody said anything. */
  bounce: boolean;
  status: ContactStatus;
  classification: ReplyClass | null;
}) {
  const stopped = status === "unsubscribed" || status === "do_not_contact";
  if (stopped) {
    return (
      <Panel title="Correct the reading">
        <p className="text-sm text-muted-foreground">
          {name} is on the do-not-contact list, so there is nothing left to change here.
        </p>
      </Panel>
    );
  }
  const canPause = !bounce && status !== "bounced";
  const notInterested = status === "not_interested" && classification === "not_interested";

  return (
    <Panel title="Correct the reading" description="For when the inbox agent got it wrong." flush>
      <div className="flex flex-col divide-y">
        {canPause && (
          <Choice
            title="Not now"
            description="Keeps the automated emails stopped and notes when to come back to them. Open follow-up to-dos are dismissed."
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
          description="Puts their address on the do-not-contact list for good."
        >
          <ConfirmAction
            action={stopWritingAction}
            hidden={{ id: emailId }}
            destructive
            trigger="Stop contacting them"
            confirm={{
              title: `Stop contacting ${name}?`,
              description:
                "Their address goes on the do-not-contact list and unsent emails are withdrawn. This cannot be undone here.",
              label: "Stop contacting",
            }}
          />
        </Choice>
      </div>
    </Panel>
  );
}
