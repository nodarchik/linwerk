import type { Metadata } from "next";
import { Experiments } from "@/components/admin/learning/experiments";
import { Lessons } from "@/components/admin/learning/lessons";
import { Playbooks } from "@/components/admin/learning/playbooks";
import { PageHeader } from "@/components/admin/page-header";
import { ViewTabs } from "@/components/admin/view-tabs";
import { links } from "@/lib/admin/links";
import { parseView } from "@/lib/admin/view";
import { AGENT_IDS, type AgentId } from "@/lib/growth/types";
import { requireAdmin } from "@/lib/server/admin-auth";
import { learningCounts, LESSON_FILTERS } from "@/lib/server/growth/admin/learning";

export const metadata: Metadata = { title: "Learning" };

export default async function LearningPage({ searchParams }: PageProps<"/admin/learning">) {
  await requireAdmin(links.learning);
  const params = await searchParams;
  const { view: tab = "lessons" } = parseView(params, {
    filters: { view: ["playbooks", "experiments"] },
  }).filters;
  const counts = await learningCounts();

  return (
    <>
      <PageHeader
        title="Learning"
        description="A lesson is a short rule added to an agent's instructions; a playbook is an agent's tactics, rewritten as a whole; an experiment compares variants."
      />
      <ViewTabs
        label="Learning"
        current={tab}
        tabs={[
          {
            value: "lessons",
            label: "Lessons",
            href: links.learning,
            count: counts.lessons || undefined,
          },
          {
            value: "playbooks",
            label: "Playbooks",
            href: links.learningView("playbooks"),
            count: counts.playbooks || undefined,
          },
          {
            value: "experiments",
            label: "Experiments",
            href: links.learningView("experiments"),
            count: counts.experiments || undefined,
          },
        ]}
      />
      {tab === "lessons" && (
        <Lessons
          view={parseView(params, {
            filters: { agent: LESSON_FILTERS.agent, status: LESSON_FILTERS.status },
          })}
        />
      )}
      {tab === "playbooks" && <Playbooks choice={playbookChoice(params)} />}
      {tab === "experiments" && (
        <Experiments
          view={parseView(params, { filters: { view: ["experiments"] }, perPage: 10 })}
        />
      )}
    </>
  );
}

function playbookChoice(params: Awaited<PageProps<"/admin/learning">["searchParams"]>) {
  const view = parseView(params, {
    filters: { view: ["playbooks"], agent: AGENT_IDS, edit: ["1"], version: null, saved: null },
    perPage: 10,
  });
  return {
    agent: (view.filters.agent as AgentId | undefined) ?? null,
    edit: view.filters.edit === "1",
    version: Number(view.filters.version) || null,
    saved: Number(view.filters.saved) || null,
    view,
  };
}
