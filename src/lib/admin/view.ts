/**
 * A list's state lives in the URL: ?q=, ?sort=, ?page= and one parameter per filter. parseView reads and checks it,
 * viewHref writes it. Defaults are left out of the URL, and a value the page does not know is ignored.
 */

export type SearchParams = Record<string, string | string[] | undefined>;

export interface ViewSpec<F extends string> {
  /** Filter names with the values they accept; null accepts any short text (a country, a segment key). */
  filters?: Record<F, readonly string[] | null>;
  /** Column keys that can be sorted. In the URL, "-fit" is descending. */
  sorts?: readonly string[];
  defaultSort?: string;
  perPage?: number;
}

export interface View<F extends string = string> {
  q: string;
  filters: Partial<Record<F, string>>;
  /** The column to sort by, one of `sorts`, so it can be mapped to SQL through a fixed table; "" when none. */
  sort: string;
  desc: boolean;
  page: number;
  perPage: number;
  offset: number;
  /** The checked parameters that differ from the defaults: what viewHref starts from. */
  params: Record<string, string>;
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export function parseView<F extends string = never>(
  searchParams: SearchParams,
  spec: ViewSpec<F> = {},
): View<F> {
  const params: Record<string, string> = {};
  const q = first(searchParams.q).trim().slice(0, 100);
  if (q) params.q = q;

  const filters: Partial<Record<F, string>> = {};
  for (const [name, allowed] of Object.entries(spec.filters ?? {}) as [
    F,
    readonly string[] | null,
  ][]) {
    const value = first(searchParams[name]).trim().slice(0, 100);
    if (!value || (allowed && !allowed.includes(value))) continue;
    filters[name] = value;
    params[name] = value;
  }

  const fallback = spec.defaultSort ?? "";
  const asked = first(searchParams.sort);
  const sort = spec.sorts?.includes(asked.replace(/^-/, "")) ? asked : fallback;
  if (sort !== fallback) params.sort = sort;

  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(first(searchParams.page))) || 1));
  if (page > 1) params.page = String(page);
  const perPage = spec.perPage ?? 25;

  return {
    q,
    filters,
    sort: sort.replace(/^-/, ""),
    desc: sort.startsWith("-"),
    page,
    perPage,
    offset: (page - 1) * perPage,
    params,
  };
}

/** The address of the same list with some parameters changed. A null removes one; any change returns to page 1. */
export function viewHref(
  path: string,
  params: Record<string, string>,
  change: Record<string, string | number | null> = {},
): string {
  const next: Record<string, string> = { ...params };
  if (!("page" in change)) delete next.page;
  for (const [name, value] of Object.entries(change)) {
    if (value === null || value === "" || (name === "page" && Number(value) <= 1))
      delete next[name];
    else next[name] = String(value);
  }
  const query = new URLSearchParams(next).toString();
  return query ? `${path}?${query}` : path;
}
