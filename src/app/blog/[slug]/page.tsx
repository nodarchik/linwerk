import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArticleView } from "@/components/blog/ArticleView";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { BreadcrumbLd, JsonLd } from "@/components/JsonLd";
import { organization, pageMeta } from "@/lib/seo";
import { SITE } from "@/lib/site";
import { ARTICLES, getArticle, isoDate } from "@/data/articles";

// Only the slugs below exist; anything else is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return ARTICLES.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const article = getArticle((await params).slug);
  return article
    ? pageMeta({
        title: article.title,
        description: article.summary,
        path: `/blog/${article.slug}`,
        image: article.img,
      })
    : {};
}

export default async function ArticlePage({ params }: PageProps<"/blog/[slug]">) {
  const article = getArticle((await params).slug);
  if (!article) notFound();
  const next = ARTICLES[(ARTICLES.indexOf(article) + 1) % ARTICLES.length];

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
        <ArticleView article={article} next={next} />
      </main>
      <PageFx appear />
    </>
  );
}
