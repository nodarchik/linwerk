import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";
import type { Tone } from "@/lib/admin/status";
import { legalFormProblem } from "@/lib/growth/compliance";
import { recipientRule } from "@/lib/growth/compliance-rules";
import type { Settings } from "@/lib/growth/settings";
import type { Company } from "@/lib/growth/types";
import { approachFor, type Approach } from "@/lib/server/growth/agents/shared";
import { countryName } from "./labels";

const HEADLINES: Record<Approach["email"], { tone: Tone; label: string }> = {
  named: { tone: "success", label: "Email to a named person" },
  role_only: { tone: "warning", label: "Email to a general mailbox only" },
  none: { tone: "danger", label: "No unsolicited email" },
};

/** What the rules allow in the company's country, and why. */
export function ApproachPanel({ company, settings }: { company: Company; settings: Settings }) {
  const approach = approachFor(company.country, { settings, company: company.country });
  const rule = recipientRule(company.country, company.country);
  const head = HEADLINES[approach.email];
  const regionOff = company.region !== null && !settings.regions[company.region];
  const formProblem =
    approach.email !== "none" && rule.corporateOnly ? legalFormProblem(company) : null;
  return (
    <Panel title={`Contact rules: ${countryName(company.country)}`}>
      <div className="flex flex-col gap-3 text-sm wrap-anywhere">
        <p>
          <ToneBadge tone={head.tone}>{head.label}</ToneBadge>
        </p>
        {approach.email === "none" && (
          <p className="font-medium">
            {/* LinkedIn notes go to named people, who are only kept while the setting allows it. */}
            {settings.outreach.namedContacts
              ? "A person sends LinkedIn notes by hand."
              : "The system writes to nobody here."}
          </p>
        )}
        <p>{approach.note}</p>
        {regionOff && (
          <p className="text-warning">
            The region {company.region} is switched off in{" "}
            <TextLink href={links.settingsSection("targeting")}>Targeting</TextLink>, so nobody here
            is written to.
          </p>
        )}
        {formProblem && (
          <p className="text-warning">Nobody here may be emailed yet: {formProblem}.</p>
        )}
        <div className="border-t pt-3 text-muted-foreground">
          <p>{rule.note}</p>
          <p className="mt-1">
            {rule.review && approach.email !== "none" && "A person approves every email. "}
            {rule.source && <ExternalLink href={rule.source}>Source of the rule</ExternalLink>}
          </p>
        </div>
      </div>
    </Panel>
  );
}
