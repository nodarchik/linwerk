import { CheckCheck, SearchX } from "lucide-react";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";
import { statusOf } from "@/lib/admin/status";
import { parseView, type SearchParams } from "@/lib/admin/view";
import { HANDOFF_KINDS, listTodos, type Todo } from "@/lib/server/growth/admin/inbox";
import { TodoCard } from "./todo-card";

/** The open handoffs: replies and meetings first, then the LinkedIn notes a person sends by hand. */
export async function TodoView({ params }: { params: SearchParams }) {
  const view = parseView(params, {
    filters: { view: [], kind: HANDOFF_KINDS },
    perPage: 20,
  });
  const { items, total } = await listTodos(view);
  const narrowed = Boolean(view.q || view.filters.kind);
  const answers = items.filter((t) => t.handoff.kind !== "linkedin_touch");
  const notes = items.filter((t) => t.handoff.kind === "linkedin_touch");

  return (
    <>
      <FilterBar
        search="Search person or company"
        filters={[
          {
            name: "kind",
            label: "Kind",
            options: HANDOFF_KINDS.map((k) => ({
              value: k,
              label: statusOf("handoffKind", k).label,
            })),
          },
        ]}
      />
      {!items.length && (
        <Panel flush>
          {narrowed ? (
            <EmptyState
              icon={SearchX}
              title="No to-do matches"
              description="Try other words or another kind."
              action={<TextLink href={links.inbox}>Show everything to do</TextLink>}
            />
          ) : total ? (
            <EmptyState
              title="Nothing on this page"
              description="There are fewer to-dos than before."
              action={<TextLink href={links.inbox}>Go to the first page</TextLink>}
            />
          ) : (
            <EmptyState
              icon={CheckCheck}
              title="Nothing for you to do"
              description="Warm replies, meeting requests and LinkedIn notes to send appear here as the agents find them."
            />
          )}
        </Panel>
      )}
      <Group title="Waiting for you" todos={answers} />
      <Group
        title="LinkedIn notes to send"
        description="For people who may not be emailed, or who had no email address on record when the note was written. Send each note yourself on LinkedIn; nothing there is automated."
        todos={notes}
      />
      {total > view.perPage || view.page > 1 ? (
        // The pager draws the line above itself; inside its own box that line is the box's edge.
        <div className="overflow-hidden rounded-lg border bg-card [&>nav]:border-t-0">
          <Pager path={links.inbox} view={view} total={total} />
        </div>
      ) : null}
    </>
  );
}

function Group({
  title,
  description,
  todos,
}: {
  title: string;
  description?: string;
  todos: Todo[];
}) {
  if (!todos.length) return null;
  return (
    <Panel title={title} description={description} flush>
      <ul>
        {todos.map((t) => (
          <TodoCard key={t.handoff.id} todo={t} />
        ))}
      </ul>
    </Panel>
  );
}
