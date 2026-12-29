"use client";

import { RotateCcw } from "lucide-react";
import { useId } from "react";
import { askForAnotherAction, askNoteAgainAction } from "@/app/(admin)/admin/(panel)/inbox/actions";
import { askAgainAction } from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { TextField } from "@/components/admin/form-fields";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const CHOICES = [
  { value: "research", label: "Research again and write a new message" },
  { value: "draft", label: "Keep this research and write the message again" },
];

/** What is done again. Both can be read at once, also on a phone, where a closed list would cut them short. */
function WhatAgain() {
  const id = useId();
  return (
    <div className="flex flex-col gap-3">
      <p id={id} className="text-sm font-medium">
        What should be done again?
      </p>
      <RadioGroup name="again" defaultValue="research" aria-labelledby={id}>
        {CHOICES.map(({ value, label }) => (
          <div key={value} className="flex items-start gap-2">
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <Label htmlFor={`${id}-${value}`} className="leading-snug font-normal">
              {label}
            </Label>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}

/** The button also stands there while the kill switch is on. The request is then refused before anything changes. */
const NOTHING =
  "If none can be written, a to-do in the Inbox says why. If no agent can run now, nothing changes and you are told why.";

/**
 * The button that turns a message down and has another one written, with its question: for a first email or a
 * follow-up ("message"), an answer to a reply, or a LinkedIn note. The new one waits for a person like the old one.
 * "another" is for an answer that has been turned down before, so it only asks.
 */
export function AskAgain({
  id,
  label,
  disabled,
  ...what
}: {
  /** Of the email, for a note of its to-do, and for "another" of the message that waits for an answer. */
  id: number;
  /** The accessible name, where several of these buttons stand on one page. It begins with the words on the button. */
  label?: string;
  disabled?: boolean;
} & (
  | { kind: "another" }
  /** `seen` is the print of what is on the screen: Draft.key, or for a note Todo.noteKey. */
  | { kind: "answer"; seen: string }
  /** Without research of its own there is none to keep, so there is no choice and everything is done again. */
  | { kind: "message" | "note"; seen: string; researched: boolean }
)) {
  const another = what.kind === "another";
  const answer = what.kind === "answer";
  const note = what.kind === "note";
  const keep = "researched" in what && what.researched;
  const instead = what.kind === "message" && !what.researched;
  return (
    <ConfirmAction
      action={another ? askForAnotherAction : note ? askNoteAgainAction : askAgainAction}
      hidden={{
        id,
        ...("seen" in what && { seen: what.seen }),
        ...("researched" in what && !keep && { again: "research" }),
      }}
      variant={instead ? "default" : "outline"}
      size={note ? "sm" : "default"}
      disabled={disabled}
      aria-label={label}
      trigger={
        <>
          {!note && <RotateCcw aria-hidden />}
          {instead ? "Research and write it again" : "Ask again"}
        </>
      }
      confirm={
        answer || another
          ? {
              title: "Ask for another answer?",
              description: `${another ? "" : "This one is rejected. "}The new answer waits here for you. ${NOTHING}`,
              label: "Ask again",
            }
          : {
              title: "Ask for this message again?",
              description: `This one is rejected. The new one waits here for you, like every message. ${NOTHING}`,
              label: "Ask again",
            }
      }
    >
      {keep && <WhatAgain />}
      <TextField
        name="wish"
        label="What should be different? (optional)"
        rows={3}
        maxLength={1000}
        hint="For example: mention the audit, not the team. The agent follows it as far as the approved facts allow."
      />
    </ConfirmAction>
  );
}
