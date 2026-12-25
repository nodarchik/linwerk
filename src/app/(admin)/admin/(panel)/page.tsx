import type { Metadata } from "next";
import { CheckCheck, FileText, History, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AgentBadge } from "@/components/admin/agent-badge";
import { Banner } from "@/components/admin/banner";
import { BarList } from "@/components/admin/bar-list";
import { DayChart } from "@/components/admin/day-chart";
import { EmptyState } from "@/components/admin/empty-state";
import { Meter } from "@/components/admin/meter";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { ReportBody } from "@/components/admin/reports/report-body";
import { StatGrid, StatTile } from "@/components/admin/stat-tile";
import { StatusBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { Timeline } from "@/components/admin/timeline";
import { ViewSwitch } from "@/components/admin/view-tabs";
import { count, percent, plural, usd } from "@/lib/admin/format";
import { idFrom, links, messageOr } from "@/lib/admin/links";
import { runState, statusOf } from "@/lib/admin/status";
import { parseView, viewHref } from "@/lib/admin/view";
import type { CompanyStage } from "@/lib/growth/types";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  DAY_CHOICES,
  overview,
  type AgentLine,
  type Need,
  type Overview,
} from "@/lib/server/growth/admin/overview";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Overview" };

/** The stages of a company that is still in play, in order; lost and disqualified are named under the bars. */
const OPEN_STAGES: CompanyStage[] = ["new", "qualified", "contacted", "engaged", "meeting", "won"];

export default async function OverviewPage({ searchParams }: PageProps<"/admin">) {
  await requireAdmin(messageOr(links.overview, await searchParams));
  const params = await searchParams;
  // The address of a message in emails that were sent before the panel had pages. It has to go on working.
  const message = idFrom(params.m);
  if (message) redirect(links.message(message));
  const view = parseView(params, { filters: { days: ["30"] } });
  const days = view.filters.days ? 30 : 7;
  const settings = await panelSettings();
  const data = await overview(settings, days);
  const before = `the ${days} days before`;

  return (
    <>
      <PageHeader title="Overview" />

      <Needs needs={data.needs} />

      <section aria-labelledby="numbers" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="numbers" className="text-sm font-semibold">
            Last {days} days
          </h2>
          <ViewSwitch
            label="Period"
            current={String(days)}
            options={DAY_CHOICES.map((d) => ({
              value: String(d),
              label: `${d} days`,
              href: viewHref(links.overview, {}, { days: d === 7 ? null : d }),
            }))}
          />
        </div>
        <Numbers data={data} before={before} />
        <div className="grid gap-3 lg:grid-cols-3">
          <Panel title="Emails sent and replies, per day" className="lg:col-span-2">
            <DayChart
              label="Emails sent and replies per day"
              data={data.daily.map(({ day, sent, replies }) => ({ day, sent, replies }))}
              series={[
                { key: "sent", label: "Emails sent" },
                { key: "replies", label: "Replies" },
              ]}
            />
          </Panel>
          <Stages stages={data.stages} />
        </div>
      </section>

      <Agents data={data} />

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title="Morning report"
          description={data.report && <Time at={data.report.created_at} />}
          actions={
            data.report && <TextLink href={links.report(data.report.id)}>Read all of it</TextLink>
          }
        >
          {data.report ? (
            <ReportBody report={data.report} limit={6} />
          ) : (
            <EmptyState
              icon={FileText}
              title="No report yet"
              description={`The chief of staff writes one every morning at ${String(settings.report.hour).padStart(2, "0")}:00.`}
            />
          )}
        </Panel>
        <Panel title="Recent activity" flush>
          {data.activity.length ? (
            <div className="px-4">
              <Timeline items={data.activity} />
            </div>
          ) : (
            <EmptyState
              icon={History}
              title="Nothing has happened yet"
              description="Companies found, emails sent, replies and published pieces appear here."
            />
          )}
        </Panel>
      </div>
    </>
  );
}

