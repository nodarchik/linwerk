import { Search } from "lucide-react";
import { researchCompanyAction } from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";

/** Has the company looked at, on its page or before a person answers somebody there. It writes no message. */
export function ResearchCompany({
  company,
  problem = null,
  label,
}: {
  company: { id: number; name: string };
  /** Why it may not be researched (researchProblem). It stands in the place of the button. */
  problem?: string | null;
  /** The accessible name, where several of these buttons stand on one page. It begins with the words on the button. */
  label?: string;
}) {
  if (problem) return <p className="text-sm wrap-anywhere text-muted-foreground">{problem}</p>;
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
          "The outreach agent looks at their website and recent news. It costs one run, which counts towards the model budget of the day it runs. It can take a few minutes, or longer while the agents are busy or today's model budget is used up. Nothing is written or sent.",
        label: "Research this company",
      }}
    />
  );
}
