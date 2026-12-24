import { addContactAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { Disclosure } from "@/components/admin/disclosure";
import { TextField } from "@/components/admin/form-fields";
import type { Company } from "@/lib/growth/types";

/** Adds a mailbox, or a person while people are recorded at all. The scout's own checks decide what is kept. */
export function ContactForm({ company, named }: { company: Company; named: boolean }) {
  return (
    <div className="border-t px-4 py-3">
      <Disclosure strong label={named ? "Add a person or a mailbox" : "Add a mailbox"}>
        <ActionForm action={addContactAction} hidden={{ company_id: company.id }} resetOnSuccess>
          <div className="grid items-start gap-3 md:grid-cols-2">
            {named && (
              <>
                <TextField
                  name="full_name"
                  label="Name"
                  hint="Leave it empty for a general mailbox."
                  maxLength={200}
                  autoComplete="off"
                />
                <TextField name="title" label="Job title" maxLength={200} autoComplete="off" />
              </>
            )}
            <TextField
              name="email"
              label={named ? "Email address" : "General mailbox"}
              placeholder={`info@${company.domain}`}
              hint={
                named
                  ? "Exactly as published. Never one you assume exists."
                  : "Such as info@ or hello@, exactly as published. A named person's address is not accepted while contacting named people is switched off."
              }
              maxLength={254}
              autoComplete="off"
              required={!named}
            />
            <TextField
              name="email_source_url"
              label="Page where you found the address"
              placeholder={`https://${company.domain}/contact`}
              hint="Whoever we write to may ask where we have their address from."
              maxLength={1000}
              autoComplete="off"
              required={!named}
            />
            {named && (
              <TextField
                name="linkedin_url"
                label="LinkedIn profile"
                placeholder="https://www.linkedin.com/in/name"
                maxLength={500}
                autoComplete="off"
              />
            )}
            <TextField
              name="country"
              label="Country, if not the company's (optional)"
              hint="Two letters, such as GB or US."
              maxLength={2}
              autoComplete="off"
            />
          </div>
          <div>
            <SubmitButton variant="outline" size="sm">
              Add
            </SubmitButton>
          </div>
        </ActionForm>
      </Disclosure>
    </div>
  );
}
