import { AGENT_LABELS } from "@/lib/growth/settings";
import type { AgentId } from "@/lib/growth/types";

/** Where each thing lives in the panel. Build every internal link from here, so that a page can move in one place. */
export const links = {
  overview: "/admin",
  login: "/admin/login",
  agents: "/admin/agents",
  agent: (id: AgentId) => `/admin/agents/${id}`,
  run: (id: number) => `/admin/runs/${id}`,
  pipeline: "/admin/pipeline",
  stage: (stage: string) => `/admin/pipeline?stage=${stage}`,
  company: (id: number) => `/admin/pipeline/${id}`,
  /** Without a view: the drafts that need approval. */
  outreach: "/admin/outreach",
  outreachView: (view: "scheduled" | "sent" | "blocked" | "failed" | "rejected") =>
    `/admin/outreach?view=${view}`,
  /** Without a view: the open handoffs. */
  inbox: "/admin/inbox",
  inboxView: (view: "replies" | "later" | "done") => `/admin/inbox?view=${view}`,
  /** Without a view: what needs approval. */
  content: "/admin/content",
  contentItem: (id: number) => `/admin/content/${id}`,
  reports: "/admin/reports",
  report: (id: number) => `/admin/reports/${id}`,
  /** Without a view: the lessons. */
  learning: "/admin/learning",
  learningView: (view: "playbooks" | "experiments") => `/admin/learning?view=${view}`,
  /** Without a section: operations, with the kill switch and the sending mode. */
  settings: "/admin/settings",
  settingsSection: (section: "agents" | "sender" | "targeting" | "facts" | "data" | "health") =>
    `/admin/settings?section=${section}`,
  messages: "/admin/messages",
  /** One message from the website's forms. The emails to the team lead here. */
  message: (id: number | string) => `/admin/messages?m=${id}`,
  /** A file, and a line in the log each time: only ever in a plain <a download>, never in next/link, which prefetches. */
  export: "/admin/export",
  /** Without a view: every entry. */
  activity: "/admin/activity",
  guide: "/admin/guide",
  cv: (messageId: number) => `/admin/cv/${messageId}`,
};

export type SectionKey =
  | "overview"
  | "agents"
  | "pipeline"
  | "outreach"
  | "inbox"
  | "content"
  | "reports"
  | "learning"
  | "settings"
  | "messages"
  | "activity"
  | "guide";

export const SECTIONS: { key: SectionKey; label: string; href: string }[] = [
  { key: "overview", label: "Overview", href: links.overview },
  { key: "outreach", label: "Outreach", href: links.outreach },
  { key: "inbox", label: "Inbox", href: links.inbox },
  { key: "content", label: "Content", href: links.content },
  { key: "pipeline", label: "Pipeline", href: links.pipeline },
  { key: "agents", label: "Agents", href: links.agents },
  { key: "reports", label: "Reports", href: links.reports },
  { key: "learning", label: "Learning", href: links.learning },
  { key: "messages", label: "Website messages", href: links.messages },
  { key: "activity", label: "Activity log", href: links.activity },
  { key: "settings", label: "Settings", href: links.settings },
  { key: "guide", label: "Guide", href: links.guide },
];

const byKey = Object.fromEntries(SECTIONS.map((s) => [s.key, s])) as Record<
  SectionKey,
  (typeof SECTIONS)[number]
>;

/** The section a path belongs to. The trace of a run has its own address and belongs to Agents. */
export function sectionOf(pathname: string): SectionKey {
  const segment = pathname.split("/")[2] ?? "";
  if (segment === "runs") return "agents";
  return segment in byKey ? (segment as SectionKey) : "overview";
}

/** The breadcrumbs of a path. `label` names the last one on a detail page. */
export function crumbsFor(
  pathname: string,
  label?: string | null,
): { label: string; href: string }[] {
  const [, , segment, id] = pathname.split("/");
  const section = byKey[sectionOf(pathname)];
  const trail = [{ label: section.label, href: section.href }];
  if (!id) return trail;
  const fallback =
    segment === "agents" && id in AGENT_LABELS
      ? AGENT_LABELS[id as AgentId].name
      : segment === "runs"
        ? `Run ${id}`
        : `No. ${id}`;
  return [...trail, { label: label || fallback, href: pathname }];
}

/** The row id in a search parameter such as ?m=, or 0 when there is none or it is something else. */
export const idFrom = (value: string | string[] | undefined): number =>
  typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : 0;

/** The page of the message that ?m= names, or else `path`: where a page that takes ?m= leads back to after signing in. */
export function messageOr(path: string, params: { m?: string | string[] }): string {
  const id = idFrom(params.m);
  return id ? links.message(id) : path;
}

/**
 * Not pages to be led to: the sign-in itself, and the two addresses that answer with a file. Those write a line in the
 * activity log whenever they are called, so only a click on the panel's own download link may call them, never a
 * redirect or a prefetch. Whatever ends the name counts, not only a slash: Next and the hosting have addresses of their
 * own for the same route, such as /admin/export.rsc.
 */
const NOT_A_PAGE = /^\/admin\/(?:login|export|cv)(?![\w-])/;

/**
 * A page of the panel to go to after signing in; anything else becomes the overview. What counts is where a browser
 * would go, so the text is resolved the way a browser does it and the result is returned, never the input: a check of
 * the first characters lets "/admin/..//evil.example" through, which leads to another site.
 */
export function safeReturnPath(to: unknown): string {
  if (typeof to !== "string" || to.length > 500 || !to.startsWith("/")) return links.overview;
  // Browsers read a backslash as a slash and drop line breaks and tabs, so none of them belongs in here. Next ends a
  // redirect at a semicolon, so that it would lead elsewhere than what is checked here.
  if (/[\\;\s\u0000-\u001f\u007f]/.test(to)) return links.overview;
  const origin = "http://panel.invalid";
  let url: URL;
  try {
    url = new URL(to, origin);
  } catch {
    return links.overview;
  }
  const { pathname, search } = url;
  // No page of the panel has an encoded character in its path. One that does, such as /admin/%2Fexport, is a spelling
  // that somebody on the way may decode, once or twice, into an address that is refused here.
  if (url.origin !== origin || pathname.includes("//") || pathname.includes("%"))
    return links.overview;
  if (!/^\/admin(?:\/|$)/.test(pathname) || NOT_A_PAGE.test(pathname)) return links.overview;
  return pathname + search;
}
