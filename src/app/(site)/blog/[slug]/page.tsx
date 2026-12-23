import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ArticleView } from "@/components/blog/ArticleView";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { ARTICLES, getArticle, type Article } from "@/data/articles";
import { hasDatabase } from "@/lib/server/db";
import type { ContentSource } from "@/lib/growth/types";
import { articleFromContent, listArticles } from "@/lib/server/growth/blog";
import { publishedPost } from "@/lib/server/growth/store/content";

// The articles built into the site are prerendered. One published from the database is rendered on its first request
// and then cached; the publisher refreshes its page, and the hourly refresh brings "Read next" up to date on the others.
export const revalidate = 3600;

export function generateStaticParams() {
  return ARTICLES.map(({ slug }) => ({ slug }));
}

const READ_TIMEOUT_MS = 5000;

interface Post {
  article: Article;
  /** Only articles from the database declare any. */
  sources: ContentSource[];
}

/**
 * The article, once per render. A database that fails or does not answer throws here instead of counting as "no such
 * article": a 404 made of that would be cached over a page that exists. An error is not cached, and a page that is
 * already cached stays.
 */
const load = cache(async (slug: string): Promise<Post | undefined> => {
  const builtIn = getArticle(slug);
  if (builtIn) return { article: builtIn, sources: [] };
  if (!hasDatabase()) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The database did not answer in time")),
      READ_TIMEOUT_MS,
    );
  });
  try {
    const post = await Promise.race([publishedPost(slug), timeout]);
    return post ? { article: articleFromContent(post), sources: post.sources } : undefined;
  } finally {
    clearTimeout(timer);
  }
});

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const article = (await load((await params).slug))?.article;
  return article
    ? {
        title: article.title,
        description: article.summary,
      }
    : {};
}

export default async function ArticlePage({ params }: PageProps<"/blog/[slug]">) {
  const post = await load((await params).slug);
  if (!post) notFound();
  const { article, sources } = post;
  const all = await listArticles();
  const next = all[(all.findIndex(({ slug }) => slug === article.slug) + 1) % all.length];

  return (
    <>
      <PageScope page="article" />
      <main>
        <ArticleView article={article} next={next} sources={sources} />
      </main>
      <PageFx appear />
    </>
  );
}
