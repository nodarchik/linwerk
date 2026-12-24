import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Banner } from "@/components/admin/banner";
import { DefinitionList } from "@/components/admin/definition-list";
import { Corrections } from "@/components/admin/inbox/corrections";
import { Conversation, MessageText } from "@/components/admin/inbox/messages";
import { MailLink } from "@/components/admin/inbox/person-line";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { CrumbLabel } from "@/components/admin/shell/crumbs";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { id } from "@/lib/admin/fields";
import { links } from "@/lib/admin/links";
import { requireAdmin } from "@/lib/server/admin-auth";
import { getReply, mayBeInterest, type ReplyDetail } from "@/lib/server/growth/admin/inbox";
import { detailTitle } from "@/lib/server/growth/admin/title";

/** Read once for the title and the page together. */
const load = cache(async (text: string) => {
  const parsed = id.safeParse(text);
  return parsed.success ? getReply(parsed.data) : null;
});

const senderOf = ({ contact, message }: ReplyDetail) =>
  contact?.full_name ?? contact?.email ?? message.from ?? "Unknown sender";

const titleOf = (reply: ReplyDetail) =>
  `${reply.kind === "bounce" ? "Delivery failure for" : "Reply from"} ${senderOf(reply)}`;

export async function generateMetadata({
  params,
}: PageProps<"/admin/inbox/[id]">): Promise<Metadata> {
  const { id: text } = await params;
  return detailTitle("Reply", async () => {
    const reply = await load(text);
    return reply && titleOf(reply);
  });
}

export default async function ReplyPage({ params }: PageProps<"/admin/inbox/[id]">) {
  await requireAdmin(links.inboxView("replies"));
  const reply = await load((await params).id);
  if (!reply) notFound();

  const { message, contact, company } = reply;
  const name = senderOf(reply);
  const bounce = reply.kind === "bounce";

  return (
    <>
      <CrumbLabel>{name}</CrumbLabel>
      <PageHeader
        title={titleOf(reply)}
        description={
          company && <TextLink href={links.company(company.id)}>{company.name}</TextLink>
        }
        actions={<TextLink href={links.inboxView("replies")}>All replies</TextLink>}
      />
      {reply.stopped && (
        <Banner
          tone="warning"
          title={
            contact?.status === "unsubscribed"
              ? "They asked not to be contacted"
              : "They are not to be contacted"
          }
        >
          Nothing more is sent to them by the system.
        </Banner>
      )}
      {reply.todos.length > 0 && (
        <Banner
          tone="info"
          title="There is an open to-do for this person"
          actions={<TextLink href={links.inbox}>Open To do</TextLink>}
        >
          {reply.todos.map((t) => t.title).join("; ")}
        </Banner>
      )}

      <div className="grid items-start gap-3 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
          <Panel title={message.subject || "Message"}>
            <MessageText text={message.text} />
          </Panel>
          {reply.thread.length > 1 && (
            <Panel title="Conversation" description="Oldest first">
              <Conversation messages={reply.thread} who={name} current={message.id} />
            </Panel>
          )}
        </div>
        <Panel title="About this message">
          <DefinitionList
            className="sm:grid-cols-2 lg:grid-cols-1"
            items={[
              {
                label: "Read as",
                value: message.classification ? (
                  <StatusBadge kind="reply" value={message.classification} />
                ) : (
                  <ToneBadge tone="warning">Not read yet</ToneBadge>
                ),
              },
              { label: "In short", value: reply.summary },
              { label: "Received", value: <Time at={message.at} exact /> },
              {
                label: "From",
                value: message.from && <MailLink email={message.from} />,
              },
              { label: "They asked for answers at", value: reply.replyTo },
              { label: "Role", value: contact?.title },
              {
                label: "Person",
                value: contact && <StatusBadge kind="contact" value={contact.status} />,
              },
              {
                label: "Company",
                value: company && <StatusBadge kind="company" value={company.stage} />,
              },
              {
                label: "LinkedIn",
                value: contact?.linkedin_url && (
                  <ExternalLink href={contact.linkedin_url}>Profile</ExternalLink>
                ),
              },
              {
                label: "Come back",
                value:
                  contact?.status === "replied" && contact.next_step_at ? (
                    <Time at={contact.next_step_at} />
                  ) : null,
              },
            ]}
          />
        </Panel>
      </div>

      {contact && (
        <Corrections
          emailId={message.id}
          name={name}
          bounce={bounce}
          status={contact.status}
          classification={message.classification}
          interest={mayBeInterest(reply.kind, message.classification, contact.status)}
          optOut={reply.optOut}
          newAddress={reply.newAddress}
        />
      )}
    </>
  );
}
