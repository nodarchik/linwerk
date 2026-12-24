import { Hand } from "lucide-react";
import { CopyButton } from "@/components/admin/copy-button";
import { Disclosure } from "@/components/admin/disclosure";
import { EmptyState } from "@/components/admin/empty-state";
import { Panel } from "@/components/admin/panel";
import { StatusBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import type { Handoff } from "@/lib/growth/types";

/** What the agents asked a person to do about this company. They are answered and closed in the Inbox. */
export function HandoffsPanel({ handoffs }: { handoffs: Handoff[] }) {
  const open = handoffs.some((h) => h.status === "open");
  return (
    <Panel
      title="For a person"
      actions={open && <TextLink href={links.inbox}>Open Inbox</TextLink>}
      flush
    >
      {handoffs.length ? (
        <ul>
          {handoffs.map((h) => (
            <li key={h.id} className="flex flex-col gap-2 border-b px-4 py-3 text-sm last:border-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <StatusBadge kind="handoffKind" value={h.kind} />
                <StatusBadge kind="handoff" value={h.status} />
                <Time
                  at={h.created_at}
                  className="text-xs whitespace-nowrap text-muted-foreground"
                />
              </div>
              <h3 className="font-medium wrap-anywhere">{h.title}</h3>
              {h.status === "open" && h.brief && (
                <p className="max-w-prose whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                  {h.brief}
                </p>
              )}
              {/* A LinkedIn note is copied in the Inbox, which first checks whether it may still be sent. */}
              {h.status === "open" && h.draft && h.kind !== "linkedin_touch" && (
                <Disclosure label="Suggested text">
                  <p className="mb-2 max-w-prose whitespace-pre-wrap wrap-anywhere">{h.draft}</p>
                  <CopyButton text={h.draft} />
                </Disclosure>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Hand}
          title="Nothing to do"
          description="Warm replies, meetings and LinkedIn notes for this company appear here."
        />
      )}
    </Panel>
  );
}
