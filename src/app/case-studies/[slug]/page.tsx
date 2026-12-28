import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Block } from "@/components/blog/ArticleView";
import { PageFx } from "@/components/fx/PageFx";
import { PageScope } from "@/components/layout/PageScope";
import { CASE_STUDIES, getCaseStudy } from "@/data/case-studies";

export const dynamicParams = false;

export function generateStaticParams() {
  return CASE_STUDIES.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/case-studies/[slug]">): Promise<Metadata> {
  const study = getCaseStudy((await params).slug);
  return study
    ? {
        title: study.title,
        description: study.summary,
      }
    : {};
}

export default async function CaseStudyPage({ params }: PageProps<"/case-studies/[slug]">) {
  const study = getCaseStudy((await params).slug);
  if (!study) notFound();
  const next = CASE_STUDIES[(CASE_STUDIES.indexOf(study) + 1) % CASE_STUDIES.length];

  return (
    <>
      <PageScope page="article" />
      <main>
        <section className="svc-sec ar-page" id="article" aria-labelledby="hero-title">
          <div className="wrap">
            <nav className="crumbs" aria-label="Breadcrumb">
              <ol>
                <li>
                  <Link href="/">Home</Link>
                </li>
                <li>
                  <Link href="/case-studies">Case studies</Link>
                </li>
                <li>
                  <span aria-current="page">{study.title}</span>
                </li>
              </ol>
            </nav>
            <figure className="ar-fig">
              <img
                src={study.img}
                alt=""
                width={1200}
                height={600}
                fetchPriority="high"
                decoding="async"
              />
            </figure>
            <header className="ar-head">
              <h1 id="hero-title">{study.title}</h1>
              <p className="ar-meta">
                {study.industry} · {study.service} · {study.result}
              </p>
            </header>
            <article className="ar-body" data-appear-block="">
              {study.body.map((block, i) => (
                <Block key={i} block={block} />
              ))}
            </article>
            <div className="ar-next">
              <h2>Next case study</h2>
              <Link className="ar-card" href={`/case-studies/${next.slug}`} data-appear-block="">
                <img
                  src={next.img}
                  alt=""
                  width={1200}
                  height={600}
                  loading="lazy"
                  decoding="async"
                />
                <span>
                  <span className="ar-meta">
                    {next.industry} · {next.service}
                  </span>
                  <b>{next.title}</b>
                </span>
              </Link>
            </div>
          </div>
        </section>
      </main>
      <PageFx appear />
    </>
  );
}
