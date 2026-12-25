import { MailSearch, SearchX } from "lucide-react";
import { DataTable } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { statusOptions } from "@/lib/admin/status";
import { parseView, type SearchParams } from "@/lib/admin/view";
import { REPLY_CLASSES } from "@/lib/growth/types";
import { listReplies, type ReplyRow } from "@/lib/server/growth/admin/inbox";

function ReadAs({ row }: { row: ReplyRow }) {
  return (
    <span className="flex flex-col items-start gap-1">
      {row.classification ? (
        <StatusBadge kind="reply" value={row.classification} />
      ) : (
        <ToneBadge tone="warning">Not read yet</ToneBadge>
      )}
      {row.open && <span className="text-xs text-warning">In To do</span>}
    </span>
  );
}

/** Every message received, however the inbox agent read it. */
export async function RepliesView({ params }: { params: SearchParams }) {
  const view = parseView(params, {
    filters: { view: ["replies"], class: [...REPLY_CLASSES, "unread"] },
    sorts: ["from", "received"],
    defaultSort: "-received",
  });
  const { rows, total } = await listReplies(view);
  const narrowed = Boolean(view.q || view.filters.class);

  return (
    <>
      <FilterBar
        search="Search sender, company or text"
        filters={[
          {
            name: "class",
            label: "Read as",
            options: [...statusOptions("reply"), { value: "unread", label: "Not read yet" }],
          },
        ]}
      />
      <Panel flush>
        <DataTable
          label="Replies received"
          view={view}
          path={links.inbox}
          rows={rows}
          rowKey={(r) => r.id}
          columns={[
            {
              key: "from",
              header: "From",
              sort: "from",
              cell: (r) => (
                <div className="flex flex-col items-start gap-0.5">
                  <TextLink href={`${links.inbox}/${r.id}`} className="py-0.5 font-medium">
                    {r.name}
                    {r.kind === "bounce" && " (delivery failed)"}
                  </TextLink>
                  {r.companyId !== null && r.companyName && (
                    <TextLink
                      href={links.company(r.companyId)}
                      className="py-1 text-xs text-muted-foreground"
                    >
                      {r.companyName}
                    </TextLink>
                  )}
                  <span className="line-clamp-2 text-xs text-muted-foreground md:hidden">
                    {r.summary}
                  </span>
                  <Time at={r.at} className="text-xs text-muted-foreground sm:hidden" />
                </div>
              ),
            },
            {
              key: "summary",
              header: "What they said",
              from: "md",
              className: "w-full min-w-64 whitespace-normal wrap-anywhere",
              cell: (r) => <span className="line-clamp-2">{r.summary}</span>,
            },
            { key: "class", header: "Read as", cell: (r) => <ReadAs row={r} /> },
            {
              key: "received",
              header: "Received",
              sort: "received",
              from: "sm",
              cell: (r) => <Time at={r.at} />,
            },
          ]}
          empty={
            narrowed ? (
              <EmptyState
                icon={SearchX}
                title="No reply matches"
                description="Try other words or another reading."
                action={<TextLink href={links.inboxView("replies")}>Show all replies</TextLink>}
              />
            ) : (
              <EmptyState
                icon={MailSearch}
                title="No replies yet"
                description="Every email a prospect sends back appears here once the system has read the mailboxes."
              />
            )
          }
        />
        <Pager path={links.inbox} view={view} total={total} />
      </Panel>
    </>
  );
}
