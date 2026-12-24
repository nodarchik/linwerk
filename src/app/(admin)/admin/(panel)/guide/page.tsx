import { BookOpen } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/admin/empty-state";
import { Markdown } from "@/components/admin/markdown";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";
import { headings } from "@/lib/growth/markdown";
import { requireAdmin } from "@/lib/server/admin-auth";
import { readGuide } from "@/lib/server/growth/admin/guide";

export const metadata: Metadata = { title: "Guide" };

export default async function GuidePage() {
  await requireAdmin(links.guide);
  const guide = await readGuide();
  return (
    <>
      <PageHeader title="Guide" description="How to use this panel, screen by screen." />
      {guide ? (
        <>
          <Panel title="Contents">
            <ul className="gap-x-8 text-sm sm:columns-2">
              {headings(guide).map((h) => (
                <li key={h.id} className={h.level > 2 ? "py-0.5 pl-4" : "py-0.5 font-medium"}>
                  <TextLink href={`${links.guide}#${h.id}`}>{h.text}</TextLink>
                </li>
              ))}
            </ul>
          </Panel>
          <Panel title="Using the panel">
            <Markdown source={guide} anchors className="max-w-3xl" />
          </Panel>
        </>
      ) : (
        <Panel title="Using the panel">
          <EmptyState
            icon={BookOpen}
            title="The guide is not part of this installation"
            description="It is the file docs/growth/admin-guide.md in the code of the website. A developer can add it."
          />
        </Panel>
      )}
    </>
  );
}
