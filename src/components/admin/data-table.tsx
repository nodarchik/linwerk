import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import Link from "next/link";
import type { Key, ReactNode } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { viewHref, type View } from "@/lib/admin/view";
import { cn } from "@/lib/utils";

export interface Column<T> {
  key: string;
  header: string;
  cell: (row: T) => ReactNode;
  /** The key in the page's `sorts` that this column sorts by. */
  sort?: string;
  /** "right" for numbers: they are set in figures of equal width. */
  align?: "right";
  /** Leaves the column out below this width. A phone has room for two or three; put what else matters into the first cell. */
  from?: "sm" | "md" | "lg" | "xl";
  className?: string;
}

const FROM = {
  sm: "hidden sm:table-cell",
  md: "hidden md:table-cell",
  lg: "hidden lg:table-cell",
  xl: "hidden xl:table-cell",
};

/**
 * A table drawn on the server. The first column is the row's name and wraps; put the link to the detail page there.
 * Use it inside <Panel flush>, with a <FilterBar> above the box and a <Pager> under the table.
 */
export function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  view,
  path,
  empty,
}: {
  /** What the table lists, for screen readers. */
  label: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => Key;
  /** Needed for sortable columns: the parsed view and the page's path. */
  view?: View;
  path?: string;
  /** An <EmptyState>, shown in place of the table when there are no rows. */
  empty: ReactNode;
}) {
  if (!rows.length) return empty;
  return (
    <Table aria-label={label}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {columns.map((c) => {
            const active = Boolean(c.sort && view?.sort === c.sort);
            const Arrow = !active ? ChevronsUpDown : view?.desc ? ArrowDown : ArrowUp;
            return (
              <TableHead
                key={c.key}
                aria-sort={active ? (view?.desc ? "descending" : "ascending") : undefined}
                className={cn(
                  "h-9 px-3 text-xs text-muted-foreground first:pl-4 last:pr-4",
                  c.align === "right" && "text-right",
                  c.from && FROM[c.from],
                )}
              >
                {c.sort && view && path ? (
                  <Link
                    href={viewHref(path, view.params, {
                      // Numbers start with the largest, words with A.
                      sort: (active ? !view.desc : c.align === "right") ? `-${c.sort}` : c.sort,
                    })}
                    scroll={false}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
                      active && "text-foreground",
                    )}
                  >
                    {c.header}
                    <Arrow className="size-3" aria-hidden />
                  </Link>
                ) : (
                  c.header
                )}
              </TableHead>
            );
          })}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={rowKey(row)}>
            {columns.map((c, i) => (
              <TableCell
                key={c.key}
                className={cn(
                  "px-3 py-2.5 align-top first:pl-4 last:pr-4",
                  i === 0 && "min-w-40 whitespace-normal wrap-anywhere",
                  c.align === "right" && "text-right tabular-nums",
                  c.from && FROM[c.from],
                  c.className,
                )}
              >
                {c.cell(row)}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
