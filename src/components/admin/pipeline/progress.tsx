"use client";

import { useActionForm } from "@/components/admin/action-form";

/** Inside an <ActionForm> whose action takes a while: what is happening, for as long as it does. */
export function Progress({ children }: { children: string }) {
  const { pending } = useActionForm();
  return (
    <p role="status" className="text-xs text-muted-foreground empty:hidden">
      {pending ? children : ""}
    </p>
  );
}

/** The confirmation of the action around it, kept on screen: numbers to read are gone too soon in a toast. */
export function Result() {
  const { state, pending } = useActionForm();
  return (
    <p role="status" className="text-xs text-muted-foreground empty:hidden">
      {state.status === "ok" && !pending ? state.message : ""}
    </p>
  );
}
