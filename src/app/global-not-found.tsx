import type { Metadata, Viewport } from "next";
import { NotFoundContent } from "@/components/layout/NotFoundContent";
import { SiteDocument } from "@/components/layout/SiteDocument";
import { siteMetadata, siteViewport } from "./site-metadata";
import "./globals.css";

export const metadata: Metadata = { ...siteMetadata, title: "Page not found · Linwerk" };
export const viewport: Viewport = siteViewport;

/**
 * The 404 for a URL that matches no route. With two root layouts (site and admin) there is no single layout to render
 * it in, so it is a whole document of its own and looks exactly like the site's 404.
 */
export default function GlobalNotFound() {
  return (
    <SiteDocument>
      <NotFoundContent />
    </SiteDocument>
  );
}
