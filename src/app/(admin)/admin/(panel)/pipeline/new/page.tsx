import type { Metadata } from "next";
import { Banner } from "@/components/admin/banner";
import { PageHeader } from "@/components/admin/page-header";
import { CompanyForm } from "@/components/admin/pipeline/company-form";
import { CrumbLabel } from "@/components/admin/shell/crumbs";
import { TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";
import { requireAdmin } from "@/lib/server/admin-auth";
import { panelSettings } from "@/lib/server/growth/admin/shell";
import { enabledSegments } from "@/lib/server/growth/agents/shared";
import { hasDemoData } from "@/lib/server/growth/demo";

export const metadata: Metadata = { title: "Add a company" };

export default async function NewCompanyPage() {
  await requireAdmin(links.pipeline);
  const [settings, demo] = await Promise.all([panelSettings(), hasDemoData()]);
  return (
    <>
      <CrumbLabel>Add a company</CrumbLabel>
      <PageHeader
        title="Add a company"
        description="For a company you have found yourself. It passes the same checks as one the scout finds: a closed country, a stopped company or one on the do-not-contact list is refused."
        actions={<TextLink href={links.pipeline}>Back to Pipeline</TextLink>}
      />
      {demo ? (
        <Banner tone="info" title="Not while demo data is loaded">
          Clear the demo data in Pipeline first, so that real companies are not mixed with it.
        </Banner>
      ) : (
        <CompanyForm
          segments={enabledSegments(settings)}
          minFitScore={settings.scout.minFitScore}
        />
      )}
    </>
  );
}
