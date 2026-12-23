import type { ReactNode } from "react";
import { fontVars } from "@/app/fonts";
import { IconSprite } from "@/components/IconSprite";
import { SmoothScroll } from "@/components/fx/SmoothScroll";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";

/**
 * The marketing site's whole document: header, page, footer. It is the body of the site's root layout and of the
 * global 404 page, which Next renders outside every layout. The stylesheet is imported by those two files, not here.
 */
export function SiteDocument({ children }: { children: ReactNode }) {
  return (
    // rv-js: [data-reveal] text stays hidden until <RevealText> has split it into letters.
    <html lang="en" className="rv-js" style={fontVars}>
      <body>
        <noscript>
          <style>{`html.rv-js [data-reveal]{visibility:visible!important}`}</style>
        </noscript>
        <IconSprite />
        <SiteHeader />
        {children}
        <SiteFooter />
        <SmoothScroll />
      </body>
    </html>
  );
}
