import Link from "next/link";
import { PageScope } from "@/components/layout/PageScope";
import { ARTICLES } from "@/data/articles";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Blog",
  description: "Articles from Linwerk on building software, hiring engineers and going digital.",
  path: "/blog",
});

export default function BlogPage() {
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
              {ARTICLES.toReversed().map((a) => (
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
