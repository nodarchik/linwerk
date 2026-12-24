import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/admin/format";
import { viewHref, type View } from "@/lib/admin/view";

/** "26 to 50 of 120" with the links to the pages before and after. Under a list or a table, at the end of its box. */
export function Pager({ path, view, total }: { path: string; view: View; total: number }) {
  const pages = Math.max(1, Math.ceil(total / view.perPage));
  if (total === 0 && view.page === 1) return null;
  const from = view.offset + 1;
  const to = Math.min(total, view.offset + view.perPage);
  const step = (page: number, label: string, icon: React.ReactNode, possible: boolean) =>
    possible ? (
      <Button asChild variant="outline" size="icon-sm">
        <Link href={viewHref(path, view.params, { page })} aria-label={label}>
          {icon}
        </Link>
      </Button>
    ) : (
      <Button variant="outline" size="icon-sm" disabled aria-label={label}>
        {icon}
      </Button>
    );
  return (
    <nav
      aria-label="Pages"
      className="flex items-center justify-between gap-4 border-t px-4 py-2 text-sm text-muted-foreground"
    >
      <span>
        {from > total
          ? `Nothing on this page; there are ${count(total)} in all`
          : from === to
            ? `${count(to)} of ${count(total)}`
            : `${count(from)} to ${count(to)} of ${count(total)}`}
      </span>
      {(pages > 1 || view.page > 1) && (
        <span className="flex gap-1.5">
          {step(Math.min(pages, view.page - 1), "Previous page", <ChevronLeft />, view.page > 1)}
          {step(view.page + 1, "Next page", <ChevronRight />, view.page < pages)}
        </span>
      )}
    </nav>
  );
}
