import { SelectField, TextField } from "@/components/admin/form-fields";

/** Whom an email that is turned down was for, in the words of the choice. */
export interface StopChoice {
  /** The person or the mailbox; null when nobody is on record. */
  person: string | null;
  company: string | null;
}

/** Why an email is turned down, and whether they are to be left alone from now on. Used inside a <ConfirmAction>. */
export function ReasonFields({ stop, optional = false }: { stop: StopChoice; optional?: boolean }) {
  const options = [
    { value: "none", label: "Turn down only this email" },
    ...(stop.person
      ? [{ value: "person", label: `Do not contact this person again: ${stop.person}` }]
      : []),
    ...(stop.company
      ? [{ value: "company", label: `Do not contact this company again: ${stop.company}` }]
      : []),
  ];
  return (
    <>
      <TextField
        name="reason"
        label={optional ? "Reason (optional)" : "Reason"}
        rows={optional ? 2 : 3}
        required={!optional}
        maxLength={500}
        hint="The agent and the coach learn from it. The words alone stop nobody: use the choice below for that."
      />
      {options.length > 1 && (
        <SelectField
          name="stop"
          label="And from now on"
          options={options}
          defaultValue="none"
          hint="Whoever you choose goes on the do-not-contact list, and everything still waiting for them is withdrawn."
        />
      )}
    </>
  );
}
