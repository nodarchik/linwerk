"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/admin/format";

/** How much of a long text and of a long list is shown before "Show more". */
const LONG_TEXT = 400;
const LONG_LIST = 25;

const shorten = (_key: string, value: unknown) => {
  if (typeof value === "string" && value.length > LONG_TEXT)
    return `${value.slice(0, LONG_TEXT)}… (${count(value.length - LONG_TEXT)} more characters)`;
  if (Array.isArray(value) && value.length > LONG_LIST)
    return [...value.slice(0, LONG_LIST), `… (${count(value.length - LONG_LIST)} more items)`];
  return value;
};

/** A value of the trace as indented JSON. Text only: nothing in it is read as markup or made into a link. */
export function JsonBlock({ label, value }: { label: string; value: unknown }) {
  const [all, setAll] = useState(false);
  const id = useId();
  const full = JSON.stringify(value, null, 2) ?? "null";
  const short = JSON.stringify(value, shorten, 2) ?? "null";
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <pre
        id={id}
        className="rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere"
      >
        {all ? full : short}
      </pre>
      {short !== full && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          aria-expanded={all}
          aria-controls={id}
          onClick={() => setAll(!all)}
        >
          {all ? "Show less" : "Show more"}
          <span className="sr-only"> of {label.toLowerCase()}</span>
        </Button>
      )}
    </div>
  );
}
