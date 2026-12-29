import { FileText, MessagesSquare } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { AskBox } from "@/components/admin/reports/ask-box";
import { ReportBody } from "@/components/admin/reports/report-body";
import { Reasons, WriteToday } from "@/components/admin/reports/report-buttons";
import { Waiting } from "@/components/admin/reports/waiting";
import { ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { parseView } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  findReports,
  latestMorningReport,
  REPORT_FILTERS,
  todaysReport,
  whyNoChief,
  type ReportLine,
} from "@/lib/server/growth/admin/reports";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { askAction, writeTodayAction } from "./actions";

export const metadata: Metadata = { title: "Reports" };
/** A question or a report asked for here is worked on after the response (see actions.ts). */
export const maxDuration = 300;

const PATH = links.reports;

export default async function ReportsPage({ searchParams }: PageProps<"/admin/reports">) {
  await requireAdmin(PATH);
  const view = parseView(await searchParams, { filters: REPORT_FILTERS, perPage: 15 });
  const narrowed = Boolean(view.q || view.filters.kind);
  const settings = await panelSettings();
  const [latest, today, why] = await Promise.all([
    latestMorningReport(),
    todaysReport(settings),
    whyNoChief(),
  ]);
  // The one shown in full is not listed again, unless the person is searching.
  const { rows, total } = await findReports(view, narrowed ? null : (latest?.id ?? null));
  const hour = `${String(settings.report.hour).padStart(2, "0")}:00`;
  // A job that waits while nothing may run is not being written: say why instead.
  const writing = !today.written && (today.job === "running" || (today.job !== null && !why));
  const writeToday = !today.written && !writing && (
    <WriteToday action={writeTodayAction} blocked={why !== null} />
  );

  return (
    <>
      <PageHeader
        title="Reports"
        description="What the agents did, written every morning, and answers to your questions about it."
      />

      {writing && (
        <Panel>
          <Waiting
            title="Writing today's report"
            description="It can take a few minutes, or longer while the agents are busy or today's model budget is used up. It appears here by itself."
            minutes={8}
          />
        </Panel>
      )}

      <div className="grid items-start gap-3 lg:grid-cols-3">
        <Panel
          className="lg:col-span-2"
          title="Latest morning report"
          description={latest && <Time at={latest.created_at} />}
          actions={latest && <TextLink href={links.report(latest.id)}>Open</TextLink>}
        >
          {latest ? (
            <div className="flex flex-col gap-3">
              <p className="font-medium wrap-anywhere">{latest.title}</p>
              <ReportBody report={latest} />
              {writeToday && (
                <div className="flex flex-col items-start gap-1.5 border-t pt-3">
                  <p className="text-sm text-muted-foreground">
                    Today&apos;s report is not written yet.
                  </p>
                  {writeToday}
                  <Reasons reasons={[why]} />
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              icon={FileText}
              title="No report yet"
              description={`The chief of staff writes one every morning at ${hour}.`}
              action={
                writeToday && (
                  <>
                    {writeToday}
                    <Reasons reasons={[why]} />
                  </>
                )
              }
            />
          )}
        </Panel>
        <Panel
          title="Ask the chief of staff"
          description="About anything the agents did or found. The answer usually takes about a minute, and longer while the agents are busy. While today's model budget is used up, you may get no answer before 00:00 UTC."
        >
          <div className="flex flex-col gap-3">
            {why && <p className="text-sm text-warning">Questions cannot be asked now: {why}.</p>}
            <AskBox action={askAction} disabled={why !== null} />
          </div>
        </Panel>
      </div>

      <section aria-labelledby="earlier" className="flex flex-col gap-3">
        <h2 id="earlier" className="text-sm font-semibold">
          Earlier reports and questions
        </h2>
        <FilterBar
          search="Search reports and questions"
          filters={[
            {
              name: "kind",
              label: "Kind",
              options: [
                { value: "daily", label: "Morning reports" },
                { value: "ask", label: "Questions" },
              ],
            },
          ]}
        />
        <Panel flush>
          {rows.length ? (
            <ul>
              {rows.map((r) => (
                <ReportRow key={r.id} report={r} />
              ))}
            </ul>
          ) : narrowed || view.page > 1 ? (
            <EmptyState
              icon={MessagesSquare}
              title="Nothing matches"
              description="Try other words, or show everything."
              action={<TextLink href={PATH}>Show all</TextLink>}
            />
          ) : (
            <EmptyState
              icon={MessagesSquare}
              title="Nothing earlier yet"
              description="Every morning report and every answer to your questions is kept here."
            />
          )}
          <Pager path={PATH} view={view} total={total} />
        </Panel>
      </section>
    </>
  );
}

function ReportRow({ report: r }: { report: ReportLine }) {
  return (
    <li className="flex flex-col gap-1 border-b px-4 py-3 text-sm last:border-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <TextLink href={links.report(r.id)} className="min-w-0 font-medium wrap-anywhere">
          {r.title}
        </TextLink>
        <ToneBadge>{r.kind === "daily" ? "Morning report" : "Question"}</ToneBadge>
        {!r.answered && <ToneBadge tone="info">Waiting for an answer</ToneBadge>}
        <Time at={r.created_at} className="whitespace-nowrap text-muted-foreground sm:ml-auto" />
      </div>
      {r.question && r.question !== r.title && (
        <p className="line-clamp-2 text-muted-foreground wrap-anywhere">You asked: {r.question}</p>
      )}
    </li>
  );
}
