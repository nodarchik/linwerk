/* Example case studies for /case-studies. Replace these with approved client stories. */

export type CaseStudyBlock = string | { h: string } | { list: string[] } | { quote: string };

export interface CaseStudy {
  slug: string;
  industry: string;
  service: string;
  img: string;
  title: string;
  summary: string;
  result: string;
  body: CaseStudyBlock[];
}

export const CASE_STUDIES: CaseStudy[] = [
  {
    slug: "retail-order-platform",
    industry: "Retail",
    service: "Product delivery",
    img: "/blog/agency-launch.webp",
    title: "Cut order handling from two days to the same afternoon",
    summary:
      "Example case study: a retail team replaced spreadsheet order tracking with one internal platform.",
    result: "Same-day order confirmation",
    body: [
      "This is an example case study. The names and figures are placeholders until a real client story is approved.",
      {
        h: "The challenge",
      },
      "Orders arrived by email, marketplace export and phone. Staff copied the same details into three tools, and customers waited until the next day to hear that an order was confirmed.",
      {
        h: "What we built",
      },
      "We joined the client team, mapped the order flow, and shipped one internal platform that took orders from every channel, checked stock, and sent the confirmation automatically.",
      {
        list: [
          "One queue for web, marketplace and phone orders",
          "Stock checks before a confirmation went out",
          "A daily report the operations lead could trust",
        ],
      },
      {
        quote: "The first release paid for itself before the second one started.",
      },
      {
        h: "The result",
      },
      "Order confirmation moved from up to two days to the same afternoon. The team stopped retyping orders, and the client owned the code, the data and the hosting accounts.",
    ],
  },
  {
    slug: "clinic-booking",
    industry: "Healthcare",
    service: "Engineers in your team",
    img: "/blog/going-digital.webp",
    title: "Gave a clinic one booking calendar instead of three diaries",
    summary:
      "Example case study: two engineers joined a clinic team and replaced paper diaries with online booking.",
    result: "One calendar for every location",
    body: [
      "This is an example case study. The names and figures are placeholders until a real client story is approved.",
      {
        h: "The challenge",
      },
      "Each location kept its own paper diary. Patients called to book, reception retyped the visit, and a cancelled slot often stayed empty because nobody saw it in time.",
      {
        h: "What we built",
      },
      "Two engineers joined the clinic team, kept the existing patient records, and added online booking with a shared calendar for every location.",
      {
        list: [
          "Patients book or move a visit without calling",
          "Reception sees every location in one calendar",
          "Cancelled slots return to the calendar the same day",
        ],
      },
      {
        h: "The result",
      },
      "The clinic stopped keeping three diaries. Reception spent less time on the phone, and empty slots were visible the same day.",
    ],
  },
  {
    slug: "logistics-documents",
    industry: "Logistics",
    service: "Product delivery",
    img: "/blog/agency-launch.webp",
    title: "Turned customs paperwork from a morning of copying into a checked pack",
    summary:
      "Example case study: a freight team generated checked document packs from the shipment record.",
    result: "Document packs from one shipment record",
    body: [
      "This is an example case study. The names and figures are placeholders until a real client story is approved.",
      {
        h: "The challenge",
      },
      "Each shipment needed the same details typed into several customs forms. A single mismatch could hold a load, and the morning was spent copying numbers between files.",
      {
        h: "What we built",
      },
      "We built a document pack from the shipment record, with checks for missing fields before a pack could be sent.",
      {
        list: [
          "One shipment record feeds every form",
          "Missing fields block the pack before it is sent",
          "The operations team can see which loads are ready",
        ],
      },
      {
        h: "The result",
      },
      "The team stopped retyping the same shipment into several forms. Packs went out from one checked record, and exceptions were visible before a load moved.",
    ],
  },
];

export function getCaseStudy(slug: string): CaseStudy | undefined {
  return CASE_STUDIES.find((study) => study.slug === slug);
}
