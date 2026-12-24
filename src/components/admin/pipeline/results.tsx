import { ChartNoAxesColumn } from "lucide-react";
import { DataTable } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { count, percent, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { viewHref } from "@/lib/admin/view";
import type { Segment } from "@/lib/growth/settings";
import type { Results } from "@/lib/server/growth/admin/pipeline";
import type { Breakdown } from "@/lib/server/growth/store/metrics";
import { countryName, segmentName } from "./labels";

/** Replies by segment and by country: a few rows of exact numbers, which a table says better than a chart. */
export function ResultsPanels({ results, segments }: { results: Results; segments: Segment[] }) {
  const rehearsed =
    results.rehearsed > 0 &&
    `Counts ${plural(results.rehearsed, "email", "emails")} from a dry run, which never left.`;
  return (
    <section aria-labelledby="results" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="results" className="text-sm font-semibold">
          Results since the start
        </h2>
        {rehearsed && <p className="text-sm text-muted-foreground">{rehearsed}</p>}
      </div>
      <div className="grid items-start gap-3 xl:grid-cols-2">
        <BreakdownPanel
          title="By segment"
          head="Segment"
          rows={results.segments}
          name={(key) => segmentName(segments, key)}
          href={(key) => viewHref(links.pipeline, {}, { segment: key })}
        />
        <BreakdownPanel
          title="By country"
          head="Country"
          rows={results.countries}
          name={countryName}
          href={(key) => viewHref(links.pipeline, {}, { country: key })}
        />
      </div>
    </section>
  );
}

function BreakdownPanel({
  title,
  head,
  rows,
  name,
  href,
}: {
  title: string;
  head: string;
  rows: Breakdown[];
  name: (key: string) => string;
  href: (key: string) => string;
}) {
  const share = (part: number, whole: number) => (
    <>
      {count(part)}
      <span className="block text-xs text-muted-foreground">{percent(part, whole)}</span>
    </>
  );
  return (
    <Panel title={title} flush>
      <DataTable
        label={`Results ${title.toLowerCase()}`}
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "name",
            header: head,
            cell: (r) => (
              <>
                {r.key === "none" ? (
                  name(r.key)
                ) : (
                  <TextLink href={href(r.key)}>{name(r.key)}</TextLink>
                )}
                {/* A phone has no room for a fourth column. */}
                <span className="block text-xs text-muted-foreground sm:hidden">
                  {count(r.contacted)} written to
                </span>
              </>
            ),
          },
          {
            key: "contacted",
            header: "Written to",
            align: "right",
            from: "sm",
            cell: (r) => count(r.contacted),
          },
          {
            key: "replied",
            header: "Replied",
            align: "right",
            cell: (r) => share(r.replied, r.contacted),
          },
          {
            key: "positive",
            header: "Positive",
            align: "right",
            cell: (r) => share(r.positive, r.contacted),
          },
        ]}
        empty={
          <EmptyState
            icon={ChartNoAxesColumn}
            title="No results yet"
            description="Once emails have gone out, this shows who was written to and who replied."
          />
        }
      />
    </Panel>
  );
}
