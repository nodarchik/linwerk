import type { Metadata } from "next";
import { PageHeader } from "@/components/admin/page-header";
import { Agents } from "@/components/admin/settings/agents";
import { Data } from "@/components/admin/settings/data";
import { Facts } from "@/components/admin/settings/facts";
import { Health } from "@/components/admin/settings/health";
import { Operations } from "@/components/admin/settings/operations";
import { Sender } from "@/components/admin/settings/sender";
import { Targeting } from "@/components/admin/settings/targeting";
import { ViewTabs } from "@/components/admin/view-tabs";
import { links } from "@/lib/admin/links";
import { parseView } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import { panelSettings } from "@/lib/server/growth/admin/shell";

export const metadata: Metadata = { title: "Settings" };

const SECTIONS = {
  agents: { label: "Agents", View: Agents },
  sender: { label: "Sender", View: Sender },
  targeting: { label: "Targeting", View: Targeting },
  facts: { label: "Facts", View: Facts },
  data: { label: "Data, report and content", View: Data },
  health: { label: "Health", View: Health },
};
type Section = keyof typeof SECTIONS;
const NAMES = Object.keys(SECTIONS) as Section[];

export default async function SettingsPage({ searchParams }: PageProps<"/admin/settings">) {
  await requireAdmin(links.settings);
  const view = parseView(await searchParams, { filters: { section: NAMES } });
  const section = view.filters.section as Section | undefined;
  const settings = await panelSettings();
  const View = section ? SECTIONS[section].View : Operations;

  return (
    <>
      <PageHeader
        title="Settings"
        description="How the agents behave and what the system may do. Each part is saved by itself."
      />
      <ViewTabs
        label="Settings"
        current={section ?? "operations"}
        tabs={[
          { value: "operations", label: "Operations", href: links.settings },
          ...NAMES.map((value) => ({
            value,
            label: SECTIONS[value].label,
            href: links.settingsSection(value),
          })),
        ]}
      />
      <View settings={settings} />
    </>
  );
}
