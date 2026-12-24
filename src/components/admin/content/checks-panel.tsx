import { CircleX } from "lucide-react";
import { GuardNotes } from "@/components/admin/guard-notes";
import { Panel } from "@/components/admin/panel";
import { ExternalLink } from "@/components/admin/text-link";
import type { ContentDetail } from "@/lib/server/growth/admin/content";
import { EDITABLE } from "@/lib/server/growth/admin/content";

/** What the guards said, what would stop the piece now, and the figures a person has to compare with their sources. */
export function ChecksPanel({ detail }: { detail: ContentDetail }) {
  const { item, problems, figures, notes, edited } = detail;
  const open = EDITABLE.includes(item.status);
  return (
    <Panel title={open && item.status !== "approved" ? "Check before approving" : "Checks"}>
      <div className="flex flex-col gap-4 text-sm">
        {problems.length > 0 && (
          <div className="flex gap-2.5">
            <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0">
              <h3 className="font-medium">Rules that stop it as it stands</h3>
              <ul className="mt-0.5 flex flex-col gap-1 text-muted-foreground">
                {problems.map((p) => (
                  <li key={p} className="wrap-anywhere">
                    {p}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {figures.length > 0 ? (
          <div>
            <h3 className="font-medium">Compare each figure with its source</h3>
            <p className="mt-0.5 text-muted-foreground">
              This is your job as the approver. The writer copied these sentences itself, and
              nothing has checked that the pages say this.
            </p>
            <ol className="mt-3 flex flex-col divide-y border-y">
              {figures.map((f, i) => (
                <li key={i} className="flex flex-col gap-1 py-3">
                  <p className="font-semibold wrap-anywhere">{f.figure}</p>
                  <blockquote className="border-l-2 border-input pl-3 wrap-anywhere">
                    {f.quote}
                  </blockquote>
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    Source: {f.title && `${f.title}, `}
                    <ExternalLink href={f.url} />
                  </p>
                  {!f.inText && <p className="text-xs text-warning">No longer in the text.</p>}
                </li>
              ))}
            </ol>
          </div>
        ) : (
          item.channel === "blog" &&
          open && (
            <p className="text-muted-foreground">
              No figures were listed for comparison. If you see one in the text, check it against a
              source before you approve.
            </p>
          )
        )}

        {edited && (
          <p className="text-muted-foreground">
            A person edited the text after it was written. Figures added by hand have no sentence to
            compare with.
          </p>
        )}

        {/* "Passed every check" would be wrong next to a list of what stops it. */}
        {item.guard && (notes.length > 0 || (!problems.length && !figures.length)) && (
          <GuardNotes guard={{ ok: item.guard.ok, blocks: item.guard.blocks, warnings: notes }} />
        )}
      </div>
    </Panel>
  );
}

export function SourcesPanel({ detail }: { detail: ContentDetail }) {
  const { sources, channel } = detail.item;
  if (!sources.length && channel !== "blog") return null;
  return (
    <Panel title="Sources">
      {sources.length ? (
        <ul className="flex flex-col gap-2 text-sm">
          {sources.map((s, i) => (
            <li key={i} className="min-w-0">
              <p className="wrap-anywhere">{s.title}</p>
              <p className="text-xs text-muted-foreground">
                <ExternalLink href={s.url} />
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No sources are cited.</p>
      )}
    </Panel>
  );
}
