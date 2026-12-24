import type { ArticleBlock } from "@/data/articles";
import { cn } from "@/lib/utils";

/** The body of a blog article, or a LinkedIn post (one string), as a preview. Plain text only, whoever wrote it. */
export function ArticleBlocks({
  blocks,
  className,
}: {
  blocks: ArticleBlock[];
  className?: string;
}) {
  return (
    <div
      className={cn("flex max-w-prose flex-col gap-4 text-base/relaxed wrap-anywhere", className)}
    >
      {blocks.map((b, i) => {
        if (typeof b === "string")
          return (
            <p key={i} className="whitespace-pre-line">
              {b}
            </p>
          );
        if ("h" in b)
          return (
            <h3 key={i} className="mt-2 text-lg font-semibold">
              {b.h}
            </h3>
          );
        if ("list" in b)
          return (
            <ul key={i} className="flex list-disc flex-col gap-1.5 pl-5">
              {b.list.map((item, j) => (
                <li key={j}>{item}</li>
              ))}
            </ul>
          );
        return (
          <blockquote key={i} className="border-l-2 border-ring pl-4 text-lg">
            {b.quote}
          </blockquote>
        );
      })}
    </div>
  );
}
