"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useActionForm } from "./action-form";

interface Common {
  name: string;
  label: string;
  hint?: ReactNode;
}

/** The ids that tie a control to its label, its hint and its error. */
function useField(name: string, hint: ReactNode) {
  const id = useId();
  const { state, pending } = useActionForm();
  const error = pending ? undefined : state.fields?.[name];
  return {
    error,
    hintId: `${id}-hint`,
    errorId: `${id}-error`,
    control: {
      id,
      name,
      "data-field": name, // tells <ActionForm> that this error has a place
      "aria-invalid": error ? true : undefined,
      "aria-describedby":
        [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined,
    },
  };
}

/** A labelled input, or with `rows` a textarea. Its error from the action appears under it. */
export function TextField({
  name,
  label,
  hint,
  rows,
  className,
  ...rest
}: Common &
  Omit<ComponentProps<"input">, "name" | "id"> & {
    rows?: number;
  }) {
  const f = useField(name, hint);
  return (
    <Field data-invalid={f.error ? true : undefined} className="gap-2">
      <FieldLabel htmlFor={f.control.id}>{label}</FieldLabel>
      {rows ? (
        <Textarea
          rows={rows}
          className={className}
          {...(rest as ComponentProps<"textarea">)}
          {...f.control}
        />
      ) : (
        <Input className={className} {...rest} {...f.control} />
      )}
      {hint && <FieldDescription id={f.hintId}>{hint}</FieldDescription>}
      {f.error && <FieldError id={f.errorId}>{f.error}</FieldError>}
    </Field>
  );
}

/** A labelled choice from a list. */
export function SelectField({
  name,
  label,
  hint,
  options,
  defaultValue,
  placeholder = "Choose",
  required,
  disabled,
}: Common & {
  options: { value: string; label: string }[];
  defaultValue?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const f = useField(name, hint);
  const { name: fieldName, ...control } = f.control;
  return (
    <Field data-invalid={f.error ? true : undefined} className="gap-2">
      <FieldLabel htmlFor={control.id}>{label}</FieldLabel>
      <Select name={fieldName} defaultValue={defaultValue} required={required} disabled={disabled}>
        <SelectTrigger {...control} className="w-full">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <FieldDescription id={f.hintId}>{hint}</FieldDescription>}
      {f.error && <FieldError id={f.errorId}>{f.error}</FieldError>}
    </Field>
  );
}

/** A labelled switch. The form sends "on", or nothing when it is off: read it with `flag` from lib/admin/fields. */
export function SwitchField({
  name,
  label,
  hint,
  defaultChecked,
  disabled,
}: Common & { defaultChecked?: boolean; disabled?: boolean }) {
  const f = useField(name, hint);
  return (
    <Field orientation="horizontal" className="items-start justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <FieldLabel htmlFor={f.control.id}>{label}</FieldLabel>
        {hint && <FieldDescription id={f.hintId}>{hint}</FieldDescription>}
        {f.error && <FieldError id={f.errorId}>{f.error}</FieldError>}
      </div>
      <Switch defaultChecked={defaultChecked} disabled={disabled} {...f.control} />
    </Field>
  );
}
