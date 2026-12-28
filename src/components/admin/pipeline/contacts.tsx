import { UserRound } from "lucide-react";
import { endHoldAction, stopContactAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact } from "@/lib/growth/types";
import { holdAhead, holdKey } from "@/lib/server/growth/admin/holds";
import { mayStillObject } from "@/lib/server/growth/admin/pipeline";
import { approachFor } from "@/lib/server/growth/agents/shared";
import { ContactForm } from "./contact-form";
import { EraseButton } from "./erase";
import { countryName } from "./labels";
import { StopReasonField } from "./stop-reason";

/** What to call a record: a person, or the company's own mailbox. */
export function contactName(contact: Contact | undefined): string {
  if (!contact) return "Unknown sender";
  if (contact.full_name) return contact.full_name;
  if (contact.purged_at) return "Details erased";
  return contact.email_kind === "role" ? "General mailbox" : (contact.email ?? "No name");
}

export function ContactsPanel({
  company,
  contacts,
  blocked,
  settings,
  open,
}: {
  company: Company;
  contacts: Contact[];
  /** Why an address is on the do-not-contact list, by address. */
  blocked: Record<string, string>;
  settings: Settings;
  /** Somebody at the company may be written to, so a contact can be added. */
  open: boolean;
}) {
  return (
    <Panel title="Contacts" flush>
      {contacts.length ? (
        <ul className="@container">
          {contacts.map((k) => (
            <ContactRow
              key={k.id}
              contact={k}
              company={company}
              listed={(k.email && blocked[k.email]) || null}
              settings={settings}
            />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={UserRound}
          title="No contacts yet"
          description={
            company.fit_score === null
              ? "The scout adds a mailbox or people when it researches the company."
              : `No address was found, so nobody here can be written to.${open ? " Add a mailbox if you know one." : ""}`
          }
        />
      )}
      {open && <ContactForm company={company} named={settings.outreach.namedContacts} />}
    </Panel>
  );
}

function ContactRow({
  contact: k,
  company,
  listed,
  settings,
}: {
  contact: Contact;
  company: Company;
  /** Why the address is on the do-not-contact list, or null. */
  listed: string | null;
  settings: Settings;
}) {
  const name = contactName(k);
  // In a question, and where two mailboxes stand below one another, "General mailbox" does not say which.
  const who = k.full_name ?? k.email ?? name;
  // Already stopped for good: there is nothing left to stop.
  const stopped =
    (k.status === "do_not_contact" || k.status === "unsubscribed") && (!k.email || listed);
  // Our decision gives way to theirs, which then holds for good and for their company as well.
  const upgrade = stopped && mayStillObject(k.status, listed);
  const hold = holdAhead(k);
  // Another country than the company's can only make the rule stricter.
  const abroad =
    k.country && k.country !== company.country
      ? approachFor(k.country, { settings, company: company.country })
      : null;
  return (
    // With room for it the buttons stand beside the name, and everything below has the width of the whole row: three
    // buttons beside all of it would leave too little for an address.
    <li className="flex flex-col border-b px-4 py-4 text-sm last:border-0 @xl:grid @xl:grid-cols-[minmax(0,1fr)_auto] @xl:gap-x-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="font-semibold wrap-anywhere">{name}</h3>
          <StatusBadge kind="contact" value={k.status} />
          {listed && <ToneBadge tone="danger">On the do-not-contact list</ToneBadge>}
        </div>
        {k.title && <p className="text-muted-foreground wrap-anywhere">{k.title}</p>}
      </div>
      <div className="min-w-0 @xl:col-span-2">
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          {k.email ? (
            <>
              <span className="wrap-anywhere">{k.email}</span>
              <StatusBadge kind="address" value={k.email_status} />
            </>
          ) : (
            <span className="text-muted-foreground">No email address</span>
          )}
          {k.linkedin_url && <ExternalLink href={k.linkedin_url}>LinkedIn</ExternalLink>}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {k.next_step_at ? (
            <>
              {k.status === "replied" ? "Come back " : "Next step "}
              <Time at={k.next_step_at} />
            </>
          ) : (
            "No next step planned"
          )}
          {k.last_contacted_at && (
            <>
              {" · "}Last written to <Time at={k.last_contacted_at} />
            </>
          )}
        </p>
        {hold && (
          <p className="mt-1 text-xs text-warning">
            No follow-up goes to them before <Time at={hold} exact />. They are away, or an email to
            them came back.
          </p>
        )}
        {abroad && (
          <p className="mt-1 text-xs text-warning">
            Lives in {countryName(k.country)}. {abroad.note}
          </p>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-start gap-2 self-start @xl:col-start-2 @xl:row-start-1 @xl:mt-0">
        {hold && (
          <ConfirmAction
            action={endHoldAction}
            hidden={{ id: k.id, seen: holdKey(k) }}
            aria-label={`They are back: ${who}`}
            trigger="They are back"
            confirm={{
              title: `Is ${who} back?`,
              description: (
                <>
                  The wait until <Time at={hold} exact /> ends. A follow-up may then be sent once
                  the days between two emails are over. One that you have approved already goes out
                  without asking you again.
                </>
              ),
              label: "They are back",
            }}
          />
        )}
        {!stopped && (
          <ConfirmAction
            action={stopContactAction}
            hidden={{ id: k.id }}
            destructive
            variant="outline"
            aria-label={`Stop contacting ${who}`}
            trigger="Stop contacting"
            confirm={{
              title: `Stop contacting ${who}?`,
              description: k.email
                ? `${k.email} goes on the do-not-contact list. Unsent emails to it are cancelled and no follow-up is written.`
                : "They are marked Do not contact and LinkedIn notes waiting for them are dismissed.",
              label: "Stop contacting",
            }}
          >
            <StopReasonField />
          </ConfirmAction>
        )}
        {upgrade && (
          <ConfirmAction
            action={stopContactAction}
            hidden={{ id: k.id, why: "asked" }}
            destructive
            variant="outline"
            aria-label={`They asked us to stop: ${who}`}
            trigger="They asked us to stop"
            confirm={{
              title: `Did ${who} ask not to be contacted?`,
              description:
                "Until now this was our own decision. If they asked for it, the entry stays for good, and nobody else at their company is written to until a person lifts that stop.",
              label: "They asked us to stop",
            }}
          />
        )}
        {!k.purged_at && <EraseButton contactId={k.id} name={who} />}
      </div>
    </li>
  );
}
