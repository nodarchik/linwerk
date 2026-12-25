import { Download, MailWarning, MessageSquare, Trash2 } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { DefinitionList } from "@/components/admin/definition-list";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { SearchBox } from "@/components/admin/search-box";
import { ToneBadge } from "@/components/admin/status-badge";
import { Time } from "@/components/admin/time";
import { ViewTabs } from "@/components/admin/view-tabs";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { count } from "@/lib/admin/format";
import { idFrom, links, messageOr } from "@/lib/admin/links";
import { parseView, viewHref, type SearchParams } from "@/lib/admin/view";
import { topicLabel } from "@/lib/contact";
import { requireAdmin } from "@/lib/server/admin-auth";
import { findMessages, MESSAGE_FILTERS } from "@/lib/server/growth/admin/messages";
import { countUnread, PAGE_SIZE, type Message } from "@/lib/server/messages";
import {
  deleteMessageAction,
  eraseMessagesAction,
  markMessageAction,
  searchMessages,
} from "./actions";

export const metadata: Metadata = { title: "Website messages" };

const PATH = links.messages;

export default async function MessagesPage({ searchParams }: PageProps<"/admin/messages">) {
  await requireAdmin(messageOr(PATH, await searchParams));
  // The search is only ever read from its cookie. A ?q= is dropped before it could get into a link of this page.
  const params: SearchParams = { ...(await searchParams), q: undefined };
  const id = idFrom(params.m);
  const q = (await cookies()).get("lw_q")?.value ?? "";
  const view = parseView(params, { filters: MESSAGE_FILTERS, perPage: PAGE_SIZE });
  const [{ rows, total, unread, topics }, allUnread] = await Promise.all([
    findMessages(view, q, id),
    countUnread(),
  ]);
  const narrowed = Boolean(q || id || view.filters.topic);
  // Only for a whole address: these two are for a person who asks for their data.
  const oneAddress = q.includes("@") && rows.some((m) => m.email.toLowerCase() === q.toLowerCase());

  return (
    <>
      <PageHeader
        title="Website messages"
        description={
          <>
            <p>What people sent through the contact, request and job application forms.</p>
            <p>
              {count(total)} {narrowed || view.filters.view ? "found" : "in all"}, {count(unread)}{" "}
              unread
            </p>
          </>
        }
      />
      <ViewTabs
        label="Messages"
        current={id ? "" : (view.filters.view ?? "all")}
        tabs={[
          { value: "all", label: "All", href: viewHref(PATH, view.params, { view: null }) },
          {
            value: "unread",
            label: "Unread",
            href: viewHref(PATH, view.params, { view: "unread" }),
            count: allUnread,
          },
        ]}
      />
      <div className="flex flex-wrap items-end gap-2">
        <form action={searchMessages} role="search" className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="message-search">Name or email</Label>
            <SearchBox
              id="message-search"
              name="q"
              query={q}
              maxLength={320}
              className="w-64 bg-card"
            />
          </div>
          <Button type="submit" variant="outline">
            Search
          </Button>
        </form>
        {q ? (
          <form action={searchMessages}>
            <Button type="submit" variant="ghost">
              Show all
            </Button>
          </form>
        ) : (
          id > 0 && (
            <Button asChild variant="ghost">
              <Link href={PATH}>Show all</Link>
            </Button>
          )
        )}
        {!id && (
          <FilterBar
            filters={[
              {
                name: "topic",
                label: "Topic",
                options: topics.map((t) => ({ value: t, label: topicLabel(t) })),
              },
            ]}
          />
        )}
      </div>
      {oneAddress && (
        <div className="flex flex-wrap items-start gap-2">
          <Button asChild variant="outline" size="sm">
            {/* Never next/link: fetching it ahead would write a line to the log that nobody asked for. */}
            <a href={links.export} download>
              <Download aria-hidden />
              Export everything from this address
            </a>
          </Button>
          <ConfirmAction
            action={eraseMessagesAction}
            hidden={{ email: q }}
            destructive
            trigger={
              <>
                <Trash2 aria-hidden />
                Erase everything from this address
              </>
            }
            confirm={{
              title: "Erase this person's messages?",
              description:
                "Every message from the address you searched for is removed for good, with its answers and CV. If the person asked for a copy too, export it first.",
              label: "Yes, erase it all for good",
            }}
          />
        </div>
      )}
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
            title="Nothing found."
            description={
              id
                ? "This message is no longer here."
                : "Search for a part of a name or an address, or choose another topic."
            }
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
            title="No messages yet."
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
      {m.details.length > 0 && (
        <DefinitionList items={m.details.map(([label, value]) => ({ label, value }))} />
      )}
      {m.message && (
        <p className="max-w-prose text-sm/relaxed whitespace-pre-wrap wrap-anywhere">{m.message}</p>
      )}
      {!m.emailed && (
        <p className="flex gap-2 text-sm text-warning">
          <MailWarning className="mt-0.5 size-4 shrink-0" aria-hidden />
          The notification email was not sent
          {m.emailPending ? "; it will be tried again." : "."}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        {m.deleteAfter ? (
          <>
            Kept until <Time at={m.deleteAfter} exact />
          </>
        ) : (
          "No deletion date: delete it by hand when it is no longer needed"
        )}
      </p>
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
            label: "Yes, delete it for good",
          }}
        />
      </div>
    </li>
  );
}
