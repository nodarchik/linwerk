import { Play } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { SelectField } from "@/components/admin/form-fields";
import { count } from "@/lib/admin/format";
import { runQuestion } from "@/lib/admin/run-question";
import type { AgentSettings } from "@/lib/growth/settings";
import type { AgentId } from "@/lib/growth/types";
import {
  ENRICH_COUNT_LIMIT,
  kindLabel,
  MANUAL_RUNS,
  NEXT_SEGMENT,
} from "@/lib/server/growth/admin/agents";
import { runNowAction } from "@/app/(admin)/admin/(panel)/agents/actions";

/** The "run now" buttons of one agent, with the reason under them when they cannot be used. */
export function RunButtons({
  agent,
  autonomy,
  blocked,
  segments,
  toEnrich,
}: {
  agent: AgentId;
  autonomy: AgentSettings["autonomy"];
  /** Why nothing can be asked of the agent now, or null. */
  blocked: string | null;
  segments: { key: string; name: string }[];
  toEnrich: number;
}) {
  const kinds = MANUAL_RUNS[agent];
  if (!kinds.length)
    return (
      <p className="text-sm text-muted-foreground">
        It starts by itself when a reply arrives, so there is nothing to start here.
      </p>
    );
  const reasonId = `blocked-${agent}`;
  const button = (kind: string) => (
    <SubmitButton
      variant="outline"
      size="sm"
      disabled={blocked !== null}
      aria-describedby={blocked ? reasonId : undefined}
      confirm={runQuestion(agent, kind, autonomy)}
    >
      <Play aria-hidden />
      {kindLabel(agent, kind)}
    </SubmitButton>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-2">
        {kinds.map((kind) =>
          kind === "prospect" ? (
            <ActionForm
              key={kind}
              action={runNowAction}
              hidden={{ agent, kind }}
              className="w-full gap-2"
            >
              <div className="flex flex-wrap items-end gap-2">
                <div className="max-w-full min-w-0 flex-1 basis-56">
                  <SelectField
                    name="segment"
                    label="Segment"
                    defaultValue={NEXT_SEGMENT}
                    disabled={blocked !== null}
                    options={[
                      { value: NEXT_SEGMENT, label: "Next in the rotation" },
                      ...segments.map((s) => ({ value: s.key, label: s.name })),
                    ]}
                  />
                </div>
                {button(kind)}
              </div>
            </ActionForm>
          ) : (
            <ActionForm
              key={kind}
              action={runNowAction}
              hidden={{ agent, kind }}
              className="max-w-full gap-2"
            >
              <div>{button(kind)}</div>
            </ActionForm>
          ),
        )}
      </div>
      {agent === "scout" && (
        <p className="text-xs text-muted-foreground">
          {toEnrich
            ? `Imported companies waiting for research: ${count(toEnrich)}${toEnrich >= ENRICH_COUNT_LIMIT ? " or more" : ""}.`
            : "No imported company is waiting for research."}
        </p>
      )}
      {blocked && (
        <p id={reasonId} className="text-xs text-muted-foreground">
          Cannot be started now. {blocked}.
        </p>
      )}
    </div>
  );
}
