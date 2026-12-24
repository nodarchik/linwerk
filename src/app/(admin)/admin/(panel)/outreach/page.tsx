import { Ban, CalendarClock, CheckCheck, CircleX, Send, ShieldCheck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar, type FilterChoice } from "@/components/admin/filter-bar";
import { DraftCard } from "@/components/admin/outreach/draft-card";
import { EmailRow } from "@/components/admin/outreach/email-row";
import { SendingBanners, SendingLine, SendingSection } from "@/components/admin/outreach/sending";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { ViewTabs } from "@/components/admin/view-tabs";
import { plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { parseView, viewHref } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  cleanDrafts,
  countViews,
  describeDrafts,
  EMAIL_FILTERS,
  findEmails,
  heldBack,
  sendingState,
  variantResults,
  viewOf,
  VIEWS,
  type DraftRef,
  type OutreachView,
} from "@/lib/server/growth/admin/emails";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { approveCleanAction } from "./actions";

export const metadata: Metadata = { title: "Outreach" };
/** Approving many drafts checks each recipient again, one after the other. */
export const maxDuration = 60;

const PATH = links.outreach;

const LABELS: Record<OutreachView, string> = {
  approval: "Needs approval",
  scheduled: "Scheduled",
  sent: "Sent",
  blocked: "Blocked",
  failed: "Failed",
  rejected: "Rejected",
};

const EMPTY: Record<OutreachView, { icon: LucideIcon; title: string; description: string }> = {
  approval: {
    icon: CheckCheck,
    title: "Nothing needs approval",
    description:
      "The outreach agent writes drafts on weekdays at 07:00, 11:00 and 15:00. The inbox agent adds an answer when a reply arrives.",
  },
  scheduled: {
    icon: CalendarClock,
    title: "Nothing is scheduled",
    description: "Emails you approve wait here until the recipient's working hours.",
  },
  sent: {
    icon: Send,
    title: "Nothing has been sent",
    description: "Emails appear here once they have left, with what became of them.",
  },
  blocked: {
    icon: ShieldCheck,
    title: "Nothing is blocked",
    description: "Drafts that break a rule stop here until you fix or discard them.",
  },
  failed: {
    icon: CircleX,
    title: "No email failed",
    description: "Emails the mail server would not take appear here with its reason.",
  },
  rejected: {
    icon: Ban,
    title: "Nothing has been rejected",
    description: "Drafts you reject and emails that were withdrawn stay here with the reason.",
  },
};

const TOUCH_FILTER: FilterChoice = {
  name: "touch",
  label: "Type",
  options: [
    { value: "first", label: "First email" },
    { value: "follow-up", label: "Follow-up" },
    { value: "answer", label: "Answer to a reply" },
  ],
};
const FILTERS: Partial<Record<OutreachView, FilterChoice[]>> = {
  approval: [
    TOUCH_FILTER,
    {
      name: "check",
      label: "Checks",
      options: [
        { value: "clean", label: "No warnings" },
        { value: "warnings", label: "With warnings" },
      ],
    },
  ],
  sent: [
    TOUCH_FILTER,
    {
      name: "result",
      label: "Result",
      options: [
        { value: "replied", label: "Replied" },
        { value: "bounced", label: "Bounced" },
        { value: "rehearsal", label: "Dry run" },
      ],
    },
  ],
};

export default async function OutreachPage({ searchParams }: PageProps<"/admin/outreach">) {
  await requireAdmin(PATH);
  const params = await searchParams;
  const which = viewOf(parseView(params, { filters: EMAIL_FILTERS }));
  const cards = which === "approval" || which === "blocked";
  const view = parseView(params, { filters: EMAIL_FILTERS, perPage: cards ? 10 : 25 });
  const settings = await panelSettings();
  const [{ rows, total }, counts, clean, state, variants] = await Promise.all([
    findEmails(view),
    countViews(),
    which === "approval" ? cleanDrafts(view, settings) : [],
    sendingState(settings),
    variantResults(),
  ]);
  const drafts = cards ? await describeDrafts(rows, settings) : [];
  const filters = FILTERS[which] ?? [TOUCH_FILTER];
  const narrowed = Boolean(view.q) || filters.some((f) => f.name in view.params);
  const pager = <Pager path={PATH} view={view} total={total} />;

  return (
    <>
      <PageHeader
        title="Outreach"
        description={
          <>
            Every email the agents want to send waits here for your decision.
            <SendingLine state={state} />
          </>
        }
        actions={
          clean.length > 0 && (
            <ApproveClean drafts={clean} total={total} hold={heldBack(settings, false, true)} />
          )
        }
      />
      <SendingBanners state={state} />
      <ViewTabs
        label="Emails"
        current={which}
        tabs={VIEWS.map((v) => ({
          value: v,
          label: LABELS[v],
          // The search and the type go along; the other filters belong to one view.
          href: viewHref(PATH, view.params, {
            view: v === "approval" ? null : v,
            check: null,
            result: null,
          }),
          count: counts[v],
        }))}
      />
      <FilterBar search="Search name or subject" filters={filters} />
      {!rows.length ? (
        <Panel flush>
          {narrowed ? (
            <EmptyState
              icon={EMPTY[which].icon}
              title="No email matches"
              description="Try other words or another filter."
              action={
                <TextLink href={viewHref(PATH, {}, { view: which === "approval" ? null : which })}>
                  Clear the filters
                </TextLink>
              }
            />
          ) : (
            <EmptyState {...EMPTY[which]} />
          )}
          {pager}
        </Panel>
      ) : cards ? (
        <>
          <ul aria-label={LABELS[which]} className="flex flex-col gap-4">
            {drafts.map((d) => (
              <li key={d.email.id} id={`email-${d.email.id}`}>
                <DraftCard draft={d} settings={settings} />
              </li>
            ))}
          </ul>
          {total > view.perPage && <Panel flush>{pager}</Panel>}
        </>
      ) : (
        <Panel flush>
          <ul aria-label={LABELS[which]}>
            {rows.map((item) => (
              <EmailRow key={item.email.id} item={item} settings={settings} />
            ))}
          </ul>
          {pager}
        </Panel>
      )}
      <SendingSection state={state} settings={settings} variants={variants} />
    </>
  );
}

function ApproveClean({
  drafts,
  total,
  hold,
}: {
  drafts: DraftRef[];
  total: number;
  hold: string | null;
}) {
  const left = total - drafts.length;
  return (
    <ConfirmAction
      action={approveCleanAction}
      hidden={{ drafts: drafts.map((d) => `${d.id}:${d.key}`).join(",") }}
      size="default"
      trigger={
        <>
          <CheckCheck aria-hidden />
          Approve {plural(drafts.length, "clean draft", "clean drafts")}
        </>
      }
      confirm={{
        title: `Approve ${plural(drafts.length, "draft", "drafts")} without reading each?`,
        description: (
          <>
            <p>
              They passed every check without a warning.{" "}
              {hold ?? "They go out in the recipients' working hours, within the daily limits."}
            </p>
            {left > 0 && (
              <p className="mt-2">
                {plural(left, "draft stays", "drafts stay")} for you to read: with a warning, an
                answer to a reply, a country whose rules want each email judged, or a recipient who
                may not be written to.
              </p>
            )}
          </>
        ),
        label: `Approve ${plural(drafts.length, "draft", "drafts")}`,
      }}
    />
  );
}
