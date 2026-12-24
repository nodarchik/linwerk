import { Fragment, type ReactNode } from "react";
import { linkTarget } from "@/lib/admin/link-target";
import {
  headingId,
  parseMarkdown,
  plainText,
  type Block,
  type Inline,
} from "@/lib/growth/markdown";
import { cn } from "@/lib/utils";
import { ExternalLink, TextLink } from "./text-link";

function inline(parts: Inline[]): ReactNode {
  return parts.map((p, i) => {
    switch (p.t) {
      case "text":
        return <Fragment key={i}>{p.v}</Fragment>;
      case "b":
        return (
          <strong key={i} className="font-semibold">
            {inline(p.v)}
          </strong>
        );
      case "i":
        return <em key={i}>{inline(p.v)}</em>;
      case "code":
        return (
          <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
            {p.v}
          </code>
        );
      case "a": {
        const to = linkTarget(p.href, p.v);
        if (!to) return <Fragment key={i}>{inline(p.v)}</Fragment>;
        if (to.kind === "panel")
          return (
            <TextLink key={i} href={to.href}>
              {inline(p.v)}
            </TextLink>
          );
        return (
          <Fragment key={i}>
            <ExternalLink href={to.href}>{inline(p.v)}</ExternalLink>
            {to.host && ` (${to.host})`}
          </Fragment>
        );
      }
    }
  });
}

/** `levels`: the heading levels the text uses, highest first. A model may start with any of them. */
function block(b: Block, key: number, levels: number[], anchors: boolean): ReactNode {
  switch (b.t) {
    case "h": {
      // The page has its h1 and the box its h2, so the highest level used here is an h3, and none is skipped.
      const Tag = (["h3", "h4", "h5"] as const)[levels.indexOf(b.level)];
      return (
        <Tag
          key={key}
          // The header of the panel stays in place and would cover a heading that was jumped to.
          {...(anchors && { id: headingId(b.v) })}
          className={cn(
            "font-semibold",
            b.level === 1 ? "text-base" : "text-sm",
            anchors && "scroll-mt-20",
          )}
        >
          {inline(b.v)}
        </Tag>
      );
    }
    case "p":
      return <p key={key}>{inline(b.v)}</p>;
    case "ul":
    case "ol": {
      const Tag = b.t;
      return (
        <Tag
          key={key}
          className={cn("flex flex-col gap-1 pl-5", b.t === "ul" ? "list-disc" : "list-decimal")}
        >
          {b.items.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </Tag>
      );
    }
    case "table":
      return (
        <div
          key={key}
          className="overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label={`Table: ${b.head.map(plainText).join(", ")}`}
        >
          {/* On a phone the table scrolls to the side; it does not break its words to fit. */}
          <table className="w-full text-left wrap-break-word">
            <thead>
              <tr className="border-b">
                {b.head.map((c, i) => (
                  <th key={i} className="py-1.5 pr-4 font-medium last:pr-0">
                    {inline(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i} className="border-b last:border-0">
                  {r.map((c, j) => (
                    <td key={j} className="py-1.5 pr-4 align-top tabular-nums last:pr-0">
                      {inline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "quote":
      return (
        <blockquote key={key} className="border-l-2 border-input pl-3 text-muted-foreground">
          {inline(b.v)}
        </blockquote>
      );
    case "pre":
      return (
        <pre key={key} className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
          {b.v}
        </pre>
      );
    case "hr":
      return <hr key={key} />;
  }
}

/**
 * Markdown written by a model, as React elements. Nothing in it can become HTML. `limit` shows only the first blocks.
 * `anchors` gives the headings names to link to; only for a text of ours that is alone on its page.
 */
export function Markdown({
  source,
  limit,
  anchors = false,
  className,
}: {
  source: string;
  limit?: number;
  anchors?: boolean;
  className?: string;
}) {
  const blocks = parseMarkdown(source);
  const levels = [...new Set(blocks.flatMap((b) => (b.t === "h" ? [b.level] : [])))].sort();
  return (
    <div className={cn("flex max-w-prose flex-col gap-3 text-sm/relaxed wrap-anywhere", className)}>
      {(limit ? blocks.slice(0, limit) : blocks).map((b, i) => block(b, i, levels, anchors))}
    </div>
  );
}
