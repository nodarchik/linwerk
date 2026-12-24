import { Ban, CalendarClock, CheckCheck, CircleX, Send, ShieldCheck } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar, type FilterChoice } from "@/components/admin/filter-bar";
import { TextField } from "@/components/admin/form-fields";
import { DraftCard } from "@/components/admin/outreach/draft-card";
import { DraftSelection } from "@/components/admin/outreach/draft-selection";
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
  countViews,
  describeDrafts,
  EMAIL_FILTERS,
  findEmails,
  heldBack,
  heldEmails,
  lineOnUnread,
  packRefs,
  refOf,
  sendingState,
  togetherDrafts,
  variantResults,
  viewOf,
  VIEWS,
  type OutreachView,
  type Together,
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
  const [{ rows, total }, counts, together, state, variants] = await Promise.all([
    findEmails(view),
    countViews(),
    which === "approval" ? togetherDrafts(view, settings) : null,
    sendingState(settings),
    variantResults(),
  ]);
  const [drafts, held] = await Promise.all([
    cards ? describeDrafts(rows, settings) : [],
    heldEmails(rows, settings),
  ]);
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
          together !== null &&
          together.drafts.length > 0 && (
            <ApproveTogether
              {...together}
              total={total}
              hold={heldBack(settings, false, true)}
              line={lineOnUnread(settings)}
            />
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

function ApproveTogether({
  drafts,
  toRead,
  total,
  hold,
  line,
}: Together & {
  total: number;
  hold: string | null;
  /** The line about the AI assistant that is added, or null when the settings leave it out. */
  line: string | null;
}) {
  const many = plural(drafts.length, "draft", "drafts");
  const rest = total - drafts.length - toRead;
  return (
    <ConfirmAction
      action={approveCleanAction}
      hidden={{ drafts: packRefs(drafts) }}
      size="default"
      variant="outline"
      trigger={
        <>
          <CheckCheck aria-hidden />
          Approve {plural(drafts.length, "clean draft", "clean drafts")} unread
        </>
      }
      confirm={{
        title: `Approve ${many} that nobody has read?`,
        description: (
          <div className="flex flex-col gap-2">
            <p>
              They passed every check without a warning, but the checks do not judge whether an
              email makes sense to the person who gets it.{" "}
              {hold ?? "They go out in the recipients' working hours, within the daily limits."}
            </p>
            {line && <p>Because nobody read them, each starts with this line: “{line}”</p>}
            {toRead > 0 && (
              <p>
                {plural(toRead, "clean draft is", "clean drafts are")} left out, because the rule
                for the recipient&apos;s country asks a person to read each one.
              </p>
            )}
            {rest > 0 && (
              <p>
                {plural(rest, "more stays", "more stay")} for you to read as well: with a warning,
                with something to correct, an answer to a reply, or for somebody who may not be
                written to.
              </p>
            )}
          </div>
        ),
        label: `Approve ${many}`,
      }}
    >
      <TextField
        name="typed"
        label={`Type ${drafts.length} to confirm that ${drafts.length === 1 ? "it goes" : "they go"} out unread`}
        inputMode="numeric"
        autoComplete="off"
        required
        maxLength={5}
      />
    </ConfirmAction>
  );
}