function Needs({ needs }: { needs: Need[] }) {
  return (
    <Panel title="Needs you today" flush>
      {needs.length ? (
        <ul className="grid overflow-hidden sm:grid-cols-2 lg:grid-cols-3">
          {needs.map((n) => (
            <li key={n.key} className="-mr-px -mb-px border-r border-b">
              <Link
                href={n.href}
                className="flex h-full items-start gap-3 px-4 py-3 outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
              >
                <span
                  className={cn(
                    "min-w-8 text-2xl leading-none font-semibold tracking-tight",
                    n.problem && "text-destructive",
                  )}
                >
                  {n.state ? (
                    <TriangleAlert aria-hidden="true" className="size-6" />
                  ) : (
                    count(n.count)
                  )}
                </span>
                <span className="min-w-0 text-sm">
                  <span className="block font-medium">{n.label}</span>
                  <span className="block text-muted-foreground wrap-anywhere">{n.hint}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={CheckCheck}
          title="Nothing is waiting for you"
          description="Drafts to approve, replies to answer and failures appear here."
        />
      )}
    </Panel>
  );
}

function Numbers({ data, before }: { data: Overview; before: string }) {
  const { now, before: then, budget, enquiries } = data;
  const spent = `${usd(budget.spent)} of ${usd(budget.limit)}`;
  return (
    <StatGrid>
      <StatTile
        label="Companies found"
        value={now.companies}
        before={then.companies}
        beforeLabel={before}
      />
      <StatTile
        label="Emails sent"
        value={now.sent}
        before={then.sent}
        beforeLabel={before}
        better="neither"
        hint={data.rehearsed > 0 && `${count(data.rehearsed)} of them in a dry run`}
      />
      <StatTile
        label="People who replied"
        value={now.replied}
        before={then.replied}
        beforeLabel={before}
        hint={
          now.contacted > 0 &&
          `${percent(now.replied, now.contacted)} of the ${count(now.contacted)} written to`
        }
      />
      <StatTile
        label="Positive replies"
        value={now.positive}
        before={then.positive}
        beforeLabel={before}
      />
      <StatTile
        label="Website enquiries"
        value={enquiries.now}
        before={enquiries.before}
        beforeLabel={before}
        hint="Without job applications"
      />
      <StatTile label="Meetings" value={now.meetings} before={then.meetings} beforeLabel={before} />
      <StatTile
        label="Content published"
        value={now.blog + now.linkedin}
        before={then.blog + then.linkedin}
        beforeLabel={before}
        hint={`${plural(now.blog, "article", "articles")}, ${plural(now.linkedin, "post", "posts")}`}
      />
      <StatTile
        label="Model spend"
        value={now.spend}
        unit="usd"
        before={then.spend}
        beforeLabel={before}
        better="neither"
        hint={`Today: ${spent}, since midnight UTC`}
      >
        <Meter value={budget.spent} max={budget.limit} label={`${spent}, the daily budget`} />
      </StatTile>
    </StatGrid>
  );
}

function Stages({ stages }: { stages: Overview["stages"] }) {
  const total = Object.values(stages).reduce((sum, n) => sum + n, 0);
  const out = (["lost", "disqualified"] as const).filter((s) => stages[s]);
  return (
    <Panel
      title="Companies by stage"
      description={total > 0 && "Where every company stands now"}
      actions={total > 0 && <TextLink href={links.pipeline}>Pipeline</TextLink>}
    >
      {total ? (
        <>
          <BarList
            label="Companies by stage"
            items={OPEN_STAGES.map((stage) => ({
              key: stage,
              label: statusOf("company", stage).label,
              value: stages[stage] ?? 0,
              href: links.stage(stage),
            }))}
          />
          {out.length > 0 && (
            <p className="mt-3 border-t pt-3 text-sm text-muted-foreground">
              Out:{" "}
              {out
                .map((s) => `${count(stages[s])} ${statusOf("company", s).label.toLowerCase()}`)
                .join(", ")}
            </p>
          )}
        </>
      ) : (
        <EmptyState
          title="No companies yet"
          description="The scout adds companies when it runs. You can also import the starter list."
          action={<TextLink href={links.pipeline}>Open Pipeline</TextLink>}
        />
      )}
    </Panel>
  );
}

function Agents({ data }: { data: Overview }) {
  return (
    <section aria-labelledby="agents" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="agents" className="text-sm font-semibold">
          Agents
        </h2>
        <p className="text-sm text-muted-foreground">
          {data.standstill ? (
            <>Standing still: {data.standstill}</>
          ) : data.lastTick ? (
            <>
              Scheduler last called <Time at={data.lastTick} />
            </>
          ) : null}
        </p>
      </div>
      {!data.standstill && data.budget.usedUp && (
        <Banner
          tone="warning"
          title="Today's model budget is used up"
          actions={<TextLink href={links.settings}>Change the budget</TextLink>}
        >
          Agents start no new run until <Time at={data.budget.resetsAt} />.
        </Banner>
      )}
      {!data.standstill && data.tickLate && (
        <Banner
          tone="warning"
          title={
            data.lastTick ? "The scheduler has stopped calling" : "The scheduler has never called"
          }
          actions={<TextLink href={links.settingsSection("health")}>Check the setup</TextLink>}
        >
          It should call every five minutes. Until it does, no agent runs on its own and no mail is
          read or sent.
        </Banner>
      )}
      <ul className="grid overflow-hidden rounded-lg border bg-card sm:grid-cols-2 lg:grid-cols-3">
        {data.agents.map((line) => (
          <li key={line.agent} className="-mr-px -mb-px border-r border-b">
            <AgentCell
              line={line}
              still={data.standstill !== null}
              heldUntil={data.budget.usedUp ? data.budget.resetsAt : null}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function AgentCell({
  line,
  still,
  heldUntil,
}: {
  line: AgentLine;
  still: boolean;
  /** The day's budget is used up: nothing starts before this, whatever the timetable says. */
  heldUntil: Date | null;
}) {
  const { agent, enabled, last, next } = line;
  return (
    <Link
      href={links.agent(agent)}
      className="flex h-full flex-col gap-2 p-4 outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
    >
      <span className="flex items-center justify-between gap-2">
        <AgentBadge agent={agent} />
        {last && <StatusBadge kind="run" value={runState(last)} />}
      </span>
      <span className="text-sm text-muted-foreground">
        {last ? (
          <>
            Last run <Time at={last.started_at} />
          </>
        ) : (
          "Has not run yet"
        )}
        {" · "}
        {!enabled ? (
          "switched off"
        ) : heldUntil && !still && (!next || next < heldUntil) ? (
          <>
            waits for the budget until <Time at={heldUntil} />
          </>
        ) : next ? (
          <>
            next <Time at={next} />
            {still && " (paused)"}
          </>
        ) : agent === "inbox" ? (
          "runs when a reply arrives"
        ) : (
          "nothing planned"
        )}
      </span>
    </Link>
  );
}
