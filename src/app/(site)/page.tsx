import { HeroSlider } from "@/components/fx/HeroSlider";
import { HomeScenes } from "@/components/fx/HomeScenes";
import { PageFx } from "@/components/fx/PageFx";
import { JsonLd } from "@/components/JsonLd";
import { PageScope } from "@/components/layout/PageScope";
import { About } from "@/components/sections/home/About";
import { Blog } from "@/components/sections/home/Blog";
import { Domains } from "@/components/sections/home/Domains";
import { Faq } from "@/components/sections/home/Faq";
import { Hero } from "@/components/sections/home/Hero";
import { HowWeWork } from "@/components/sections/home/HowWeWork";
import { WhatWeDo } from "@/components/sections/home/WhatWeDo";
import { WhyUs } from "@/components/sections/home/WhyUs";
import { GetStarted } from "@/components/sections/shared/GetStarted";
import { organization, pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Senior software engineers for your team · Linwerk",
  description:
    "Senior engineers on your team within weeks, or a full product planned, built and run. A trial period, and no recruitment fee.",
  path: "/",
  absolute: true,
});

// The publisher refreshes the page when an article goes out. The hourly refresh is the safety net: a page rendered while
// the database was down shows the built-in articles.
export const revalidate = 3600;

const TRAILS = ["hero", "get-started"] as const;

export default function HomePage() {
  return (
    <>
      <PageScope page="index" />
      <JsonLd data={{ ...organization, email: "info@linwerk.com" }} />
      <main>
        <Hero />
        <HowWeWork />
        <WhatWeDo />
        <Domains />
        <WhyUs />
        <About />
        <Blog />
        <Faq />
        <GetStarted />
      </main>
      <HeroSlider />
      <HomeScenes />
      <PageFx reveal appear faq trails={TRAILS} lazyImages=".bc-art img" />
    </>
  );
}
