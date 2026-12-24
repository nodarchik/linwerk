import { Building2, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { AwaitingPanel } from "@/components/admin/pipeline/awaiting";
import { CompanyTable } from "@/components/admin/pipeline/companies";
import {
  ClearDemoButton,
  ImportButton,
  LoadDemoButton,
} from "@/components/admin/pipeline/data-actions";
import { DoNotContact } from "@/components/admin/pipeline/do-not-contact";
import { countryName, segmentName } from "@/components/admin/pipeline/labels";
import { ResultsPanels } from "@/components/admin/pipeline/results";
import { StageStrip } from "@/components/admin/pipeline/stage-strip";
import { ViewTabs } from "@/components/admin/view-tabs";
import { Button } from "@/components/ui/button";
import { links } from "@/lib/admin/links";
import { statusOptions } from "@/lib/admin/status";
import { viewHref, type SearchParams } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  awaitingDecision,
  DNC_VIEW,
  findCompanies,
  findSuppressions,
  parseCompanyView,
  parseSuppressionView,
  pipelineFacts,
  results,
  type CompanyView,
  type PipelineFacts,
} from "@/lib/server/growth/admin/pipeline";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { starterPreview } from "@/lib/server/growth/seed";

export const metadata: Metadata = { title: "Pipeline" };

/** Loading or clearing demo data runs some 1,400 queries one after another. */
export const maxDuration = 300;

export default async function PipelinePage({ searchParams }: PageProps<"/admin/pipeline">) {
  await requireAdmin(links.pipeline);
  const asked = await searchParams;
  const view = parseCompanyView(asked);
  return view.filters.view === DNC_VIEW ? (
    <DoNotContactPage asked={asked} />
  ) : (
    <CompaniesPage view={view} />
  );
}

function Tabs({ facts, current }: { facts: PipelineFacts; current: "companies" | "blocked" }) {
  return (
    <ViewTabs
      label="Pipeline views"
      current={current}
      tabs={[
        { value: "companies", label: "Companies", href: links.pipeline, count: facts.companies },
        {
          value: "blocked",
          label: "Do not contact",
          href: viewHref(links.pipeline, {}, { view: DNC_VIEW }),
          count: facts.blocked,
        },
      ]}
    />
  );
}

async function CompaniesPage({ view }: { view: CompanyView }) {
  const settings = await panelSettings();
  const [facts, { rows, total }, outcome, awaiting] = await Promise.all([
    pipelineFacts(view.filters.demo),
    findCompanies(view),
    results(),
    awaitingDecision(settings),
  ]);
  // Real companies are not mixed with demo data, so there is nothing to import while it is loaded.
  const starter = facts.demo ? null : await starterPreview(settings);
  // Only where a person has not asked for something else: the whole list, or its new companies.
  const { stage, ...others } = view.filters;
  const deciding =
    (!stage || stage === "new") &&
    !view.q &&
    view.page === 1 &&
    !Object.values(others).some(Boolean);
  const empty = facts.companies === 0;
  const segments = [...new Set([...settings.segments.map((s) => s.key), ...facts.segments])];

  return (
    <>
      <PageHeader
        title="Pipeline"
        description="The companies the system knows, where each one stands, and who is there."
        // The import button stays in one place whether the pipeline is empty or not, so that the numbers it reports
        // are still there after the page has filled. Demo data can only be loaded into an empty pipeline, and can be
        // cleared whenever there is a trace of it, also of a load cut off before its first company.
        actions={
          facts.demo ? (
            <ClearDemoButton />
          ) : (
            <div className="flex flex-wrap items-start gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href={`${links.pipeline}/new`}>
                  <Plus aria-hidden />
                  Add a company
                </Link>
              </Button>
              {starter && <ImportButton preview={starter} primary={empty} />}
              {empty && <LoadDemoButton />}
            </div>
          )
        }
      />
      <Tabs facts={facts} current="companies" />
      {empty ? (
        <Panel>
          <EmptyState
            icon={Building2}
            title="No companies yet"
            description="The scout adds companies when it runs. You can also import the starter list, researched by hand, or load fictional demo data to look around."
          />
        </Panel>
      ) : (
        <>
          {deciding && (
            <AwaitingPanel
              rows={awaiting.rows}
              total={awaiting.total}
              minFitScore={settings.scout.minFitScore}
              segments={settings.segments}
            />
          )}
          <StageStrip
            path={links.pipeline}
            params={view.params}
            current={view.filters.stage}
            stages={facts.stages}
          />
          <FilterBar
            search="Search name or domain"
            filters={[
              { name: "stage", label: "Stage", options: statusOptions("company") },
              {
                name: "segment",
                label: "Segment",
                options: segments.map((key) => ({
                  value: key,
                  label: segmentName(settings.segments, key),
                })),
              },
              {
                name: "country",
                label: "Country",
                options: facts.countries
                  .map((code) => ({ value: code, label: countryName(code) }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              },
              ...(facts.demoCompanies
                ? [
                    {
                      name: "demo",
                      label: "Demo rows",
                      options: [
                        { value: "hide", label: "Demo rows: hidden" },
                        { value: "only", label: "Demo rows: only" },
                      ],
                    },
                  ]
                : []),
            ]}
          />
          <Panel flush>
            <CompanyTable rows={rows} view={view} segments={settings.segments} />
            <Pager path={links.pipeline} view={view} total={total} />
          </Panel>
          <ResultsPanels results={outcome} segments={settings.segments} />
        </>
      )}
    </>
  );
}

async function DoNotContactPage({ asked }: { asked: SearchParams }) {
  const view = parseSuppressionView(asked);
  const [facts, { rows, total }] = await Promise.all([pipelineFacts(), findSuppressions(view)]);
  return (
    <>
      <PageHeader title="Pipeline" description="Addresses and domains that are never written to." />
      <Tabs facts={facts} current="blocked" />
      <DoNotContact rows={rows} total={total} view={view} />
    </>
  );
}
