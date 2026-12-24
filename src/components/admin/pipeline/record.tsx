import { RefreshCw } from "lucide-react";
import {
  correctRecordAction,
  researchAgainAction,
} from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { DefinitionList } from "@/components/admin/definition-list";
import { Disclosure } from "@/components/admin/disclosure";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, Linkified, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import type { Company, Signal } from "@/lib/growth/types";
import { recordKey } from "@/lib/server/growth/admin/pipeline";
import { countryName, segmentName, signalDate, sourceLabel } from "./labels";

/** A signal as research saved it. Its fields were written by a model, so none of them is taken for granted. */
const usable = (s: Signal) => typeof s?.detail === "string" && s.detail !== "";

/** "new_cto" as "New cto". */
const typeLabel = (type: string) =>
  type.charAt(0).toUpperCase() + type.slice(1).replaceAll("_", " ");

/** What research found about the company, with the page behind each finding. `open`: it may be researched again. */
export function ResearchPanel({ company, open }: { company: Company; open: boolean }) {
  const signals = (Array.isArray(company.signals) ? company.signals : [])
    .filter(usable)
    .sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
  const nothing = !company.summary && !company.fit_reason && !signals.length;
  const { research_requested_at: asked, researched_again_at: done } = company;
  const waiting = asked !== null && (done === null || done < asked);
  return (
    <Panel
      title="Research"
      description={
        waiting && (
          <>
            More research was asked for <Time at={asked} />
          </>
        )
      }
      actions={
        open && (
          <ConfirmAction
            action={researchAgainAction}
            hidden={{ id: company.id }}
            trigger={
              <>
                <RefreshCw aria-hidden />
                Research again
              </>
            }
            confirm={{
              title: `Research ${company.name} again?`,
              description:
                "The scout looks for news and contacts and scores the company afresh. It costs one run of the scout, which counts towards today's model budget. It starts at once, or after the scout's current work, and takes a few minutes.",
              label: "Research again",
            }}
          />
        )
      }
      className="lg:col-span-2"
    >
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
      <div className="mt-3 border-t pt-2">
        <Disclosure strong label="Correct the country or the legal form">
          {/* A refresh leaves what stands in the fields, so without the key they would hold the old record. */}
          <ActionForm
            key={recordKey(company)}
            action={correctRecordAction}
            hidden={{ id: company.id, seen: recordKey(company) }}
            className="gap-3"
          >
            <TextField
              name="country"
              label="Country"
              hint="Two letters, such as GB, US or AE. It decides who there may be emailed."
              defaultValue={company.country ?? ""}
              maxLength={2}
              autoComplete="off"
            />
            <TextField
              name="legalForm"
              label="Legal form"
              placeholder="Ltd, PLC, LLP"
              defaultValue={company.legal_form ?? ""}
              maxLength={100}
              autoComplete="off"
            />
            <TextField
              name="legalFormSource"
              label="Page that states the legal form"
              placeholder="https://"
              hint="The company's legal notice or its entry in the public register."
              defaultValue={company.legal_form_source ?? ""}
              maxLength={1000}
              autoComplete="off"
            />
            <div>
              <SubmitButton variant="outline" size="sm">
                Save
              </SubmitButton>
            </div>
          </ActionForm>
        </Disclosure>
      </div>
    </Panel>
  );
}
