import type { Metadata } from "next";
import Link from "next/link";
import { PageScope } from "@/components/layout/PageScope";

export const metadata: Metadata = { title: "Message sent", robots: { index: false } };

/** Where a form posted without JavaScript ends up; with it, the page shows a dialog instead. */
export default function ThanksPage() {
  return (
    <>
      <PageScope page="request" />
      <main>
        <section className="svc-sec rq-page" aria-labelledby="th-title">
          <div className="wrap">
            <nav className="crumbs" aria-label="Breadcrumb">
              <ol>
                <li>
                  <Link href="/">Home</Link>
                </li>
                <li>
                  <span aria-current="page">Message sent</span>
                </li>
              </ol>
            </nav>
            <div className="rq-side">
              <h1 id="th-title">Message sent</h1>
              <h2>Thank you. We will be in touch soon.</h2>
              <div className="ctas">
                <Link className="btn btn-primary" href="/">
                  Back to home
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>
    </>
  );
}
