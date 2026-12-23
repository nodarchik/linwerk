import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ArticleView } from "@/components/blog/ArticleView";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { ARTICLES, type Article } from "@/data/articles";
import { hasDatabase } from "@/lib/server/db";
import { articleFromContent, findArticle, listArticles } from "@/lib/server/growth/blog";
import { publishedPost } from "@/lib/server/growth/store/content";

// The articles built into the site are prerendered. One published from the database is rendered on its first request
// and then cached; the publisher refreshes its page, and the hourly refresh brings "Read next" up to date on the others.
export const revalidate = 3600;

export function generateStaticParams() {
  return ARTICLES.map(({ slug }) => ({ slug }));
}

const CONFIRM_TIMEOUT_MS = 5000;

/**
 * The article, once per render. findArticle also finds nothing when the database fails, and a 404 made of that would be
 * cached over a page that exists. So "nothing" is asked for a second time, and there a failure throws: an error is not
 * cached, and a page that is already cached stays.
 */
const load = cache(async (slug: string): Promise<Article | undefined> => {
  const article = await findArticle(slug);
  if (article || !hasDatabase()) return article;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The database did not answer in time")),
      CONFIRM_TIMEOUT_MS,
    );
  });
  try {
    const post = await Promise.race([publishedPost(slug), timeout]);
    return post ? articleFromContent(post) : undefined;
  } finally {
    clearTimeout(timer);
  }
});

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const article = await load((await params).slug);
  return article
    ? {
        title: article.title,
        description: article.summary,
      }
    : {};
}

export default async function ArticlePage({ params }: PageProps<"/blog/[slug]">) {
  const article = await load((await params).slug);
  if (!article) notFound();
  const all = await listArticles();
  const next = all[(all.findIndex(({ slug }) => slug === article.slug) + 1) % all.length];

  return (
    <>
      <PageScope page="article" />
      <main>
        <ArticleView article={article} next={next} />
      </main>
      <PageFx appear />
    </>
  );
}
