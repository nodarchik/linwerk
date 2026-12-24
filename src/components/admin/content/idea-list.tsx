import { ArrowUpToLine } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextLink } from "@/components/admin/text-link";
import { discardIdeaAction, promoteIdeaAction } from "@/app/(admin)/admin/(panel)/content/actions";
import { links } from "@/lib/admin/links";
import { viewHref, type View } from "@/lib/admin/view";
import type { ContentItem } from "@/lib/growth/types";
import { CHANNEL_LABELS, Written } from "./labels";

/** Promote and discard, for a row of the list and for the idea's own page. */
export function IdeaButtons({ idea }: { idea: ContentItem }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <ActionForm action={promoteIdeaAction} hidden={{ id: idea.id }} className="gap-2">
        <SubmitButton variant="outline" size="sm">
          <ArrowUpToLine aria-hidden />
          Move to top
        </SubmitButton>
      </ActionForm>
      <ConfirmAction
        action={discardIdeaAction}
        hidden={{ id: idea.id }}
        variant="ghost"
        destructive
        trigger="Discard"
        confirm={{
          title: `Discard "${idea.title}"?`,
          description:
            "It leaves the list and will not be written. You find it under Archived and can bring it back there.",
          label: "Discard idea",
        }}
      />
    </div>
  );
}

export function IdeaList({
  ideas,
  view,
  pillarName,
}: {
  ideas: ContentItem[];
  view: View;
  pillarName: (key: string | null) => string | null;
}) {
  return (
    <ul>
      {ideas.map((idea) => (
        <li
          key={idea.id}
          className="flex flex-col gap-3 border-b px-4 py-4 last:border-0 sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="min-w-0 text-sm">
            <h2 className="font-medium wrap-anywhere">
              <TextLink
                href={viewHref(links.contentItem(idea.id), view.params, { page: view.page })}
              >
                {idea.title}
              </TextLink>
            </h2>
            {idea.summary && (
              <p className="mt-1 max-w-prose text-muted-foreground wrap-anywhere">{idea.summary}</p>
            )}
            <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
              {[CHANNEL_LABELS[idea.channel], pillarName(idea.pillar)].filter(Boolean).join(" · ")}
              {idea.keyword && ` · answers "${idea.keyword}"`}
              {" · written "}
              <Written item={idea} />
            </p>
          </div>
          <IdeaButtons idea={idea} />
        </li>
      ))}
    </ul>
  );
}
