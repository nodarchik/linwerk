import { FlaskConical, TriangleAlert } from "lucide-react";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { DataTable, type Column } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { TextField } from "@/components/admin/form-fields";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { StatusBadge } from "@/components/admin/status-badge";
import { Time } from "@/components/admin/time";
import { concludeExperimentAction } from "@/app/(admin)/admin/(panel)/learning/actions";
import { count, percent, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { View } from "@/lib/admin/view";
import { findExperiments, type ExperimentResult } from "@/lib/server/growth/admin/learning";

const METRICS: Record<string, string> = {
  reply_rate: "Reply rate",
  positive_reply_rate: "Positive reply rate",
};

type Variant = ExperimentResult["variants"][number];

export async function Experiments({ view }: { view: View }) {
  const { rows, total } = await findExperiments(view);
  if (!rows.length && view.page === 1)
    return (
      <Panel>
        <EmptyState
          icon={FlaskConical}
          title="No experiments yet"
          description="The coach starts one when the outreach playbook names two ways of writing a first email."
        />
      </Panel>
    );
  return (
    <>
      {rows.map((result) => (
        <ExperimentPanel key={result.experiment.id} result={result} />
      ))}
      {(total > view.perPage || view.page > 1) && (
        <Panel flush className="[&>div>nav]:border-t-0">
          <Pager path={links.learning} view={view} total={total} />
        </Panel>
      )}
    </>
  );
}

function ExperimentPanel({ result: r }: { result: ExperimentResult }) {
  const e = r.experiment;
  const metric = METRICS[e.metric] ?? e.metric;
  const hits = (v: Variant) => (e.metric === "positive_reply_rate" ? v.positive : v.replied);
  const columns: Column<Variant>[] = [
    {
      key: "variant",
      header: "Variant",
      cell: (v) => (
        <>
          <span className="font-medium">{v.key}</span>
          <span className="block text-xs text-muted-foreground">{v.description}</span>
        </>
      ),
    },
    { key: "contacted", header: "Written to", align: "right", cell: (v) => count(v.contacted) },
    {
      key: "replied",
      header: "Replied",
      align: "right",
      from: "sm",
      cell: (v) => count(v.replied),
    },
    {
      key: "positive",
      header: "Positive",
      align: "right",
      from: "sm",
      cell: (v) => count(v.positive),
    },
    {
      key: "rate",
      header: "Rate",
      align: "right",
      cell: (v) => (
        <>
          {percent(hits(v), v.contacted)}
          <span className="block text-xs text-muted-foreground">
            {count(hits(v))} of {count(v.contacted)}
          </span>
        </>
      ),
    },
  ];
  return (
    <Panel
      flush
      title={<span className="wrap-anywhere">{e.name}</span>}
      description={
        <span className="flex flex-wrap items-center gap-2">
          <StatusBadge kind="experiment" value={e.status} />
          <span>
            Started <Time at={e.created_at} />
            {e.concluded_at && (
              <>
                , concluded <Time at={e.concluded_at} />
              </>
            )}
          </span>
        </span>
      }
      actions={
        e.status === "running" && (
          <ConfirmAction
            action={concludeExperimentAction}
            hidden={{ id: e.id }}
            trigger="Conclude"
            confirm={{
              title: `Conclude “${e.name}”?`,
              description:
                "It stops running, so that the coach can start another. The counts as they are now are kept with your words.",
              label: "Conclude experiment",
            }}
          >
            <TextField name="result" label="What did it show?" rows={3} maxLength={1000} />
          </ConfirmAction>
        )
      }
    >
      <div className="flex flex-col gap-1 px-4 py-3">
        <p className="max-w-prose text-sm/relaxed wrap-anywhere">{e.hypothesis}</p>
        <p className="text-sm text-muted-foreground">Compared on the {metric.toLowerCase()}.</p>
      </div>
      <div className="border-t">
        <DataTable
          label={`Results of ${e.name}`}
          columns={columns}
          rows={r.variants}
          rowKey={(v) => v.key}
          empty={<p className="px-4 py-3 text-sm text-muted-foreground">No variants.</p>}
        />
      </div>
      {(r.caution || r.rehearsed > 0 || e.result) && (
        <div className="flex flex-col gap-3 border-t px-4 py-3 text-sm">
          {r.caution && (
            <p className="flex gap-2 text-warning">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{r.caution}</span>
            </p>
          )}
          {r.rehearsed > 0 && (
            <p className="text-muted-foreground">
              {plural(r.rehearsed, "person", "people")} counted here had a dry run only: the email
              never left.
            </p>
          )}
          {e.result && (
            <div>
              <h3 className="font-semibold">What it showed</h3>
              <p className="max-w-prose whitespace-pre-wrap wrap-anywhere">{e.result}</p>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
