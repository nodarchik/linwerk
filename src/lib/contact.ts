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

export const EMAIL = /^[^\s@,;:<>()[\]\\"]+@[^\s@,;:<>()[\]\\"]+\.[^\s@,;:<>()[\]\\"]{2,}$/;

/** The request form's choices; the server accepts only these. */
export const SENIORITY = ["Middle", "Senior", "Lead or architect", "A mix"];
export const START = ["As soon as possible", "Within a month", "In one to three months", "Later"];

/** What an applicant agrees to; saved word for word with the time they agreed. */
export const CONSENT = "Keep my application on file for 12 months for other roles.";

/** The largest CV the apply form takes. Vercel refuses a request body over 4.5 MB, so this stays under it. */
export const CV_MAX_BYTES = 4 * 1024 * 1024;
export const CV_HINT = "PDF or DOCX, up to 4 MB";
