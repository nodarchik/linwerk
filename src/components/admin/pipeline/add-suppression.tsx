import { addSuppressionAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { StopReasonField } from "./stop-reason";

/** Adds an address or a whole domain by hand. */
export function AddForm() {
  return (
    <Panel
      title="Add an address or a domain"
      description="Nothing more is sent to it. A domain covers every address at it and at its subdomains."
    >
      <ActionForm action={addSuppressionAction} resetOnSuccess>
        <div className="grid items-start gap-3 md:grid-cols-2">
          <TextField
            name="value"
            label="Email address or domain"
            placeholder="name@company.com or company.com"
            maxLength={254}
            autoComplete="off"
            required
          />
          <StopReasonField />
          <TextField name="note" label="Note (optional)" maxLength={300} autoComplete="off" />
        </div>
        <div>
          <SubmitButton
            confirm={{
              title: "Add this to the do-not-contact list?",
              description:
                "Unsent emails to it are cancelled, people there are marked Do not contact and follow-ups to them end.",
              label: "Add to the list",
            }}
          >
            Add to the list
          </SubmitButton>
        </div>
      </ActionForm>
    </Panel>
  );
}
