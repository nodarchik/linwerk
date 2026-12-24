import { Download, FlaskConical, Trash2 } from "lucide-react";
import {
  clearDemoAction,
  importStarterAction,
  loadDemoAction,
} from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import starterProspects from "@/data/growth/starter-prospects.json";
import { count } from "@/lib/admin/format";
import { Progress, Result } from "./progress";

/* Where companies come from besides the scout. Each action says first what it will do. */

const FORM = "max-w-72 gap-1.5";

export function ImportButton({ primary = false }: { primary?: boolean }) {
  const companies = count(starterProspects.length);
  return (
    <ActionForm action={importStarterAction} className={FORM}>
      <SubmitButton
        variant={primary ? "default" : "outline"}
        size="sm"
        confirm={{
          title: `Import the ${companies} starter companies?`,
          description: `These are real companies, researched by hand, without any people. The scout scores them and looks for contacts on its next runs. Companies already researched or on the do-not-contact list are skipped.`,
          label: "Import companies",
        }}
      >
        <Download aria-hidden />
        Import starter list
      </SubmitButton>
      <Progress>Importing. This can take a minute.</Progress>
      <Result />
    </ActionForm>
  );
}

export function LoadDemoButton() {
  return (
    <ActionForm action={loadDemoAction} className={FORM}>
      <SubmitButton
        variant="outline"
        size="sm"
        confirm={{
          title: "Load demo data?",
          description:
            "Adds a fictional pipeline: invented companies, people, emails, articles and reports, so that every screen can be seen working. While it is loaded the agents do not run and nothing is sent or published. It cannot be loaded once there are real companies.",
          label: "Load demo data",
        }}
      >
        <FlaskConical aria-hidden />
        Load demo data
      </SubmitButton>
      <Progress>Loading demo data. This can take a minute or more; keep this page open.</Progress>
    </ActionForm>
  );
}

export function ClearDemoButton() {
  return (
    <ActionForm action={clearDemoAction} className={FORM}>
      <SubmitButton
        variant="outline"
        size="sm"
        confirm={{
          title: "Clear the demo data?",
          description:
            "Removes every fictional company, person, email, article and report, along with anything you did to them. Real data stays. The agents can run again once it is gone.",
          label: "Clear demo data",
        }}
      >
        <Trash2 aria-hidden />
        Clear demo data
      </SubmitButton>
      <Progress>Clearing demo data. Keep this page open.</Progress>
    </ActionForm>
  );
}
