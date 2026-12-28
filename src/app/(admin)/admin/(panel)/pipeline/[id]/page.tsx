import { History } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Banner } from "@/components/admin/banner";
import { EmptyState } from "@/components/admin/empty-state";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { ApproachPanel } from "@/components/admin/pipeline/approach";
import {
  CompanyActions,
  LeaveAlonePanel,
  ResumeButton,
} from "@/components/admin/pipeline/company-actions";
import { ContactsPanel } from "@/components/admin/pipeline/contacts";
import { ConversationPanel } from "@/components/admin/pipeline/conversation";
import { HandoffsPanel } from "@/components/admin/pipeline/handoffs";
import { countryName, segmentName } from "@/components/admin/pipeline/labels";
import { LatestResearchPanel, PreparePanel } from "@/components/admin/pipeline/prepare";
import { FactsPanel, ResearchPanel } from "@/components/admin/pipeline/record";
import { CrumbLabel } from "@/components/admin/shell/crumbs";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { Timeline } from "@/components/admin/timeline";
import { links } from "@/lib/admin/links";
import { statusOf } from "@/lib/admin/status";
import { viewHref } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  companyDetail,
  DNC_VIEW,
  qualifyProblem,
  relatedProblem,
} from "@/lib/server/growth/admin/pipeline";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { detailTitle } from "@/lib/server/growth/admin/title";

/** A message or research that is asked for here goes on after the answer, as a run started on the Agents page does. */
export const maxDuration = 800;

/** A row id from the address, or null. Above the column's range the query would fail instead of finding nothing. */
function rowId(text: string): number | null {
  const n = /^\d{1,10}$/.test(text) ? Number(text) : 0;
  return n > 0 && n <= 2_147_483_647 ? n : null;
}

/** Read once for the title and the page together. */
const load = cache(async (text: string) => {
  const id = rowId(text);
  return id ? companyDetail(id) : null;
});

export async function generateMetadata({
  params,
}: PageProps<"/admin/pipeline/[id]">): Promise<Metadata> {
  const { id } = await params;
  return detailTitle("Company", async () => (await load(id))?.company.name);
}

