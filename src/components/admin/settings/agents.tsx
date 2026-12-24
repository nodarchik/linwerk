import { agentAction } from "@/app/(admin)/admin/(panel)/settings/actions";
import { AgentBadge } from "@/components/admin/agent-badge";
import { SelectField, SwitchField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { AGENT_LABELS, type Settings } from "@/lib/growth/settings";
import { AGENT_IDS, type AgentId } from "@/lib/growth/types";
import {
  agentVersion,
  DEFAULT_CHOICE,
  EFFORTS,
  hasAutonomy,
} from "@/lib/server/growth/admin/settings";
import { SaveForm, type Risk } from "./save-form";

/** What the two settings come to for each agent, as the code has it. */
const MEANING: Record<AgentId, { review: string; auto: string }> = {
  scout: {
    review: "Every company it finds waits in Pipeline until a person qualifies it.",
    auto: "Companies that reach the fit score are qualified at once, and outreach may write to them. The scout itself sends nothing.",
  },
  outreach: {
    review: "Every email waits for a person.",
    auto: "Emails that pass the guards are sent without a person reading them. For countries whose rules ask for a person, which is most of Europe, they still wait.",
  },
  inbox: {
    review: "Every answer it writes waits for a person.",
    auto: "Answers to questions and to “not now” are sent without a person reading them. Replies that show interest, and any it cannot place, still go to you.",
  },
  marketing: {
    review: "Every article and post waits for a person.",
    auto: "Articles are published on the website without a person reading them. LinkedIn posts still wait, because LinkedIn's terms forbid automated posting.",
  },
  coach: {
    review: "The lessons and playbooks it writes wait for a person.",
    auto: "Its lessons and playbooks change how the other agents work from the next run, without a person reading them.",
  },
  chief: { review: "", auto: "" },
};

const RISKS: Partial<Record<AgentId, string>> = {
  outreach:
    "Emails to prospects that pass the guards will be sent in Linwerk's name without a person reading them. You see them only after they have left.",
  inbox:
    "Answers to questions and to “not now” will be sent in Linwerk's name without a person reading them. You see them only after they have left.",
  marketing:
    "Articles that pass the guards will appear on the public website without a person reading them.",
};

/** claude-opus-5-6 is "Claude Opus 5.6". */
const modelName = (id: string) =>
  id
    .replace(/-(\d+)-(\d+)$/, " $1.$2")
    .split(/[- ]/)
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join(" ");

const EFFORT_NAMES = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Very high",
  max: "Maximum",
};

export function Agents({ settings }: { settings: Settings }) {
  const priced = Object.keys(settings.prices);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {AGENT_IDS.map((agent) => (
        <AgentPanel key={agent} agent={agent} settings={settings} priced={priced} />
      ))}
    </div>
  );
}

function AgentPanel({
  agent,
  settings,
  priced,
}: {
  agent: AgentId;
  settings: Settings;
  priced: string[];
}) {
  const now = settings.agents[agent];
  const risk = RISKS[agent];
  const { name, role } = AGENT_LABELS[agent];
  const risks: Risk[] =
    risk && now.autonomy !== "auto"
      ? [
          {
            field: "autonomy",
            value: "auto",
            title: `Let ${name} work without review?`,
            description: risk,
            label: "Switch to auto",
          },
        ]
      : [];
  return (
    <Panel title={<AgentBadge agent={agent} />} description={role}>
      <SaveForm
        action={agentAction}
        version={agentVersion(agent, settings)}
        hidden={{ agent }}
        risks={risks}
        label={`Save ${name.toLowerCase()}`}
      >
        <SwitchField
          name="enabled"
          label="Enabled"
          hint="When it is off, this agent does not run and cannot be asked."
          defaultChecked={now.enabled}
        />
        {hasAutonomy(agent) ? (
          <SelectField
            name="autonomy"
            label="Autonomy"
            defaultValue={now.autonomy}
            options={[
              { value: "review", label: "Review: a person decides" },
              { value: "auto", label: "Auto: goes when the guards pass" },
            ]}
            hint={
              <>
                <span className="block">
                  <b className="font-medium">Review:</b> {MEANING[agent].review}
                </span>
                <span className="mt-1 block">
                  <b className="font-medium">Auto:</b> {MEANING[agent].auto}
                </span>
              </>
            }
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            It only reads, and writes its reports and answers to you, so there is nothing to
            approve.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            name="model"
            label="Model"
            defaultValue={now.model ?? DEFAULT_CHOICE}
            options={[
              { value: DEFAULT_CHOICE, label: `Default (${modelName(settings.model)})` },
              ...[...new Set([...priced, ...(now.model ? [now.model] : [])])].map((id) => ({
                value: id,
                label: settings.prices[id]
                  ? `${modelName(id)}, $${settings.prices[id].input} in, $${settings.prices[id].output} out`
                  : `${modelName(id)}, no price on file`,
              })),
            ]}
          />
          <SelectField
            name="effort"
            label="Effort"
            defaultValue={now.effort ?? DEFAULT_CHOICE}
            options={[
              {
                value: DEFAULT_CHOICE,
                label: `Default (${EFFORT_NAMES[settings.effort].toLowerCase()})`,
              },
              ...EFFORTS.map((e) => ({ value: e, label: EFFORT_NAMES[e] })),
            ]}
          />
        </div>
      </SaveForm>
    </Panel>
  );
}
