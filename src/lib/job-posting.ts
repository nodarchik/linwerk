import { JOB_COMMON, type Job, type JobBlock } from "@/data/jobs";
import { organization } from "@/lib/seo";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const p = (s: string) => `<p>${esc(s)}</p>`;

function html(block: JobBlock): string {
  if (typeof block === "string") return p(block);
  if (Array.isArray(block)) return block.map(p).join("");
  const items = block.list.map((item) => `<li>${esc(item)}</li>`).join("");
  return `${block.intro ? p(block.intro) : ""}<ul>${items}</ul>`;
}

/**
 * Google Jobs markup for a role, or null while the facts Google needs are missing: the day it was posted and, for a
 * remote role, the countries it is open to. A made-up date would be worse than no listing.
 */
export function jobPosting(job: Job): Record<string, unknown> | null {
  const remote = job.mode === "Remote";
  if (!job.posted || (remote && !job.countries?.length)) return null;
  const parts = [job.about, job.work, job.you, job.nice, job.offer ?? JOB_COMMON.offer];
  return {
    "@type": "JobPosting",
    title: job.title,
    description: parts.map(html).join(""),
    datePosted: job.posted,
    ...(job.closes && { validThrough: job.closes }),
    employmentType: job.type === "Contract" ? "CONTRACTOR" : "FULL_TIME",
    hiringOrganization: organization,
    ...(remote
      ? {
          jobLocationType: "TELECOMMUTE",
          applicantLocationRequirements: job.countries!.map((name) => ({
            "@type": "Country",
            name,
          })),
        }
      : {
          jobLocation: {
            "@type": "Place",
            address: {
              "@type": "PostalAddress",
              addressLocality: job.location,
              addressCountry: "GE",
            },
          },
        }),
  };
}
