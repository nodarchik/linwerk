import { BookOpen, History, Lightbulb } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AgentBadge, agentName } from "@/components/admin/agent-badge";
import { NextSlot, took } from "@/components/admin/agents/agent-card";
import { AutoRefresh } from "@/components/admin/agents/auto-refresh";
import { RunButtons } from "@/components/admin/agents/run-buttons";
import { WorkList } from "@/components/admin/agents/work-list";
import { DataTable } from "@/components/admin/data-table";
import { DayChart } from "@/components/admin/day-chart";
import { DefinitionList } from "@/components/admin/definition-list";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { Markdown } from "@/components/admin/markdown";
import { PageHeader } from "@/components/admin/page-header";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { plural, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { runState, statusOptions } from "@/lib/admin/status";
import { parseView } from "@/lib/admin/view";
import { AGENT_LABELS } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId } from "@/lib/growth/types";
import { requireAdmin } from "@/lib/server/admin-auth";
import {
  AGENT_WORK,
  agentDetail,
  autonomyText,
  CHART_DAYS,
  kindLabel,
  RUN_SORTS,
  type AgentDetail,
  type RunRow,
} from "@/lib/server/growth/admin/agents";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { detailTitle } from "@/lib/server/growth/admin/title";

const isAgent = (value: string): value is AgentId =>
  (AGENT_IDS as readonly string[]).includes(value);

export async function generateMetadata({
  params,
}: PageProps<"/admin/agents/[agent]">): Promise<Metadata> {
  const { agent } = await params;
  return detailTitle("Agent", () => (isAgent(agent) ? agentName(agent) : null));
}

/** "Run now" goes on after the response, and may take as long as the scheduler's own runs. */
export const maxDuration = 800;

export default async function AgentPage({
  params,
  searchParams,
}: PageProps<"/admin/agents/[agent]">) {
  await requireAdmin(links.agents);
  const { agent } = await params;
  if (!isAgent(agent)) notFound();
  const view = parseView(await searchParams, {
    filters: { status: statusOptions("run").map((o) => o.value), kind: null },
    sorts: RUN_SORTS,
    defaultSort: "-started",
  });
  const settings = await panelSettings();
  const data = await agentDetail(agent, settings, view);
  const own = settings.agents[agent];
  const path = links.agent(agent);
  const still = data.stopped !== null;
  const narrowed = Boolean(view.filters.status || view.filters.kind);
  const totals = data.days.reduce(
    (sum, d) => ({ runs: sum.runs + d.runs, spend: sum.spend + d.spend }),
    { runs: 0, spend: 0 },
  );

  return (
    <>
      <PageHeader
        title={<AgentBadge agent={agent} className="text-xl" />}
        description={`${AGENT_LABELS[agent].role}. ${AGENT_WORK[agent]}`}
      />

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title="Setup"
          actions={<TextLink href={links.settingsSection("agents")}>Change in Settings</TextLink>}
        >
          <DefinitionList
            className="grid-cols-2"
            items={[
              { label: "Enabled", value: own.enabled ? "Yes" : "No, switched off" },
              { label: "Autonomy", value: autonomyText(agent, own.autonomy) },
              { label: "Model", value: own.model ?? `${settings.model} (default)` },
              { label: "Effort", value: own.effort ?? `${settings.effort} (default)` },
              {
                label: "Next",
                value: (
                  <NextSlot
                    agent={agent}
                    enabled={own.enabled}
                    next={data.next}
                    still={still}
                    heldUntil={data.heldUntil}
                  />
                ),
              },
            ]}
          />
        </Panel>
        <Panel title="Run now">
          <div className="flex flex-col gap-3">
            <WorkList
              work={data.work}
              notes={data.notes}
              still={still}
              heldUntil={data.heldUntil}
            />
            <RunButtons
              agent={agent}
              autonomy={own.autonomy}
              blocked={data.blocked}
              segments={data.segments}
              toEnrich={data.toEnrich}
            />
          </div>
        </Panel>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title="Runs per day"
          description={`${plural(totals.runs, "run", "runs")} in the last ${CHART_DAYS} days`}
        >
          <DayChart
            label={`Runs of ${agentName(agent)} per day`}
            data={data.days.map(({ day, runs }) => ({ day, runs }))}
            series={[{ key: "runs", label: "Runs" }]}
          />
        </Panel>
        <Panel
          title="Model spend per day"
          description={`${usd(totals.spend)} in the last ${CHART_DAYS} days`}
        >
          <DayChart
            label={`Model spend of ${agentName(agent)} per day`}
            data={data.days.map(({ day, spend }) => ({ day, spend }))}
            series={[{ key: "spend", label: "Model spend" }]}
            unit="usd"
          />
        </Panel>
      </div>

      <section aria-labelledby="runs" className="flex flex-col gap-3">
        <h2 id="runs" className="text-sm font-semibold">
          Runs
        </h2>
        <FilterBar
          filters={[
            { name: "status", label: "Status", options: statusOptions("run") },
            {
              name: "kind",
              label: "Task",
              options: data.kinds.map((k) => ({ value: k, label: kindLabel(agent, k) })),
            },
          ]}
        />
        <Panel flush>
          <Runs agent={agent} data={data} view={view} path={path} narrowed={narrowed} />
          <Pager path={path} view={view} total={data.total} />
        </Panel>
      </section>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Playbook agent={agent} data={data} />
        <Lessons data={data} />
      </div>
      {!still && data.work.length > 0 && <AutoRefresh />}
    </>
  );
}

