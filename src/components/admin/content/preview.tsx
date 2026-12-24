import { ArticleBlocks } from "@/components/admin/article-blocks";
import { Panel } from "@/components/admin/panel";
import { count } from "@/lib/admin/format";
import type { ContentItem } from "@/lib/growth/types";
import { postText, type ContentDetail } from "@/lib/server/growth/admin/content";

/** The article as the website sets it out: label, reading time, title, summary, body. */
export function ArticlePreview({ item }: { item: ContentItem }) {
  return (
    <Panel title="Preview">
      <article className="flex flex-col gap-4 py-2">
        <header className="flex max-w-prose flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            {[item.tag, item.minutes && `${item.minutes} min read`].filter(Boolean).join(" · ")}
          </p>
          <h3 className="text-2xl font-semibold tracking-tight wrap-anywhere">{item.title}</h3>
          {item.summary && (
            <p className="text-base text-muted-foreground wrap-anywhere">{item.summary}</p>
          )}
        </header>
        <ArticleBlocks blocks={item.body} />
      </article>
    </Panel>
  );
}

/** A post as the feed shows it: two lines, then "see more". The whole text follows. */
export function PostPreview({ detail }: { detail: ContentDetail }) {
  const text = postText(detail.item);
  return (
    <>
      <Panel
        title="What readers see first"
        description="LinkedIn shows about two lines and hides the rest behind “see more”."
      >
        <div className="max-w-lg text-sm">
          <p className="font-semibold">{detail.company}</p>
          <p className="mt-2 line-clamp-2 whitespace-pre-line wrap-anywhere">{text}</p>
          {/* A guess at what overflows two lines; a short post is shown whole, without the link. */}
          {(text.length > 140 || text.split("\n").length > 2) && (
            <p aria-hidden className="text-right text-muted-foreground">
              …see more
            </p>
          )}
        </div>
      </Panel>
      <Panel title="The whole post" description={`${count(text.length)} of 3,000 characters`}>
        <p className="max-w-lg text-sm/relaxed whitespace-pre-wrap wrap-anywhere">{text}</p>
      </Panel>
    </>
  );
}
