"use client";

import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import type { PanelAction } from "@/lib/admin/action-state";

/** A single button that needs no question first. */
export function RowButton({
  action,
  hidden,
  label,
  children,
}: {
  action: PanelAction;
  hidden: Record<string, string | number>;
  /** The accessible name, which says whose row this is. */
  label: string;
  children: ReactNode;
}) {
  return (
    <ActionForm action={action} hidden={hidden} className="max-w-xs gap-2 sm:items-end">
      <SubmitButton variant="outline" size="sm" aria-label={label}>
        {children}
      </SubmitButton>
    </ActionForm>
  );
}