function Runs({
  agent,
  data,
  view,
  path,
  narrowed,
}: {
  agent: AgentId;
  data: AgentDetail;
  view: ReturnType<typeof parseView>;
  path: string;
  narrowed: boolean;
}) {
  return (
    <DataTable<RunRow>
      label={`Runs of ${agentName(agent)}`}
      rows={data.runs}
      rowKey={(r) => r.id}
      view={view}
      path={path}
      empty={
        narrowed ? (
          <EmptyState
            icon={History}
            title="No run matches"
            description="Try another status or task."
            action={<TextLink href={path}>Show all runs</TextLink>}
          />
        ) : data.total ? (
          <EmptyState
            icon={History}
            title="Nothing on this page"
            description="There are fewer runs than this page starts at."
            action={<TextLink href={path}>Go to the first page</TextLink>}
          />
        ) : (
          <EmptyState
            icon={History}
            title="No runs yet"
            description="Each run appears here with what it did, what it cost and its full trace."
          />
        )
      }
      columns={[
        {
          key: "run",
          header: "Run",
          cell: (r) => (
            <span className="flex flex-col gap-0.5">
              <TextLink href={links.run(r.id)} className="font-medium">
                {r.title || kindLabel(agent, r.kind)}
              </TextLink>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:hidden">
                <StatusBadge kind="run" value={runState(r)} />
                <Time at={r.started_at} />
              </span>
            </span>
          ),
        },
        {
          key: "status",
          header: "Status",
          from: "sm",
          cell: (r) => <StatusBadge kind="run" value={runState(r)} />,
        },
        {
          key: "kind",
          header: "Task",
          from: "lg",
          cell: (r) => <ToneBadge>{kindLabel(agent, r.kind)}</ToneBadge>,
        },
        {
          key: "started",
          header: "Started",
          sort: "started",
          from: "sm",
          cell: (r) => <Time at={r.started_at} />,
        },
        {
          key: "duration",
          header: "Duration",
          sort: "duration",
          align: "right",
          from: "md",
          cell: (r) => took(r) ?? "–",
        },
        {
          key: "cost",
          header: "Cost",
          sort: "cost",
          align: "right",
          cell: (r) => usd(r.cost_usd),
        },
      ]}
    />
  );
}

function Playbook({ agent, data }: { agent: AgentId; data: AgentDetail }) {
  const { playbook, proposed } = data;
  return (
    <Panel
      title="Playbook"
      description={
        playbook && (
          <>
            Version {playbook.version}, written <Time at={playbook.created_at} />
            {proposed !== null && `. Version ${proposed} waits for you.`}
          </>
        )
      }
      actions={<TextLink href={links.learningView("playbooks")}>Open in Learning</TextLink>}
    >
      {playbook ? (
        <div
          className="max-h-96 overflow-y-auto rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          tabIndex={0}
          role="region"
          aria-label={`Playbook of ${agentName(agent)}`}
        >
          <Markdown source={playbook.body} />
        </div>
      ) : (
        <EmptyState
          icon={BookOpen}
          title="No playbook yet"
          description="The first version is written when the scheduler first calls."
        />
      )}
    </Panel>
  );
}

function Lessons({ data }: { data: AgentDetail }) {
  return (
    <Panel
      title="Active lessons"
      description="Part of every instruction this agent gets"
      actions={<TextLink href={links.learning}>Open in Learning</TextLink>}
      flush
    >
      {data.lessons.length ? (
        <ul>
          {data.lessons.map((l) => (
            <li key={l.id} className="flex flex-col gap-1 border-b px-4 py-3 text-sm last:border-0">
              <p className="wrap-anywhere">{l.lesson}</p>
              <p className="text-xs wrap-anywhere text-muted-foreground">
                {l.agent === "all" && "For all agents. "}
                {l.evidence}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Lightbulb}
          title="No active lessons"
          description="The coach proposes lessons from replies and your corrections. Accepted ones appear here."
        />
      )}
    </Panel>
  );
}
