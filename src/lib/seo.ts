import type { Metadata } from "next";
import { SITE } from "@/lib/site";

const image = { url: "/brand/thumbnail.png", width: 3600, height: 1890, alt: "Linwerk" };

/** A page's title, description, canonical address and share card, all from one place. */
export function pageMeta(page: {
  title: string;
  description: string;
  path: string;
  /** The title is the whole title, without "· Linwerk" after it. */
  absolute?: boolean;
  image?: string;
}): Metadata {
  const { title, description, path } = page;
  const images = page.image ? [{ url: page.image }] : [image];
  return {
    title: page.absolute ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", siteName: "Linwerk", title, description, url: path, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export const organization = {
  "@type": "Organization",
  name: "Linwerk",
  url: SITE,
  logo: `${SITE}/brand/favicon-512.png`,
};
