import { Search } from "lucide-react";
import { researchCompanyAction } from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";

/** Has the company looked at, on its page or before a person answers somebody there. It writes no message. */
export function ResearchCompany({
  company,
  label,
}: {
  company: { id: number; name: string };
  /** The accessible name, where several of these buttons stand on one page. It begins with the words on the button. */
  label?: string;
}) {
  return (
    <ConfirmAction
      action={researchCompanyAction}
      hidden={{ id: company.id }}
      aria-label={label}
      trigger={
        <>
          <Search aria-hidden />
          Research this company
        </>
      }
      confirm={{
        title: `Research ${company.name} now?`,
        description:
          "The outreach agent looks at their website and recent news. It costs one run, which counts towards today's model budget, and takes a few minutes. Nothing is written or sent.",
        label: "Research this company",
      }}
    />
  );
}
