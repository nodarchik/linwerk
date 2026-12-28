import { ListTree } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { AgentBadge, agentName } from "@/components/admin/agent-badge";
import { AutoRefresh } from "@/components/admin/agents/auto-refresh";
import { JsonBlock } from "@/components/admin/agents/json-block";
import { Products, Trace } from "@/components/admin/agents/trace";
import { Banner } from "@/components/admin/banner";
import { DefinitionList } from "@/components/admin/definition-list";
import { EmptyState } from "@/components/admin/empty-state";
import { FailureText } from "@/components/admin/failure-text";
import { Markdown } from "@/components/admin/markdown";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { StatusBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { afterFailure } from "@/lib/admin/failure";
import { count, duration, plural, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { runState, type RunState } from "@/lib/admin/status";
import { requireAdmin } from "@/lib/server/admin-auth";
import { effortOf, kindLabel, runTrace, triggerLabel } from "@/lib/server/growth/admin/agents";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { detailTitle } from "@/lib/server/growth/admin/title";

/** Read once for the title and the page together. */
const load = cache(async (id: string) => (/^[1-9]\d{0,9}$/.test(id) ? runTrace(Number(id)) : null));

export async function generateMetadata({
  params,
}: PageProps<"/admin/runs/[id]">): Promise<Metadata> {
  const { id } = await params;
  return detailTitle("Run", async () => {
    const run = (await load(id))?.run;
    return run && `${agentName(run.agent)}: ${kindLabel(run.agent, run.kind)}, run ${run.id}`;
  });
}

/** What a run counted, as it is named in a sentence. */
const COUNTED: Record<string, [one: string, many: string]> = {
  companies_added: ["company added", "companies added"],
  companies_updated: ["company updated", "companies updated"],
  contacts_added: ["contact added", "contacts added"],
  briefs_saved: ["brief saved", "briefs saved"],
  drafts_written: ["draft written", "drafts written"],
  drafts_blocked: ["draft blocked", "drafts blocked"],
  linkedin_notes: ["LinkedIn note", "LinkedIn notes"],
  skipped: ["person skipped", "people skipped"],
  handoffs: ["handed to you", "handed to you"],
  classified: ["reply classified", "replies classified"],
  replies_drafted: ["answer drafted", "answers drafted"],
  ideas_saved: ["idea saved", "ideas saved"],
  articles_written: ["article written", "articles written"],
  posts_written: ["post written", "posts written"],
  lessons_added: ["lesson added", "lessons added"],
  lessons_retired: ["lesson retired", "lessons retired"],
  experiments_started: ["experiment started", "experiments started"],
  experiments_concluded: ["experiment concluded", "experiments concluded"],
  playbooks_proposed: ["playbook version written", "playbook versions written"],
  reports_submitted: ["report written", "reports written"],
  answers_submitted: ["question answered", "questions answered"],
};

const counted = (stats: Record<string, number> | null) =>
  Object.entries(stats ?? {}).map(([key, n]) => {
    const [one, many] = COUNTED[key] ?? [key.replaceAll("_", " "), key.replaceAll("_", " ")];
    return plural(Number(n), one, many);
  });

const WHY_ENDED: Record<RunState, string> = {
  running: "It has not ended yet",
  ok: "It finished its work",
  stopped: "A limit stopped it",
  killed: "Everything was stopped with the kill switch",
  refused: "The model declined the request",
  error: "Something went wrong",
};

export default async function RunPage({ params }: PageProps<"/admin/runs/[id]">) {
  await requireAdmin(links.agents);
  const { id } = await params;
  const [trace, settings] = await Promise.all([load(id), panelSettings()]);
  if (!trace) notFound();
  const { run, steps, made, job, segment } = trace;
  const name = agentName(run.agent);
  const segmentName = settings.segments.find((s) => s.key === segment)?.name ?? segment;
  const stats = counted(run.stats);
  const input = Object.keys(run.input ?? {}).length > 0 ? run.input : null;

  return (
    <>
      <PageHeader
        title={run.title || `${name}: ${kindLabel(run.agent, run.kind)}`}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AgentBadge agent={run.agent} />
            <StatusBadge kind="run" value={runState(run)} />
          </span>
        }
        actions={<TextLink href={links.agent(run.agent)}>All runs of {name}</TextLink>}
      />

      {run.error && run.status !== "ok" && (
        <Banner
          tone={run.status === "stopped" ? "warning" : "danger"}
          title={
            run.status === "stopped"
              ? "Stopped before it was done"
              : run.status === "refused"
                ? "The model declined"
                : "This run failed"
          }
        >
          <FailureText
            text={run.error}
            next={afterFailure({
              untouched: run.turns === 0 && made.length === 0,
              job,
              scheduled: run.trigger === "schedule",
            })}
          />
        </Banner>
      )}

      <Panel title="Facts">
        <DefinitionList
          className="grid-cols-2 lg:grid-cols-4"
          items={[
            { label: "Task", value: kindLabel(run.agent, run.kind) },
            { label: "Started by", value: triggerLabel(run.trigger) },
            { label: "Segment", value: segmentName },
            { label: "Started", value: <Time at={run.started_at} exact /> },
            {
              label: "Duration",
              value: run.finished_at
                ? duration(run.finished_at.getTime() - run.started_at.getTime())
                : "Still running",
            },
            { label: "Why it ended", value: WHY_ENDED[runState(run)] },
            { label: "Cost", value: usd(run.cost_usd) },
            { label: "Model", value: run.model },
            { label: "Effort", value: effortOf(run) },
            { label: "Turns", value: count(run.turns) },
            { label: "Tokens in", value: count(run.input_tokens) },
            { label: "Tokens out", value: count(run.output_tokens) },
            {
              label: "Tokens cached",
              value: `${count(run.cache_read_tokens)} read, ${count(run.cache_write_tokens)} written`,
            },
            { label: "Web searches", value: count(run.web_searches) },
            {
              label: "Attempt",
              value: job && job.attempts > 1 ? `${job.attempts} of ${job.max_attempts}` : null,
            },
          ]}
        />
      </Panel>

      <Panel title="Closing summary">
        <div className="flex flex-col gap-3">
          {run.summary ? (
            <Markdown source={run.summary} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {run.status === "running"
                ? "It is written when the run ends."
                : "The run ended without one."}
            </p>
          )}
          {stats.length > 0 && (
            <p className="border-t pt-3 text-sm text-muted-foreground">{stats.join(" · ")}</p>
          )}
        </div>
      </Panel>

      {made.length > 0 && (
        <Panel title="From this run" description={plural(made.length, "item", "items")}>
          <Products items={made} />
        </Panel>
      )}

      <Panel title="Steps" description={plural(steps.length, "step", "steps")} flush>
        {steps.length ? (
          <Trace steps={steps} startedAt={run.started_at} />
        ) : (
          <EmptyState
            icon={ListTree}
            title="No steps yet"
            description="Each turn of the model and each tool it uses appears here as it happens."
          />
        )}
      </Panel>

      {input && (
        <Panel title="What it was given">
          <JsonBlock label="Input of the run" value={input} />
        </Panel>
      )}
      {run.status === "running" && <AutoRefresh seconds={5} />}
    </>
  );
}
