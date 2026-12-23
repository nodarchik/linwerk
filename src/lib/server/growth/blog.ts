import "server-only";
import { ARTICLES, getArticle, type Article } from "@/data/articles";
import type { ArticleBlock, ContentItem } from "@/lib/growth/types";
import { hasDatabase } from "../db";
import { publishedPost, publishedPosts } from "./store/content";

/* What the public blog shows: the articles built into the site plus the ones published from the growth
   database. The database is optional here: without it, or when it fails, the built-in ones remain. */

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

let warnedAt = 0;

async function read<T>(query: () => Promise<T>, fallback: T): Promise<T> {
  if (!hasDatabase()) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), READ_TIMEOUT_MS);
  });
  try {
    return await Promise.race([query(), timeout]);
  } catch (err) {
    if (Date.now() - warnedAt > WARN_EVERY_MS) {
      warnedAt = Date.now();
      const why = err instanceof Error ? err.message : String(err);
      console.warn(`Blog: showing the built-in articles only, the database failed: ${why}`);
    }
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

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

/** Every article, newest first. */
export async function listArticles(): Promise<Article[]> {
  const posts = await read(publishedPosts, []);
  const own = posts.filter((post) => post.slug && !getArticle(post.slug)).map(articleFromContent);
  const day = (article: Article) => Date.parse(`${article.date} UTC`);
  return [...ARTICLES, ...own].sort((a, b) => day(b) - day(a));
}

export async function findArticle(slug: string): Promise<Article | undefined> {
  const builtIn = getArticle(slug);
  if (builtIn) return builtIn;
  const post = await read(() => publishedPost(slug), null);
  return post ? articleFromContent(post) : undefined;
}
