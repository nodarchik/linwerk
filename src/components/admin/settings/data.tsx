import {
  addPillarAction,
  marketingAction,
  pillarAction,
  removePillarAction,
  reportAction,
  retentionAction,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { SelectField, SwitchField, TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { ExternalLink } from "@/components/admin/text-link";
import { DEFAULT_SETTINGS, type Pillar, type Settings } from "@/lib/growth/settings";
import { itemVersion, versionOf } from "@/lib/server/growth/admin/settings";
import { Disclosure } from "@/components/admin/disclosure";
import { SaveForm } from "./save-form";

const number = { type: "number", step: 1, required: true, inputMode: "numeric" } as const;

export function Data({ settings }: { settings: Settings }) {
  return (
    <>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Retention settings={settings} />
        <Report settings={settings} />
      </div>
      <Content settings={settings} />
    </>
  );
}

function Retention({ settings }: { settings: Settings }) {
  const { neverContactedDays, noResponseDays, answeredDays, traceDays } = settings.retention;
  const told = DEFAULT_SETTINGS.retention;
  const notice = (
    <ExternalLink href={`${settings.sender.website}/privacy/prospects`}>
      privacy notice
    </ExternalLink>
  );
  return (
    <Panel title="How long people's details are kept">
      <div className="flex flex-col gap-4">
        {(neverContactedDays !== told.neverContactedDays ||
          noResponseDays !== told.noResponseDays ||
          answeredDays !== told.answeredDays) && (
          <p className="text-sm text-warning">
            The {notice} on the website was written for {told.neverContactedDays},{" "}
            {told.noResponseDays} and {told.answeredDays} days. Have it changed to match these
            periods.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          The daily clean-up erases the name, address, job title and profile link, the messages in
          both directions and the notes about the person. It keeps the counts and the list of people
          who must not be contacted.
        </p>
        <SaveForm
          action={retentionAction}
          version={versionOf("retention", settings)}
          label="Save periods"
          confirm={{
            title: "Change how long details are kept?",
            description:
              "The next daily clean-up erases everybody whose period is then over, and that cannot be undone. The privacy notice on the website states these periods, so it has to change with them.",
            label: "Save periods",
          }}
        >
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <TextField
              {...number}
              name="neverContactedDays"
              label="Never written to, days"
              min={1}
              max={365}
              defaultValue={neverContactedDays}
              hint="Counted from the day they were stored."
            />
            <TextField
              {...number}
              name="noResponseDays"
              label="Never answered or objected, days"
              min={60}
              max={1095}
              defaultValue={noResponseDays}
              hint="Counted from the last message. At least 60, so that unsubscribe links keep working."
            />
            <TextField
              {...number}
              name="answeredDays"
              label="Answered, days"
              min={90}
              max={1825}
              defaultValue={answeredDays}
              hint="Counted from the last message either way. Never while something about them is open."
            />
            <TextField
              {...number}
              name="traceDays"
              label="Agents' work records, days"
              min={7}
              max={365}
              defaultValue={traceDays}
              hint="After this, what each step read and wrote is emptied. Counts and costs stay."
            />
          </div>
        </SaveForm>
      </div>
    </Panel>
  );
}

function Report({ settings }: { settings: Settings }) {
  const { hour, email, recipients } = settings.report;
  return (
    <Panel title="Morning report">
      <SaveForm action={reportAction} version={versionOf("report", settings)} label="Save report">
        <SelectField
          name="hour"
          label="Written at"
          defaultValue={String(hour)}
          options={Array.from({ length: 24 }, (_, h) => ({
            value: String(h),
            label: `${String(h).padStart(2, "0")}:00`,
          }))}
          hint={`In the time zone ${settings.timezone}.`}
        />
        <SwitchField
          name="email"
          label="Send it by email"
          hint="It is in the panel in any case."
          defaultChecked={email}
        />
        <TextField
          name="recipients"
          label="Recipients, one address per line"
          rows={3}
          defaultValue={recipients.join("\n")}
          hint="Leave it empty to use the people who receive the website's messages."
        />
      </SaveForm>
    </Panel>
  );
}

function Content({ settings }: { settings: Settings }) {
  const { blogPerWeek, linkedinPerWeek, linkedinVoice, pillars } = settings.marketing;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <Panel title="Content plan">
        <SaveForm
          action={marketingAction}
          version={versionOf("marketing", settings)}
          label="Save content plan"
        >
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <TextField
              {...number}
              name="blogPerWeek"
              label="Articles per week"
              min={0}
              max={7}
              defaultValue={blogPerWeek}
            />
            <TextField
              {...number}
              name="linkedinPerWeek"
              label="LinkedIn posts per week"
              min={0}
              max={7}
              defaultValue={linkedinPerWeek}
            />
          </div>
          <TextField
            name="linkedinVoice"
            label="LinkedIn posts speak for"
            maxLength={200}
            required
            defaultValue={linkedinVoice}
            hint="A company page writes as “we”. For a person, write their name and role."
          />
        </SaveForm>
      </Panel>
      <Panel
        title="Content pillars"
        description="The subjects every article and post belongs to."
        flush
      >
        <ul>
          {pillars.map((p) => (
            <PillarRow key={p.key} pillar={p} last={pillars.length === 1} />
          ))}
        </ul>
        <div className="border-t p-4">
          <Disclosure label="Add a pillar" strong>
            <ActionForm action={addPillarAction} resetOnSuccess>
              <PillarFields />
              <div>
                <SubmitButton variant="outline">Add pillar</SubmitButton>
              </div>
            </ActionForm>
          </Disclosure>
        </div>
      </Panel>
    </div>
  );
}

function PillarFields({ pillar }: { pillar?: Pillar }) {
  return (
    <>
      <TextField name="name" label="Name" maxLength={100} required defaultValue={pillar?.name} />
      <TextField
        name="description"
        label="What it covers"
        rows={4}
        maxLength={600}
        required
        defaultValue={pillar?.description}
      />
    </>
  );
}

function PillarRow({ pillar: p, last }: { pillar: Pillar; last: boolean }) {
  return (
    <li className="flex flex-col gap-2 border-b px-4 py-4 last:border-0">
      <h3 className="text-sm font-medium wrap-anywhere">{p.name}</h3>
      <p className="max-w-prose text-sm text-muted-foreground wrap-anywhere">{p.description}</p>
      <Disclosure
        strong
        label={
          <>
            Edit<span className="sr-only"> {p.name}</span>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <SaveForm
            action={pillarAction}
            version={itemVersion(p)}
            hidden={{ key: p.key }}
            label="Save pillar"
          >
            <PillarFields pillar={p} />
          </SaveForm>
          {!last && (
            <div>
              <ConfirmAction
                action={removePillarAction}
                hidden={{ key: p.key }}
                variant="ghost"
                destructive
                trigger="Remove this pillar"
                confirm={{
                  title: `Remove "${p.name}"?`,
                  description:
                    "Nothing new is written about it. Articles and posts that exist already stay.",
                  label: "Remove pillar",
                }}
              />
            </div>
          )}
        </div>
      </Disclosure>
    </li>
  );
}
