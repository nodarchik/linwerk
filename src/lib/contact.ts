/** The contact form's topics, keyed by the ?type= value the site's links carry. */
export const TOPICS = {
  project: "A project",
  consultation: "A consultation or audit",
  other: "Something else",
} as const;

export type Topic = keyof typeof TOPICS;

/** The other forms save into the same inbox under these topics. */
export const FORM_TOPICS = {
  request: "Engineer request",
  application: "Job application",
} as const;

/** The label the admin panel and the emails show for a saved message's topic. */
export const topicLabel = (topic: string): string =>
  (TOPICS as Record<string, string>)[topic] ??
  (FORM_TOPICS as Record<string, string>)[topic] ??
  topic;

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The request form's choices; the server accepts only these. */
export const INDUSTRIES = [
  "Finance, banking & insurance",
  "Healthcare & life sciences",
  "Retail & e-commerce",
  "Manufacturing & industrial",
  "Logistics & supply chain",
  "Real estate & PropTech",
  "Education & EdTech",
  "Legal & professional services",
  "Travel & hospitality",
  "Media & entertainment",
  "Energy & utilities",
  "Telecom",
  "Public sector & GovTech",
  "Other",
];

export const SIZES = [
  "1–10 employees",
  "11–50 employees",
  "51–200 employees",
  "201–1,000 employees",
  "More than 1,000 employees",
];

/** The largest CV the apply form takes. Vercel refuses a request body over 4.5 MB, so this stays under it. */
export const CV_MAX_BYTES = 4 * 1024 * 1024;
export const CV_HINT = "PDF or DOC, up to 4 MB";
