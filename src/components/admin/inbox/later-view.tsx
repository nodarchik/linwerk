import { CalendarClock, SearchX } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { parseView, type SearchParams } from "@/lib/admin/view";
import { listComeBacks, type ComeBack } from "@/lib/server/growth/admin/inbox";
import { raiseComeBackAction } from "@/app/(admin)/admin/(panel)/inbox/actions";
import { RowButton } from "./row-action";

/** People who said "not now", the ones whose date has arrived at the top. */
export async function LaterView({ params }: { params: SearchParams }) {
  const view = parseView(params, { filters: { view: ["later"] } });
  const { rows, total } = await listComeBacks(view);

  return (
    <>
      <FilterBar search="Search person or company" />
      <Panel
        flush
        title="Come back later"
        description="People who said not now. On the day they named, the system puts them in To do; you can also do it here."
      >
        {rows.length ? (
          <ul>
            {rows.map((r) => (
              <Row key={r.contactId} row={r} />
            ))}
          </ul>
        ) : view.q ? (
          <EmptyState
            icon={SearchX}
            title="No one matches"
            description="Try another name or company."
            action={<TextLink href={links.inboxView("later")}>Show everyone</TextLink>}
          />
        ) : (
          <EmptyState
            icon={CalendarClock}
            title="No one to come back to"
            description="When someone answers not now, the date they named is kept here."
          />
        )}
        <Pager path={links.inbox} view={view} total={total} />
      </Panel>
    </>
  );
}

function Row({ row: r }: { row: ComeBack }) {
  return (
    <li className="flex flex-col gap-3 border-b px-4 py-4 last:border-0 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="font-semibold wrap-anywhere">{r.name}</h3>
          {r.title && <span className="text-muted-foreground">{r.title}</span>}
          <TextLink href={links.company(r.companyId)} className="wrap-anywhere">
            {r.companyName}
          </TextLink>
          {r.due && <ToneBadge tone="warning">Due</ToneBadge>}
          {r.stopped && <ToneBadge tone="danger">Do not contact</ToneBadge>}
        </div>
        {r.said && (
          <p className="max-w-prose text-muted-foreground wrap-anywhere">
            {r.said}
            {r.saidAt && (
              <>
                {" "}
                <Time at={r.saidAt} className="text-xs whitespace-nowrap" />
              </>
            )}
          </p>
        )}
        <p>
          Come back date: <Time at={r.date} className="font-medium whitespace-nowrap" />
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 sm:flex-col sm:items-end">
        {r.due && r.open && (
          <TextLink href={links.inbox} className="text-sm">
            Already in To do
          </TextLink>
        )}
        {r.due && !r.open && !r.stopped && (
          <RowButton
            action={raiseComeBackAction}
            hidden={{ id: r.contactId }}
            label={`Add to To do: ${r.name}`}
          >
            Add to To do
          </RowButton>
        )}
        {r.emailId !== null && (
          <TextLink href={`${links.inbox}/${r.emailId}`} className="text-sm">
            Open the reply
          </TextLink>
        )}
      </div>
    </li>
  );
}
