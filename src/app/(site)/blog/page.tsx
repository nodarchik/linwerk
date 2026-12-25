import Link from "next/link";
import { PageScope } from "@/components/layout/PageScope";
import { pageMeta } from "@/lib/seo";
import { listArticles } from "@/lib/server/growth/blog";

export const metadata = pageMeta({
  title: "Blog",
  description: "Articles from Linwerk on building software, hiring engineers and going digital.",
  path: "/blog",
});

// The publisher expires this page when an article goes out; the hourly refresh is the safety net. While the database is
// down the hourly refresh fails, and visitors keep getting the page as it was. Only a page that was expired and not
// visited since has no copy to show: it answers with an error until the database is back.
export const revalidate = 3600;

export default async function BlogPage() {
  // newest first
  const articles = await listArticles();
  return (
    <>
      <PageScope page="article" />
      <main>
        <section className="svc-sec ar-page" id="blog" aria-labelledby="blog-title">
          <div className="wrap">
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
            <header className="blog-head">
              <h1 id="blog-title">Blog</h1>
            </header>
            <div className="blog-list">
              {articles.map((a) => (
                <Link className="ar-card" href={`/blog/${a.slug}`} key={a.slug}>
                  <img src={a.img} alt="" width={1200} height={600} decoding="async" />
                  <span>
                    <span className="ar-meta">
                      {a.tag} · {a.minutes} min read · {a.date}
                    </span>
                    <b>{a.title}</b>
                  </span>
                </Link>
              ))}
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
