import { DotGlobe } from "@/components/fx/DotGlobe";
import { PageFx } from "@/components/fx/PageFx";
import { Tabs } from "@/components/fx/Tabs";
import { PageScope } from "@/components/layout/PageScope";
import { Hero } from "@/components/sections/about/Hero";
import { Locations } from "@/components/sections/about/Locations";
import { Mission } from "@/components/sections/about/Mission";
import { GetStarted } from "@/components/sections/shared/GetStarted";
import { Process } from "@/components/sections/shared/Process";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "About us",
  description:
    "Linwerk is an engineering agency based in Tbilisi. We join your team or deliver the whole product, for clients worldwide.",
  path: "/about",
});

const TRAILS = ["get-started", "hero"] as const;

export default function AboutPage() {
  return (
    <>
      <PageScope page="about" />
      <main>
        <Hero />
        <Mission />
        <Locations />
        <Process warrantyDays={30} />
        <GetStarted />
      </main>
      <Tabs tablist=".proc-tabs" />
      <DotGlobe box=".geo-box" />
      <PageFx reveal appear trails={TRAILS} />
    </>
  );
}
