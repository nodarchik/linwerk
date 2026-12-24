"use client";

import { useEffect, useState } from "react";
import { useActionForm } from "@/components/admin/action-form";
import type { ActionState } from "@/lib/admin/action-state";

/**
 * The version that the typed text is based on. Coming back to the tab reads the page again: the version then moves on
 * but the text in the fields does not, and it must not silently replace what is newer. So a new version is taken over
 * only after the form has had an answer of its own.
 */
export function useHeldVersion(value: string, state: ActionState): string {
  const [held, setHeld] = useState(value);
  const [answer, setAnswer] = useState(state);
  const [due, setDue] = useState(false);
  // An answer that moved nothing, such as a refusal of the words, must not take over what is read after the next return.
  useEffect(() => {
    const left = () => {
      if (document.visibilityState === "hidden") setDue(false);
    };
    document.addEventListener("visibilitychange", left);
    return () => document.removeEventListener("visibilitychange", left);
  }, []);
  if (state !== answer) {
    setAnswer(state);
    // A save, or a refusal of the whole form ("this was changed"): the action reads the page again after both.
    if (state.status === "ok" || (state.status === "error" && !state.fields)) setDue(true);
  }
  // The new page may arrive with the answer or just after it.
  if (due && value !== held) {
    setHeld(value);
    setDue(false);
  }
  return held;
}

/** The held version as a hidden field of an <ActionForm>. */
export function VersionField({ name, value }: { name: string; value: string }) {
  const held = useHeldVersion(value, useActionForm().state);
  return <input type="hidden" name={name} value={held} />;
}
