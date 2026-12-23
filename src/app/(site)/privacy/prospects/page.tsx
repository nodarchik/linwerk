import type { Metadata } from "next";
import { LegalView } from "@/components/legal/LegalView";
import { PageScope } from "@/components/layout/PageScope";
import { PROSPECT_NOTICE } from "./notice";

export const metadata: Metadata = {
  title: PROSPECT_NOTICE.title,
  description: PROSPECT_NOTICE.summary,
};

/** The notice our outreach emails link to. Nothing on the site does: it is for people we write to, not for visitors. */
export default function ProspectPrivacyPage() {
  return (
    <>
      <PageScope page="article" />
      <main>
        <LegalView doc={PROSPECT_NOTICE} />
      </main>
    </>
  );
}
