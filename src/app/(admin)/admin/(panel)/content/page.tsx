import {
  Archive,
  CalendarClock,
  CircleX,
  FileCheck,
  Lightbulb,
  PencilLine,
  Send,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { ContentTable } from "@/components/admin/content/content-table";
import { IdeaList } from "@/components/admin/content/idea-list";
import { VIEW_LABELS } from "@/components/admin/content/labels";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { ViewTabs } from "@/components/admin/view-tabs";
import { links } from "@/lib/admin/links";
import { parseView, viewHref } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  CONTENT_FILTERS,
  CONTENT_SORTS,
  CONTENT_VIEWS,
  findContent,
  type ContentView,
} from "@/lib/server/growth/admin/content";
import { panelSettings } from "@/lib/server/growth/admin/shell";

export const metadata: Metadata = { title: "Content" };

const VIEWS: Record<ContentView, { icon: LucideIcon; emptyTitle: string; emptyText: string }> = {
  approve: {
    icon: FileCheck,
    emptyTitle: "Nothing needs approval",
    emptyText:
      "Articles and LinkedIn posts appear here when the marketing agent has written them, on their weekdays.",
  },
  drafts: {
    icon: PencilLine,
    emptyTitle: "No drafts",
    emptyText:
      "Pieces that are not finished appear here. The marketing agent hands in finished ones.",
  },
  ideas: {
    icon: Lightbulb,
    emptyTitle: "No open ideas",
    emptyText: "The marketing agent fills this list when it plans the week, on Monday at 08:30.",
  },
  approved: {
    icon: CalendarClock,
    emptyTitle: "Nothing is waiting to be published",
    emptyText: "Approved pieces wait here until they are published.",
  },
  published: {
    icon: Send,
    emptyTitle: "Nothing published yet",
    emptyText: "Articles on the website and posts that went out on LinkedIn appear here.",
  },
  rejected: {
    icon: CircleX,
    emptyTitle: "Nothing rejected",
    emptyText:
      "Pieces you reject appear here with your reason. The coach learns from it. You can bring them back.",
  },
  archived: {
    icon: Archive,
    emptyTitle: "Nothing archived",
    emptyText:
      "Pieces you archive and ideas you discard appear here, and so do ideas once they are written. You can bring them back.",
  },
};

export default async function ContentPage({ searchParams }: PageProps<"/admin/content">) {
  await requireAdmin(links.content);
  const view = parseView(await searchParams, { filters: CONTENT_FILTERS, sorts: CONTENT_SORTS });
  const [data, settings] = await Promise.all([findContent(view), panelSettings()]);
  const about = VIEWS[data.view];
  const pillarName = (key: string | null) =>
    settings.marketing.pillars.find((p) => p.key === key)?.name ?? key;

  const empty = view.filters.channel ? (
    <EmptyState
      icon={about.icon}
      title={`${about.emptyTitle} on this channel`}
      description="The other channel may have something."
      action={
        <TextLink href={viewHref(links.content, view.params, { channel: null })}>
          Show both channels
        </TextLink>
      }
    />
  ) : (
    <EmptyState icon={about.icon} title={about.emptyTitle} description={about.emptyText} />
  );

  return (
    <>
      <PageHeader
        title="Content"
        description="Blog articles and LinkedIn posts, from idea to published."
      />
      <ViewTabs
        label="Content"
        current={data.view}
        tabs={CONTENT_VIEWS.map((v) => ({
          value: v,
          label: VIEW_LABELS[v],
          // The views sort by different dates, so the order does not carry over.
          href: viewHref(links.content, view.params, {
            view: v === "approve" ? null : v,
            sort: null,
          }),
          count: data.counts[v],
        }))}
      />
      <FilterBar
        filters={[
          {
            name: "channel",
            label: "Channel",
            options: [
              { value: "blog", label: "Blog" },
              { value: "linkedin", label: "LinkedIn" },
            ],
          },
        ]}
      />
      {data.view === "ideas" && data.rows.length > 0 && (
        <p className="max-w-prose text-sm text-muted-foreground">
          The writer takes the first idea for a channel. It passes one over only for a reason, such
          as facts it cannot find, and then says so in the closing summary of its run.
        </p>
      )}
      <Panel flush>
        {data.view === "ideas" ? (
          data.rows.length ? (
            <IdeaList ideas={data.rows} view={view} pillarName={pillarName} />
          ) : (
            empty
          )
        ) : (
          <ContentTable
            current={data.view}
            rows={data.rows}
            view={view}
            linkedInReady={data.linkedInReady}
            pillarName={pillarName}
            empty={empty}
          />
        )}
        <Pager path={links.content} view={view} total={data.total} />
      </Panel>
    </>
  );
}
