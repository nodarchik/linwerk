import Link from "next/link";
import { ArticleCard } from "@/components/blog/ArticleCard";
import { articlesInAnyCase } from "@/lib/server/growth/blog";

/** The section has room for two cards. */
const SHOWN = 2;

/** The newest articles. The home page has to open whatever happens, so without the database it shows the built-in ones. */
export async function Blog() {
  const articles = (await articlesInAnyCase()).slice(0, SHOWN);
  return (
    <section className="block blog" id="blog" aria-labelledby="blog-title">
      <div className="wrap">
        <div className="sec-head">
          <h2 id="blog-title" data-reveal="">
            From the blog
          </h2>
          <Link className="tlink" href="/blog">
            All articles
          </Link>
        </div>
        <div className="blog-grid">
          {articles.map((article) => (
            <ArticleCard key={article.slug} article={article} />
          ))}
        </div>
      </div>
    </section>
  );
}
