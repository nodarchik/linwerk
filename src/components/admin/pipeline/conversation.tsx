import { ArrowDownLeft, ArrowUpRight, MessagesSquare } from "lucide-react";
import { Disclosure } from "@/components/admin/disclosure";
import { EmptyState } from "@/components/admin/empty-state";
import { GuardNotes } from "@/components/admin/guard-notes";
import { Panel } from "@/components/admin/panel";
import { StatusBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import type { Contact, Email } from "@/lib/growth/types";
import { contactName } from "./contacts";

/** Why an email was stopped, where the stored reason is a code. */
const REASON_WORDS: Record<string, string> = {
  manual: "Stopped by a person",
  unsubscribed: "They unsubscribed",
  bounced: "Their address bounced",
  complaint: "They complained",
};

const isAhead = (at: Date) => at > new Date();

const when = (e: Email) => e.sent_at ?? e.received_at ?? e.created_at;

/** Every email to and from the company's people: one thread per person, the latest active first, oldest on top. */
export function ConversationPanel({ emails, contacts }: { emails: Email[]; contacts: Contact[] }) {
  const byId = new Map(contacts.map((k) => [k.id, k]));
  // The emails arrive newest first, so the threads are in order and each only has to be turned round.
  const threads = new Map<number | null, Email[]>();
  for (const email of emails) {
    const thread = threads.get(email.contact_id);
    if (thread) thread.unshift(email);
    else threads.set(email.contact_id, [email]);
  }
  return (
    <Panel title="Conversation" flush>
      {emails.length ? (
        [...threads].map(([contactId, thread]) => {
          const contact = contactId === null ? undefined : byId.get(contactId);
          const name = contactName(contact);
          return (
            <section key={contactId ?? "none"} className="border-b last:border-0">
              <h3 className="bg-muted/50 px-4 py-2 text-sm font-semibold wrap-anywhere">
                {name}
                {contact?.email && contact.email !== name && (
                  <span className="font-normal text-muted-foreground"> · {contact.email}</span>
                )}
              </h3>
              <ol>
                {thread.map((email, i) => (
                  <Message
                    key={email.id}
                    email={email}
                    name={name}
                    open={i === thread.length - 1}
                  />
                ))}
              </ol>
            </section>
          );
        })
      ) : (
        <EmptyState
          icon={MessagesSquare}
          title="No email yet"
          description="Drafts, sent emails and replies appear here once the outreach agent writes to someone at this company."
        />
      )}
    </Panel>
  );
}

function Message({ email: e, name, open }: { email: Email; name: string; open: boolean }) {
  const inbound = e.direction === "in";
  const Arrow = inbound ? ArrowDownLeft : ArrowUpRight;
  const reason = e.reject_reason && (REASON_WORDS[e.reject_reason] ?? e.reject_reason);
  return (
    <li className="flex flex-col gap-2 border-t px-4 py-3 text-sm first:border-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Arrow className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 wrap-anywhere">
          {inbound ? `From ${e.from_addr ?? name}` : `To ${e.to_addr ?? name}`}
        </span>
        {!inbound && <StatusBadge kind="email" value={e.status} />}
        {inbound && e.classification && <StatusBadge kind="reply" value={e.classification} />}
        <Time at={when(e)} className="whitespace-nowrap text-muted-foreground sm:ml-auto" />
      </div>
      <p className="font-medium wrap-anywhere">{e.subject || "No subject"}</p>
      <State email={e} />
      {(e.status === "rejected" || e.status === "cancelled") && reason && (
        <p className="text-muted-foreground wrap-anywhere">Reason: {reason}</p>
      )}
      <Disclosure label="Message text" open={open || inbound} className="mt-1">
        {/* Plain text on purpose: a sent email ends in its unsubscribe link, which a click here would follow. */}
        <p className="max-w-prose text-sm/relaxed whitespace-pre-wrap wrap-anywhere">
          {e.body_text}
        </p>
      </Disclosure>
    </li>
  );
}

/** What else there is to know about where a message of ours stands. */
function State({ email: e }: { email: Email }) {
  if (e.direction === "in") return null;
  switch (e.status) {
    case "pending_approval":
      return (
        <p>
          <TextLink href={links.outreach}>Decide about it in Outreach</TextLink>
        </p>
      );
    case "blocked":
      return (
        <>
          <GuardNotes guard={e.guard} />
          <p>
            <TextLink href={links.outreachView("blocked")}>Handle it in Outreach</TextLink>
          </p>
        </>
      );
    case "approved":
      if (!e.send_after) return null;
      return isAhead(e.send_after) ? (
        // Written out: a relative time would say "just now" once the moment comes while the page is open.
        <p className="text-muted-foreground">
          Goes out no earlier than <Time at={e.send_after} exact />.
        </p>
      ) : (
        // Much can still hold it, such as the kill switch, so this does not say that it leaves.
        <p className="text-muted-foreground">
          The earliest time for it has passed.{" "}
          <TextLink href={links.outreachView("scheduled")}>
            See in Outreach whether anything holds it back
          </TextLink>
        </p>
      );
    case "failed":
    case "bounced":
      return e.error ? <p className="text-destructive wrap-anywhere">{e.error}</p> : null;
    case "sent":
      return e.transport === "dry_run" ? (
        <p className="text-muted-foreground">A dry run: it never left.</p>
      ) : null;
    default:
      return null;
  }
}
