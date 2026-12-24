"use client";

import { CircleX } from "lucide-react";
import { useState } from "react";
import { useActionForm } from "@/components/admin/action-form";
import { TextField } from "@/components/admin/form-fields";
import { count } from "@/lib/admin/format";

/**
 * The rules a save was stopped by, as a list next to the button. The action sends them as the field "checks", one per
 * line; the element is always there, which is how <ActionForm> knows that the error has a place.
 */
export function FormProblems() {
  const { state, pending } = useActionForm();
  const problems = pending ? undefined : state.fields?.checks;
  return (
    <div data-field="checks" role="alert" className="text-sm empty:hidden">
      {problems && (
        <div className="flex gap-2.5 text-destructive">
          <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0">
            <p className="font-medium">Not saved. Fix these first.</p>
            <ul className="mt-0.5 flex list-disc flex-col gap-1 pl-4">
              {problems.split("\n").map((p) => (
                <li key={p} className="wrap-anywhere">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

/** The text of a post, with its length as it is typed. */
export function PostField({ defaultValue }: { defaultValue: string }) {
  const [length, setLength] = useState(defaultValue.trim().length);
  return (
    <TextField
      name="text"
      label="Post"
      rows={18}
      defaultValue={defaultValue}
      onChange={(event) => setLength(event.currentTarget.value.trim().length)}
      hint={`${count(length)} of 3,000 characters. Between 900 and 1,900 reads best.`}
    />
  );
}

/**
 * The version of the piece that the typed text is based on. Coming back to the tab reads the page again: the version
 * then moves on but the text in the fields does not, and it must not silently replace what is newer. So a new version is
 * taken over only after this form has had an answer of its own.
 */
export function VersionField({ value }: { value: string }) {
  const { state } = useActionForm();
  const [held, setHeld] = useState(value);
  const [answer, setAnswer] = useState(state);
  const [due, setDue] = useState(false);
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
  return <input type="hidden" name="version" value={held} />;
}