export default async function CompanyPage({ params }: PageProps<"/admin/pipeline/[id]">) {
  await requireAdmin(links.pipeline);
  const { id } = await params;
  const [settings, detail] = await Promise.all([panelSettings(), load(id)]);
  if (!detail) notFound();
  const { company, contacts, emails, handoffs, activity, domainBlock, blocked } = detail;
  const { stageChange, objectors, relatedStop, brief, targets, requests, researchProblem } = detail;
  // Why nobody there may be written to at all, which is also why there is no use in more contacts. Research has reasons
  // of its own (researchProblem), which this page tells elsewhere.
  const problem =
    qualifyProblem(company, domainBlock?.value ?? null, settings) ??
    (relatedStop && relatedProblem(relatedStop));

  return (
    <>
      <CrumbLabel>{company.name}</CrumbLabel>
      <PageHeader
        title={company.name}
        description={
          <div className="flex flex-col gap-2">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <ExternalLink href={company.website ?? `https://${company.domain}`}>
                {company.domain}
              </ExternalLink>
              <span>{countryName(company.country)}</span>
              {company.segment && <span>{segmentName(settings.segments, company.segment)}</span>}
            </p>
            <p className="flex flex-wrap items-center gap-2">
              <StatusBadge kind="company" value={company.stage} />
              <ToneBadge>
                {company.fit_score === null ? "Not scored yet" : `Fit ${company.fit_score} of 100`}
              </ToneBadge>
              {company.is_demo && <ToneBadge tone="warning">Demo</ToneBadge>}
            </p>
          </div>
        }
        actions={
          <CompanyActions
            company={company}
            problem={problem}
            minFitScore={settings.scout.minFitScore}
          />
        }
      />

      {domainBlock && (
        <Banner
          tone="danger"
          title={`${domainBlock.value} is on the do-not-contact list`}
          actions={
            <TextLink href={viewHref(links.pipeline, {}, { view: DNC_VIEW, q: domainBlock.value })}>
              See the entry
            </TextLink>
          }
        >
          Nothing is sent to anyone at this company. Added <Time at={domainBlock.created_at} />.
        </Banner>
      )}
      {company.outreach_stopped_at && (
        <Banner
          tone="warning"
          title={`Outreach to ${company.name} is stopped`}
          actions={
            <ResumeButton
              company={company}
              objectors={objectors}
              listed={domainBlock?.value ?? null}
            />
          }
        >
          Since <Time at={company.outreach_stopped_at} />
          {company.outreach_stopped_reason && `: ${company.outreach_stopped_reason}`}.
          {!domainBlock &&
            " Nobody there is written to first; an answer to someone who wrote to us still goes out."}
        </Banner>
      )}
      {relatedStop && (
        <Banner
          tone="warning"
          title={
            relatedStop.id === null
              ? `${relatedStop.domain} is on the do-not-contact list`
              : `Outreach to ${relatedStop.name} (${relatedStop.domain}) is stopped`
          }
          actions={
            relatedStop.id === null ? (
              <TextLink
                href={viewHref(links.pipeline, {}, { view: DNC_VIEW, q: relatedStop.domain })}
              >
                See the entry
              </TextLink>
            ) : (
              <TextLink href={links.company(relatedStop.id)}>Open {relatedStop.name}</TextLink>
            )
          }
        >
          {relatedStop.id === null
            ? `It asked not to be contacted and shares its website address with ${company.name}, so nobody here is written to either`
            : `It shares its website address with ${company.name}, so nobody here is written to either, until that stop is lifted there`}
          {relatedStop.reason &&
            `. ${relatedStop.id === null ? "Note on the entry" : "Why it was stopped"}: ${relatedStop.reason}`}
          .
        </Banner>
      )}
      {stageChange && stageChange.stage === company.stage && (
        <p className="max-w-prose text-sm text-muted-foreground wrap-anywhere">
          {stageChange.reopened
            ? "Put back"
            : `Marked ${statusOf("company", company.stage).label.toLowerCase()}`}{" "}
          <Time at={stageChange.at} />
          {stageChange.reason && `: ${stageChange.reason}`}
        </p>
      )}

      {/* One column on a phone, in this order. On a wide screen the rules and the record stand beside the rest; the
          second row takes up their height, so no gap opens under the research. */}
      <div className="grid items-start gap-3 lg:grid-cols-3 lg:grid-rows-[auto_1fr]">
        <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
          <PreparePanel
            company={company}
            contacts={contacts}
            targets={targets}
            requests={requests}
            settings={settings}
            open={problem === null && researchProblem === null}
          />
          <LatestResearchPanel
            company={company}
            contacts={contacts}
            brief={brief}
            research={requests.research}
            open={researchProblem === null}
          />
          <ResearchPanel company={company} open={researchProblem === null} />
        </div>
        <div className="flex min-w-0 flex-col gap-3 lg:col-start-3 lg:row-span-2 lg:row-start-1">
          <ApproachPanel company={company} settings={settings} />
          <FactsPanel company={company} settings={settings} />
          <LeaveAlonePanel company={company} listed={domainBlock !== null} />
        </div>
        <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
          <ContactsPanel
            company={company}
            contacts={contacts}
            blocked={blocked}
            settings={settings}
            open={problem === null}
          />
          <ConversationPanel emails={emails} contacts={contacts} />
          <HandoffsPanel handoffs={handoffs} />
          <Panel title="History" flush>
            {activity.length ? (
              <div className="px-4">
                <Timeline items={activity} />
              </div>
            ) : (
              <EmptyState
                icon={History}
                title="Nothing has happened yet"
                description="What the agents and your team do about this company is listed here."
              />
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
