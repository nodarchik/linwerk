import type { ReactNode } from "react";
import { DataTable, type Column } from "@/components/admin/data-table";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { viewHref, type View } from "@/lib/admin/view";
import { ToneBadge } from "@/components/admin/status-badge";
import { isIdea, type ContentRow, type ContentView } from "@/lib/server/growth/admin/content";
import { CHANNEL_LABELS, ChecksBadges, LiveLink, Written } from "./labels";

const WHEN_HEADER: Partial<Record<ContentView, string>> = {
  approved: "Publishes",
  published: "Published",
  rejected: "Rejected",
  archived: "Archived",
};

/** Every view of the content list but the ideas. The date column is about what the view is about. */
export function ContentTable({
  current,
  rows,
  view,
  linkedInReady,
  pillarName,
  empty,
}: {
  current: ContentView;
  rows: ContentRow[];
  view: View;
  linkedInReady: boolean;
  pillarName: (key: string | null) => string | null;
  empty: ReactNode;
}) {
  const when = WHEN_HEADER[current];
  const waiting = current === "approve" || current === "drafts" || current === "approved";

  const dateCell = (item: ContentRow) => {
    if (current === "published") return <Time at={item.published_at} />;
    if (current === "rejected" || current === "archived") return <Time at={item.updated_at} />;
    if (item.channel === "linkedin" && !linkedInReady)
      return item.due ? (
        <span className="text-warning">Waits for you to post it</span>
      ) : (
        <>
          <Time at={item.scheduled_at} />, by hand
        </>
      );
    return item.due ? "At the next run" : <Time at={item.scheduled_at} />;
  };

  const columns: Column<ContentRow>[] = [
    {
      key: "title",
      header: "Title",
      sort: "title",
      cell: (item) => (
        <div className="flex min-w-0 flex-col items-start gap-1">
          {/* The page of the piece leads back to this list, so it is told which one it was. */}
          <TextLink
            href={viewHref(links.contentItem(item.id), view.params, { page: view.page })}
            className="py-0.5 font-medium"
          >
            {item.title}
          </TextLink>
          {current === "archived" && isIdea(item) && <ToneBadge>Idea</ToneBadge>}
          <span className="text-xs text-muted-foreground md:hidden">
            <span className="sm:hidden">{CHANNEL_LABELS[item.channel]} · </span>
            written <Written item={item} />
          </span>
          {/* Why the publisher gave it back, or why a person refused it. */}
          {current === "approve" && item.reject_reason && (
            <span className="text-xs text-warning">Not published: {item.reject_reason}</span>
          )}
          {current === "rejected" && item.reject_reason && (
            <span className="text-xs text-muted-foreground">Reason: {item.reject_reason}</span>
          )}
          {current === "published" &&
            (item.channel === "blog" ? (
              <LiveLink slug={item.slug} className="text-xs" />
            ) : (
              item.external_url && (
                <ExternalLink href={item.external_url} className="text-xs">
                  View the post
                </ExternalLink>
              )
            ))}
          {waiting && (
            <span className="sm:hidden">
              <ChecksBadges item={item} />
            </span>
          )}
        </div>
      ),
    },
    {
      key: "channel",
      header: "Channel",
      from: "sm",
      cell: (item) => CHANNEL_LABELS[item.channel],
    },
    {
      key: "pillar",
      header: "Pillar",
      from: "xl",
      className: "whitespace-normal",
      cell: (item) => pillarName(item.pillar) ?? "–",
    },
    {
      key: "written",
      header: "Written",
      sort: "written",
      from: "md",
      cell: (item) => <Written item={item} />,
    },
    ...(waiting
      ? [
          {
            key: "checks",
            header: "Checks",
            from: "sm" as const,
            cell: (item: ContentRow) => <ChecksBadges item={item} />,
          },
        ]
      : []),
    ...(when ? [{ key: "when", header: when, sort: "when", cell: dateCell }] : []),
  ];

  return (
    <DataTable
      label="Content"
      columns={columns}
      rows={rows}
      rowKey={(item) => item.id}
      view={view}
      path={links.content}
      empty={empty}
    />
  );
}
