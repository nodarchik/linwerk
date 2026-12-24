import type { MetadataRoute } from "next";
import { JOBS } from "@/data/jobs";
import { listArticles } from "@/lib/server/growth/blog";
import { siteMetadata } from "./site-metadata";

// Rendered per request: crawlers ask rarely, and a cached copy would miss the articles published since.
export const dynamic = "force-dynamic";

const PAGES = [
  "/",
  "/services",
  "/industries",
  "/technologies",
  "/pricing",
  "/security-compliance",
  "/about",
  "/careers",
  "/blog",
  "/request",
  "/contact",
  "/privacy",
  "/privacy/prospects",
  "/terms",
  "/terms-of-use",
  "/cookies",
];

const url = (path: string) => new URL(path, siteMetadata.metadataBase ?? undefined).href;

/**
 * Every public page. /admin, /api and /unsubscribe are left out here and closed to crawlers in robots.ts.
 * While the database fails this is an error and not a shorter list: a crawler then comes back later, and does not take
 * the published articles for deleted.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const articles = await listArticles();
  return [
    ...PAGES.map((path) => ({ url: url(path) })),
    ...JOBS.map(({ slug }) => ({ url: url(`/careers/${slug}`) })),
    ...articles.map(({ slug, date }) => ({
      url: url(`/blog/${slug}`),
      lastModified: new Date(`${date} UTC`),
    })),
  ];
}
