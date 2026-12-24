"use client";

import { Search, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { viewHref } from "@/lib/admin/view";

const ANY = "any";
const TYPING_MS = 350;

export interface FilterChoice {
  /** The URL parameter, as in the page's parseView. */
  name: string;
  /** "Stage": also the text while nothing is chosen. */
  label: string;
  options: { value: string; label: string }[];
}

/**
 * One row of filters above a list. It writes the choices to the URL and the server page reads them with parseView, so
 * a view can be shared and the back button works. Everything else in the URL (the view, the sort order) is kept.
 */
export function FilterBar({
  search,
  filters = [],
  children,
}: {
  /** The placeholder of the search box; no box without it. */
  search?: string;
  filters?: FilterChoice[];
  /** More controls at the end of the row. */
  children?: ReactNode;
}) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  const box = useRef<HTMLInputElement>(null);
  const query = params.get("q") ?? "";
  const sent = useRef(query);

  useEffect(() => () => clearTimeout(typing.current), []);

  // The back button changes the URL under the box. What the box itself has sent is left alone: the person may have
  // typed on in the meantime.
  useEffect(() => {
    if (box.current && query !== sent.current) box.current.value = query;
    sent.current = query;
  }, [query]);

  function go(change: Record<string, string | null>, replace = false) {
    // Read when it happens, not when rendered: a choice may have been made while the search was waiting.
    const now = Object.fromEntries(new URLSearchParams(window.location.search));
    const href = viewHref(path, now, change);
    startTransition(() => {
      if (replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    });
  }

  const active = [...(search ? ["q"] : []), ...filters.map((f) => f.name)].filter((n) =>
    params.get(n),
  );

  return (
    <search aria-label="Filters" className="flex flex-wrap items-center gap-2">
      {search && (
        <InputGroup className="w-full bg-card sm:w-80">
          <InputGroupInput
            ref={box}
            type="search"
            aria-label={search}
            placeholder={search}
            defaultValue={query}
            maxLength={100}
            onChange={(e) => {
              const q = e.target.value.trim();
              clearTimeout(typing.current);
              typing.current = setTimeout(() => {
                sent.current = q;
                // The first letters are a new step for the back button, the rest refine it.
                go({ q }, Boolean(query));
              }, TYPING_MS);
            }}
          />
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
        </InputGroup>
      )}
      {filters.map((f) => (
        <Select
          key={f.name}
          value={params.get(f.name) ?? ANY}
          onValueChange={(v) => go({ [f.name]: v === ANY ? null : v })}
        >
          <SelectTrigger aria-label={f.label} className="max-w-full bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>{f.label}: any</SelectItem>
            {f.options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ))}
      {children}
      {active.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            clearTimeout(typing.current);
            if (box.current) box.current.value = "";
            go(Object.fromEntries(active.map((n) => [n, null])));
          }}
        >
          <X aria-hidden />
          Clear
        </Button>
      )}
      {pending && <Spinner aria-label="Loading" className="text-muted-foreground" />}
    </search>
  );
}
