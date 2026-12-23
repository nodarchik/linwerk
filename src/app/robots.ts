import type { MetadataRoute } from "next";
import { siteMetadata } from "./site-metadata";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/api", "/unsubscribe"] },
    sitemap: new URL("/sitemap.xml", siteMetadata.metadataBase ?? undefined).href,
  };
}
