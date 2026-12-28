import Link from "next/link";
import { CASE_STUDIES } from "@/data/case-studies";
import { lqip } from "@/data/lqip";

export function Blog() {
  const featured = CASE_STUDIES.slice(0, 2);
  return (
    <section className="block blog" id="blog" aria-labelledby="blog-title">
      <div className="wrap">
        <div className="sec-head">
          <h2 id="blog-title" data-reveal="">
            Case studies
          </h2>
        </div>
        <div className="blog-grid">
          {featured.map((study) => (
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
                  <img
                    loading="lazy"
                    src={study.img}
                    alt=""
                    width="1200"
                    height="600"
                    fetchPriority="low"
                    decoding="async"
                  />
                </div>{" "}
                <div className="bc-body">
                  <p className="bc-meta">
                    <span>{study.industry}</span>
                    <span>{study.service}</span>
                  </p>
                  <h3>{study.title}</h3>
                  <p className="bc-sum">{study.summary}</p>
                  <span className="bc-more tlink">Read case study</span>
                </div>{" "}
              </Link>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
