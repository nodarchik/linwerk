import { SelectField } from "@/components/admin/form-fields";

/**
 * Why somebody is not to be contacted. It decides whether the entry can ever be taken off the list, so nothing is
 * chosen beforehand: the person has to say it.
 */
export function StopReasonField() {
  return (
    <SelectField
      name="why"
      label="Whose decision is it?"
      placeholder="Choose one"
      options={[
        { value: "asked", label: "They asked us to stop" },
        { value: "ours", label: "Our own decision" },
      ]}
      hint="If they asked, the entry stays for good and the rest of their company is left alone too. Our own decision can be taken back from the list."
      required
    />
  );
}
