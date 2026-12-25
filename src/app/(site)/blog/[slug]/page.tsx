import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { ArticleView } from "@/components/blog/ArticleView";
import { PageFx } from "@/components/fx/PageFx";
import { NotFoundContent } from "@/components/layout/NotFoundContent";
import { PageScope } from "@/components/layout/PageScope";
import { BreadcrumbLd, JsonLd } from "@/components/JsonLd";
import { ARTICLES, isoDate } from "@/data/articles";
import { organization } from "@/lib/seo";
import { articlesInAnyCase, findPost } from "@/lib/server/growth/blog";
import { SITE } from "@/lib/site";
import { shareImage } from "../../../site-metadata";

// The articles built into the site are prerendered. One published from the database is rendered on its first request
// and then cached; the publisher refreshes its page, and the hourly refresh brings "Read next" up to date on the others.
export const revalidate = 3600;

export function generateStaticParams() {
  return ARTICLES.map(({ slug }) => ({ slug }));
}

/** The article, once per render. */
const load = cache(findPost);

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const post = await load((await params).slug);
  // The metadata of the page's 404. Without it the tab would be called just "Linwerk".
  if (!post) return { title: "Page not found" };
  const { article, publishedAt } = post;
  const { title, summary: description } = article;
  const url = `/blog/${article.slug}`;
  // A page's openGraph and twitter replace the site's as a whole, so everything a shared link shows is named here.
  const images = [shareImage(article.img, title)];
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      siteName: "Linwerk",
      url,
      title,
      description,
      images,
      publishedTime: publishedAt.toISOString(),
    },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

function Missing(): never {
  notFound();
}

/**
 * The 404 of an address without an article. When the page itself throws notFound(), Next sends an empty body and only a
 * script fills it in. Thrown inside a Suspense boundary, it leaves the fallback in the HTML, so the fallback is the 404
 * page. The status is still 404, because Next finishes a page that it is going to cache before it sends any of it. A
 * page rendered for each request would have begun with 200 by then, which is what `next dev` answers here.
 */
function NoArticle() {
  return (
    <Suspense fallback={<NotFoundContent />}>
      <Missing />
    </Suspense>
  );
}

export default async function ArticlePage({ params }: PageProps<"/blog/[slug]">) {
  const post = await load((await params).slug);
  if (!post) return <NoArticle />;
  const { article, sources } = post;
  const all = await articlesInAnyCase();
  const next = all[(all.findIndex(({ slug }) => slug === article.slug) + 1) % all.length];

  return (
    <>
      <PageScope page="article" />
      <JsonLd
        data={{
          "@type": "Article",
          headline: article.title,
          description: article.summary,
          image: `${SITE}${article.img}`,
          datePublished: isoDate(article.date),
          author: organization,
          publisher: organization,
          mainEntityOfPage: `${SITE}/blog/${article.slug}`,
        }}
      />
      <BreadcrumbLd
        trail={[
          { name: "Blog", path: "/blog" },
          { name: article.title, path: `/blog/${article.slug}` },
        ]}
      />
      <main>
        <ArticleView article={article} next={next} sources={sources} />
      </main>
      <PageFx appear />
    </>
  );
}
