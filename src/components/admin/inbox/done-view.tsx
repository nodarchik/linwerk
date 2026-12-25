import { History, SearchX } from "lucide-react";
import { DataTable } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { statusOf } from "@/lib/admin/status";
import { parseView, type SearchParams } from "@/lib/admin/view";
import { HANDOFF_KINDS, listDone, type Closed } from "@/lib/server/growth/admin/inbox";
import { reopenHandoffAction } from "@/app/(admin)/admin/(panel)/inbox/actions";
import { RowButton } from "./row-action";

function Result({ row }: { row: Closed }) {
  if (row.outcome) {
    return (
      <ToneBadge tone={row.outcome === "Meeting booked" ? "success" : "neutral"}>
        {row.outcome}
      </ToneBadge>
    );
  }
  return <StatusBadge kind="handoff" value={row.status} />;
}

/** What has been closed, and how it ended. */
export async function DoneView({ params }: { params: SearchParams }) {
  const view = parseView(params, {
    filters: { view: ["done"], kind: HANDOFF_KINDS },
    sorts: ["closed"],
    defaultSort: "-closed",
  });
  const { rows, total } = await listDone(view);
  const narrowed = Boolean(view.q || view.filters.kind);

  return (
    <>
      <FilterBar
        search="Search person or company"
        filters={[
          {
            name: "kind",
            label: "Kind",
            options: HANDOFF_KINDS.map((k) => ({
              value: k,
              label: statusOf("handoffKind", k).label,
            })),
          },
        ]}
      />
      <Panel flush>
        <DataTable
          label="Closed to-dos"
          view={view}
          path={links.inbox}
          rows={rows}
          rowKey={(r) => r.id}
          columns={[
            {
              key: "todo",
              header: "To-do",
              cell: (r) => (
                <div className="flex flex-col items-start gap-0.5">
                  {r.emailId !== null ? (
                    <TextLink href={`${links.inbox}/${r.emailId}`} className="py-0.5 font-medium">
                      {r.title}
                    </TextLink>
                  ) : (
                    <span className="font-medium">{r.title}</span>
                  )}
                  {r.companyId !== null && r.companyName && (
                    <TextLink
                      href={links.company(r.companyId)}
                      className="py-1 text-xs text-muted-foreground"
                    >
                      {r.companyName}
                    </TextLink>
                  )}
                  {r.note && (
                    <span className="text-xs whitespace-pre-line text-muted-foreground lg:hidden">
                      {r.note}
                    </span>
                  )}
                  <Time at={r.at} className="text-xs text-muted-foreground sm:hidden" />
                </div>
              ),
            },
            { key: "result", header: "Result", cell: (r) => <Result row={r} /> },
            {
              key: "note",
              header: "Note",
              from: "lg",
              className: "min-w-56 whitespace-pre-line wrap-anywhere",
              cell: (r) => r.note,
            },
            {
              key: "kind",
              header: "Kind",
              from: "md",
              cell: (r) => statusOf("handoffKind", r.kind).label,
            },
            {
              key: "closed",
              header: "Closed",
              sort: "closed",
              from: "sm",
              cell: (r) => <Time at={r.at} />,
            },
            {
              key: "reopen",
              header: "Action",
              align: "right",
              cell: (r) =>
                r.reopenable && (
                  <RowButton
                    action={reopenHandoffAction}
                    hidden={{ id: r.id }}
                    label={`Open again: ${r.title}`}
                  >
                    Open again
                  </RowButton>
                ),
            },
          ]}
          empty={
            narrowed ? (
              <EmptyState
                icon={SearchX}
                title="Nothing closed matches"
                description="Try other words or another kind."
                action={<TextLink href={links.inboxView("done")}>Show everything closed</TextLink>}
              />
            ) : (
              <EmptyState
                icon={History}
                title="Nothing closed yet"
                description="To-dos you mark done or dismiss appear here with how they ended."
              />
            )
          }
        />
        <Pager path={links.inbox} view={view} total={total} />
      </Panel>
    </>
  );
}
