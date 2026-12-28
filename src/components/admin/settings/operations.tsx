import type { ReactNode } from "react";
import {
  budgetAction,
  killSwitchAction,
  sendingLimitsAction,
  sendingModeAction,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { DefinitionList } from "@/components/admin/definition-list";
import { SelectField, SwitchField, TextField } from "@/components/admin/form-fields";
import { Meter } from "@/components/admin/meter";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { plural, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { AGENT_LABELS, type Settings } from "@/lib/growth/settings";
import {
  dryRunBlockers,
  goLivePlan,
  LIVE_PHRASE,
  liveBlockers,
  versionOf,
  type GoLivePlan,
} from "@/lib/server/growth/admin/settings";
import { spendToday } from "@/lib/server/growth/store/runs";
import { SaveForm } from "./save-form";

type Mode = Settings["sending"]["mode"];

export async function Operations({ settings }: { settings: Settings }) {
  const [missing, dryMissing, plan, spent] = await Promise.all([
    liveBlockers(settings),
    dryRunBlockers(settings),
    goLivePlan(settings),
    spendToday(),
  ]);
  return (
    <>
      <KillSwitch settings={settings} />
      <Sending settings={settings} missing={missing} dryMissing={dryMissing} plan={plan} />
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <Budget settings={settings} spent={spent} />
          <Mailboxes settings={settings} mailboxes={plan.mailboxes} />
        </div>
        <SendingLimits settings={settings} />
      </div>
    </>
  );
}

/** What the switch holds, and what goes on all the same: the tick does nothing at all while it is on. */
const STOPS =
  "No agent runs, nothing is sent or published, and the mailboxes are not read, so a reply or an opt-out sent by email is noted only after you switch it off. No morning report or alert is emailed, and the daily clean-up of old details waits.";
/** What the switch does not cut off in the middle. */
const UNDER_WAY =
  "What is under way ends first: an answer a model is already writing, whose work is kept, the one email or post being handed over, and one round of reading mail.";
const GOES_ON =
  "The website, its blog and its forms stay up, and the unsubscribe link in emails already sent works as before.";

function KillSwitch({ settings }: { settings: Settings }) {
  const on = settings.killSwitch;
  return (
    <Panel title="Kill switch">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          {on
            ? `On. ${STOPS} ${GOES_ON}`
            : `Off. Switching it on stops every agent, all sending, all publishing and the reading of mail. ${UNDER_WAY} Nothing is deleted.`}
        </p>
        {on ? (
          <ConfirmAction
            action={killSwitchAction}
            hidden={{ on: 0 }}
            variant="default"
            size="default"
            trigger="Start again"
            confirm={{
              title: "Switch the kill switch off?",
              description: `The agents work again at their next times${
                settings.sending.mode === "live"
                  ? ", and approved emails go out to real people, because sending is live"
                  : ""
              }.`,
              label: "Start again",
            }}
          />
        ) : (
          <ConfirmAction
            action={killSwitchAction}
            hidden={{ on: 1 }}
            variant="destructive"
            size="default"
            destructive
            trigger="Stop everything"
            confirm={{
              title: "Stop everything?",
              description: (
                <div className="flex flex-col gap-2 text-left">
                  <p>
                    {UNDER_WAY} {STOPS}
                  </p>
                  <p>{GOES_ON} Drafts, approvals and data stay as they are.</p>
                </div>
              ),
              label: "Stop everything",
            }}
          />
        )}
      </div>
    </Panel>
  );
}

function Sending({
  settings,
  missing,
  dryMissing,
  plan,
}: {
  settings: Settings;
  missing: string[];
  dryMissing: string[];
  plan: GoLivePlan;
}) {
  const { mode } = settings.sending;
  return (
    <Panel title="Sending" actions={<StatusBadge kind="sending" value={mode} />} flush>
      <ul>
        <ModeRow
          current={mode}
          mode="off"
          title="Off"
          description="Approved emails wait. Agents still research and write drafts."
          action={
            <ConfirmAction
              action={sendingModeAction}
              hidden={{ mode: "off" }}
              trigger="Switch off"
              confirm={{
                title: "Switch sending off?",
                description:
                  "No email goes out from now on. Approved emails keep their place and wait until sending is on again.",
                label: "Switch sending off",
              }}
            />
          }
        />
        <ModeRow
          current={mode}
          mode="dry_run"
          title="Dry run"
          description="Everything happens except the sending itself: emails are marked as sent and reach nobody. It needs the sender's details, GROWTH_SECRET and CRON_SECRET."
          action={
            <ConfirmAction
              action={sendingModeAction}
              hidden={{ mode: "dry_run" }}
              disabled={dryMissing.length > 0}
              aria-describedby={dryMissing.length ? "dry-missing" : undefined}
              trigger="Start a dry run"
              confirm={{
                title: "Start a dry run?",
                description:
                  "Approved emails are marked as sent at their time, but none leaves. When sending goes live, those people go back to where they were before the rehearsal.",
                label: "Start a dry run",
              }}
            />
          }
        >
          {dryMissing.length > 0 && (
            <Missing
              id="dry-missing"
              title={
                mode === "dry_run"
                  ? "Nothing happens until this is put right:"
                  : "Missing before a dry run does anything:"
              }
              items={dryMissing}
            />
          )}
        </ModeRow>
        <ModeRow
          current={mode}
          mode="live"
          title="Live"
          description="Approved emails go to real people, in their working hours and within the limits below."
          action={
            <ConfirmAction
              action={sendingModeAction}
              hidden={{ mode: "live" }}
              disabled={missing.length > 0}
              aria-describedby={missing.length ? "live-missing" : undefined}
              trigger="Go live"
              confirm={{
                title: "Start sending real email?",
                description: <WhatStarts plan={plan} />,
                label: "Send live",
              }}
            >
              <TextField
                name="typed"
                label={`Type "${LIVE_PHRASE}" to confirm`}
                autoComplete="off"
              />
            </ConfirmAction>
          }
        >
          {missing.length > 0 && (
            <Missing
              id="live-missing"
              title={
                mode === "live" ? "Something is missing:" : "Missing before sending can go live:"
              }
              items={missing}
            />
          )}
        </ModeRow>
      </ul>
    </Panel>
  );
}

function Missing({ id, title, items }: { id: string; title: string; items: string[] }) {
  return (
    <div id={id} className="mt-2 text-sm">
      <p className="font-medium text-warning">{title}</p>
      <ul className="mt-1 list-disc pl-5 wrap-anywhere">
        {items.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
      <p className="mt-1 text-muted-foreground">
        The details are in <TextLink href={links.settingsSection("sender")}>Sender</TextLink>, the
        variables in <TextLink href={links.settingsSection("health")}>Health</TextLink>.
      </p>
    </div>
  );
}

/** The body of the Go live dialog: who will be written to, from where and how much, as things stand. */
function WhatStarts({ plan }: { plan: GoLivePlan }) {
  const { mailboxes, emails, answers, today, countries, auto, named, also, bounces } = plan;
  return (
    <div className="flex flex-col gap-2 text-left wrap-anywhere">
      <p>From now on real people receive email. An email that has left cannot be called back.</p>
      {bounces && (
        <p className="text-warning">
          Too many emails bounced: {bounces.bounced} of {bounces.sent} in the last 7 days.{" "}
          {bounces.accepted
            ? "Going live again means you accept that, and the limit counts anew from that moment."
            : "Going live now does not last: the next scheduler call switches sending off because of them. Switching it on once more after that means you accept them."}{" "}
          Find out first where the bad addresses came from.
          {bounces.clearsAt && (
            <>
              {" "}
              If you wait and send nothing, they drop under the limit on{" "}
              <Time at={bounces.clearsAt} exact />.
            </>
          )}
        </p>
      )}
      <ul className="list-disc pl-5">
        <li>
          Sent from:{" "}
          {mailboxes.length
            ? mailboxes.map((m) => `${m.address} (up to ${m.cap} a day)`).join(", ")
            : "no mailbox is configured"}
        </li>
        <li>
          Approved and waiting: {plural(emails, "email", "emails")} and{" "}
          {plural(answers, "answer", "answers")}. At most {today} of them can leave in the next 24
          hours.
        </li>
        {countries.length > 0 && (
          <li>Going to: {countries.map((c) => `${c.name} (${c.emails})`).join(", ")}</li>
        )}
        <li>
          Written to:{" "}
          {named
            ? "general mailboxes, and named people where the country rules allow it"
            : "companies' general mailboxes only, no named people"}
        </li>
        <li>
          Every email to a potential client waits until a person has read and approved it. No
          setting changes that.
        </li>
        <li>
          {auto.length
            ? `On auto, so they do their own work without a person: ${auto.map((a) => AGENT_LABELS[a].name).join(", ")}. None of them writes to potential clients.`
            : "New companies, articles and lessons wait for a person too."}
        </li>
        <li className="font-medium">
          This panel cannot check the law. Go on only if a lawyer has answered in writing whether
          you may write to the general mailboxes of companies from Georgia.
        </li>
      </ul>
      {also.length > 0 && (
        <div className="text-warning">
          <p className="font-medium">Also check:</p>
          <ul className="list-disc pl-5">
            {also.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ModeRow({
  current,
  mode,
  title,
  description,
  action,
  children,
}: {
  current: Mode;
  mode: Mode;
  title: string;
  description: string;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b px-4 py-4 last:border-0">
      <div className="min-w-0 flex-1 basis-60">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">{description}</p>
        {children}
      </div>
      {current === mode ? <ToneBadge tone="info">In use</ToneBadge> : action}
    </li>
  );
}

function Budget({ settings, spent }: { settings: Settings; spent: number }) {
  const used = `${usd(spent)} of ${usd(settings.dailyBudgetUsd)} spent today`;
  return (
    <Panel title="Model budget and time zone">
      <div className="mb-4 flex flex-col gap-1.5">
        <p className="text-sm text-muted-foreground">{used}, counted from midnight UTC</p>
        <Meter value={spent} max={settings.dailyBudgetUsd} label={used} />
      </div>
      <SaveForm
        action={budgetAction}
        version={versionOf("budget", settings)}
        label="Save budget and time zone"
      >
        <TextField
          name="dailyBudgetUsd"
          label="Daily budget in US dollars"
          inputMode="decimal"
          required
          defaultValue={settings.dailyBudgetUsd}
          hint="When it is used up the agents wait for the next day. The last run may pass it slightly."
        />
        <TextField
          name="timezone"
          label="Time zone"
          list="time-zones"
          autoComplete="off"
          required
          defaultValue={settings.timezone}
          hint="Dates in this panel, the agents' timetable and the morning report follow it."
        />
        <datalist id="time-zones">
          {["UTC", ...Intl.supportedValuesOf("timeZone")].map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
      </SaveForm>
    </Panel>
  );
}

const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
const hours = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    value: String(from + i),
    label: hour(from + i),
  }));
const number = { type: "number", step: 1, required: true, inputMode: "numeric" } as const;

function Mailboxes({
  settings,
  mailboxes,
}: {
  settings: Settings;
  mailboxes: GoLivePlan["mailboxes"];
}) {
  const { warmupStartedAt } = settings.sending;
  const reset = warmupStartedAt ? new Date(warmupStartedAt) : null;
  return (
    <Panel
      title="Mailboxes"
      description="Each new mailbox starts low and grows by the week, counted from its own first email."
    >
      {mailboxes.length ? (
        <DefinitionList
          items={mailboxes.map((m) => {
            // The date in the settings is a later start for all of them, should the clock ever be reset.
            const began = m.since && reset && reset > m.since ? reset : m.since;
            return {
              label: m.address,
              value: (
                <>
                  Up to {plural(m.cap, "email", "emails")} a day at present.{" "}
                  {began ? (
                    <>
                      Warm-up began <Time at={began} exact />
                    </>
                  ) : (
                    "It has sent nothing yet"
                  )}
                </>
              ),
            };
          })}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          No mailbox is configured. See{" "}
          <TextLink href={links.settingsSection("health")}>Health</TextLink>.
        </p>
      )}
    </Panel>
  );
}

function SendingLimits({ settings }: { settings: Settings }) {
  const s = settings.sending;
  return (
    <Panel title="Sending limits">
      <SaveForm
        action={sendingLimitsAction}
        version={versionOf("sending", settings)}
        label="Save sending limits"
        confirm={{
          title: "Change the sending limits?",
          description:
            "These limits protect your mailboxes. More email a day, or a higher bounce limit, raises the risk that mail providers block the domain. If you change the address of the unsubscribe links, the old one has to keep working for the emails already sent.",
          label: "Save limits",
        }}
      >
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <TextField
            {...number}
            name="dailyCapPerMailbox"
            label="Emails per mailbox and day"
            min={1}
            max={100}
            defaultValue={s.dailyCapPerMailbox}
            hint="Once the warm-up is over."
          />
          <TextField
            {...number}
            name="warmupStartCap"
            label="In a mailbox's first week"
            min={1}
            max={50}
            defaultValue={s.warmupStartCap}
          />
          <TextField
            {...number}
            name="warmupWeeklyStep"
            label="More each week"
            min={0}
            max={25}
            defaultValue={s.warmupWeeklyStep}
          />
          <TextField
            {...number}
            name="maxPerCompanyDomainPerDay"
            label="Emails to one company a day"
            min={1}
            max={5}
            defaultValue={s.maxPerCompanyDomainPerDay}
          />
          <SelectField
            name="windowStartHour"
            label="Arrives from, recipient's time"
            defaultValue={String(s.windowStartHour)}
            options={hours(0, 23)}
          />
          <SelectField
            name="windowEndHour"
            label="Arrives before"
            defaultValue={String(s.windowEndHour)}
            options={hours(1, 24)}
          />
          <TextField
            {...number}
            name="gapMinutes"
            label="Minutes between two emails"
            min={1}
            max={240}
            defaultValue={Math.max(1, Math.round(s.minGapSeconds / 60))}
            hint="From one mailbox."
          />
          <TextField
            name="bouncePercent"
            label="Bounce limit, per cent"
            inputMode="decimal"
            required
            defaultValue={Math.round(s.pauseAtBounceRate * 1000) / 10}
            hint="Sending switches itself off when more than this share of a week's emails bounce."
          />
        </div>
        <SwitchField
          name="weekdaysOnly"
          label="On working days only"
          defaultChecked={s.weekdaysOnly}
        />
        <TextField
          name="publicBaseUrl"
          label="Address the unsubscribe links point to"
          type="url"
          maxLength={200}
          required
          defaultValue={s.publicBaseUrl}
        />
      </SaveForm>
    </Panel>
  );
}
