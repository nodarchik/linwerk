"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export function ReloadButton() {
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => window.location.reload()}>
      Try again
    </Button>
  );
}

const STALE_MS = 60_000;

/** Reads the page again when the owner comes back to a tab that was left open: the agents work in between. */
export function RefreshOnReturn() {
  const router = useRouter();
  useEffect(() => {
    let left = 0;
    const onChange = () => {
      if (document.visibilityState === "hidden") left = Date.now();
      else if (left && Date.now() - left > STALE_MS) router.refresh();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [router]);
  return null;
}
