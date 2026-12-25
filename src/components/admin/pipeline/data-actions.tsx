import { Download, FlaskConical, Trash2 } from "lucide-react";
import {
  clearDemoAction,
  importStarterAction,
  loadDemoAction,
} from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { plural } from "@/lib/admin/format";
import { closedList, segmentList, tallyCount } from "@/lib/server/growth/admin/pipeline";
import type { starterPreview } from "@/lib/server/growth/seed";
import { Progress, Result } from "./progress";

/* Where companies come from besides the scout. Each action says first what it will do. */

const FORM = "max-w-72 gap-1.5";

export function ImportButton({
  preview: { take, known, closed, segmentsOff },
  primary = false,
}: {
  preview: Awaited<ReturnType<typeof starterPreview>>;
  primary?: boolean;
}) {
  const out = tallyCount(closed);
  const off = tallyCount(segmentsOff);
  return (
    <ActionForm action={importStarterAction} className={FORM}>
      <SubmitButton
        variant={primary ? "default" : "outline"}
        size="sm"
        confirm={{
          title: take
            ? `Import ${plural(take, "starter company", "starter companies")}?`
            : "Import the starter list again?",
          description: (
            <div className="flex flex-col gap-2">
              <p>
                {take
                  ? `${plural(take, "company", "companies")} will be added: real ones, researched by hand, without any people. The scout scores them and looks for contacts on its next runs.`
                  : "It holds no company that is new here and may be written to."}
              </p>
              {known > 0 && (
                <p>
                  {plural(known, "company is", "companies are")} on record already. Those the scout
                  has not researched yet are brought up to date, and the rest stay as they are.
                </p>
              )}
              {out > 0 && (
                <p>
                  {plural(out, "company is", "companies are")} left out because nobody in their
                  country may be emailed under the present settings: {closedList(closed)}.
                </p>
              )}
              {off > 0 && (
                <p>
                  {plural(off, "company is", "companies are")} left out because their segment is
                  switched off: {segmentList(segmentsOff)}. Import again after switching a segment
                  on in Settings, Targeting.
                </p>
              )}
            </div>
          ),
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
            "Removes every fictional company, person, email, article and report, and the demo’s own lessons, playbook versions and experiments, along with anything you did to them. What you wrote or set yourself stays and applies to the real agents: a playbook written by hand (Learning, Playbooks), changed settings (Settings) and your entries on the do-not-contact list (Pipeline). The agents can run again once it is gone.",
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
