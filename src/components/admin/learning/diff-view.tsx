import { plural } from "@/lib/admin/format";
import { cn } from "@/lib/utils";
import { diffLines } from "./line-diff";

const LOOK = {
  same: { mark: " ", word: "", row: "text-muted-foreground" },
  added: { mark: "+", word: "Added: ", row: "bg-success-soft" },
  removed: { mark: "−", word: "Removed: ", row: "bg-danger-soft" },
};

/** Two texts line by line. A mark stands before each changed line, so that colour is not the only sign. */
export function DiffView({ before, after }: { before: string; after: string }) {
  const lines = diffLines(before, after);
  const added = lines.filter((l) => l.type === "added").length;
  const removed = lines.filter((l) => l.type === "removed").length;
  return (
    <div className="flex flex-col gap-2">
      <p className="px-4 text-sm text-muted-foreground">
        {added || removed
          ? `${plural(added, "line", "lines")} added, ${plural(removed, "line", "lines")} removed`
          : "No line differs."}
      </p>
      <ol aria-label="Comparison, line by line" className="border-y py-1 text-sm/relaxed">
        {lines.map((line, i) => (
          <li key={i} className={cn("flex gap-2 px-4 py-0.5", LOOK[line.type].row)}>
            <span aria-hidden className="w-3 shrink-0 font-mono select-none">
              {LOOK[line.type].mark}
            </span>
            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">
              <span className="sr-only">{LOOK[line.type].word}</span>
              {line.text || " "}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
