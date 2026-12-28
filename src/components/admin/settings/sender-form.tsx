"use client";

import { useState, type FormEvent } from "react";
import { SelectField, TextField } from "@/components/admin/form-fields";
import type { PanelAction } from "@/lib/admin/action-state";
import { senderProblems } from "@/lib/growth/compliance";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import { SaveForm, type Risk } from "./save-form";

type Sender = Settings["sender"];

const NEVER: Risk = {
  field: "aiDisclosure",
  value: "never",
  title: "Never say that an AI wrote an email?",
  description:
    "The EU AI Act asks that people are told when an AI system writes to them. Take this choice to a lawyer first.",
  label: "Never say it",
};

/** What is still missing for sending, worked out from what is typed. */
const problemsOf = (sender: Sender) =>
  senderProblems({ ...DEFAULT_SETTINGS, sender }).map((p) => p.replace(/^Settings: t/, "T"));

export function SenderForm({
  action,
  version,
  sender,
}: {
  action: PanelAction;
  version: string;
  sender: Sender;
}) {
  const [typed, setTyped] = useState<{ version: string; problems: string[] } | null>(null);
  // Once saved, the saved values speak.
  const problems = typed?.version === version ? typed.problems : problemsOf(sender);

  function read(event: FormEvent<HTMLDivElement>) {
    const { form } = event.target as HTMLInputElement;
    if (!form) return;
    const value = (name: string) => String(new FormData(form).get(name) ?? "");
    setTyped({
      version,
      problems: problemsOf({
        ...sender,
        name: value("name"),
        postalAddress: value("postalAddress"),
      }),
    });
  }

  return (
    <div onChange={read}>
      <div aria-live="polite" className="mb-4 text-sm">
        {problems.length ? (
          <>
            <p className="font-medium text-warning">Sending cannot go live yet:</p>
            <ul className="mt-1 list-disc pl-5">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-success">Everything the law asks for about the sender is here.</p>
        )}
      </div>
      <SaveForm
        action={action}
        version={version}
        risks={sender.aiDisclosure === "never" ? [] : [NEVER]}
        label="Save sender"
        variant="default"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            name="name"
            label="Name"
            maxLength={80}
            defaultValue={sender.name}
            hint="A real person, who signs every email."
          />
          <TextField name="title" label="Title" maxLength={80} defaultValue={sender.title} />
          <TextField
            name="company"
            label="Company"
            maxLength={80}
            required
            defaultValue={sender.company}
          />
          <TextField
            name="website"
            label="Website"
            type="url"
            maxLength={200}
            required
            defaultValue={sender.website}
            hint="The link to the privacy notice starts with it."
          />
        </div>
        <TextField
          name="postalAddress"
          label="Postal address"
          rows={3}
          maxLength={300}
          defaultValue={sender.postalAddress}
          hint="The law in the US, the UK and the EU requires an identified sender and a postal address in every such email. Without them sending cannot go live."
        />
        <TextField
          name="commercialLine"
          label="Line that says the email is commercial"
          maxLength={200}
          defaultValue={sender.commercialLine}
          hint="It goes under first emails and follow-ups, not under answers to people who wrote to us. {company} stands for the company's name. Leave it empty to leave it out."
        />
        <SelectField
          name="aiDisclosure"
          label="Say that an AI wrote the email"
          defaultValue={sender.aiDisclosure}
          options={[
            { value: "auto_only", label: "On emails no person approved" },
            { value: "always", label: "On every email" },
            { value: "never", label: "Never" },
          ]}
          hint={
            'The EU AI Act asks that people are told when an AI system writes to them. The line opens the email. Every email is now read and approved by a person, so "On emails no person approved" adds the line to none.'
          }
        />
      </SaveForm>
    </div>
  );
}
