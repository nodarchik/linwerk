import "server-only";
import { getArticle } from "@/data/articles";
import { splitWarnings } from "@/lib/growth/article-text";
import { blocksText, claimProblems } from "@/lib/growth/quality";
import type { FactSheet } from "@/lib/growth/settings";
import type { ContentItem } from "@/lib/growth/types";
import { publishedPost } from "../store/content";

/* What an article or a post says about Linwerk, held against the fact sheet: by the panel when a person approves it,
   and by the publisher, because a claim may have been withdrawn between the two. */

const ABOUT_US = /\b(?:[Ll]inwerk|LINWERK|[Ww]e|[Oo]urs?|us)\b/;

/** Claims the fact sheet does not carry. `cited` holds figures that come with a source; none counts about ourselves. */
export function claimsIn(words: string, facts: FactSheet, cited: string): string[] {
  const prose = words.replace(/https?:\/\/\S+/gi, " ");
  // "Since 2018" about the market is history; about Linwerk it is checked sentence by sentence below.
  const out = claimProblems(prose, facts, cited).filter((p) => !p.includes("a founding date"));
  for (const sentence of prose.split(/(?<=[.!?])\s+|\n+/)) {
    if (ABOUT_US.test(sentence)) out.push(...claimProblems(sentence, facts));
  }
  return out;
}

export const citedFigures = (item: ContentItem) =>
  splitWarnings(item.guard?.warnings ?? [])
    .figures.map((f) => f.figure)
    .join(" ; ");

/** The article a post is built on: its figures were checked when it was written, so the post may repeat them. */
async function sourceArticle(item: ContentItem): Promise<string> {
  for (const source of item.sources) {
    const slug = source.url.match(/\/blog\/([a-z0-9-]+)$/)?.[1];
    if (!slug) continue;
    const article = getArticle(slug) ?? (await publishedPost(slug));
    if (article) return [article.title, article.summary ?? "", blocksText(article.body)].join("\n");
  }
  return "";
}

/** Every figure a piece may repeat because it comes with a source. */
export const citedBy = async (item: ContentItem) =>
  item.channel === "linkedin"
    ? `${citedFigures(item)}\n${await sourceArticle(item)}`
    : citedFigures(item);

/** What a piece claims that the fact sheet does not carry now. */
export async function claimsOf(item: ContentItem, facts: FactSheet): Promise<string[]> {
  const words =
    item.channel === "linkedin"
      ? item.body.filter((b) => typeof b === "string").join("\n\n")
      : [item.title, item.summary ?? "", blocksText(item.body)].join("\n");
  return [...new Set(claimsIn(words, facts, await citedBy(item)))];
}
