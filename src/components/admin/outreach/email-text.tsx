import type { Email } from "@/lib/growth/types";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { Time } from "@/components/admin/time";

const TEXT = "max-w-prose text-sm/relaxed whitespace-pre-wrap wrap-anywhere";

/** The words of an email exactly as written, as text: none of it is ever read as markup. */
export function EmailText({
  subject,
  opening,
  body,
}: {
  subject: string;
  /** A line the system puts above the text when it sends. */
  opening?: string | null;
  body: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="max-w-prose font-semibold wrap-anywhere">{subject || "No subject"}</p>
      {opening && <AddedText label="Added at the top when it is sent">{opening}</AddedText>}
      <p className={TEXT}>{body || "No text"}</p>
    </div>
  );
}

/** What the system adds when it sends, set apart from what was written. */
export function AddedText({ label, children }: { label: string; children: string }) {
  return (
    <div className="max-w-prose border-l-2 pl-3">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className={`mt-1 text-muted-foreground ${TEXT}`}>{children}</p>
    </div>
  );
}

/** One message of a conversation, ours or theirs. */
export function Exchanged({ email, from }: { email: Email; from: string }) {
  const theirs = email.direction === "in";
  return (
    <div className="flex min-w-0 flex-col gap-2 border-l-2 pl-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{theirs ? from : "We wrote"}</span>
        <Time at={email.received_at ?? email.sent_at ?? email.created_at} />
        {theirs && email.classification && (
          <StatusBadge kind="reply" value={email.classification} />
        )}
        {email.status === "bounced" && <StatusBadge kind="email" value="bounced" />}
        {email.transport === "dry_run" && <ToneBadge>Dry run</ToneBadge>}
      </p>
      <EmailText subject={email.subject} body={email.body_text} />
    </div>
  );
}
