import { ShieldCheck } from "lucide-react";
import { removeSuppressionAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { DataTable, type Column } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { viewHref } from "@/lib/admin/view";
import {
  DNC_VIEW,
  type SuppressionLine,
  type SuppressionView,
} from "@/lib/server/growth/admin/pipeline";
import { AddForm } from "./add-suppression";

/** What the team decided and a bounce can be taken back; what someone asked for cannot. */
const REASONS: Record<string, string> = {
  manual: "Our decision",
  unsubscribed: "Asked not to be contacted",
  bounced: "Bounced",
  complaint: "Complaint",
};

/** How an opt-out reached us, where the record keeps only a word for it. Every other note is a sentence already. */
const NOTES: Record<string, string> = {
  reply: "in a reply",
  "one-click": "with the unsubscribe button of their mail program",
  "unsubscribe page": "on the unsubscribe page",
};

const KINDS = { email: "Address", domain: "Domain" };

/** The addresses and domains nothing is ever sent to, with the way to add one. */
export function DoNotContact({
  rows,
  total,
  view,
}: {
  rows: SuppressionLine[];
  total: number;
  view: SuppressionView;
}) {
  const narrowed = Boolean(view.q || view.filters.kind || view.filters.reason);
  const columns: Column<SuppressionLine>[] = [
    {
      key: "value",
      header: "Address or domain",
      sort: "value",
      cell: (s) => (
        <>
          <span className="font-medium">{s.value}</span>
          <span className="block text-xs text-muted-foreground">
            {KINDS[s.kind]}
            <span className="sm:hidden"> · {REASONS[s.reason] ?? s.reason}</span>
          </span>
          {s.note && (
            <span className="block text-xs text-muted-foreground">{NOTES[s.note] ?? s.note}</span>
          )}
        </>
      ),
    },
    {
      key: "reason",
      header: "Reason",
      from: "sm",
      cell: (s) => REASONS[s.reason] ?? s.reason,
    },
    {
      key: "added",
      header: "Added",
      sort: "added",
      from: "md",
      cell: (s) => <Time at={s.created_at} />,
    },
    {
      key: "remove",
      header: "Action",
      align: "right",
      cell: (s) =>
        s.removable ? (
          <ConfirmAction
            action={removeSuppressionAction}
            hidden={{ id: s.id }}
            variant="outline"
            size="sm"
            aria-label={`Remove ${s.value}`}
            trigger="Remove"
            confirm={{
              title: `Remove ${s.value} from the list?`,
              description:
                s.reason === "bounced"
                  ? "A mail server said that this address does not work. Off the list, it counts as unchecked and is tried again with the next email to it. The sequence that ended with the bounce does not start again. If an email comes back once more, the address returns to the list and counts as another bounce."
                  : "It may be written to again. People already marked Do not contact stay marked, and cancelled emails are not restored.",
              label: "Remove entry",
            }}
          />
        ) : (
          <span className="text-xs text-muted-foreground">Cannot be removed</span>
        ),
    },
  ];

  return (
    <>
      <AddForm />
      <FilterBar
        search="Search entries and notes"
        filters={[
          {
            name: "kind",
            label: "Type",
            options: Object.entries(KINDS).map(([value, label]) => ({ value, label })),
          },
          {
            name: "reason",
            label: "Reason",
            options: Object.entries(REASONS).map(([value, label]) => ({ value, label })),
          },
        ]}
      />
      <Panel flush>
        <DataTable
          label="Do not contact"
          columns={columns}
          rows={rows}
          rowKey={(s) => s.id}
          view={view}
          path={links.pipeline}
          empty={
            narrowed ? (
              <EmptyState
                icon={ShieldCheck}
                title="No entry matches"
                description="Try other words or fewer filters."
                action={
                  <TextLink href={viewHref(links.pipeline, {}, { view: DNC_VIEW })}>
                    Show the whole list
                  </TextLink>
                }
              />
            ) : (
              <EmptyState
                icon={ShieldCheck}
                title="Nobody is on the list yet"
                description="Addresses that unsubscribe, bounce or complain are added by themselves. You can also add one above. Only our own decisions and bounces can be removed again."
              />
            )
          }
        />
        <Pager path={links.pipeline} view={view} total={total} />
      </Panel>
    </>
  );
}
