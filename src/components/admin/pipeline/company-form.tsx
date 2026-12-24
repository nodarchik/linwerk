import { addCompanyAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { SelectField, TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import type { Segment } from "@/lib/growth/settings";
import { companyInput } from "@/lib/server/growth/agents/scout";

const SIGNALS: Record<string, string> = {
  funding: "Funding",
  hiring: "Hiring",
  leadership: "New leadership",
  launch: "Product launch",
  programme: "New programme",
  client_win: "New client",
  other: "Something else",
};

const GRID = "grid items-start gap-3 md:grid-cols-2";

/** A company found by a person. It asks for what the scout has to give too, because the emails are written from it. */
export function CompanyForm({
  segments,
  minFitScore,
}: {
  segments: Segment[];
  minFitScore: number;
}) {
  return (
    <ActionForm action={addCompanyAction}>
      <Panel title="The company">
        <div className={GRID}>
          <TextField name="name" label="Name" maxLength={200} autoComplete="off" required />
          <TextField
            name="domain"
            label="Website"
            placeholder="company.com"
            hint="If this website is on record already, what you enter replaces what stands there."
            maxLength={254}
            autoComplete="off"
            required
          />
          <TextField
            name="country"
            label="Country of the head office"
            hint="Two letters, such as GB, US or AE. The country decides who there may be emailed."
            maxLength={2}
            autoComplete="off"
            required
          />
          <TextField name="city" label="City (optional)" maxLength={100} autoComplete="off" />
          <TextField
            name="industry"
            label="Industry"
            placeholder="Logistics software"
            maxLength={100}
            autoComplete="off"
            required
          />
          <SelectField
            name="size"
            label="People"
            defaultValue="unknown"
            options={companyInput.shape.size.options.map((value) => ({
              value,
              label: value === "unknown" ? "Not known" : value,
            }))}
          />
          <TextField
            name="legal_form"
            label="Legal form (optional)"
            placeholder="Ltd, PLC, LLP"
            hint="As its website or the public register states it. In the United Kingdom nobody may be emailed without it."
            maxLength={100}
            autoComplete="off"
          />
          <TextField
            name="legal_form_source"
            label="Page that states the legal form"
            placeholder="https://"
            maxLength={1000}
            autoComplete="off"
          />
        </div>
      </Panel>
      <Panel
        title="Why it may need us"
        description="The outreach agent writes from this. Write roles, not names: people are not recorded here."
      >
        <div className="flex flex-col gap-3">
          <TextField
            name="summary"
            label="What it does, and why it may need engineers now"
            rows={3}
            maxLength={1000}
            required
          />
          <div className={GRID}>
            <SelectField
              name="signal_type"
              label="Kind of news"
              options={Object.entries(SIGNALS).map(([value, label]) => ({ value, label }))}
              required
            />
            <TextField
              name="signal_date"
              label="When (optional)"
              placeholder="2026-04"
              hint="Year and month, or the full date."
              maxLength={10}
              autoComplete="off"
            />
            <TextField
              name="signal_detail"
              label="What happened"
              placeholder="Raised 12 million euros to expand its platform team"
              maxLength={500}
              autoComplete="off"
              required
            />
            <TextField
              name="signal_url"
              label="Page that reports it"
              placeholder="https://"
              maxLength={1000}
              autoComplete="off"
              required
            />
          </div>
        </div>
      </Panel>
      <Panel title="How well it fits">
        <div className={GRID}>
          <SelectField
            name="segment"
            label="Segment"
            options={segments.map((s) => ({ value: s.key, label: s.name }))}
            required
          />
          <TextField
            name="fit_score"
            label="Fit, from 0 to 100"
            type="number"
            min={0}
            max={100}
            step={1}
            inputMode="numeric"
            hint={`From ${minFitScore} the company is ready for outreach at once, without a second decision.`}
            required
          />
          <TextField
            name="fit_reason"
            label="Why this score"
            maxLength={500}
            autoComplete="off"
            required
          />
          <TextField
            name="source_url"
            label="Page that says who they are"
            placeholder="https://"
            maxLength={1000}
            autoComplete="off"
            required
          />
        </div>
      </Panel>
      <div>
        <SubmitButton>Add company</SubmitButton>
      </div>
    </ActionForm>
  );
}
