"use client";

import { Ban, Check, Pencil } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  approveDraftAction,
  approveEditedAction,
  rejectDraftAction,
} from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ActionForm, SubmitButton, type Confirmation } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import { Button } from "@/components/ui/button";
import { ReasonFields, type StopChoice } from "./reason-fields";

/**
 * The part of a draft that a person works with: the text, which turns into a form when they edit it, and the
 * decision. Everything shown is drawn on the server and handed in.
 */
export function DraftDesk({
  id,
  seen,
  subject,
  subjectFixed,
  body,
  blocked,
  stopped,
  outdated,
  stop,
  address,
  approve,
  reject,
  before,
  read,
  added,
  aside,
}: {
  id: number;
  /** A print of the text on the screen: the action refuses when the stored one is another by then. */
  seen: string;
  subject: string;
  subjectFixed: boolean;
  body: string;
  /** Refused by the checks: it can only be changed or discarded. */
  blocked: boolean;
  /** It may not go to this person at all, whatever it says. The reasons are among the checks. */
  stopped: boolean;
  /** The text passed when it was written and breaks a rule that is in force now, so it has to be changed first. */
  outdated: boolean;
  /** Whom it is for, for the choice not to contact them again. */
  stop: StopChoice;
  /** Where an answer goes. It is changed before the editing begins, because what is approved is bound to it. */
  address: ReactNode;
  approve: Confirmation;
  reject: Confirmation;
  /** Above the text: the message it answers, the emails before it. */
  before: ReactNode;
  read: ReactNode;
  added: ReactNode;
  aside: ReactNode;
}) {
  // What was on the screen when editing began. If the stored text is replaced meanwhile, the action still compares
  // against this one and refuses, and what the person has typed stays where it is.
  const [editing, setEditing] = useState<{ seen: string; body: string } | null>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const was = useRef(false);

  // The button that was pressed goes away, so the focus is moved to what took its place.
  useEffect(() => {
    if (editing) form.current?.querySelector("textarea")?.focus();
    else if (was.current) edit.current?.focus();
    was.current = editing !== null;
  }, [editing]);

  const refuse = (
    <ConfirmAction
      action={rejectDraftAction}
      hidden={{ id }}
      variant="outline"
      size="default"
      trigger={
        <>
          <Ban aria-hidden />
          {blocked ? "Discard" : "Reject"}
        </>
      }
      confirm={reject}
    >
      <ReasonFields stop={stop} />
    </ConfirmAction>
  );

  return (
    <>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="flex min-w-0 flex-col gap-4 p-4">
          {before}
          {editing ? (
            <div ref={form}>
              <ActionForm action={approveEditedAction} hidden={{ id, seen: editing.seen }}>
                {subjectFixed ? (
                  <>
                    <input type="hidden" name="subject" value={subject} />
                    <p className="text-sm">
                      <span className="font-semibold wrap-anywhere">{subject}</span>
                      <span className="mt-1 block text-muted-foreground">
                        A follow-up keeps the subject of the first email.
                      </span>
                    </p>
                  </>
                ) : (
                  <TextField
                    name="subject"
                    label="Subject"
                    defaultValue={subject}
                    required
                    maxLength={200}
                  />
                )}
                <TextField
                  name="body"
                  label="Email"
                  rows={14}
                  defaultValue={editing.body}
                  required
                  maxLength={10_000}
                  hint="Without a signature: it is added below. Your text is checked again when you approve."
                />
                {added}
                <div className="flex flex-wrap gap-2">
                  <SubmitButton confirm={approve}>
                    <Check aria-hidden />
                    Approve this text
                  </SubmitButton>
                  <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                    Stop editing
                  </Button>
                </div>
              </ActionForm>
            </div>
          ) : (
            <>
              {read}
              {added}
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4 border-t p-4 lg:border-t-0 lg:border-l">
          {aside}
        </div>
      </div>
      {!editing && (
        <div className="flex flex-wrap items-start gap-2 border-t bg-muted/40 px-4 py-3">
          {stopped && (
            <p className="w-full text-sm">
              <span className="font-medium text-destructive">This may not be sent. </span>
              The checks say why. All you can do is {blocked ? "discard" : "reject"} it.
            </p>
          )}
          {address}
          {!stopped && outdated && (
            <p className="w-full text-sm">
              <span className="font-medium text-destructive">The text has to change first. </span>
              It passed when it was written, and breaks a rule that is in force now. The checks say
              which.
            </p>
          )}
          {!stopped && !blocked && !outdated && (
            <ActionForm action={approveDraftAction} hidden={{ id, seen }} className="gap-2">
              <SubmitButton confirm={approve}>
                <Check aria-hidden />
                Approve
              </SubmitButton>
            </ActionForm>
          )}
          {!stopped && (
            <Button
              ref={edit}
              type="button"
              variant={blocked || outdated ? "default" : "outline"}
              onClick={() => setEditing({ seen, body })}
            >
              <Pencil aria-hidden />
              {blocked || outdated ? "Fix and approve" : "Edit"}
            </Button>
          )}
          {refuse}
        </div>
      )}
    </>
  );
}
