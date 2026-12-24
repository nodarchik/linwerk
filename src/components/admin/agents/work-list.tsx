import { FailureText } from "@/components/admin/failure-text";
import { StatusBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { statusOf } from "@/lib/admin/status";
import { links } from "@/lib/admin/links";
import { kindLabel, waitsForBudget, type Note, type Work } from "@/lib/server/growth/admin/agents";

function When({ work, still, heldUntil }: { work: Work; still: boolean; heldUntil: Date | null }) {
  if (work.status === "running")
    return (
      <>
        Started <Time at={work.locked_at} />
      </>
    );
  const held = still ? null : waitsForBudget(work.delayed ? work.run_after : null, heldUntil);
  if (held)
    return (
      <>
        Asked <Time at={work.created_at} />; waits until <Time at={held} />, because today&apos;s
        model budget is used up. <TextLink href={links.settings}>Change the budget</TextLink>
      </>
    );
  if (work.delayed)
    return (
      <>
        Tries again <Time at={work.run_after} />
      </>
    );
  return (
    <>
      Asked <Time at={work.created_at} />
      {still
        ? "; waits until agents can run again"
        : "; starts with the next scheduler call at the latest"}
    </>
  );
}

/** What is queued or running for an agent, and what lately ended without ever becoming a run. */
export function WorkList({
  work,
  notes,
  still,
  heldUntil,
}: {
  work: Work[];
  notes: Note[];
  /** Nothing runs at the moment, whatever is queued. */
  still: boolean;
  /** Today's model budget is used up: nothing new starts before this. */
  heldUntil: Date | null;
}) {
  if (!work.length && !notes.length) return null;
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {work.map((w) => (
        <li key={w.id} className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge kind="job" value={w.status} />
            <span className="font-medium">{kindLabel(w.agent, w.kind)}</span>
            {w.run_id && <TextLink href={links.run(w.run_id)}>Follow it</TextLink>}
          </span>
          <span className="text-xs text-muted-foreground">
            <When work={w} still={still} heldUntil={heldUntil} />
          </span>
          {w.status === "queued" && w.last_error && (
            <span className="text-xs wrap-anywhere text-muted-foreground">
              Last time: <FailureText text={w.last_error} />
            </span>
          )}
        </li>
      ))}
      {notes.slice(0, 3).map((n) => (
        <li key={n.id} className="text-xs wrap-anywhere text-muted-foreground">
          <span className={n.status === "failed" ? "text-destructive" : undefined}>
            {kindLabel(n.agent, n.kind)},{" "}
            {n.status === "done" ? "nothing to do" : statusOf("job", n.status).label.toLowerCase()}
          </span>{" "}
          <Time at={n.finished_at} />: <FailureText text={n.note} />
        </li>
      ))}
    </ul>
  );
}
