import type { MetadataRoute } from "next";
import { isoDate } from "@/data/articles";
import { INFO_PAGES } from "@/data/info-pages";
import { JOBS } from "@/data/jobs";
import { LEGAL } from "@/data/legal";
import { listArticles } from "@/lib/server/growth/blog";
import { SITE } from "@/lib/site";

// Rendered per request: crawlers ask rarely, and a cached copy would miss the articles published since.
export const dynamic = "force-dynamic";

const PAGES = [
  "",
  "/services",
  "/industries",
  "/about",
  "/careers",
  "/blog",
  "/request",
  "/contact",
  "/privacy/prospects",
];

/**
 * Every public page. /admin, /api and /unsubscribe are left out here and closed to crawlers in robots.ts.
 * While the database fails this is an error and not a shorter list: a crawler then comes back later, and does not take
 * the published articles for deleted.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const articles = await listArticles();
  return [
    ...PAGES,
    ...Object.keys(INFO_PAGES).map((slug) => `/${slug}`),
    ...JOBS.map((job) => `/careers/${job.slug}`),
    ...Object.keys(LEGAL).map((slug) => `/${slug}`),
  ]
    .map((path): MetadataRoute.Sitemap[number] => ({ url: `${SITE}${path}` }))
    .concat(
      articles.map((a) => ({ url: `${SITE}/blog/${a.slug}`, lastModified: isoDate(a.date) })),
    );
}
