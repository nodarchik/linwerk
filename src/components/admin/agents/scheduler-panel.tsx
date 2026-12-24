import { CalendarClock } from "lucide-react";
import { agentName } from "@/components/admin/agent-badge";
import { EmptyState } from "@/components/admin/empty-state";
import { FailureText } from "@/components/admin/failure-text";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { duration } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { TickView } from "@/lib/server/growth/admin/agents";

/** What the scheduler did the last time it called. */
export function SchedulerPanel({ tick }: { tick: TickView | null }) {
  return (
    <Panel
      title="Scheduler"
      description={
        tick ? (
          <>
            Last call <Time at={tick.at} />, took {duration(tick.ms)}. It calls every five minutes.
          </>
        ) : (
          "It calls every five minutes to read mail, send, publish and run the agents."
        )
      }
      flush
    >
      {tick ? (
        <div className="text-sm">
          {tick.stopped && (
            <p className="border-b px-4 py-3 wrap-anywhere text-warning">
              It did nothing: {tick.stopped}.
            </p>
          )}
          {tick.held && (
            <p className="border-b px-4 py-3 wrap-anywhere text-muted-foreground">
              Held back: {tick.held}.
            </p>
          )}
          <dl className="grid gap-x-4 gap-y-3 border-b px-4 py-3 last:border-0 sm:grid-cols-2 lg:grid-cols-3">
            {tick.steps.map((step) => (
              <div key={step.key} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{step.label}</dt>
                <dd className={step.failed ? "wrap-anywhere text-destructive" : "wrap-anywhere"}>
                  {step.failed && "Failed: "}
                  {step.text}
                </dd>
              </div>
            ))}
          </dl>
          {tick.jobs.length > 0 && (
            <ul>
              {tick.jobs.map((job) => (
                <li
                  key={job.id}
                  className="flex flex-wrap items-baseline gap-x-2 border-b px-4 py-2.5 last:border-0"
                >
                  <span className="font-medium">
                    {agentName(job.agent)}: {job.label}
                  </span>
                  <span className={job.failed ? "text-destructive" : "text-muted-foreground"}>
                    {job.result}
                  </span>
                  {job.runId && <TextLink href={links.run(job.runId)}>Trace</TextLink>}
                  {job.note && (
                    <span className="w-full text-xs wrap-anywhere text-muted-foreground">
                      <FailureText text={job.note} />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <EmptyState
          icon={CalendarClock}
          title="The scheduler has never called"
          description="What each call did appears here. It needs the schedule in vercel.json and the CRON_SECRET variable."
          action={<TextLink href={links.settingsSection("health")}>Check the setup</TextLink>}
        />
      )}
    </Panel>
  );
}
