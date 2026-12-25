import { History } from "lucide-react";
import type { Metadata } from "next";
import { DataTable } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { ViewTabs } from "@/components/admin/view-tabs";
import { links } from "@/lib/admin/links";
import { parseView, viewHref } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import { LOG_PAGE_SIZE, PERSONAL_DATA_EVENTS, readLog } from "@/lib/server/admin-log";

export const metadata: Metadata = { title: "Activity log" };

const PATH = links.activity;

/** What was done in the panel. Reads only the website's own tables, so it works while the growth system's do not. */
export default async function ActivityPage({ searchParams }: PageProps<"/admin/activity">) {
  await requireAdmin(PATH);
  const view = parseView(await searchParams, {
    filters: { view: ["personal"] },
    perPage: LOG_PAGE_SIZE,
  });
  const personal = view.filters.view === "personal";
  const { entries, total } = await readLog({
    page: view.page,
    events: personal ? PERSONAL_DATA_EVENTS : undefined,
  });

  return (
    <>
      <PageHeader
        title="Activity log"
        description="What was done in the panel, written down before it was done. A session is one sign-in, not one person. Entries are kept for one year."
      />
      <ViewTabs
        label="Entries"
        current={personal ? "personal" : "all"}
        tabs={[
          { value: "all", label: "All", href: PATH },
          {
            value: "personal",
            label: "Sign-ins and personal data",
            href: viewHref(PATH, {}, { view: "personal" }),
          },
        ]}
      />
      <Panel flush>
        <DataTable
          label="Activity log"
          rows={entries}
          rowKey={(e) => e.id}
          columns={[
            { key: "at", header: "When", cell: (e) => <Time at={e.at} exact /> },
            {
              key: "event",
              header: "What",
              className: "whitespace-normal",
              cell: (e) => (
                <>
                  {e.event}
                  {e.session && (
                    <span className="block text-muted-foreground sm:hidden">
                      Session {e.session}
                    </span>
                  )}
                </>
              ),
            },
            {
              key: "message",
              header: "Message",
              cell: (e) =>
                e.messageId && (
                  <TextLink href={links.message(e.messageId)}>No. {e.messageId}</TextLink>
                ),
            },
            { key: "session", header: "Session", from: "sm", cell: (e) => e.session },
          ]}
          empty={
            <EmptyState
              icon={History}
              title="Nothing on this page"
              description="Every sign-in and every action in the panel is listed here."
            />
          }
        />
        <Pager path={PATH} view={view} total={total} />
      </Panel>
    </>
  );
}
