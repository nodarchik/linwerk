"use client";

import { CircleX } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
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
import { Spinner } from "@/components/ui/spinner";
import { IDLE, type ActionState, type PanelAction } from "@/lib/admin/action-state";
import { focusIsLost, useFocusRescue } from "@/lib/admin/focus";
import { readingTime } from "@/lib/admin/format";
import { refusalWatch } from "@/lib/admin/refusal";
import { cn } from "@/lib/utils";

interface FormContext {
  state: ActionState;
  pending: boolean;
  /** The value of the button that was pressed, so that only that one spins. */
  pressed: string;
}

const Context = createContext<FormContext>({ state: IDLE, pending: false, pressed: "" });

/** The state of the form around: for a field that shows its own error. */
export const useActionForm = () => useContext(Context);

/**
 * A form that calls an action made with adminAction(). The error appears at the end of the form (or where you put an
 * <ActionMessage>, with message="none"), the confirmation as a toast. What was typed stays when the action refuses.
 * A refusal often means that somebody else settled the row, and the refreshed page comes without it and without this
 * form: then the refusal is a toast too, so that it is never lost without a word.
 */
export function ActionForm({
  action,
  hidden = {},
  message = "end",
  resetOnSuccess = false,
  onSuccess,
  className,
  children,
  ...rest
}: Omit<ComponentProps<"form">, "action" | "hidden" | "onSubmit"> & {
  action: PanelAction;
  /** Values sent along without a field, such as { id: email.id }. */
  hidden?: Record<string, string | number>;
  message?: "end" | "none";
  /** Empties the form when the action went through; for "add another" forms. */
  resetOnSuccess?: boolean;
  /** Only from another client component. */
  onSuccess?: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [pressed, setPressed] = useState("");
  const [watch] = useState(() =>
    refusalWatch((text) => toast.error(text, { duration: readingTime(text) })),
  );
  useEffect(() => {
    watch.shown();
    return watch.gone;
  }, [watch]);
  const answered = useFocusRescue();
  const [state, dispatch, pending] = useActionState(
    async (previous: ActionState, data: FormData): Promise<ActionState> => {
      let next: ActionState;
      watch.started();
      try {
        next = await action(previous, data);
      } catch (err) {
        unstable_rethrow(err); // a redirect
        next = {
          status: "error",
          message:
            "The request did not go through. Check your connection, reload the page and try again.",
        };
      }
      answered();
      // Here and not in an effect: the row this form is in may be gone from the refreshed page.
      if (next.status === "ok") {
        toast.success(next.message, { duration: readingTime(next.message) });
        if (resetOnSuccess) form.current?.reset();
        onSuccess?.();
      }
      if (next.status === "error") watch.refused(next.message, next.fields !== undefined);
      // An error that a field shows under itself is not said twice.
      const shown = (name: string) =>
        form.current?.querySelector(`[data-field="${CSS.escape(name)}"]`);
      if (next.fields && Object.keys(next.fields).every(shown)) return { ...next, message: "" };
      return next;
    },
    IDLE,
  );

  // The pressed button cannot keep the focus while it waits. A field that was refused gets it, otherwise the button.
  const button = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pending || !button.current) return;
    const back = form.current?.querySelector<HTMLElement>("[aria-invalid=true]") ?? button.current;
    button.current = null;
    if (focusIsLost(back)) back.focus();
  }, [pending, state]);

  // Submitted by hand, because React empties a form after its action, also when the action refused.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const { submitter } = event.nativeEvent as SubmitEvent;
    const data = new FormData(event.currentTarget, submitter);
    setPressed(submitter instanceof HTMLButtonElement ? submitter.value : "");
    button.current = submitter ?? event.currentTarget.querySelector("button[type=submit]");
    startTransition(() => dispatch(data));
  }

  return (
    <Context value={{ state, pending, pressed }}>
      <form
        ref={form}
        // Only for a form sent before the page's script has started: its fields must not end up in the address.
        method="post"
        onSubmit={submit}
        className={cn("flex min-w-0 flex-col gap-4", className)}
        {...rest}
      >
        {Object.entries(hidden).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        {children}
        {message === "end" && <ActionMessage />}
      </form>
    </Context>
  );
}

/** Why the action around it was refused. Nothing while there is no error. */
export function ActionMessage({ className }: { className?: string }) {
  const { state, pending } = useActionForm();
  if (state.status !== "error" || !state.message || pending) return null;
  return (
    <p role="alert" className={cn("flex gap-2 text-sm text-destructive", className)}>
      <CircleX className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">{state.message}</span>
    </p>
  );
}

export interface Confirmation {
  title: string;
  description: ReactNode;
  /** The words on the button that goes ahead: the verb, not "OK". */
  label: string;
}

/**
 * The button that submits an <ActionForm>. It waits while the action runs. With `confirm` it asks first; the form is
 * sent, with what is typed in it, only after that. Two buttons in one form: give both name="intent" and a value.
 */
export function SubmitButton({
  confirm,
  children,
  disabled,
  ...rest
}: Omit<ComponentProps<typeof Button>, "type" | "asChild"> & { confirm?: Confirmation }) {
  const { pending, pressed } = useActionForm();
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const spinning = pending && pressed === String(rest.value ?? "");
  const inside = (
    <>
      {spinning && <Spinner aria-label="Working" />}
      {children}
    </>
  );
  if (!confirm)
    return (
      <Button type="submit" disabled={disabled || pending} {...rest}>
        {inside}
      </Button>
    );

  return (
    <>
      <Button
        type="submit"
        disabled={disabled || pending}
        {...rest}
        ref={button}
        // Enter in a field clicks this button too, so there is no way past the question.
        onClick={(event) => {
          event.preventDefault();
          if (button.current?.form?.reportValidity()) setAsking(true);
        }}
      >
        {inside}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          // The dialog knows no trigger to give the focus back to: the button has to ask about the form first.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (button.current && focusIsLost(button.current)) button.current.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>{confirm.description}</div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant={rest.variant === "destructive" ? "destructive" : "default"}
              onClick={() => {
                setAsking(false);
                button.current?.form?.requestSubmit(button.current);
              }}
            >
              {confirm.label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
