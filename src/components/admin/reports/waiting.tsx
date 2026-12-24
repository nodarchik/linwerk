"use client";

import { Clock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

const EVERY_MS = 4000;

/**
 * Stands where a text will appear, and reads the page again until it is there: the server then stops drawing this.
 * After a few minutes it gives up and says so, so that a forgotten tab does not ask for ever.
 */
export function Waiting({
  title,
  description,
  minutes,
}: {
  title: string;
  description: string;
  /** How long to keep looking. */
  minutes: number;
}) {
  const router = useRouter();
  const [late, setLate] = useState(false);

  useEffect(() => {
    if (late) return;
    const look = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, EVERY_MS);
    const stop = setTimeout(() => setLate(true), minutes * 60_000);
    return () => {
      clearInterval(look);
      clearTimeout(stop);
    };
  }, [late, minutes, router]);

  return (
    <div role="status" className="flex items-start gap-3 text-sm">
      {late ? (
        <Clock className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
      ) : (
        // The text says it; the spinner is for the eye only.
        <span aria-hidden className="mt-0.5">
          <Spinner className="size-4 text-info" />
        </span>
      )}
      <div className="min-w-0">
        <p className="font-medium">{late ? "This is taking long" : title}</p>
        <p className="text-muted-foreground">
          {late
            ? "You can leave this page and open it again later. It is kept under Reports."
            : description}
        </p>
        {late && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => {
              setLate(false);
              router.refresh();
            }}
          >
            Check again
          </Button>
        )}
      </div>
    </div>
  );
}
