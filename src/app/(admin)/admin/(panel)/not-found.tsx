import { SearchX } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { CrumbLabel } from "@/components/admin/shell/crumbs";
import { TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";

/** For notFound() on a detail page, and for an address the panel does not know. */
export default function PanelNotFound() {
  return (
    <>
      <CrumbLabel>Not found</CrumbLabel>
      <PageHeader title="Not found" />
      <Panel>
        <EmptyState
          icon={SearchX}
          title="There is nothing at this address"
          description="It may have been deleted, or it was part of the demo data."
          action={<TextLink href={links.overview}>Back to the overview</TextLink>}
        />
      </Panel>
    </>
  );
}
