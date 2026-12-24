import { Building2 } from "lucide-react";
import { DataTable, type Column } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { StatusBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { count, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Segment } from "@/lib/growth/settings";
import type { CompanyLine, CompanyView } from "@/lib/server/growth/admin/pipeline";
import { countryName, segmentName, signalDate, sourceLabel } from "./labels";

/** The companies of one page of the list. A phone gets the name and the stage, with the rest under the name. */
export function CompanyTable({
  rows,
  view,
  segments,
}: {
  rows: CompanyLine[];
  view: CompanyView;
  segments: Segment[];
}) {
  const columns: Column<CompanyLine>[] = [
    {
      key: "name",
      header: "Company",
      sort: "name",
      cell: (c) => (
        <>
          <TextLink href={links.company(c.id)} className="font-medium">
            {c.name}
          </TextLink>
          <span className="block text-xs text-muted-foreground">{c.domain}</span>
          <span className="block text-xs text-muted-foreground lg:hidden">
            <span className="md:hidden">{countryName(c.country)} · </span>
            {c.fit_score === null ? "not scored" : `fit ${c.fit_score}`} ·{" "}
            {plural(c.contacts, "contact", "contacts")}
          </span>
        </>
      ),
    },
    {
      key: "country",
      header: "Country",
      sort: "country",
      from: "md",
      className: "whitespace-normal",
      cell: (c) => countryName(c.country),
    },
    {
      key: "segment",
      header: "Segment",
      from: "xl",
      className: "min-w-32 whitespace-normal text-muted-foreground",
      cell: (c) => segmentName(segments, c.segment),
    },
    {
      key: "stage",
      header: "Stage",
      sort: "stage",
      cell: (c) => <StatusBadge kind="company" value={c.stage} />,
    },
    {
      key: "fit",
      header: "Fit",
      sort: "fit",
      align: "right",
      from: "lg",
      cell: (c) => (c.fit_score === null ? "–" : count(c.fit_score)),
    },
    {
      key: "contacts",
      header: "Contacts",
      sort: "contacts",
      align: "right",
      from: "lg",
      cell: (c) => count(c.contacts),
    },
    {
      key: "signal",
      header: "Latest signal",
      sort: "signal",
      from: "xl",
      className: "w-72 min-w-56 whitespace-normal",
      cell: (c) =>
        // Written by a model: a finding without words is not shown.
        typeof c.signal?.detail === "string" ? (
          <>
            <span className="line-clamp-2 wrap-anywhere" title={c.signal.detail}>
              {c.signal.detail}
            </span>
            <span className="block text-xs text-muted-foreground">{signalDate(c.signal.date)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">–</span>
        ),
    },
    {
      key: "activity",
      header: "Last activity",
      sort: "activity",
      from: "md",
      cell: (c) => (
        <>
          <Time at={c.last_activity} />
          <span className="block text-xs text-muted-foreground">{sourceLabel(c.source).text}</span>
        </>
      ),
    },
  ];
  return (
    <DataTable
      label="Companies"
      columns={columns}
      rows={rows}
      rowKey={(c) => c.id}
      view={view}
      path={links.pipeline}
      empty={
        <EmptyState
          icon={Building2}
          title="No company matches"
          description="Try other words or fewer filters."
          action={<TextLink href={links.pipeline}>Show all companies</TextLink>}
        />
      }
    />
  );
}
