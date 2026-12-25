import { AgentBadge } from "@/components/admin/agent-badge";
import { FailureText } from "@/components/admin/failure-text";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { count, duration, plural, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { runState } from "@/lib/admin/status";
import { AGENT_LABELS } from "@/lib/growth/settings";
import {
  AGENT_WORK,
  autonomyText,
  kindLabel,
  waitsForBudget,
  type AgentCard as Card,
  type AgentsOverview,
} from "@/lib/server/growth/admin/agents";
import { RunButtons } from "./run-buttons";
import { WorkList } from "./work-list";

/** How long a run took; nothing while it is under way. */
export const took = (run: { started_at: Date; finished_at: Date | null }) =>
  run.finished_at ? duration(run.finished_at.getTime() - run.started_at.getTime()) : null;

/** When the timetable asks for this agent next. */
export function NextSlot({
  agent,
  enabled,
  next,
  still,
  heldUntil = null,
}: {
  agent: Card["agent"];
  enabled: boolean;
  next: Card["next"];
  still: boolean;
  /** Today's model budget is used up: nothing new starts before this. */
  heldUntil?: Date | null;
}) {
  if (!enabled) return "None while it is switched off";
  if (!next && agent !== "inbox") return "Nothing planned";
  const held = still ? null : waitsForBudget(next?.at ?? null, heldUntil);
  return (
    <>
      {next ? (
        <>
          {kindLabel(agent, next.kind)}, <Time at={next.at} />
        </>
      ) : (
        "When a reply arrives"
      )}
      {still && next && " (paused)"}
      {held && (
        <>
          ; waits until <Time at={held} />, because today&apos;s model budget is used up.{" "}
          <TextLink href={links.settings}>Change the budget</TextLink>
        </>
      )}
    </>
  );
}

export function AgentCard({
  card,
  overview,
}: {
  card: Card;
  overview: Pick<AgentsOverview, "segments" | "toEnrich" | "stopped" | "heldUntil">;
}) {
  const { agent, settings, last, week } = card;
  const still = overview.stopped !== null;
  const overrides = [
    settings.model && `Model: ${settings.model}`,
    settings.effort && `Effort: ${settings.effort}`,
  ].filter(Boolean);
  return (
    <Panel
      className="h-full"
      flush
      title={
        <TextLink href={links.agent(agent)} className="no-underline hover:underline">
          <AgentBadge agent={agent} />
        </TextLink>
      }
      actions={
        !settings.enabled ? (
          <ToneBadge>Switched off</ToneBadge>
        ) : (
          last && <StatusBadge kind="run" value={runState(last)} />
        )
      }
    >
      <div className="flex flex-col gap-2 border-b px-4 py-3 text-sm">
        <p>{AGENT_LABELS[agent].role}</p>
        <p className="text-muted-foreground">{AGENT_WORK[agent]}</p>
        <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">Autonomy</dt>
          <dd>{autonomyText(agent, settings.autonomy)}</dd>
          {overrides.length > 0 && (
            <>
              <dt className="text-muted-foreground">Override</dt>
              <dd className="wrap-anywhere">{overrides.join(", ")}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Next</dt>
          <dd>
            <NextSlot
              agent={agent}
              enabled={settings.enabled}
              next={card.next}
              still={still}
              heldUntil={overview.heldUntil}
            />
          </dd>
          <dt className="text-muted-foreground">7 days</dt>
          <dd>
            {plural(week.runs, "run", "runs")}, {usd(week.spend)}
            {week.failed > 0 && (
              <span className="text-destructive">, {count(week.failed)} failed</span>
            )}
          </dd>
        </dl>
      </div>

      <div className="flex flex-col gap-1.5 border-b px-4 py-3 text-sm">
        {last ? (
          <>
            <p className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-medium">Last run: {kindLabel(agent, last.kind)}</span>
              <TextLink href={links.run(last.id)} className="text-xs">
                Open the trace
              </TextLink>
            </p>
            <p className="text-xs text-muted-foreground">
              <Time at={last.started_at} />
              {took(last) && ` · took ${took(last)}`} · {usd(last.cost_usd)}
            </p>
            {last.error && (
              <p className="line-clamp-4 wrap-anywhere text-destructive">
                <FailureText text={last.error} />
              </p>
            )}
            {last.summary && (
              <p className="line-clamp-3 wrap-anywhere text-muted-foreground">{last.summary}</p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground">Has not run yet.</p>
        )}
      </div>

      <div className="flex flex-col gap-3 px-4 py-3">
        <WorkList
          work={card.work}
          notes={card.notes}
          still={still}
          heldUntil={overview.heldUntil}
        />
        <RunButtons
          agent={agent}
          autonomy={settings.autonomy}
          blocked={card.blocked}
          segments={overview.segments}
          toEnrich={overview.toEnrich}
        />
      </div>
    </Panel>
  );
}
