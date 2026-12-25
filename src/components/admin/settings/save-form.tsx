"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ActionForm, SubmitButton, useActionForm } from "@/components/admin/action-form";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { PanelAction } from "@/lib/admin/action-state";
import { focusIsLost } from "@/lib/admin/focus";

/** A value that has to be confirmed before it is saved. Leave it out when it is the saved value already. */
export interface Risk {
  field: string;
  value: string;
  title: string;
  description: string;
  label: string;
}

/**
 * One section of the settings, or the corrections to a record. The form remembers which saved values it was filled from (`version`): when those change
 * because somebody else saved, it is filled again and says so, and the server refuses a save from older values.
 */
export function SaveForm({
  action,
  version,
  hidden,
  risks = [],
  confirm,
  label = "Save",
  variant = "outline",
  what = "These settings were",
  children,
}: {
  action: PanelAction;
  version: string;
  hidden?: Record<string, string | number>;
  risks?: Risk[];
  /** Always asked, whatever is chosen. */
  confirm?: ComponentProps<typeof SubmitButton>["confirm"];
  label?: string;
  variant?: "default" | "outline";
  /** The start of the sentence that says that somebody else has saved. */
  what?: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(version);
  const [saved, setSaved] = useState(false);
  const [replaced, setReplaced] = useState(false);
  if (version !== shown) {
    setShown(version);
    setReplaced(!saved);
    setSaved(false);
  }

  // Filling the form again takes the focus away from the button that was pressed.
  const box = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const button = box.current?.querySelector<HTMLElement>("button[type=submit]");
    if (button && focusIsLost(button)) button.focus();
  }, [shown]);

  return (
    <div ref={box} className="flex flex-col gap-4">
      {replaced && (
        <p role="status" className="text-sm text-warning">
          {what} changed somewhere else. The form shows the values in force now.
        </p>
      )}
      <ActionForm
        key={shown}
        action={action}
        hidden={{ ...hidden, seen: shown }}
        onSuccess={() => {
          refocus.current = true;
          setSaved(true);
          setReplaced(false);
        }}
      >
        {children}
        <div>
          {risks.length ? (
            <RiskyButton risks={risks} variant={variant}>
              {label}
            </RiskyButton>
          ) : (
            <SubmitButton variant={variant} confirm={confirm}>
              {label}
            </SubmitButton>
          )}
        </div>
      </ActionForm>
    </div>
  );
}

/** Looks at what is chosen when it is pressed, and asks when that needs a yes. The answer goes along as `sure`. */
function RiskyButton({
  risks,
  variant,
  children,
}: {
  risks: Risk[];
  variant: "default" | "outline";
  children: ReactNode;
}) {
  const { pending } = useActionForm();
  const [asking, setAsking] = useState<Risk | null>(null);
  const [open, setOpen] = useState(false);
  const answer = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const submit = () => answer.current?.form?.requestSubmit();

  function press() {
    const form = answer.current?.form;
    if (!form || pending) return;
    answer.current!.value = "";
    const data = new FormData(form);
    const risk = risks.find((r) => data.get(r.field) === r.value);
    if (!risk) return submit();
    if (!form.reportValidity()) return;
    setAsking(risk);
    setOpen(true);
  }

  return (
    <>
      <input ref={answer} type="hidden" name="sure" defaultValue="" />
      <SubmitButton
        ref={button}
        variant={variant}
        onClick={(event) => {
          // Enter in a field presses this button too, so there is no way past the question.
          event.preventDefault();
          press();
        }}
      >
        {children}
      </SubmitButton>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent
          // As in SubmitButton: without a trigger the dialog does not know where the focus came from.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (button.current && focusIsLost(button.current)) button.current.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{asking?.title}</AlertDialogTitle>
            <AlertDialogDescription>{asking?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              type="button"
              onClick={() => {
                setOpen(false);
                if (answer.current && asking) answer.current.value = asking.value;
                submit();
              }}
            >
              {asking?.label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
