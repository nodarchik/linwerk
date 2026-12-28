import type { Metadata } from "next";
import Link from "next/link";
import { PageScope } from "@/components/layout/PageScope";
import { CASE_STUDIES } from "@/data/case-studies";
import { lqip } from "@/data/lqip";

export const metadata: Metadata = {
  title: "Case studies",
  description: "Example project stories from Linwerk. Real client case studies will replace these.",
};

export default function CaseStudiesPage() {
  return (
    <>
      <PageScope page="index" />
      <main>
        <section className="block blog" id="case-studies" aria-labelledby="cs-title">
          <div className="wrap">
            <nav className="crumbs" aria-label="Breadcrumb">
              <ol>
                <li>
                  <Link href="/">Home</Link>
                </li>
                <li>
                  <span aria-current="page">Case studies</span>
                </li>
              </ol>
            </nav>
            <div className="sec-head">
              <h1 id="cs-title">Case studies</h1>
              <p>Example project stories. These will be replaced with approved client work.</p>
            </div>
            <div className="blog-grid">
              {CASE_STUDIES.map((study) => (
                <article className="blog-card" key={study.slug}>
                  <Link className="bc-link" href={`/case-studies/${study.slug}`}>
                    {" "}
                    <div
                      className="bc-art"
                      aria-hidden="true"
                      style={lqip(
                        study.img.includes("going-digital") ? "going_digital" : "agency_launch",
                      )}
                    >
                      <img src={study.img} alt="" width={1200} height={600} decoding="async" />
                    </div>{" "}
                    <div className="bc-body">
                      <p className="bc-meta">
                        <span>{study.industry}</span>
                        <span>{study.service}</span>
                      </p>
                      <h2>{study.title}</h2>
                      <p className="bc-sum">{study.summary}</p>
                      <span className="bc-more tlink">Read case study</span>
                    </div>{" "}
                  </Link>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
