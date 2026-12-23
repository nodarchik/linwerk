import type { Metadata } from "next";
import Link from "next/link";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { GetStarted } from "@/components/sections/shared/GetStarted";
import type { Article } from "@/data/articles";
import { lqip } from "@/data/lqip";
import { listArticles } from "@/lib/server/growth/blog";

export const metadata: Metadata = {
  title: "Blog",
  description:
    "News from Linwerk and practical articles on building software and working with an engineering team.",
};

// The publisher refreshes this page when an article goes out. The hourly refresh is the safety net: a page rendered
// while the database was down lists the built-in articles only.
export const revalidate = 3600;

const TRAILS = ["get-started", "hero"] as const;

/** Covers that have a blurred preview to show while they load. */
const PREVIEWS: Record<string, Parameters<typeof lqip>[0]> = {
  "/blog/agency-launch.webp": "agency_launch",
  "/blog/going-digital.webp": "going_digital",
};

/** The card of the home page's Blog section. */
function Card({ article }: { article: Article }) {
  const preview = PREVIEWS[article.img];
  return (
    <article className="blog-card">
      <Link className="bc-link" href={`/blog/${article.slug}`}>
        <div className="bc-art" aria-hidden="true" style={preview && lqip(preview)}>
          <img
            loading="lazy"
            src={article.img}
            alt=""
            width="1200"
            height="600"
            fetchPriority="low"
            decoding="async"
          />
        </div>
        <div className="bc-body">
          <p className="bc-meta">
            <span>{article.tag}</span>
            <span>{article.minutes} min read</span>
          </p>
          <h3>{article.title}</h3>
          <p className="bc-sum">{article.summary}</p>
          <span className="bc-more tlink">Read article</span>
        </div>
      </Link>
    </article>
  );
}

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
                <Card key={article.slug} article={article} />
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
