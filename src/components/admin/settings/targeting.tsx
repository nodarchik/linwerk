import {
  limitsAction,
  namedContactsAction,
  regionsAction,
  segmentAction,
  segmentSwitchAction,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { SelectField, SwitchField, TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { ToneBadge } from "@/components/admin/status-badge";
import { plural } from "@/lib/admin/format";
import { MAX_PREPARED_PER_DAY, type Segment, type Settings } from "@/lib/growth/settings";
import { REGIONS, type Region } from "@/lib/growth/types";
import {
  companiesAwaitingDecision,
  gapsOf,
  itemVersion,
  NAMED_PHRASE,
  namedWaiting,
  versionOf,
} from "@/lib/server/growth/admin/settings";
import { AwaitingDecision } from "./awaiting-decision";
import { CountryRules } from "./country-rules";
import { Disclosure } from "@/components/admin/disclosure";
import { SaveForm } from "./save-form";

const REGION_NAMES: Record<Region, string> = {
  EU: "European Union, EEA and Switzerland",
  UK: "United Kingdom",
  US: "United States",
  MENA: "Middle East and North Africa",
  OTHER: "Everywhere else",
};
const SHORT: Record<Region, string> = {
  ...REGION_NAMES,
  EU: "EU",
  UK: "UK",
  US: "US",
  MENA: "MENA",
};

export async function Targeting({ settings }: { settings: Settings }) {
  const on = settings.outreach.namedContacts;
  const [waiting, awaiting] = await Promise.all([
    on ? namedWaiting() : null,
    companiesAwaitingDecision(settings.scout.minFitScore),
  ]);
  return (
    <>
      <NamedPeople on={on} waiting={waiting} />
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Regions settings={settings} />
        <Limits settings={settings} awaiting={awaiting} />
      </div>
      <Segments settings={settings} />
      <CountryRules namedContacts={settings.outreach.namedContacts} />
    </>
  );
}

function NamedPeople({
  on,
  waiting,
}: {
  on: boolean;
  /** What switching off withdraws; null while the switch is off. */
  waiting: { notes: number; emails: number } | null;
}) {
  return (
    <Panel
      title="Contacting named people"
      actions={<ToneBadge tone={on ? "warning" : "neutral"}>{on ? "On" : "Off"}</ToneBadge>}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <p className="max-w-prose flex-1 basis-72 text-sm text-muted-foreground">
          {on
            ? "People are researched, stored and written to by name, where the country rules below allow it. This rests on a lawyer's answer that Georgia's data protection law permits it."
            : "The system writes to companies' general mailboxes only, such as info@, and stores no people. Georgia's Law on Personal Data Protection (article 12) requires consent for direct marketing to a natural person, wherever the details come from. Keep this off until a lawyer has answered."}
        </p>
        {on ? (
          <ConfirmAction
            action={namedContactsAction}
            hidden={{ on: 0 }}
            trigger="Switch off"
            confirm={{
              title: "Write to general mailboxes only?",
              description: (
                <div className="flex flex-col gap-2 text-left">
                  <p>
                    No named person is researched, emailed or sent a LinkedIn note from now on.
                    People already stored stay until their period is over.
                  </p>
                  <p>
                    Waiting now: {plural(waiting?.notes ?? 0, "LinkedIn note", "LinkedIn notes")},
                    which will be closed, and{" "}
                    {plural(waiting?.emails ?? 0, "unsent email", "unsent emails")} to named people,
                    which will be blocked. Switching on again does not bring them back by itself.
                  </p>
                </div>
              ),
              label: "Switch off",
            }}
          />
        ) : (
          <ConfirmAction
            action={namedContactsAction}
            hidden={{ on: 1 }}
            trigger="Switch on"
            confirm={{
              title: "Contact named people?",
              description: (
                <div className="flex flex-col gap-2 text-left">
                  <p>
                    Georgia&apos;s data protection law requires consent for direct marketing to a
                    natural person. Until the owners have their lawyer&apos;s answer, the system
                    writes to companies&apos; general mailboxes only and stores no people.
                  </p>
                  <p>
                    Switched on, the agents research people by name, store their details and write
                    to them where the country rules allow it. Go on only if a lawyer has confirmed
                    that Linwerk may do this.
                  </p>
                </div>
              ),
              label: "Contact named people",
            }}
          >
            <TextField
              name="typed"
              label={`Type "${NAMED_PHRASE}" to confirm`}
              autoComplete="off"
            />
          </ConfirmAction>
        )}
      </div>
    </Panel>
  );
}

function Regions({ settings }: { settings: Settings }) {
  return (
    <Panel
      title="Regions"
      description="Where the scout looks and whom outreach may write to. The country rules apply on top."
    >
      <SaveForm
        action={regionsAction}
        version={versionOf("regions", settings)}
        label="Save regions"
      >
        {REGIONS.map((r) => (
          <SwitchField
            key={r}
            name={r}
            label={REGION_NAMES[r]}
            defaultChecked={settings.regions[r]}
          />
        ))}
      </SaveForm>
    </Panel>
  );
}

function Limits({ settings, awaiting }: { settings: Settings; awaiting: number }) {
  const { scout, outreach } = settings;
  const number = { type: "number", step: 1, required: true, inputMode: "numeric" } as const;
  return (
    <Panel title="Limits">
      <AwaitingDecision count={awaiting} />
      <SaveForm action={limitsAction} version={versionOf("limits", settings)} label="Save limits">
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <TextField
            {...number}
            name="minFitScore"
            label="Lowest fit score"
            min={40}
            max={100}
            defaultValue={scout.minFitScore}
            hint="Companies below it are kept and not written to, unless you ask for a message."
          />
          <TextField
            {...number}
            name="maxContactsPerCompany"
            label="People per company"
            min={1}
            max={5}
            defaultValue={outreach.maxContactsPerCompany}
          />
          <TextField
            {...number}
            name="preparedPerDay"
            label="Messages prepared a day"
            min={0}
            max={MAX_PREPARED_PER_DAY}
            defaultValue={outreach.preparedPerDay}
            hint="On working days, ready by about 08:00. 0 means only when you ask."
          />
          <TextField
            {...number}
            name="runsPerDay"
            label="Scout runs per day"
            min={1}
            max={12}
            defaultValue={scout.runsPerDay}
            hint="Spread from 06:00 to 20:00."
          />
          <TextField
            {...number}
            name="companiesPerRun"
            label="Companies per scout run"
            min={1}
            max={20}
            defaultValue={scout.companiesPerRun}
            hint="More companies cost more of the model budget."
          />
        </div>
        <TextField
          name="gaps"
          label="Days to wait before each follow-up"
          autoComplete="off"
          defaultValue={gapsOf(outreach.sequenceDays).join(", ")}
          hint="One number for each follow-up. 4, 6 means two follow-ups: 4 days after the first email, and 6 days after that. Empty means the first email only."
        />
      </SaveForm>
    </Panel>
  );
}

function Segments({ settings }: { settings: Settings }) {
  const offers = settings.facts.offers.map((o) => ({ value: o.key, label: o.name }));
  return (
    <Panel
      title="Segments"
      description="The kinds of company the scout looks for, in turn, and what they are offered."
      flush
    >
      <ul>
        {settings.segments.map((s) => (
          <SegmentRow
            key={s.key}
            segment={s}
            offers={offers}
            regions={s.regions.filter((r) => settings.regions[r])}
          />
        ))}
      </ul>
    </Panel>
  );
}

function SegmentRow({
  segment: s,
  offers,
  regions,
}: {
  segment: Segment;
  offers: { value: string; label: string }[];
  regions: Region[];
}) {
  return (
    <li
      id={`segment-${s.key}`}
      className="flex scroll-mt-16 flex-col gap-3 border-b px-4 py-4 last:border-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-60">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium wrap-anywhere">{s.name}</h3>
            <ToneBadge tone={s.enabled ? "success" : "neutral"}>
              {s.enabled ? "On" : "Off"}
            </ToneBadge>
          </div>
          <p className="mt-0.5 max-w-prose text-sm text-muted-foreground wrap-anywhere">
            {s.description}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {offers.find((o) => o.value === s.offer)?.label ?? s.offer} ·{" "}
            {regions.length
              ? regions.map((r) => SHORT[r]).join(", ")
              : "none of its regions is switched on"}
          </p>
        </div>
        <ActionForm
          action={segmentSwitchAction}
          hidden={{ key: s.key, enabled: s.enabled ? 0 : 1 }}
        >
          <SubmitButton
            variant="outline"
            size="sm"
            aria-label={`Switch ${s.enabled ? "off" : "on"}: ${s.name}`}
          >
            {s.enabled ? "Switch off" : "Switch on"}
          </SubmitButton>
        </ActionForm>
      </div>
      <Disclosure
        strong
        label={
          <>
            Edit<span className="sr-only"> {s.name}</span>
          </>
        }
      >
        <SaveForm
          action={segmentAction}
          version={itemVersion(s)}
          hidden={{ key: s.key }}
          label="Save segment"
        >
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <TextField name="name" label="Name" maxLength={80} required defaultValue={s.name} />
            <SelectField name="offer" label="Offer" options={offers} defaultValue={s.offer} />
            <TextField
              name="description"
              label="Who they are"
              rows={5}
              maxLength={800}
              required
              defaultValue={s.description}
              hint="The scout reads this to recognise a company."
            />
            <TextField
              name="angle"
              label="What to lead with"
              rows={5}
              maxLength={500}
              required
              defaultValue={s.angle}
              hint="Outreach starts from this. Keep to approved facts."
            />
            <TextField
              name="titles"
              label="Job titles to look for, one per line"
              rows={6}
              defaultValue={s.titles.join("\n")}
            />
            <TextField
              name="signals"
              label="Signs that they need engineers now, one per line"
              rows={6}
              defaultValue={s.signals.join("\n")}
              hint="Public events the scout looks for."
            />
          </div>
          <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-3 text-sm font-medium">Where this segment is looked for</legend>
            {REGIONS.map((r) => (
              <SwitchField
                key={r}
                name={`region_${r}`}
                label={REGION_NAMES[r]}
                defaultChecked={s.regions.includes(r)}
              />
            ))}
          </fieldset>
        </SaveForm>
      </Disclosure>
    </li>
  );
}
