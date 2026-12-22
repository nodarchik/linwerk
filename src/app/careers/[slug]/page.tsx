import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ApplyDialog } from "@/components/careers/ApplyDialog";
import { JobHero, JobRole } from "@/components/careers/JobSections";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { ModalProvider } from "@/components/Modal";
import { BreadcrumbLd, JsonLd } from "@/components/JsonLd";
import { pageMeta } from "@/lib/seo";
import { jobPosting } from "@/lib/job-posting";
import { JOBS, getJob } from "@/data/jobs";

// Only the slugs below exist; anything else is a 404.
export const dynamicParams = false;

export function generateStaticParams() {
  return JOBS.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/careers/[slug]">): Promise<Metadata> {
  const job = getJob((await params).slug);
  return job
    ? pageMeta({
        title: `${job.title} · Careers`,
        description: job.summary,
        path: `/careers/${job.slug}`,
      })
    : {};
}

const TRAILS = ["hero"] as const;

export default async function JobPage({ params }: PageProps<"/careers/[slug]">) {
  const job = getJob((await params).slug);
  if (!job) notFound();
  const posting = jobPosting(job);

  return (
    <>
      <PageScope page="job" />
      {posting && <JsonLd data={posting} />}
      <BreadcrumbLd
        trail={[
          { name: "Careers", path: "/careers" },
          { name: job.title, path: `/careers/${job.slug}` },
        ]}
      />
      <ModalProvider>
        <main>
          <JobHero job={job} />
          <JobRole job={job} />
        </main>
        <ApplyDialog roleSlug={job.slug} roleTitle={job.title} />
      </ModalProvider>
      <PageFx appear trails={TRAILS} />
    </>
  );
}
