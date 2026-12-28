import type { Metadata } from "next";
import { Banner } from "@/components/admin/banner";
import { DoneView } from "@/components/admin/inbox/done-view";
import { LaterView } from "@/components/admin/inbox/later-view";
import { RepliesView } from "@/components/admin/inbox/replies-view";
import { TodoView } from "@/components/admin/inbox/todo-view";
import { PageHeader } from "@/components/admin/page-header";
import { TextLink } from "@/components/admin/text-link";
import { ViewTabs } from "@/components/admin/view-tabs";
import { plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { parseView } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import { inboxCounts, unreadableMailboxes } from "@/lib/server/growth/admin/inbox";

export const metadata: Metadata = { title: "Inbox" };
/** "Ask again" and "Research this company" go on after the answer, as a run started on the Agents page does. */
export const maxDuration = 800;

const VIEWS = { replies: RepliesView, later: LaterView, done: DoneView };

export default async function InboxPage({ searchParams }: PageProps<"/admin/inbox">) {
  await requireAdmin(links.inbox);
  const params = await searchParams;
  const current = parseView(params, { filters: { view: ["replies", "later", "done"] } }).filters
    .view as keyof typeof VIEWS | undefined;
  const [counts, unreadable] = await Promise.all([inboxCounts(), unreadableMailboxes()]);
  const View = current ? VIEWS[current] : TodoView;

  return (
    <>
      <PageHeader
        title="Inbox"
        description="Replies from prospects, and what a person has to pick up."
      />
      {unreadable.length > 0 && (
        <Banner
          tone="danger"
          title={`${plural(unreadable.length, "mailbox", "mailboxes")} cannot be read`}
          actions={<TextLink href={links.settingsSection("health")}>See what is wrong</TextLink>}
        >
          {unreadable.map((m) => (
            <p key={m.address}>
              {m.address}: {m.reason}
            </p>
          ))}
          <p>Replies that arrive there are missing here until that works again.</p>
        </Banner>
      )}
      {counts.unread > 0 && (
        <Banner
          tone="warning"
          title={`${plural(counts.unread, "reply has", "replies have")} not been read yet`}
          actions={
            <TextLink href={`${links.inboxView("replies")}&class=unread`}>Read now</TextLink>
          }
        >
          {counts.unread === 1
            ? "The inbox agent has not sorted it, so it is not in To do. It may be a warm lead."
            : "The inbox agent has not sorted them, so they are not in To do. One of them may be a warm lead."}
        </Banner>
      )}
      {counts.due > 0 && current !== "later" && (
        <Banner
          tone="info"
          title={`${plural(counts.due, "person is", "people are")} due to be written to again`}
          actions={<TextLink href={links.inboxView("later")}>See who</TextLink>}
        />
      )}
      <ViewTabs
        label="Inbox"
        current={current ?? "todo"}
        tabs={[
          { value: "todo", label: "To do", href: links.inbox, count: counts.open },
          { value: "replies", label: "Replies", href: links.inboxView("replies") },
          { value: "later", label: "Come back later", href: links.inboxView("later") },
          { value: "done", label: "Done", href: links.inboxView("done") },
        ]}
      />
      <View params={params} />
    </>
  );
}
