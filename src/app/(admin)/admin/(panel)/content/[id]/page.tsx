import { ArrowLeft, PencilLine } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Banner } from "@/components/admin/banner";
import { ChecksPanel, SourcesPanel } from "@/components/admin/content/checks-panel";
import { DecisionPanel } from "@/components/admin/content/decision-panel";
import { Editor } from "@/components/admin/content/editor";
import { IdeaButtons } from "@/components/admin/content/idea-list";
import { CHANNEL_LABELS, Written } from "@/components/admin/content/labels";
import { ArticlePreview, PostPreview } from "@/components/admin/content/preview";
import { DefinitionList } from "@/components/admin/definition-list";
import { PageHeader } from "@/components/admin/page-header";
import { Panel } from "@/components/admin/panel";
import { CrumbLabel } from "@/components/admin/shell/crumbs";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { parseView } from "@/lib/admin/view";
import { requireAdmin } from "@/lib/server/admin-auth";
import { contentDetail, EDITABLE, type ContentDetail } from "@/lib/server/growth/admin/content";
import { detailTitle } from "@/lib/server/growth/admin/title";

/** The largest number the id column holds; a longer one in the address is no piece at all. */
const MAX_ID = 2_147_483_647;

/** Read once for the title and the page together. */
const load = cache(async (id: string) =>
  /^[1-9]\d{0,9}$/.test(id) && Number(id) <= MAX_ID ? contentDetail(Number(id)) : null,
);

export async function generateMetadata({
  params,
}: PageProps<"/admin/content/[id]">): Promise<Metadata> {
  const { id } = await params;
  return detailTitle("Content", async () => (await load(id))?.item.title);
}

export default async function ContentItemPage({
  params,
  searchParams,
}: PageProps<"/admin/content/[id]">) {
  await requireAdmin(links.content);
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const detail = await load(id);
  if (!detail) notFound();

  const { item } = detail;
  const path = links.contentItem(item.id);
  const editable = EDITABLE.includes(item.status);
  const editing = editable && parseView(query, { filters: { edit: ["1"] } }).filters.edit === "1";

  return (
    <>
      <CrumbLabel>{item.title}</CrumbLabel>
      <PageHeader
        title={item.title}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge kind="content" value={item.status} />
            <span>
              {[CHANNEL_LABELS[item.channel], detail.pillar].filter(Boolean).join(" · ")} · written{" "}
              <Written item={item} />
            </span>
          </span>
        }
        actions={
          editable && (
            <Button asChild variant="outline">
              {editing ? (
                <Link href={path}>
                  <ArrowLeft aria-hidden />
                  Back to preview
                </Link>
              ) : (
                <Link href={`${path}?edit=1`}>
                  <PencilLine aria-hidden />
                  Edit
                </Link>
              )}
            </Button>
          )
        }
      />

      {item.status === "pending_approval" && item.reject_reason && (
        <Banner tone="warning" title="This is not published">
          {item.reject_reason}
        </Banner>
      )}
      {item.status === "rejected" && item.reject_reason && (
        <Banner tone="info" title="Why it was rejected">
          {item.reject_reason}
        </Banner>
      )}

      {item.status === "idea" ? (
        <Idea detail={detail} />
      ) : (
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]">
          <div className="flex min-w-0 flex-col gap-3">
            {editing ? (
              <Editor detail={detail} />
            ) : item.channel === "blog" ? (
              <ArticlePreview item={item} />
            ) : (
              <PostPreview detail={detail} />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            <ChecksPanel detail={detail} />
            <SourcesPanel detail={detail} />
            {/* While editing there is nothing to decide: what is on screen is not what is stored. */}
            {!editing && <DecisionPanel detail={detail} />}
            {!editing && <Details detail={detail} />}
          </div>
        </div>
      )}
    </>
  );
}

function Details({ detail }: { detail: ContentDetail }) {
  const { item } = detail;
  const metrics = Object.entries(item.metrics)
    .map(([name, value]) => `${count(value)} ${name}`)
    .join(", ");
  const items = [
    ...(item.channel === "blog"
      ? [
          { label: "Slug", value: item.slug },
          { label: "Keyword", value: item.keyword },
          { label: "Tag", value: item.tag },
          { label: "Reading time", value: item.minutes && `${item.minutes} min` },
        ]
      : [{ label: "Name of the post", value: item.title }]),
    { label: "Written as", value: item.author },
    { label: "Results", value: metrics },
  ];
  return (
    <Panel title="Details">
      <DefinitionList items={items} className="sm:grid-cols-1" />
    </Panel>
  );
}

function Idea({ detail }: { detail: ContentDetail }) {
  const { item } = detail;
  return (
    <Panel title="Idea" description="The marketing agent writes the piece from this.">
      <div className="flex flex-col gap-4">
        <DefinitionList
          items={[
            { label: "Angle", value: item.summary },
            { label: "Keyword", value: item.keyword },
          ]}
        />
        <IdeaButtons idea={item} />
      </div>
    </Panel>
  );
}
