"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { Input } from "@/components/ui/input";

/**
 * The field of a search that a server action keeps in a cookie. `query` is the search in force: the field follows it
 * when it changes, or the address of a person would stay in there after "Show all", or after their data was erased.
 */
export function SearchBox({
  query,
  ...rest
}: Omit<ComponentProps<typeof Input>, "type" | "defaultValue" | "ref"> & { query: string }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.value = query;
  }, [query]);
  return <Input ref={box} type="search" defaultValue={query} {...rest} />;
}
