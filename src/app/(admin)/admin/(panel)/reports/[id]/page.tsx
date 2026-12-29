import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { DefinitionList } from "@/components/admin/definition-list";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { EmailToTeam, Reasons, WriteToday } from "@/components/admin/reports/report-buttons";
import { ReportBody } from "@/components/admin/reports/report-body";
import { Waiting } from "@/components/admin/reports/waiting";
import { CrumbLabel } from "@/components/admin/shell/crumbs";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { count, dayLabel, localDay, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Report } from "@/lib/growth/types";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  answerProgress,
  todaysReport,
  whyNoChief,
  whyNoTeamEmail,
  type WaitingAnswer,
} from "@/lib/server/growth/admin/reports";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { detailTitle } from "@/lib/server/growth/admin/title";
import { stoppedBy } from "@/lib/server/growth/orchestrator/runner";
import { getReport } from "@/lib/server/growth/store/reports";
import { emailReportAction, writeTodayAction } from "../actions";

/** Read once for the title and the page together. */
const load = cache(async (id: string) => (/^\d{1,9}$/.test(id) ? getReport(Number(id)) : null));

export async function generateMetadata({
  params,
}: PageProps<"/admin/reports/[id]">): Promise<Metadata> {
  const { id } = await params;
  return detailTitle("Report", async () => (await load(id))?.title);
}

/** "Write today's report now" works after the response (see actions.ts). */
export const maxDuration = 300;

/** The numbers the chief keeps with a morning report, as it names them. */
const NUMBERS: [key: string, label: string, as: (n: number) => string][] = [
  ["companies", "Companies added", count],
  ["sent", "Emails sent", count],
  ["replied", "People who replied", count],
  ["positive", "Positive replies", count],
  ["bounced", "Bounced", count],
  ["meetings", "Meetings", count],
  ["failed_runs", "Failed agent runs", count],
  ["spend", "Model spend", usd],
  ["waiting", "Waiting for you then", count],
];

/** The local day or days a report covers. Its end is the midnight after the last one. */
function periodOf(report: Report, tz: string): string | null {
  if (!report.period_start || !report.period_end) return null;
  const first = localDay(report.period_start, tz);
  const last = localDay(new Date(report.period_end).getTime() - 1, tz);
  return first === last
    ? dayLabel(first, true)
    : `${dayLabel(first, true)} to ${dayLabel(last, true)}`;
}

export default async function ReportPage({ params }: PageProps<"/admin/reports/[id]">) {
  await requireAdmin();
  const { id } = await params;
  const report = await load(id);
  if (!report) notFound();

  const settings = await panelSettings();
  const daily = report.kind === "daily";
  const answered = report.body_md.trim() !== "";
  const [today, whyChief, stopped, whyEmail, progress] = await Promise.all([
    daily ? todaysReport(settings) : null,
    whyNoChief(),
    stoppedBy(settings),
    whyNoTeamEmail(settings),
    answered || daily ? null : answerProgress(report.id),
  ]);

  const canEmail = answered && !report.emailed_at;
  const emailBlocked = stopped ?? whyEmail;
  const canWrite = today !== null && !today.written;
  const writeBlocked = today?.job === "running" ? "Today's report is being written now" : whyChief;
  const period = periodOf(report, settings.timezone);
  const numbers = NUMBERS.flatMap(([key, label, as]) => {
    const n = report.metrics[key];
    return typeof n === "number" ? [{ label, value: as(n) }] : [];
  });
  const kind = daily ? "Morning report" : "Question";

  return (
    <>
      <CrumbLabel>{kind}</CrumbLabel>
      <div className="flex flex-col gap-2">
        <PageHeader
          title={answered ? report.title : "Waiting for the answer"}
          description={
            <>
              {kind}, <Time at={report.created_at} />
            </>
          }
          actions={
            <>
              {canEmail && (
                <EmailToTeam
                  action={emailReportAction}
                  blocked={emailBlocked !== null}
                  id={report.id}
                  title={report.title}
                  settings={settings}
                />
              )}
              {canWrite && <WriteToday action={writeTodayAction} blocked={writeBlocked !== null} />}
              {today?.written && today.written.id !== report.id && (
                <TextLink href={links.report(today.written.id)} className="text-sm">
                  Read today&apos;s report
                </TextLink>
              )}
            </>
          }
        />
        <Reasons reasons={[canEmail ? emailBlocked : null, canWrite ? writeBlocked : null]} />
      </div>

      <div className="grid items-start gap-3 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
          {report.question && (
            <Panel title="Your question">
              <p className="max-w-prose text-sm/relaxed whitespace-pre-wrap wrap-anywhere">
                {report.question}
              </p>
            </Panel>
          )}
          <Panel title={daily ? "Report" : "Answer"}>
            {answered ? <ReportBody report={report} /> : <Unanswered progress={progress} />}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {numbers.length > 0 && (
            <Panel title={period ? `Numbers for ${period}` : "Numbers"}>
              <DefinitionList items={numbers} className="grid-cols-2" />
            </Panel>
          )}
          <Panel title="About this">
            <DefinitionList
              className="sm:grid-cols-1"
              items={[
                { label: "Covers", value: period },
                {
                  label: daily ? "Written" : "Asked",
                  value: <Time at={report.created_at} exact />,
                },
                {
                  label: "Emailed to the team",
                  value: <Time at={report.emailed_at} exact empty="Not yet" />,
                },
                {
                  label: "How it was written",
                  value: report.run_id && (
                    <TextLink href={links.run(report.run_id)}>See the agent&apos;s steps</TextLink>
                  ),
                },
              ]}
            />
          </Panel>
        </div>
      </div>
    </>
  );
}

function Unanswered({ progress }: { progress: WaitingAnswer | null }) {
  if (progress?.held)
    return (
      <p role="status" className="text-sm text-warning">
        Not being worked on: {progress.held}. The question is kept, and you can ask it again later.
      </p>
    );
  return (
    <Waiting
      title="Working on it"
      description={
        progress?.status === "queued"
          ? "The question is in the queue. The answer can take a few minutes, or longer while the agents are busy or today's model budget is used up. It appears here by itself."
          : "The chief of staff is looking it up. The answer appears here by itself, usually within a minute."
      }
      minutes={5}
    />
  );
}
