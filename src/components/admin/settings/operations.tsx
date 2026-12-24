import type { ReactNode } from "react";
import {
  budgetAction,
  killSwitchAction,
  sendingModeAction,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { DefinitionList } from "@/components/admin/definition-list";
import { TextField } from "@/components/admin/form-fields";
import { Meter } from "@/components/admin/meter";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { percent, plural, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import { LIVE_PHRASE, liveBlockers, versionOf } from "@/lib/server/growth/admin/settings";
import { spendToday } from "@/lib/server/growth/store/runs";
import { SaveForm } from "./save-form";

type Mode = Settings["sending"]["mode"];

export async function Operations({ settings }: { settings: Settings }) {
  const [missing, spent] = await Promise.all([liveBlockers(settings), spendToday()]);
  return (
    <>
      <KillSwitch settings={settings} />
      <Sending settings={settings} missing={missing} />
      <div className="grid gap-3 lg:grid-cols-2">
        <Budget settings={settings} spent={spent} />
        <SendingLimits settings={settings} />
      </div>
    </>
  );
}

function KillSwitch({ settings }: { settings: Settings }) {
  const on = settings.killSwitch;
  return (
    <Panel title="Kill switch">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          {on
            ? "On. No agent runs, and nothing is sent or published."
            : "Off. Switching it on stops every agent, all sending and all publishing at once. Nothing is deleted."}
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
              description:
                "Every agent stops at its next step, and nothing is sent or published until you switch this off again. Drafts, approvals and data stay as they are.",
              label: "Stop everything",
            }}
          />
        )}
      </div>
    </Panel>
  );
}

function Sending({ settings, missing }: { settings: Settings; missing: string[] }) {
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
          description="Everything happens except the sending itself: emails are marked as sent and reach nobody. It needs the sender's details and GROWTH_SECRET, as live sending does."
          action={
            <ConfirmAction
              action={sendingModeAction}
              hidden={{ mode: "dry_run" }}
              trigger="Start a dry run"
              confirm={{
                title: "Start a dry run?",
                description:
                  "Approved emails are marked as sent at their time, but none leaves. When sending goes live, those people go back to where they were before the rehearsal.",
                label: "Start a dry run",
              }}
            />
          }
        />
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
                description:
                  "From now on real people receive the emails you approve, and those an agent on auto may send by itself. An email that has left cannot be called back.",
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
            <div id="live-missing" className="mt-2 text-sm">
              <p className="font-medium text-warning">
                {mode === "live" ? "Something is missing:" : "Missing before sending can go live:"}
              </p>
              <ul className="mt-1 list-disc pl-5 wrap-anywhere">
                {missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              <p className="mt-1 text-muted-foreground">
                The details are in{" "}
                <TextLink href={links.settingsSection("sender")}>Sender</TextLink>, the variables in{" "}
                <TextLink href={links.settingsSection("health")}>Health</TextLink>.
              </p>
            </div>
          )}
        </ModeRow>
      </ul>
    </Panel>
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
      <SaveForm action={budgetAction} version={versionOf("budget", settings)}>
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

function SendingLimits({ settings }: { settings: Settings }) {
  const s = settings.sending;
  return (
    <Panel title="Sending limits" description="For reference. This page does not change them.">
      <DefinitionList
        items={[
          {
            label: "Per mailbox and day",
            value: `${s.warmupStartCap} in the first week, ${s.warmupWeeklyStep} more each week, up to ${s.dailyCapPerMailbox}`,
          },
          {
            label: "Warm-up began",
            value: s.warmupStartedAt ? <Time at={s.warmupStartedAt} exact /> : "Not yet",
          },
          {
            label: "Recipient's local time",
            value: `${hour(s.windowStartHour)} to ${hour(s.windowEndHour)}${s.weekdaysOnly ? ", on working days" : ""}`,
          },
          { label: "Between two emails", value: `${Math.round(s.minGapSeconds / 60)} min or more` },
          {
            label: "To one company's domain",
            value: `${plural(s.maxPerCompanyDomainPerDay, "email", "emails")} per day`,
          },
          {
            label: "Sending stops itself",
            value: `when more than ${percent(s.pauseAtBounceRate, 1)} of a week's emails bounce`,
          },
          {
            label: "Unsubscribe links point to",
            value: <ExternalLink href={s.publicBaseUrl} />,
          },
        ]}
      />
    </Panel>
  );
}
