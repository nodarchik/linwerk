import { Pencil, Trash2 } from "lucide-react";
import {
  addClaimAction,
  confirmClaimAction,
  editClaimAction,
  removeClaimAction,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import type { Settings } from "@/lib/growth/settings";

export function Facts({ settings }: { settings: Settings }) {
  const { approvedClaims, unverifiedClaims } = settings.facts;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <Panel
        title="Approved claims"
        description="What the agents may say about Linwerk in emails, posts and articles. Anything else about the company is blocked."
        flush
      >
        {approvedClaims.length ? (
          <ul>
            {approvedClaims.map((claim) => (
              <ApprovedClaim key={claim} claim={claim} />
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No approved claims"
            description="Add one below. Without any, the agents can only describe the offers."
          />
        )}
        <div className="border-t p-4">
          <ActionForm action={addClaimAction} resetOnSuccess>
            <TextField
              name="text"
              label="Add a claim"
              maxLength={300}
              required
              autoComplete="off"
              hint="One sentence that is true and that Linwerk can prove."
            />
            <div>
              <SubmitButton
                confirm={{
                  title: "Add this claim?",
                  description:
                    "The agents will state it to prospects and in public content as a fact about Linwerk. It has to be true, and you have to be able to prove it.",
                  label: "Add claim",
                }}
              >
                Add claim
              </SubmitButton>
            </div>
          </ActionForm>
        </div>
      </Panel>
      <Panel
        title="Unconfirmed claims"
        description="Statements on the website that the agents must not repeat. Confirm one only when you can prove it."
        flush
      >
        {unverifiedClaims.length ? (
          <ul>
            {unverifiedClaims.map((claim) => (
              <li
                key={claim}
                className="flex items-start justify-between gap-4 border-b px-4 py-3 text-sm last:border-0"
              >
                <span className="min-w-0 flex-1 pt-1 wrap-anywhere">{claim}</span>
                <ConfirmAction
                  action={confirmClaimAction}
                  hidden={{ claim }}
                  trigger="Confirm"
                  aria-label={`Confirm: ${claim}`}
                  confirm={{
                    title: "Is this true, and can you prove it?",
                    description: (
                      <>
                        <p className="font-medium text-foreground wrap-anywhere">{claim}</p>
                        <p className="mt-2">
                          It moves to the approved list, and the agents will now state it to
                          prospects. A false claim about certifications, clients or size can be
                          unlawful.
                        </p>
                      </>
                    ),
                    label: "Yes, approve it",
                  }}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="Nothing left to confirm"
            description="Every claim found on the website has been confirmed."
          />
        )}
      </Panel>
    </div>
  );
}

function ApprovedClaim({ claim }: { claim: string }) {
  return (
    <li className="flex items-start justify-between gap-4 border-b px-4 py-3 text-sm last:border-0">
      <span className="min-w-0 flex-1 pt-1 wrap-anywhere">{claim}</span>
      <span className="flex shrink-0 gap-1">
        <ConfirmAction
          action={editClaimAction}
          hidden={{ claim }}
          variant="ghost"
          size="icon-sm"
          aria-label={`Edit: ${claim}`}
          trigger={<Pencil aria-hidden />}
          confirm={{
            title: "Edit this claim",
            description: "The agents will state the new wording to prospects.",
            label: "Save claim",
          }}
        >
          <TextField name="text" label="Claim" rows={3} maxLength={300} defaultValue={claim} />
        </ConfirmAction>
        <ConfirmAction
          action={removeClaimAction}
          hidden={{ claim }}
          variant="ghost"
          size="icon-sm"
          destructive
          aria-label={`Remove: ${claim}`}
          trigger={<Trash2 aria-hidden />}
          confirm={{
            title: "Remove this claim?",
            description: (
              <>
                <p className="font-medium text-foreground wrap-anywhere">{claim}</p>
                <p className="mt-2">
                  The agents no longer state it, and drafts with a figure or a name from it are
                  blocked.
                </p>
              </>
            ),
            label: "Remove claim",
          }}
        />
      </span>
    </li>
  );
}
