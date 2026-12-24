import { CircleCheck, CircleDashed, CircleX } from "lucide-react";
import { AgentBadge } from "@/components/admin/agent-badge";
import { NextSlot } from "@/components/admin/agents/agent-card";
import { Banner } from "@/components/admin/banner";
import { DefinitionList } from "@/components/admin/definition-list";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { duration, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import { healthView, type HealthView } from "@/lib/server/growth/admin/settings";
import type { HealthCheck, HealthPart } from "@/lib/server/growth/orchestrator/health";

const PARTS: Record<HealthPart, string> = {
  database: "Database",
  model: "Claude",
  schedule: "Scheduler",
  unsubscribe: "Unsubscribe links",
  mailboxes: "Mailboxes",
  sender: "Sender's details",
  linkedin: "LinkedIn",
  team_email: "Email to the team",
  email_finder: "Email finder",
};

export async function Health({ settings }: { settings: Settings }) {
  const view = await healthView(settings);
  const { checks, mailboxes } = view.health;
  const missing = checks.filter((c) => c.required && !c.ok);
  return (
    <>
      {missing.length > 0 ? (
        <Banner
          tone="warning"
          title={`${plural(missing.length, "required part is", "required parts are")} not ready: ${missing
            .map((c) => PARTS[c.part])
            .join(", ")}`}
        >
          Variables are set in the Vercel project&apos;s settings and take effect with the next
          deployment. Their values are never shown here.
        </Banner>
      ) : (
        <Banner tone="success" title="Every required part is configured" />
      )}
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Checks
          title="Required"
          checks={checks.filter((c) => c.required)}
          mailboxes={mailboxes.sending}
        />
        <div className="grid gap-3">
          <Checks
            title="Optional"
            checks={checks.filter((c) => !c.required)}
            mailboxes={mailboxes.sending}
          />
          <Scheduler view={view} />
          <Next view={view} />
        </div>
      </div>
    </>
  );
}

function Checks({
  title,
  checks,
  mailboxes,
}: {
  title: string;
  checks: HealthCheck[];
  mailboxes: number;
}) {
  return (
    <Panel title={title} flush>
      <ul>
        {checks.map((c) => {
          const [Icon, look, state] = c.ok
            ? ([CircleCheck, "text-success", "Configured"] as const)
            : c.required
              ? ([
                  CircleX,
                  "text-destructive",
                  c.problems.length ? "Needs attention" : "Not configured",
                ] as const)
              : ([CircleDashed, "text-muted-foreground", "Not configured"] as const);
          return (
            <li
              key={c.part}
              className="flex flex-col gap-1 border-b px-4 py-3 text-sm last:border-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <h3 className="font-medium">{PARTS[c.part]}</h3>
                <span className={`flex items-center gap-1.5 ${look}`}>
                  <Icon className="size-4 shrink-0" aria-hidden />
                  {state}
                  {c.part === "mailboxes" && mailboxes > 0 && `, ${mailboxes}`}
                </span>
              </div>
              <p className="text-muted-foreground">{c.purpose}.</p>
              {c.problems.length > 0 && (
                <ul className="list-disc pl-5 wrap-anywhere">
                  {c.problems.map((p) => (
                    <li key={p}>{p.replace(/^Settings: t/, "T")}</li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {c.ok ? "Set by" : "To set"}:{" "}
                {c.part === "sender" ? (
                  <TextLink href={links.settingsSection("sender")}>{c.setup}</TextLink>
                ) : (
                  c.setup
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function Scheduler({ view: { tick } }: { view: HealthView }) {
  return (
    <Panel title="Scheduler">
      {tick ? (
        <div className="flex flex-col gap-3">
          {tick.late && (
            <p className="text-sm text-warning">
              The scheduler has stopped calling. It should call every five minutes: check the
              schedule growth-tick in Vercel and CRON_SECRET.
            </p>
          )}
          <DefinitionList
            items={[
              { label: "Last call", value: <Time at={tick.at} /> },
              { label: "Took", value: duration(tick.ms) },
              { label: "Did nothing because", value: tick.stopped },
              { label: "Left work waiting because", value: tick.held },
              { label: "Sent no email because", value: tick.sendSkipped },
              {
                label: "Failed, see the server log",
                value: tick.failed.length ? (
                  <span className="text-destructive">{tick.failed.join(", ")}</span>
                ) : null,
              },
              {
                label: "Mailboxes that could not be read",
                value: tick.unreadMailboxes || null,
              },
            ]}
          />
        </div>
      ) : (
        <p className="text-sm text-warning">
          The scheduler has never called. Once CRON_SECRET is set and the site is deployed, Vercel
          calls every five minutes. Until then no agent runs on its own, and no mail is read or
          sent.
        </p>
      )}
    </Panel>
  );
}

function Next({ view }: { view: HealthView }) {
  return (
    <Panel
      title="Next on the timetable"
      description={view.standstill && <>Nothing is started at present: {view.standstill}.</>}
      flush
    >
      <ul>
        {view.next.map(({ agent, enabled, kind, at }) => (
          <li
            key={agent}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2.5 text-sm last:border-0"
          >
            <AgentBadge agent={agent} />
            <span className="text-muted-foreground">
              <NextSlot
                agent={agent}
                enabled={enabled}
                next={at && kind ? { kind, at } : null}
                still={view.standstill !== null}
                heldUntil={view.heldUntil}
              />
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
