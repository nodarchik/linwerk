import type { Metadata } from "next";
import { AgentCard } from "@/components/admin/agents/agent-card";
import { AutoRefresh } from "@/components/admin/agents/auto-refresh";
import { SchedulerPanel } from "@/components/admin/agents/scheduler-panel";
import { Banner } from "@/components/admin/banner";
import { PageHeader } from "@/components/admin/page-header";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { requireAdmin } from "@/lib/server/admin-auth";
import { agentsOverview } from "@/lib/server/growth/admin/agents";
import { panelSettings } from "@/lib/server/growth/admin/shell";

export const metadata: Metadata = { title: "Agents" };

/** "Run now" goes on after the response, and may take as long as the scheduler's own runs. */
export const maxDuration = 800;

export default async function AgentsPage() {
  await requireAdmin(links.agents);
  const data = await agentsOverview(await panelSettings());
  const busy = data.cards.some((c) => c.work.length > 0) && !data.stopped;

  return (
    <>
      <PageHeader
        title="Agents"
        description="Six agents work on a timetable. This is what each did last, what it is doing and what comes next."
      />

      {data.tickLate && (
        <Banner
          tone="warning"
          title={data.tick ? "The scheduler has stopped calling" : "The scheduler has never called"}
          actions={<TextLink href={links.settingsSection("health")}>Check the setup</TextLink>}
        >
          {data.tick && (
            <>
              Its last call was <Time at={data.tick.at} />.{" "}
            </>
          )}
          Until it calls, no agent runs on its own and no mail is read or sent. The usual cause is
          that the schedule or CRON_SECRET is not set up.
        </Banner>
      )}
      {!data.modelKey && (
        <Banner
          tone="warning"
          title="ANTHROPIC_API_KEY is not configured"
          actions={<TextLink href={links.settingsSection("health")}>Check the setup</TextLink>}
        >
          No agent can run without it.
        </Banner>
      )}

      {data.heldUntil && !data.stopped && (
        <Banner
          tone="warning"
          title="Today's model budget is used up"
          actions={<TextLink href={links.settings}>Change the budget</TextLink>}
        >
          Agents start no new run until <Time at={data.heldUntil} />. What is queued waits until
          then.
        </Banner>
      )}

      <ul className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {data.cards.map((card) => (
          <li key={card.agent} className="min-w-0">
            <AgentCard card={card} overview={data} />
          </li>
        ))}
      </ul>

      <SchedulerPanel tick={data.tick} />
      {busy && <AutoRefresh />}
    </>
  );
}
