import { Ban, CalendarClock, CheckCheck, CircleX, Send, ShieldCheck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Banner } from "@/components/admin/banner";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar, type FilterChoice } from "@/components/admin/filter-bar";
import { DraftCard } from "@/components/admin/outreach/draft-card";
import { DraftSelection } from "@/components/admin/outreach/draft-selection";
import { EmailRow } from "@/components/admin/outreach/email-row";
import { SendingBanners, SendingLine, SendingSection } from "@/components/admin/outreach/sending";
import { WHEN_PREPARED, whenPrepared } from "@/components/admin/outreach/words";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { ViewTabs } from "@/components/admin/view-tabs";
import { links } from "@/lib/admin/links";
import { parseView, viewHref } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  countViews,
  describeDrafts,
  EMAIL_FILTERS,
  findEmails,
  heldEmails,
  packRefs,
  refOf,
  sendingState,
  variantResults,
  viewOf,
  VIEWS,
  type OutreachView,
} from "@/lib/server/growth/admin/emails";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { MAX_UNDECIDED, waitingForDecision } from "@/lib/server/growth/store/emails";

export const metadata: Metadata = { title: "Outreach" };
/** Asking again and "Research this company" start a run, which goes on after the answer and takes minutes. */
export const maxDuration = 800;

const PATH = links.outreach;

const LABELS: Record<OutreachView, string> = {
  approval: "Needs approval",
  scheduled: "Scheduled",
  sent: "Sent",
  blocked: "Blocked",
  failed: "Failed",
  rejected: "Rejected",
};

const EMPTY: Record<
  OutreachView,
  { icon: LucideIcon; title: string; description: string; action?: ReactNode }
> = {
  approval: {
    icon: CheckCheck,
    title: "Nothing to decide",
    description: WHEN_PREPARED.timetable,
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
  const [{ rows, total }, counts, state, variants, undecided] = await Promise.all([
    findEmails(view),
    countViews(),
    sendingState(settings),
    variantResults(),
    which === "approval" ? waitingForDecision() : null,
  ]);
  const [drafts, held] = await Promise.all([
    cards ? describeDrafts(rows, settings) : [],
    heldEmails(rows, settings),
  ]);
  const filters = FILTERS[which] ?? [TOUCH_FILTER];
  const narrowed = Boolean(view.q) || filters.some((f) => f.name in view.params);
  const prepared = whenPrepared(settings);
  const empty = { ...EMPTY[which] };
  if (which === "approval") {
    empty.description = WHEN_PREPARED[prepared];
    if (prepared === "off")
      empty.action = (
        <TextLink href={links.settingsSection("agents")}>Open Settings, Agents</TextLink>
      );
  }
  const pager = <Pager path={PATH} view={view} total={total} />;

  return (
    <>
      <PageHeader
        title="Outreach"
        description={
          <>
            First emails and follow-ups are researched first. Every message waits here for your
            decision.
            <SendingLine state={state} />
          </>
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
      {prepared === "timetable" &&
        undecided &&
        undecided.emails + undecided.notes >= MAX_UNDECIDED && (
          <Banner
            tone="info"
            title={`${MAX_UNDECIDED} or more messages wait for you, so no new one is prepared by itself until you have decided about some.`}
            actions={
              undecided.notes > 0 && (
                <TextLink href={links.inbox}>LinkedIn notes are in the Inbox</TextLink>
              )
            }
          />
        )}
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
            <EmptyState {...empty} />
          )}
          {pager}
        </Panel>
      ) : cards ? (
        <DraftSelection drafts={drafts.map((d) => packRefs([refOf(d.email)]))}>
          <ul aria-label={LABELS[which]} className="flex flex-col gap-4">
            {drafts.map((d) => (
              <li key={d.email.id} id={`email-${d.email.id}`}>
                <DraftCard draft={d} settings={settings} />
              </li>
            ))}
          </ul>
          {total > view.perPage && <Panel flush>{pager}</Panel>}
        </DraftSelection>
      ) : (
        <Panel flush>
          <ul aria-label={LABELS[which]}>
            {rows.map((item) => (
              <EmailRow
                key={item.email.id}
                item={item}
                settings={settings}
                held={held.get(item.email.id) ?? null}
              />
            ))}
          </ul>
          {pager}
        </Panel>
      )}
      <SendingSection state={state} settings={settings} variants={variants} />
    </>
  );
}
