import { acceptClaimsAction } from "@/app/(admin)/admin/(panel)/settings/actions";
import { ConfirmAction } from "@/components/admin/confirm-action";
import type { StatedClaims } from "@/lib/server/growth/publish/claims";

/** What a published piece says that the fact sheet does not carry, one line for each. */
export function ClaimList({ claims }: { claims: string[] }) {
  return (
    <ul className="list-disc pl-5">
      {claims.map((claim) => (
        <li key={claim}>{claim}</li>
      ))}
    </ul>
  );
}

/** What a person can do about it where it is: the panel cannot change a piece that is out. */
export const howToChange = (channel: StatedClaims["channel"]) =>
  channel === "blog"
    ? "To change it, take it off the website, edit it and approve it again."
    : "A post can only be changed or removed on LinkedIn itself. Do that there, then accept it here.";

/** Says that a piece may stay as it is, or has been seen to on LinkedIn, so that it is not named again. */
export function AcceptClaims({ piece }: { piece: StatedClaims }) {
  return (
    <ConfirmAction
      action={acceptClaimsAction}
      hidden={{ id: piece.id, mark: piece.mark }}
      trigger="Accept"
      aria-label={`Accept: ${piece.title}`}
      confirm={{
        title: "Stop naming this piece?",
        description: (
          <>
            <p className="font-medium text-foreground wrap-anywhere">{piece.title}</p>
            <p className="mt-2">
              {piece.channel === "blog"
                ? "It stays on the website as it is."
                : "Nothing is changed on LinkedIn. Accept it once you have changed or removed the post there, or if it may stay."}{" "}
              You are asked again if its text or what it claims changes.
            </p>
          </>
        ),
        label: "Accept",
      }}
    />
  );
}
