import { hostBehind, type Inline } from "@/lib/growth/markdown";
import { safeReturnPath } from "./links";

export type LinkTarget =
  | { kind: "panel"; href: string }
  /** `host` is written behind the label, unless it is empty because the label shows it. */
  | { kind: "web"; href: string; host: string };

/**
 * Where a link in a text that a model wrote may lead: to a page of this panel, or to a web address that the reader can
 * see. Anything else is null and stays plain text, the panel's downloads too: the link is prefetched as soon as it is on
 * the screen, which would write a download that nobody made into the activity log. The morning email follows the same
 * rule (lib/growth/markdown.ts).
 */
export function linkTarget(href: string, label: Inline[]): LinkTarget | null {
  const [path] = href.split("#");
  // The path is resolved as a browser would do it: "/admin/..//evil.example" begins like a page of the panel.
  if (/^\/admin(?:$|[/?])/.test(path) && safeReturnPath(path) === path)
    return { kind: "panel", href };
  const host = hostBehind(href, label);
  return host === null ? null : { kind: "web", href, host };
}
