"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { PanelAction } from "@/lib/admin/action-state";
import { rescueFocus, useFocusRescue } from "@/lib/admin/focus";
import { ActionForm, SubmitButton, type Confirmation } from "./action-form";

/**
 * A button that asks before it acts: reject, delete, publish, clear. The dialog holds the form, so `children` can add
 * a field to it (a reason), and a refusal is shown there. It closes when the action went through.
 */
export function ConfirmAction({
  action,
  hidden,
  confirm,
  destructive = false,
  trigger,
  children,
  ...button
}: Omit<ComponentProps<typeof Button>, "type" | "asChild" | "children" | "onClick" | "hidden"> & {
  action: PanelAction;
  hidden?: Record<string, string | number>;
  confirm: Confirmation;
  /** For what cannot be undone: the button that goes ahead is red. */
  destructive?: boolean;
  /** What is on the button that opens the dialog. */
  trigger: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const answered = useFocusRescue();

  function close() {
    answered();
    setOpen(false);
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" {...button}>
          {trigger}
        </Button>
      </AlertDialogTrigger>
      {/* A long question on a small screen scrolls, so that its buttons can be reached. */}
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        // The button gets the focus back, unless the action has greyed it out meanwhile.
        onCloseAutoFocus={rescueFocus}
      >
        <ActionForm action={action} hidden={hidden} onSuccess={close} message="end">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>{confirm.description}</div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {children}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">Cancel</AlertDialogCancel>
            <SubmitButton variant={destructive ? "destructive" : "default"}>
              {confirm.label}
            </SubmitButton>
          </AlertDialogFooter>
        </ActionForm>
      </AlertDialogContent>
    </AlertDialog>
  );
}
