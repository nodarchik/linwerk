import { DefinitionList } from "@/components/admin/definition-list";
import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, Linkified, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Signal } from "@/lib/growth/types";
import { countryName, segmentName, signalDate, sourceLabel } from "./labels";

/** A signal as research saved it. Its fields were written by a model, so none of them is taken for granted. */
const usable = (s: Signal) => typeof s?.detail === "string" && s.detail !== "";

/** "new_cto" as "New cto". */
const typeLabel = (type: string) =>
  type.charAt(0).toUpperCase() + type.slice(1).replaceAll("_", " ");

/** What research found about the company, with the page behind each finding. */
export function ResearchPanel({ company }: { company: Company }) {
  const signals = (Array.isArray(company.signals) ? company.signals : [])
    .filter(usable)
    .sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
  const nothing = !company.summary && !company.fit_reason && !signals.length;
  return (
    <Panel title="Research" className="lg:col-span-2">
      {nothing ? (
        <p className="text-sm text-muted-foreground">
          Not researched yet. The scout writes a summary, the signals and a fit score on one of its
          next runs.
        </p>
      ) : (
        <div className="flex max-w-prose flex-col gap-4 text-sm/relaxed wrap-anywhere">
          {company.summary && <p>{company.summary}</p>}
          {company.fit_reason && (
            <div>
              <h3 className="font-semibold">Why it fits</h3>
              <p className="mt-1">{company.fit_reason}</p>
            </div>
          )}
          <div>
            <h3 className="font-semibold">Signals</h3>
            {signals.length ? (
              <ul className="mt-1">
                {signals.map((s, i) => (
                  <li key={i} className="border-b py-2 last:border-0 last:pb-0">
                    <p>{s.detail}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {s.type && <ToneBadge>{typeLabel(String(s.type))}</ToneBadge>}
                      <span>{signalDate(s.date) || "No date"}</span>
                      {s.url ? <ExternalLink href={s.url}>Source</ExternalLink> : "No source"}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-muted-foreground">No signal on record.</p>
            )}
          </div>
        </div>
      )}
      {company.notes && (
        <div className="mt-4 max-w-prose border-t pt-3 text-sm/relaxed">
          <h3 className="font-semibold">Notes</h3>
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere">
            <Linkified>{company.notes}</Linkified>
          </p>
        </div>
      )}
    </Panel>
  );
}

/** The plain facts of the record. */
export function FactsPanel({ company, settings }: { company: Company; settings: Settings }) {
  const source = sourceLabel(company.source);
  return (
    <Panel title="Record">
      <DefinitionList
        className="grid-cols-2 gap-x-4 sm:grid-cols-2"
        items={[
          { label: "Country", value: countryName(company.country) },
          { label: "City", value: company.city },
          { label: "Industry", value: company.industry },
          { label: "Size", value: company.size },
          {
            label: "Segment",
            value: company.segment && segmentName(settings.segments, company.segment),
          },
          {
            label: "Legal form",
            value: company.legal_form && (
              <>
                {company.legal_form}
                {company.legal_form_source && (
                  <span className="block">
                    <ExternalLink href={company.legal_form_source}>Source</ExternalLink>
                  </span>
                )}
              </>
            ),
          },
          {
            label: "Found by",
            value: source.run ? (
              <TextLink href={links.run(source.run)}>{source.text}</TextLink>
            ) : (
              source.text
            ),
          },
          {
            label: "Found on",
            value: company.source_url && <ExternalLink href={company.source_url} />,
          },
          { label: "Added", value: <Time at={company.created_at} /> },
        ]}
      />
    </Panel>
  );
}
