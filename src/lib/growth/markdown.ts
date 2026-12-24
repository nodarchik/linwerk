/**
 * A small Markdown reader for the agents' reports: headings, paragraphs, lists, tables, quotes, rules, and bold,
 * italic, code and links inside a line. The admin panel renders the blocks as React elements and the morning email
 * as HTML; neither ever inserts raw model output into a page.
 */

export type Inline =
  | { t: "text"; v: string }
  | { t: "b"; v: Inline[] }
  | { t: "i"; v: Inline[] }
  | { t: "code"; v: string }
  | { t: "a"; href: string; v: Inline[] };

export type Block =
  | { t: "h"; level: 1 | 2 | 3; v: Inline[] }
  | { t: "p"; v: Inline[] }
  | { t: "ul" | "ol"; items: Inline[][] }
  | { t: "table"; head: Inline[][]; rows: Inline[][][] }
  | { t: "quote"; v: Inline[] }
  | { t: "pre"; v: string }
  | { t: "hr" };

// A site link is one slash: browsers read "//" and "/\\" as another host.
const SAFE_LINK = /^(?:https?:\/\/|mailto:|\/(?![/\\]))/i;

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re =
    /(`[^`]+`)|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push({ t: "text", v: s.slice(last, m.index) });
    if (m[1]) out.push({ t: "code", v: m[1].slice(1, -1) });
    else if (m[2] ?? m[3]) out.push({ t: "b", v: parseInline(m[2] ?? m[3]) });
    else if (m[4]) out.push({ t: "i", v: parseInline(m[4]) });
    else if (SAFE_LINK.test(m[6])) out.push({ t: "a", href: m[6], v: parseInline(m[5]) });
    else out.push({ t: "text", v: m[5] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: "text", v: s.slice(last) });
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => parseInline(c.trim()));

export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (/^```/.test(line)) {
      const body: string[] = [];
      for (i += 1; i < lines.length && !/^```/.test(lines[i]); i += 1) body.push(lines[i]);
      blocks.push({ t: "pre", v: body.join("\n") });
      i += 1;
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      blocks.push({
        t: "h",
        level: Math.min(3, h[1].length) as 1 | 2 | 3,
        v: parseInline(h[2].replace(/\s+#+\s*$/, "")),
      });
      i += 1;
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) {
      blocks.push({ t: "hr" });
      i += 1;
      continue;
    }
    if (
      /^\s*\|.*\|\s*$/.test(line) &&
      /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? "") &&
      (lines[i + 1] ?? "").includes("-")
    ) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i += 1)
        rows.push(cells(lines[i]));
      blocks.push({ t: "table", head, rows });
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/;
    const numbered = /^\s*\d+[.)]\s+(.*)$/;
    if (bullet.test(line) || numbered.test(line)) {
      const re = bullet.test(line) ? bullet : numbered;
      const items: Inline[][] = [];
      while (i < lines.length && re.test(lines[i])) {
        let text = lines[i].match(re)![1];
        // A wrapped line belongs to the item above it.
        for (
          i += 1;
          i < lines.length &&
          /^\s{2,}\S/.test(lines[i]) &&
          !bullet.test(lines[i]) &&
          !numbered.test(lines[i]);
          i += 1
        ) {
          text += ` ${lines[i].trim()}`;
        }
        items.push(parseInline(text));
        // A blank line between two items does not end the list: a numbered list would start again at 1.
        let next = i;
        while (next < lines.length && !lines[next].trim()) next += 1;
        if (re.test(lines[next] ?? "")) i = next;
      }
      blocks.push({ t: re === bullet ? "ul" : "ol", items });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i += 1)
        body.push(lines[i].replace(/^\s*>\s?/, ""));
      blocks.push({ t: "quote", v: parseInline(body.join(" ")) });
      continue;
    }
    const para: string[] = [];
    for (
      ;
      i < lines.length &&
      lines[i].trim() &&
      !/^(?:#{1,4}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|\s*>|\s*\||\s*(?:-{3,}|\*{3,})\s*$)/.test(
        lines[i],
      );
      i += 1
    ) {
      para.push(lines[i].trim());
    }
    if (!para.length) {
      para.push(line.trim());
      i += 1;
    }
    blocks.push({ t: "p", v: parseInline(para.join(" ")) });
  }
  return blocks;
}

/** The text of a line without its marks. */
export const plainText = (xs: Inline[]): string =>
  xs.map((x) => (x.t === "text" || x.t === "code" ? x.v : plainText(x.v))).join("");

/** The name a heading is linked to by, as GitHub makes it: the documents are read there as well. */
export const headingId = (v: Inline[]): string =>
  plainText(v)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");

/** The headings of a text in their order, for a list of contents. */
export const headings = (md: string) =>
  parseMarkdown(md).flatMap((b) =>
    b.t === "h" ? [{ level: b.level, id: headingId(b.v), text: plainText(b.v) }] : [],
  );

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The host a web address leads to, or null for any other kind of address. */
function hostOf(href: string): string | null {
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    return new URL(href).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * The host to write behind a link's label: a label can promise anything, so the reader is told where it leads. Empty
 * when the label is that address itself, null when the link is no web address and is not to be one.
 */
export function hostBehind(href: string, label: Inline[]): string | null {
  const host = hostOf(href);
  if (!host) return null;
  const shown = plainText(label)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "");
  const shows = shown.startsWith(host) && !/^[^/?#]/.test(shown.slice(host.length));
  return shows ? "" : host;
}

/** A link as the reader of an email sees it. Without a web address there is nothing to open in a mailbox. */
function linkHtml(href: string, label: Inline[]): string {
  const host = hostBehind(href, label);
  if (host === null) return inlineHtml(label);
  const link = `<a href="${esc(href)}" style="color:#634a7a">${inlineHtml(label)}</a>`;
  return host ? `${link} (${esc(host)})` : link;
}

const inlineHtml = (xs: Inline[]): string =>
  xs
    .map((x) =>
      x.t === "text"
        ? esc(x.v)
        : x.t === "b"
          ? `<strong>${inlineHtml(x.v)}</strong>`
          : x.t === "i"
            ? `<em>${inlineHtml(x.v)}</em>`
            : x.t === "code"
              ? `<code style="font-family:ui-monospace,Menlo,monospace;font-size:13px;background:#f1efea;padding:1px 4px;border-radius:4px">${esc(x.v)}</code>`
              : linkHtml(x.href, x.v),
    )
    .join("");

/** Markdown as email-safe HTML with inline styles. Everything is escaped, and only http and https links survive. */
export function markdownToHtml(md: string): string {
  const cell = "padding:6px 10px;border-bottom:1px solid #e3e1dc;text-align:left;font-size:14px";
  return parseMarkdown(md)
    .map((b) => {
      switch (b.t) {
        case "h":
          return `<h${b.level} style="font-size:${[22, 17, 15][b.level - 1]}px;margin:22px 0 8px;color:#1b0624">${inlineHtml(b.v)}</h${b.level}>`;
        case "p":
          return `<p style="margin:0 0 12px;line-height:1.55">${inlineHtml(b.v)}</p>`;
        case "ul":
        case "ol":
          return `<${b.t} style="margin:0 0 12px;padding-left:22px;line-height:1.55">${b.items.map((it) => `<li>${inlineHtml(it)}</li>`).join("")}</${b.t}>`;
        case "table":
          return `<table style="border-collapse:collapse;margin:0 0 14px"><thead><tr>${b.head.map((c) => `<th style="${cell};font-weight:600">${inlineHtml(c)}</th>`).join("")}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td style="${cell}">${inlineHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        case "quote":
          return `<blockquote style="margin:0 0 12px;padding-left:12px;border-left:3px solid #d6d3cc;color:#6a5f70">${inlineHtml(b.v)}</blockquote>`;
        case "pre":
          return `<pre style="background:#f1efea;padding:10px;border-radius:6px;font-size:13px;overflow:auto">${esc(b.v)}</pre>`;
        case "hr":
          return `<hr style="border:0;border-top:1px solid #e3e1dc;margin:18px 0">`;
      }
    })
    .join("\n");
}
