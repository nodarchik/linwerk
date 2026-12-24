"use client";

import { MessageCircleQuestion } from "lucide-react";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { TextField } from "@/components/admin/form-fields";
import { Button } from "@/components/ui/button";
import type { PanelAction } from "@/lib/admin/action-state";

const SUGGESTIONS = [
  "What needs me today?",
  "How did our emails to the United States do this month?",
  "Which segment answers best?",
  "What did the agents cost this week?",
];

/** The box for a question to the chief of staff. A suggestion fills the box, so that it can be changed first. */
export function AskBox({ action, disabled }: { action: PanelAction; disabled: boolean }) {
  const [question, setQuestion] = useState("");
  return (
    <ActionForm action={action} className="gap-3">
      <TextField
        name="question"
        label="Your question"
        rows={3}
        maxLength={1000}
        disabled={disabled}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
      />
      <div role="group" aria-label="Suggested questions" className="flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((suggestion) => (
          <Button
            key={suggestion}
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            // A button does not shrink or wrap by itself, and the longest question is wider than a phone.
            className="h-auto min-h-8 max-w-full shrink py-1 text-left font-normal whitespace-normal"
            onClick={(event) => {
              setQuestion(suggestion);
              event.currentTarget.form?.querySelector("textarea")?.focus();
            }}
          >
            {suggestion}
          </Button>
        ))}
      </div>
      <SubmitButton disabled={disabled} className="self-start">
        <MessageCircleQuestion aria-hidden />
        Ask
      </SubmitButton>
    </ActionForm>
  );
}
