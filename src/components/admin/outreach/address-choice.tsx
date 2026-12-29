import { setAnswerAddressAction } from "@/app/(admin)/admin/(panel)/outreach/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import type { AnswerAddress } from "@/lib/server/growth/admin/emails";

/** Where an answer goes, with the one other address it can go to when they did not write from the one on record. */
export function AddressChoice({
  id,
  seen,
  to,
  instead,
}: {
  id: number;
  seen: string;
  to: string;
  instead: AnswerAddress | null;
}) {
  return (
    <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <p className="min-w-0 wrap-anywhere">
        This answer goes to <span className="font-medium">{to}</span>
        {instead &&
          (instead.wrote ? ", not the address they wrote from" : ", the address they wrote from")}
        .
      </p>
      {instead && (
        <ActionForm
          action={setAnswerAddressAction}
          hidden={{ id, seen, address: instead.address }}
          className="gap-2"
        >
          {/* On a phone it takes more than one line: every word of it counts. */}
          <SubmitButton
            variant="outline"
            size="sm"
            className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal"
          >
            <span className="min-w-0 wrap-anywhere">
              Send it to {instead.address} instead
              {instead.wrote ? "" : ", the address on record"}
            </span>
          </SubmitButton>
        </ActionForm>
      )}
    </div>
  );
}
