import type { Metadata } from "next";
import Link from "next/link";
import { ArticleCard } from "@/components/blog/ArticleCard";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { GetStarted } from "@/components/sections/shared/GetStarted";
import { listArticles } from "@/lib/server/growth/blog";

export const metadata: Metadata = {
  title: "Blog",
  description:
    "News from Linwerk and practical articles on building software and working with an engineering team.",
};

// The publisher expires this page when an article goes out; the hourly refresh is the safety net. While the database is
// down the hourly refresh fails, and visitors keep getting the page as it was. Only a page that was expired and not
// visited since has no copy to show: it answers with an error until the database is back.
export const revalidate = 3600;

const TRAILS = ["get-started", "hero"] as const;

export default async function BlogPage() {
  const articles = await listArticles();

  return (
    <>
      {/* The hero is the one of Industries, the cards are the home page's, so the page needs the styles of both. */}
      <PageScope page="industries" />
      <PageScope page="index" />
      <main>
        <section className="svh" id="hero" data-bg="trail" aria-labelledby="hero-title">
          <div className="hero-sky" aria-hidden="true">
            <div className="hb hb-dots" />
            <div className="hb hb-trail" />
          </div>
          <div className="wrap svh-in">
            <nav className="crumbs" aria-label="Breadcrumb">
              <ol>
                <li>
                  <Link href="/">Home</Link>
                </li>
                <li>
                  <span aria-current="page">Blog</span>
                </li>
              </ol>
            </nav>
            <h1 id="hero-title" data-reveal="">
              From the blog
            </h1>
            <p className="sub" data-reveal="">
              Company news, and what we have learned about building software.
            </p>
          </div>
        </section>
        <section className="svc-sec" id="articles" aria-labelledby="articles-title">
          <div className="wrap">
            <div className="svc-head is-stack">
              <h2 id="articles-title" data-reveal="">
                All articles
              </h2>
            </div>
            <div className="blog-grid">
              {articles.map((article) => (
                <ArticleCard key={article.slug} article={article} />
              ))}
            </div>
          </div>
        </section>
        <GetStarted />
      </main>
      <PageFx reveal appear trails={TRAILS} lazyImages=".bc-art img" />
    </>
  );
}
