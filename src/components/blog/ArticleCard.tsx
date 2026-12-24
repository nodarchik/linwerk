import Link from "next/link";
import type { Article } from "@/data/articles";
import { lqip } from "@/data/lqip";

/** Covers that have a blurred preview to show while they load. */
const PREVIEWS: Record<string, Parameters<typeof lqip>[0]> = {
  "/blog/agency-launch.webp": "agency_launch",
  "/blog/going-digital.webp": "going_digital",
};

/** The card of an article, on the home page and on /blog. */
export function ArticleCard({ article }: { article: Article }) {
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
