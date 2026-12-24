import { UserRound } from "lucide-react";
import { stopContactAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Contact } from "@/lib/growth/types";
import { approachFor } from "@/lib/server/growth/agents/shared";
import { countryName } from "./labels";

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
}: {
  company: Company;
  contacts: Contact[];
  /** Why an address is on the do-not-contact list, by address. */
  blocked: Record<string, string>;
  settings: Settings;
}) {
  return (
    <Panel title="Contacts" flush>
      {contacts.length ? (
        <ul>
          {contacts.map((k) => (
            <ContactRow
              key={k.id}
              contact={k}
              company={company}
              listed={Boolean(k.email && blocked[k.email])}
              settings={settings}
            />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={UserRound}
          title="No contacts yet"
          description="The scout adds a mailbox or people when it researches the company."
        />
      )}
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
  listed: boolean;
  settings: Settings;
}) {
  const name = contactName(k);
  // Already stopped for good: there is nothing left to stop.
  const stopped =
    (k.status === "do_not_contact" || k.status === "unsubscribed") && (!k.email || listed);
  // Another country than the company's can only make the rule stricter.
  const abroad =
    k.country && k.country !== company.country
      ? approachFor(k.country, { settings, company: company.country })
      : null;
  return (
    <li className="flex flex-col gap-2 border-b px-4 py-4 text-sm last:border-0 md:flex-row md:items-start md:justify-between md:gap-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="font-semibold wrap-anywhere">{name}</h3>
          <StatusBadge kind="contact" value={k.status} />
          {listed && <ToneBadge tone="danger">On the do-not-contact list</ToneBadge>}
        </div>
        {k.title && <p className="text-muted-foreground wrap-anywhere">{k.title}</p>}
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
        {abroad && (
          <p className="mt-1 text-xs text-warning">
            Lives in {countryName(k.country)}. {abroad.note}
          </p>
        )}
      </div>
      {!stopped && (
        <ConfirmAction
          action={stopContactAction}
          hidden={{ id: k.id }}
          className="self-start"
          destructive
          variant="outline"
          aria-label={`Stop contacting ${name}`}
          trigger="Stop contacting"
          confirm={{
            title: `Stop contacting ${name}?`,
            description: k.email
              ? `${k.email} goes on the do-not-contact list. Unsent emails to it are cancelled and the sequence ends.`
              : "They are marked Do not contact and LinkedIn notes waiting for them are dismissed.",
            label: "Stop contacting",
          }}
        />
      )}
    </li>
  );
}
