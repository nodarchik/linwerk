import type { ReactNode } from "react";
import {
  cancelScheduledAction,
  reopenFailedAction,
} from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { Disclosure } from "@/components/admin/disclosure";
import { TextField } from "@/components/admin/form-fields";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import { frame, neverLeft, wasEdited, type EmailItem } from "@/lib/server/growth/admin/emails";
import { AddedText, EmailText } from "./email-text";
import { countryName, nameOf, touchLabel } from "./words";

/** One email that has been decided: where it stands, and its text on demand. */
export function EmailRow({ item, settings }: { item: EmailItem; settings: Settings }) {
  const { email, contact, company } = item;
  const { status } = email;
  const waiting = status === "approved" || status === "sending";
  const who = nameOf(contact);
  const where = [
    contact?.title,
    countryName(contact?.country ?? company?.country),
    (waiting ? contact?.email : null) ?? email.to_addr,
  ].filter(Boolean);
  const added = waiting ? frame(item, settings) : null;

  return (
    <li className="flex flex-col gap-2 border-b px-4 py-4 last:border-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <h2 className="min-w-0 font-semibold wrap-anywhere">
          {who},{" "}
          {company ? (
            <TextLink href={links.company(company.id)}>{company.name}</TextLink>
          ) : (
            "an unknown company"
          )}
        </h2>
        <span className="flex flex-wrap items-center gap-1.5">
          <StatusBadge kind="email" value={status} />
          <ToneBadge tone={email.kind === "reply" ? "info" : "neutral"}>
            {touchLabel(email, settings.outreach.sequenceDays.length)}
          </ToneBadge>
          {email.transport === "dry_run" && <ToneBadge>Dry run</ToneBadge>}
          {email.replied_at && <ToneBadge tone="success">Replied</ToneBadge>}
        </span>
        <span className="text-muted-foreground sm:ml-auto">
          <When item={item} />
        </span>
      </div>
      <p className="text-sm text-muted-foreground wrap-anywhere">{where.join(" · ")}</p>
      <Outcome item={item} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Disclosure
          label={<span className="text-foreground">{email.subject || "No subject"}</span>}
        >
          <div className="flex flex-col gap-3">
            <EmailText subject={email.subject} opening={added?.opening} body={email.body_text} />
            {added && <AddedText label="Added below when it is sent">{added.footer}</AddedText>}
            {wasEdited(email) && (
              <AddedText label="What the agent wrote before a person changed it">
                {email.original_body ?? ""}
              </AddedText>
            )}
            <Origin item={item} />
          </div>
        </Disclosure>
        {status === "approved" && (
          <ConfirmAction
            action={cancelScheduledAction}
            hidden={{ id: email.id }}
            trigger="Do not send"
            confirm={{
              title: `Stop the email to ${company?.name ?? who}?`,
              description:
                "It is taken out of the queue and filed under Rejected. It cannot be scheduled again; the agent may write a new one.",
              label: "Do not send",
            }}
          >
            <TextField
              name="reason"
              label="Reason (optional)"
              rows={2}
              maxLength={500}
              hint="The agent and the coach learn from it."
            />
          </ConfirmAction>
        )}
        {neverLeft(email) && (
          <ConfirmAction
            action={reopenFailedAction}
            hidden={{ id: email.id }}
            trigger="Move to Needs approval"
            confirm={{
              title: `Move the email to ${company?.name ?? who} back to Needs approval?`,
              description:
                "It never left. There you can approve it again, change it or reject it. Nothing is sent before you do.",
              label: "Move it back",
            }}
          />
        )}
      </div>
    </li>
  );
}

function When({ item: { email } }: { item: EmailItem }): ReactNode {
  switch (email.status) {
    case "approved":
      return email.send_after ? (
        <>
          Planned for <Time at={email.send_after} exact />
        </>
      ) : (
        "Planned for the next round"
      );
    case "sending":
      return (
        <>
          Started <Time at={email.updated_at} />
        </>
      );
    case "sent":
    case "bounced":
      return <Time at={email.sent_at} />;
    default:
      return <Time at={email.updated_at} />;
  }
}

/** Why it did not go, for the ones that did not. */
function Outcome({ item: { email } }: { item: EmailItem }) {
  const why =
    email.status === "failed" || email.status === "bounced" ? email.error : email.reject_reason;
  const said =
    email.status === "rejected" || email.status === "cancelled"
      ? (why ?? "No reason was given")
      : email.status === "failed"
        ? `${why ?? "No reason is on record"}${neverLeft(email) ? "" : ". It may have arrived, so it is not sent again"}`
        : email.status === "bounced"
          ? why
          : null;
  if (!said) return null;
  return (
    <p className="max-w-prose text-sm wrap-anywhere">
      <span className="text-muted-foreground">
        {email.status === "rejected" ? "Reason: " : "What happened: "}
      </span>
      {said}
    </p>
  );
}

function Origin({ item: { email } }: { item: EmailItem }) {
  const approved =
    email.approved_by === "auto"
      ? "Approved by the checks alone"
      : email.approved_by === "person"
        ? "Approved by a person"
        : null;
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <span>
        Written <Time at={email.created_at} />
      </span>
      {approved && <span>{approved}</span>}
      {email.from_addr && <span className="wrap-anywhere">Sent from {email.from_addr}</span>}
      {email.variant && <span>Variant {email.variant}</span>}
      {email.run_id !== null && (
        <TextLink href={links.run(email.run_id)}>The run that wrote it</TextLink>
      )}
    </p>
  );
}
