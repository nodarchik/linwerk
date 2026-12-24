import Link from "next/link";
import { ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { splitWarnings } from "@/lib/growth/article-text";
import type { ContentItem } from "@/lib/growth/types";
import type { ContentRow, ContentView } from "@/lib/server/growth/admin/content";
import { cn } from "@/lib/utils";

export const CHANNEL_LABELS: Record<ContentItem["channel"], string> = {
  blog: "Blog",
  linkedin: "LinkedIn",
};

export const VIEW_LABELS: Record<ContentView, string> = {
  approve: "Needs approval",
  drafts: "Drafts",
  ideas: "Ideas",
  approved: "Approved",
  published: "Published",
  rejected: "Rejected",
  archived: "Archived",
};

/** Whether the guards left anything for a person, in one or two labels. */
export function ChecksBadges({ item }: { item: ContentRow }) {
  const { guard, problems } = item;
  if (problems.length) return <ToneBadge tone="danger">Stopped by a rule</ToneBadge>;
  if (!guard) return <ToneBadge>Not checked</ToneBadge>;
  if (!guard.ok || guard.blocks.length)
    return <ToneBadge tone="danger">Stopped by a rule</ToneBadge>;
  const { figures, other } = splitWarnings(guard.warnings);
  if (!figures.length && !other.length) return <ToneBadge tone="success">Passed</ToneBadge>;
  return (
    <span className="flex flex-wrap gap-1">
      {figures.length > 0 && (
        <ToneBadge tone="warning">
          {plural(figures.length, "figure", "figures")} to compare
        </ToneBadge>
      )}
      {other.length > 0 && (
        <ToneBadge tone="warning">{plural(other.length, "warning", "warnings")}</ToneBadge>
      )}
    </span>
  );
}

/** When a piece was written and by which run. */
export function Written({ item }: { item: ContentItem }) {
  return (
    <span className="whitespace-nowrap">
      <Time at={item.created_at} />
      {item.run_id !== null && (
        <>
          {" by "}
          <TextLink href={links.run(item.run_id)}>run {item.run_id}</TextLink>
        </>
      )}
    </span>
  );
}

/** The article's page on the public site. Only a well-formed slug becomes an address. */
export function LiveLink({ slug, className }: { slug: string | null; className?: string }) {
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  return (
    <Link
      href={`/blog/${slug}`}
      target="_blank"
      prefetch={false}
      className={cn(
        "rounded-sm underline decoration-foreground/30 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "wrap-anywhere",
        className,
      )}
    >
      View live page
      <span className="sr-only"> (opens in a new tab)</span>
    </Link>
  );
}
