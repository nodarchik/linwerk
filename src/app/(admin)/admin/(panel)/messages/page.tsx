import { Download, MailWarning, MessageSquare, Trash2 } from "lucide-react";
import type { Metadata } from "next";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { ViewTabs } from "@/components/admin/view-tabs";
import { Button } from "@/components/ui/button";
import { links } from "@/lib/admin/links";
import { parseView, viewHref } from "@/lib/admin/view";
import { topicLabel } from "@/lib/contact";
import { requireAdmin } from "@/lib/server/admin-auth";
import { findMessages, MESSAGE_FILTERS } from "@/lib/server/growth/admin/messages";
import { countUnread } from "@/lib/server/messages";
import type { Message } from "@/lib/server/messages";
import { deleteMessageAction, markMessageAction } from "./actions";

export const metadata: Metadata = { title: "Website messages" };

const PATH = links.messages;

export default async function MessagesPage({ searchParams }: PageProps<"/admin/messages">) {
  await requireAdmin(PATH);
  const view = parseView(await searchParams, { filters: MESSAGE_FILTERS });
  const [{ rows, total, topics }, unread] = await Promise.all([findMessages(view), countUnread()]);
  const narrowed = Boolean(view.q || view.filters.topic);

  return (
    <>
      <PageHeader
        title="Website messages"
        description="What people sent through the contact, request and job application forms."
      />
      <ViewTabs
        label="Messages"
        current={view.filters.view ?? "all"}
        tabs={[
          { value: "all", label: "All", href: viewHref(PATH, view.params, { view: null }) },
          {
            value: "unread",
            label: "Unread",
            href: viewHref(PATH, view.params, { view: "unread" }),
            count: unread,
          },
        ]}
      />
      <FilterBar
        search="Search name, email or text"
        filters={[
          {
            name: "topic",
            label: "Topic",
            options: topics.map((t) => ({ value: t, label: topicLabel(t) })),
          },
        ]}
      />
      <Panel flush>
        {rows.length ? (
          <ul>
            {rows.map((m) => (
              <MessageRow key={m.id} message={m} />
            ))}
          </ul>
        ) : narrowed ? (
          <EmptyState
            icon={MessageSquare}
            title="No message matches"
            description="Try other words or another topic."
            action={<TextLink href={PATH}>Show all messages</TextLink>}
          />
        ) : view.filters.view ? (
          <EmptyState
            icon={MessageSquare}
            title="Everything is read"
            description="New messages from the website appear here."
          />
        ) : (
          <EmptyState
            icon={MessageSquare}
            title="No messages yet"
            description="Messages from the forms on the website appear here as they arrive."
          />
        )}
        <Pager path={PATH} view={view} total={total} />
      </Panel>
    </>
  );
}

function MessageRow({ message: m }: { message: Message }) {
  return (
    <li className="flex flex-col gap-3 border-b px-4 py-4 last:border-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <h2 className="font-semibold wrap-anywhere">{m.name}</h2>
        {!m.read && <ToneBadge tone="info">Unread</ToneBadge>}
        <ToneBadge>{topicLabel(m.topic)}</ToneBadge>
        <a
          href={`mailto:${encodeURIComponent(m.email).replace("%40", "@")}`}
          className="wrap-anywhere text-muted-foreground underline underline-offset-4"
        >
          {m.email}
        </a>
        <Time at={m.createdAt} className="text-muted-foreground sm:ml-auto" />
      </div>
      <p className="max-w-prose text-sm/relaxed whitespace-pre-wrap wrap-anywhere">{m.message}</p>
      {!m.emailed && (
        <p className="flex gap-2 text-sm text-warning">
          <MailWarning className="mt-0.5 size-4 shrink-0" aria-hidden />
          The notification email for this message was not sent.
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {m.cvName && (
          <Button asChild variant="outline" size="sm" className="max-w-full">
            {/* A file, not a page: next/link would try to open it in the panel. */}
            <a href={links.cv(m.id)} download>
              <Download aria-hidden />
              <span className="truncate">CV: {m.cvName}</span>
            </a>
          </Button>
        )}
        <ActionForm action={markMessageAction} hidden={{ id: m.id, read: m.read ? 0 : 1 }}>
          <SubmitButton variant="outline" size="sm">
            {m.read ? "Mark unread" : "Mark read"}
          </SubmitButton>
        </ActionForm>
        <ConfirmAction
          action={deleteMessageAction}
          hidden={{ id: m.id }}
          variant="ghost"
          destructive
          trigger={
            <>
              <Trash2 aria-hidden />
              Delete
            </>
          }
          confirm={{
            title: `Delete the message from ${m.name}?`,
            description: `${m.cvName ? "The message and the CV are" : "The message is"} removed for good.`,
            label: "Delete message",
          }}
        />
      </div>
    </li>
  );
}
