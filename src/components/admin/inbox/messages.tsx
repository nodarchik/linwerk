import type { ReactNode } from "react";
import { Disclosure } from "@/components/admin/disclosure";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { EmailStatus } from "@/lib/growth/types";
import type { Message } from "@/lib/server/growth/admin/inbox";
import { cn } from "@/lib/utils";

/** The view of Outreach an outgoing email is in, by its status. A cancelled one is in none. */
const IN_OUTREACH: Partial<Record<EmailStatus, string>> = {
  draft: links.outreach,
  pending_approval: links.outreach,
  approved: links.outreachView("scheduled"),
  sending: links.outreachView("sent"),
  sent: links.outreachView("sent"),
  bounced: links.outreachView("sent"),
  blocked: links.outreachView("blocked"),
  failed: links.outreachView("failed"),
  rejected: links.outreachView("rejected"),
};

/** Where an outgoing email stands, when that is not simply "sent". */
function State({ message }: { message: Message }) {
  if (message.rehearsed) return <ToneBadge tone="info">Dry run, never left</ToneBadge>;
  if (message.status === "sent") return null;
  return <StatusBadge kind="email" value={message.status} />;
}

/** The text of a reply or an email, as plain text. `clamp` keeps a long one from pushing the next item off screen. */
export function MessageText({
  text,
  clamp = false,
  label,
  className,
}: {
  text: string;
  clamp?: boolean;
  /** Names the scrolling area for screen readers. */
  label?: string;
  className?: string;
}) {
  const long = clamp && text.length > 700;
  return (
    <p
      className={cn(
        "max-w-prose text-sm/relaxed whitespace-pre-wrap wrap-anywhere",
        long &&
          "max-h-60 overflow-y-auto rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
      // A scrolling area must be reachable with the keyboard.
      {...(long ? { tabIndex: 0, role: "region", "aria-label": label ?? "Message" } : {})}
    >
      {text || <span className="text-muted-foreground">The message has no text.</span>}
    </p>
  );
}

/** Every message to and from one person, oldest first. */
export function Conversation({
  messages,
  who,
  current,
}: {
  messages: Message[];
  /** The other side's name. */
  who: string;
  /** The message the page is about. */
  current?: number;
}) {
  return (
    <ol className="flex flex-col gap-4">
      {messages.map((m) => (
        <li
          key={m.id}
          aria-current={m.id === current ? "true" : undefined}
          className={cn(
            "border-l-2 pl-3",
            m.id === current ? "border-foreground" : "border-border",
          )}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{m.out ? "Linwerk" : who}</span>
            <Time at={m.at} />
            {m.out && <State message={m} />}
            {m.out && m.status !== "sent" && <OutreachLink message={m} />}
          </div>
          {m.subject && <p className="mt-1 text-sm font-medium wrap-anywhere">{m.subject}</p>}
          <MessageText text={m.text} className="mt-1" />
        </li>
      ))}
    </ol>
  );
}

/** The link to where an email is approved, sent or looked into: Outreach, never here. */
function OutreachLink({ message, children }: { message: Message; children?: ReactNode }) {
  const href = IN_OUTREACH[message.status];
  if (!href) return null;
  return <TextLink href={href}>{children ?? "Open in Outreach"}</TextLink>;
}

/** The answer written to a reply, and where it stands. It is approved in Outreach, not here. */
export function Answer({ message }: { message: Message }) {
  const gone = message.status === "sent" && !message.rehearsed;
  const waiting = message.status === "pending_approval" || message.status === "draft";
  return (
    <section className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="text-xs font-medium text-muted-foreground">
          {gone
            ? "Our answer"
            : message.status === "blocked"
              ? "Blocked draft"
              : "Suggested answer"}
        </h4>
        {gone ? (
          <span className="text-xs text-muted-foreground">
            sent <Time at={message.at} />
          </span>
        ) : (
          <State message={message} />
        )}
      </div>
      <MessageText
        text={message.text}
        clamp
        label="The answer"
        className="border-l-2 border-border pl-3 text-muted-foreground"
      />
      <p className="text-sm">
        <OutreachLink message={message}>
          {waiting
            ? "Review it in Outreach"
            : message.status === "blocked"
              ? "See what stopped it in Outreach"
              : "See it in Outreach"}
        </OutreachLink>
      </p>
    </section>
  );
}

/** A `details` with the whole conversation, closed until asked for. */
export function ConversationToggle({ messages, who }: { messages: Message[]; who: string }) {
  return (
    <Disclosure label={`Whole conversation, ${plural(messages.length, "message", "messages")}`}>
      <Conversation messages={messages} who={who} />
    </Disclosure>
  );
}
