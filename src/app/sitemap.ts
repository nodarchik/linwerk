import type { MetadataRoute } from "next";
import { ARTICLES, isoDate } from "@/data/articles";
import { INFO_PAGES } from "@/data/info-pages";
import { JOBS } from "@/data/jobs";
import { LEGAL } from "@/data/legal";
import { SITE } from "@/lib/site";

const PAGES = [
  "",
  "/services",
  "/industries",
  "/about",
  "/careers",
  "/blog",
  "/request",
  "/contact",
];

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    ...PAGES,
    ...Object.keys(INFO_PAGES).map((slug) => `/${slug}`),
    ...JOBS.map((job) => `/careers/${job.slug}`),
    ...Object.keys(LEGAL).map((slug) => `/${slug}`),
  ]
    .map((path): MetadataRoute.Sitemap[number] => ({ url: `${SITE}${path}` }))
    .concat(
      ARTICLES.map((a) => ({ url: `${SITE}/blog/${a.slug}`, lastModified: isoDate(a.date) })),
    );
}
