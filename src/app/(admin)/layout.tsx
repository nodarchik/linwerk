import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./admin.css";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Linwerk admin" },
  robots: { index: false, follow: false },
  icons: { icon: [{ url: "/brand/favicon.svg", type: "image/svg+xml" }] },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

/**
 * Root layout of the admin panel: its own document, with Tailwind and shadcn/ui instead of the site's stylesheet.
 * Its fonts come from the `geist` package, not from src/app/fonts.ts: sharing that module would put the panel's
 * font faces into the CSS chunk the marketing pages load.
 */
export default function AdminRootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
