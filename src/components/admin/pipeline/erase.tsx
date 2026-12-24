import { Eraser } from "lucide-react";
import { eraseContactAction } from "@/app/(admin)/admin/(panel)/pipeline/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { SwitchField, TextField } from "@/components/admin/form-fields";
import { ERASE_PHRASE } from "@/lib/server/growth/admin/pipeline";

/** Erases what is stored about one person, when they have asked for it. It cannot be undone, so a word is typed. */
export function EraseButton({ contactId, name }: { contactId: number; name: string }) {
  return (
    <ConfirmAction
      action={eraseContactAction}
      hidden={{ id: contactId }}
      destructive
      variant="ghost"
      aria-label={`Erase the details of ${name}`}
      trigger={
        <>
          <Eraser aria-hidden />
          Erase details
        </>
      }
      confirm={{
        title: `Erase what is stored about ${name}?`,
        description:
          "For someone who asked to have their data deleted. Their name, address, profile and messages are removed, also from the agents' notes about them. What was counted stays, without saying who it was. This cannot be undone.",
        label: "Erase for good",
      }}
    >
      <SwitchField
        name="suppress"
        label="Never write to them again"
        hint="Keeps their address on the do-not-contact list and nothing else, so that nobody adds them again later. Nobody else at their company is written to either, until a person lifts that stop. Switch it off only when they want none of this."
        defaultChecked
      />
      <TextField
        name="typed"
        label={`Type "${ERASE_PHRASE}" to confirm`}
        autoComplete="off"
        maxLength={20}
        required
      />
    </ConfirmAction>
  );
}
