"use client";

import { useEffect } from "react";
import { Banner } from "@/components/admin/banner";
import { Button } from "@/components/ui/button";

/** A page that could not be drawn, inside the frame, so that the rest of the panel stays in reach. */
export default function PanelError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  const digest =
    typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : "";
  return (
    <Banner
      tone="danger"
      title="This page could not be shown"
      actions={
        <Button type="button" variant="outline" size="sm" onClick={() => retry()}>
          Try again
        </Button>
      }
    >
      The database may be slow or out of reach. If it happens again, look in the server log
      {digest && <> for {digest}</>}.
    </Banner>
  );
}
