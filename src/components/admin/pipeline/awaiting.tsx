import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { count, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Segment } from "@/lib/growth/settings";
import type { AwaitingCompany } from "@/lib/server/growth/admin/pipeline";
import { NotAFitButton, QualifyButton } from "./company-actions";
import { countryName, segmentName } from "./labels";

/** The companies the scout found and scored, which nobody is written to before a person says yes or asks for a message. */
export function AwaitingPanel({
  rows,
  total,
  minFitScore,
  segments,
}: {
  rows: AwaitingCompany[];
  total: number;
  minFitScore: number;
  segments: Segment[];
}) {
  if (!rows.length) return null;
  return (
    <Panel
      flush
      title="Waiting for your decision"
      description={`${plural(total, "company", "companies")} with a fit of ${minFitScore} or more. Nobody there is written to before you qualify the company or ask for a message.${
        total > rows.length
          ? ` The best ${count(rows.length)} are shown; more follow as you decide.`
          : ""
      }`}
    >
      <ul>
        {rows.map((c) => (
          <li
            key={c.id}
            className="flex flex-col gap-3 border-b px-4 py-3 text-sm last:border-0 md:flex-row md:items-start md:justify-between"
          >
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <TextLink href={links.company(c.id)} className="font-medium wrap-anywhere">
                  {c.name}
                </TextLink>
                <ToneBadge>Fit {c.fit_score}</ToneBadge>
                <ExternalLink href={c.website ?? `https://${c.domain}`}>{c.domain}</ExternalLink>
              </p>
              <p className="text-xs text-muted-foreground">
                {countryName(c.country)} · {segmentName(segments, c.segment)}
              </p>
              {c.fit_reason && (
                <p className="mt-1 max-w-prose text-muted-foreground wrap-anywhere">
                  {c.fit_reason}
                </p>
              )}
              {c.problem && (
                <p className="mt-1 max-w-prose text-warning wrap-anywhere">
                  It cannot be qualified: {c.problem}.
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {!c.problem && <QualifyButton company={c} minFitScore={minFitScore} />}
              <NotAFitButton company={c} />
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
