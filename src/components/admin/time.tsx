"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { exactTime, relativeTime, type DateLike } from "@/lib/admin/format";

/** The owners' time zone, and the moment the server rendered the page. */
const ClockContext = createContext({ timezone: "UTC", renderedAt: 0 });

export function ClockProvider({
  timezone,
  renderedAt,
  children,
}: {
  timezone: string;
  renderedAt: number;
  children: ReactNode;
}) {
  return <ClockContext value={{ timezone, renderedAt }}>{children}</ClockContext>;
}

// One clock for every <Time> on the page.
let current = 0;
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function tick() {
  current = Date.now();
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(tick, 30_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    timer = undefined;
    current = 0;
  };
}

const readClock = () => (current ||= Date.now());

/**
 * A moment: "3 h ago" with the exact time on hover, in the time zone from settings. `exact` writes the date and time
 * out, for a detail page. The first render in the browser uses the server's clock, so hydration always matches.
 */
export function Time({
  at,
  exact = false,
  empty = "–",
  className,
}: {
  at: DateLike | null | undefined;
  exact?: boolean;
  /** Shown when there is no date. */
  empty?: string;
  className?: string;
}) {
  const { timezone, renderedAt } = useContext(ClockContext);
  const now = useSyncExternalStore(subscribe, readClock, () => renderedAt);
  if (at === null || at === undefined) return <span className={className}>{empty}</span>;
  const full = exactTime(at, timezone);
  const short = relativeTime(at, now, timezone);
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={exact ? short : full}
      className={className ?? "whitespace-nowrap"}
    >
      {exact ? full : short}
    </time>
  );
}
