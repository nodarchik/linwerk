"use client";

import { Ban } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { rejectSelectedAction } from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import { Checkbox } from "@/components/ui/checkbox";
import { plural } from "@/lib/admin/format";

const Selection = createContext<{
  selected: string[];
  set: (value: string, on: boolean) => void;
}>({ selected: [], set: () => {} });

/**
 * A list of drafts of which several can be turned down with one reason. Each draft is named by its id and a print of
 * its text (packRefs), so a draft that was changed or decided meanwhile falls out of the selection by itself.
 */
export function DraftSelection({ drafts, children }: { drafts: string[]; children: ReactNode }) {
  const [marked, setMarked] = useState<string[]>([]);
  const selected = drafts.filter((d) => marked.includes(d));
  const set = (value: string, on: boolean) =>
    setMarked((old) => (on ? [...old, value] : old.filter((v) => v !== value)));
  const many = plural(selected.length, "draft", "drafts");
  return (
    <Selection value={{ selected, set }}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox
            checked={
              selected.length === 0 ? false : selected.length === drafts.length || "indeterminate"
            }
            onCheckedChange={(on) => setMarked(on === true ? drafts : [])}
          />
          {selected.length ? `${many} selected` : "Select all on this page"}
        </label>
        <ConfirmAction
          action={rejectSelectedAction}
          hidden={{ drafts: selected.join(",") }}
          disabled={!selected.length}
          trigger={
            <>
              <Ban aria-hidden />
              Reject selected
            </>
          }
          confirm={{
            title: `Reject ${many}?`,
            description:
              "They are not sent. The agent may write new ones with your reason in mind. To stop writing to somebody altogether, reject that draft by itself and choose so there.",
            label: `Reject ${many}`,
          }}
        >
          <TextField
            name="reason"
            label="Reason for all of them"
            rows={3}
            required
            maxLength={500}
            hint="The agent and the coach learn from it."
          />
        </ConfirmAction>
      </div>
      {children}
    </Selection>
  );
}

/** The box that selects one draft of the list around it. */
export function SelectDraft({ value, label }: { value: string; label: string }) {
  const { selected, set } = useContext(Selection);
  return (
    <Checkbox
      aria-label={label}
      checked={selected.includes(value)}
      onCheckedChange={(on) => set(value, on === true)}
    />
  );
}
