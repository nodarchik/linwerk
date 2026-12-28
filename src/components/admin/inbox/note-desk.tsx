"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { editNoteAction } from "@/app/(admin)/admin/(panel)/inbox/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { TextField } from "@/components/admin/form-fields";
import { Button } from "@/components/ui/button";

/**
 * The part of a LinkedIn note that a person works with: the text, which turns into a form when they edit it, the
 * research beside it, and the decision. Everything shown is drawn on the server and handed in.
 */
export function NoteDesk({
  id,
  seen,
  title,
  note,
  editable,
  limit,
  read,
  aside,
  thread,
  decisions,
}: {
  /** Of the to-do. */
  id: number;
  /** A print of the note and its research on the screen: the action refuses when the stored ones are others by then. */
  seen: string;
  /** Of the to-do, for the name of the button. */
  title: string;
  note: string;
  /** A note without research may not be sent, so there is nothing to edit. */
  editable: boolean;
  /** How many characters LinkedIn takes. */
  limit: number;
  /** The note as it stands. */
  read: ReactNode;
  aside: ReactNode;
  thread: ReactNode;
  decisions: ReactNode;
}) {
  // What was on the screen when editing began. If the stored note is replaced meanwhile, the action still compares
  // against this one and refuses, and what the person has typed stays where it is.
  const [editing, setEditing] = useState<{ seen: string; note: string } | null>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const was = useRef(false);

  // The button that was pressed goes away, so the focus is moved to what took its place.
  useEffect(() => {
    if (editing) form.current?.querySelector("textarea")?.focus();
    else if (was.current) edit.current?.focus();
    was.current = editing !== null;
  }, [editing]);

  return (
    <>
      {/* The research comes first: on a phone it stands above the note, because it is what makes the note readable. */}
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-4 lg:col-start-2 lg:row-start-1">{aside}</div>
        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
          {editing ? (
            <div ref={form} className="max-w-prose">
              <ActionForm
                action={editNoteAction}
                hidden={{ id, seen: editing.seen }}
                onSuccess={() => setEditing(null)}
              >
                <TextField
                  name="text"
                  label="Note to send"
                  rows={6}
                  defaultValue={editing.note}
                  required
                  maxLength={1000}
                  hint={`At most ${limit} characters. Your text is checked when you save it.`}
                />
                <div className="flex flex-wrap gap-2">
                  <SubmitButton size="sm">Save note</SubmitButton>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                    Stop editing
                  </Button>
                </div>
              </ActionForm>
            </div>
          ) : (
            read
          )}
        </div>
      </div>
      {thread}
      {!editing && (
        <div className="flex flex-wrap items-center gap-2">
          {editable && (
            <Button
              ref={edit}
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Edit note: ${title}`}
              onClick={() => setEditing({ seen, note })}
            >
              Edit note
            </Button>
          )}
          {decisions}
        </div>
      )}
    </>
  );
}
