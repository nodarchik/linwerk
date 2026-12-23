import type { Metadata, Viewport } from "next";
import { SiteDocument } from "@/components/layout/SiteDocument";
import { siteMetadata, siteViewport } from "../site-metadata";
import "../globals.css";

export const metadata: Metadata = siteMetadata;
export const viewport: Viewport = siteViewport;

/** Root layout of the marketing site. The admin panel has its own root layout, so neither stylesheet reaches the other. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return <SiteDocument>{children}</SiteDocument>;
}
