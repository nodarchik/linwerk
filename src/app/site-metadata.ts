import type { Metadata, Viewport } from "next";

const description =
  "Senior engineers on your team within weeks, or a full product planned, built and run. A trial period, and no recruitment fee.";

const thumbnail = {
  url: "/brand/thumbnail.png",
  width: 3600,
  height: 1890,
  alt: "Linwerk",
};

/** The covers as JPEG: not every network that shows a preview of a link reads the WebP the pages use. */
const SHARED_COVERS = new Set(["/blog/agency-launch.webp", "/blog/going-digital.webp"]);

/** The picture a shared link to an article shows: its cover, or the site's own when the cover has no JPEG. */
export const shareImage = (cover: string, alt: string) =>
  SHARED_COVERS.has(cover)
    ? { url: cover.replace(/\.webp$/, ".jpg"), width: 1200, height: 600, alt }
    : thumbnail;

/**
 * The marketing site's metadata, shared by its root layout and by the global 404 page (which renders outside any
 * layout). openGraph and twitter have no description on purpose: Next then fills in each page's own, and this one only
 * where a page has none.
 */
export const siteMetadata: Metadata = {
  metadataBase: new URL("https://linwerk.com"),
  title: { default: "Linwerk", template: "%s · Linwerk" },
  description,
  icons: {
    icon: [
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/brand/favicon-32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: [{ url: "/brand/favicon-512.png", sizes: "512x512", type: "image/png" }],
  },
  openGraph: {
    type: "website",
    siteName: "Linwerk",
    images: [thumbnail],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/brand/thumbnail.png"],
  },
};

export const siteViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};
