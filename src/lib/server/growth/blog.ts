import "server-only";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { ARTICLES, getArticle, type Article } from "@/data/articles";
import type { ArticleBlock, ContentItem, ContentSource } from "@/lib/growth/types";
import { hasDatabase } from "../db";
import { publishedPost, publishedPosts } from "./store/content";

/*
 * What the public blog shows: the articles built into the site plus the ones published from the growth database.
 *
 * The database is optional: without one the built-in articles are all there is. One that is set but fails is another
 * matter. Next keeps the last good copy of a page when its hourly refresh throws, and replaces it when the refresh
 * succeeds, so a list without the published articles would take them off the site for an hour. The readers here
 * therefore throw; only articlesInAnyCase() does not, for pages that must open whatever happens. A page that was
 * expired with revalidatePath has no copy to keep: see publish/index.ts, which expires the blog's as rarely as it can.
 */

const COVERS = ["/blog/agency-launch.webp", "/blog/going-digital.webp"];
/** A database that does not answer must not hold a public page open. */
const READ_TIMEOUT_MS = 5000;
const WARN_EVERY_MS = 10 * 60_000;

const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Asia/Tbilisi",
});

async function inTime<T>(query: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The database did not answer in time")),
      READ_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

let warnedAt = 0;

function warn(err: unknown) {
  if (Date.now() - warnedAt < WARN_EVERY_MS) return;
  warnedAt = Date.now();
  const why = err instanceof Error ? err.message : String(err);
  console.warn(`Blog: showing the built-in articles only, the database failed: ${why}`);
}

/** The form of every address an article can be published under. The database is not asked about any other. */
export const isSlug = (slug: string) =>
  slug.length <= 70 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);

/** The same cover every time for the same article. */
function cover(slug: string) {
  let hash = 0;
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
  return COVERS[hash % COVERS.length];
}

/** The page renders whatever is in the body, so a block of an unknown shape is left out. */
function isBlock(block: unknown): block is ArticleBlock {
  if (typeof block === "string") return true;
  if (typeof block !== "object" || block === null) return false;
  const b = block as Record<string, unknown>;
  return typeof b.h === "string" || typeof b.quote === "string" || Array.isArray(b.list);
}

function readingMinutes(body: ArticleBlock[]) {
  const text = body.map((b) => (typeof b === "string" ? b : Object.values(b).flat().join(" ")));
  const words = text.join(" ").split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

/** A database piece in the shape the article page renders. */
export function articleFromContent(item: ContentItem): Article {
  const slug = item.slug ?? `post-${item.id}`;
  const body = item.body.filter(isBlock);
  const firstParagraph = body.find((block) => typeof block === "string") ?? "";
  return {
    slug,
    tag: item.tag?.trim() || "Engineering",
    minutes: item.minutes || readingMinutes(body),
    date: DATE.format(item.published_at ?? item.scheduled_at ?? item.created_at),
    img: item.img?.startsWith("/blog/") ? item.img : cover(slug),
    title: item.title,
    summary: item.summary?.trim() || firstParagraph.slice(0, 200),
    body,
  };
}

function withBuiltIn(posts: ContentItem[]): Article[] {
  const own = posts.filter((post) => post.slug && !getArticle(post.slug)).map(articleFromContent);
  const day = (article: Article) => Date.parse(`${article.date} UTC`);
  return [...ARTICLES, ...own].sort((a, b) => day(b) - day(a));
}

/** Every article, newest first. Throws when the database is set and fails. */
export async function listArticles(): Promise<Article[]> {
  if (!hasDatabase()) return withBuiltIn([]);
  try {
    return withBuiltIn(await inTime(publishedPosts()));
  } catch (err) {
    // A build has no older copy to keep, and a database fault must not stop the site from being deployed.
    if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) throw err;
    warn(err);
    return withBuiltIn([]);
  }
}

/** The same list, but the built-in articles alone when the database fails: for a page that has other things to show. */
export async function articlesInAnyCase(): Promise<Article[]> {
  try {
    return await listArticles();
  } catch (err) {
    warn(err);
    return withBuiltIn([]);
  }
}

export interface Post {
  article: Article;
  /** Only articles from the database declare any. */
  sources: ContentSource[];
  publishedAt: Date;
}

/**
 * One article, or undefined when there is none. A database that fails throws here instead of counting as "no such
 * article": a 404 made of that would be cached over a page that exists.
 */
export async function findPost(slug: string): Promise<Post | undefined> {
  const builtIn = getArticle(slug);
  if (builtIn) {
    return { article: builtIn, sources: [], publishedAt: new Date(`${builtIn.date} UTC`) };
  }
  if (!isSlug(slug) || !hasDatabase()) return undefined;
  const post = await inTime(publishedPost(slug));
  if (!post) return undefined;
  return {
    article: articleFromContent(post),
    sources: post.sources,
    publishedAt: post.published_at ?? post.created_at,
  };
}
