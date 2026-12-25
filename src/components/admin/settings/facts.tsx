import { Pencil, Trash2 } from "lucide-react";
import {
  aboutAction,
  addClaimAction,
  bookingAction,
  confirmClaimAction,
  dismissWithdrawnAction,
  editClaimAction,
  offerAction,
  removeClaimAction,
  vocabularyAction,
} from "@/app/(admin)/admin/(panel)/settings/actions";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { AcceptClaims, ClaimList, howToChange } from "@/components/admin/content/stated-claims";
import { Disclosure } from "@/components/admin/disclosure";
import { EmptyState } from "@/components/admin/empty-state";
import { TextField } from "@/components/admin/form-fields";
import { Panel } from "@/components/admin/panel";
import { TextLink } from "@/components/admin/text-link";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import {
  itemVersion,
  statedElsewhere,
  stillStated,
  versionOf,
  type Place,
} from "@/lib/server/growth/admin/settings";
import { publishedStating, type StatedClaims } from "@/lib/server/growth/publish/claims";
import { SaveForm } from "./save-form";

export async function Facts({ settings }: { settings: Settings }) {
  const [withdrawn, published] = await Promise.all([
    stillStated(settings),
    publishedStating(settings.facts),
  ]);
  return (
    <>
      <Published pieces={published} />
      <StillStated withdrawn={withdrawn} />
      <Claims settings={settings} />
      <CompanyTexts settings={settings} />
    </>
  );
}

/** What is on the website or on LinkedIn already and no longer passes the claim check. */
function Published({ pieces }: { pieces: StatedClaims[] }) {
  if (!pieces.length) return null;
  return (
    <div id="published" className="scroll-mt-16">
      <Panel
        title="Published, but not carried by the fact sheet"
        description="These are out as they were. Nothing is taken down by itself: edit each, take it down or accept it."
        flush
      >
        <ul>
          {pieces.map((piece) => (
            <li
              key={piece.id}
              className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b px-4 py-3 text-sm last:border-0"
            >
              <div className="min-w-0 flex-1 basis-60 wrap-anywhere">
                <p className="font-medium">
                  <TextLink href={links.contentItem(piece.id)}>{piece.title}</TextLink>
                </p>
                <div className="mt-0.5 text-muted-foreground">
                  <ClaimList claims={piece.claims} />
                  <p>{howToChange(piece.channel)}</p>
                </div>
              </div>
              <AcceptClaims piece={piece} />
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}

/** The places a claim is said, as links to their forms. */
function Places({ places }: { places: Place[] }) {
  return places.map((p, i) => (
    <span key={p.label}>
      {i > 0 && ", "}
      <TextLink href={p.href}>{p.label}</TextLink>
    </span>
  ));
}

function StillStated({ withdrawn }: { withdrawn: Awaited<ReturnType<typeof stillStated>> }) {
  if (!withdrawn.length) return null;
  return (
    <Panel
      title="Removed, but still said elsewhere"
      description="The agents read these texts too. Until they are changed, the agents may go on saying what you took off the list."
      flush
    >
      <ul>
        {withdrawn.map(({ claim, places }) => (
          <li
            key={claim}
            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b px-4 py-3 text-sm last:border-0"
          >
            <div className="min-w-0 flex-1 basis-60 wrap-anywhere">
              <p className="font-medium">{claim}</p>
              <p className="mt-0.5 text-muted-foreground">
                Still said in: <Places places={places} />
              </p>
            </div>
            <ActionForm action={dismissWithdrawnAction} hidden={{ claim }}>
              <SubmitButton variant="ghost" size="sm" aria-label={`Leave as it is: ${claim}`}>
                Leave as it is
              </SubmitButton>
            </ActionForm>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Claims({ settings }: { settings: Settings }) {
  const { approvedClaims, unverifiedClaims } = settings.facts;
  return (
    <div id="claims" className="grid scroll-mt-16 items-start gap-3 lg:grid-cols-2">
      <Panel
        title="Approved claims"
        description="What the agents may say about Linwerk in emails, posts and articles, together with what the offers below say. Anything else about the company is blocked."
        flush
      >
        {approvedClaims.length ? (
          <ul>
            {approvedClaims.map((claim) => (
              <ApprovedClaim key={claim} claim={claim} places={statedElsewhere(settings, claim)} />
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No approved claims"
            description="Add one below. Without any, the agents can only describe the offers."
          />
        )}
        <div className="border-t p-4">
          <ActionForm action={addClaimAction} resetOnSuccess>
            <TextField
              name="text"
              label="Add a claim"
              maxLength={300}
              required
              autoComplete="off"
              hint="One sentence that is true and that Linwerk can prove."
            />
            <div>
              <SubmitButton
                confirm={{
                  title: "Add this claim?",
                  description:
                    "The agents will state it to prospects and in public content as a fact about Linwerk. It has to be true, and you have to be able to prove it.",
                  label: "Add claim",
                }}
              >
                Add claim
              </SubmitButton>
            </div>
          </ActionForm>
        </div>
      </Panel>
      <Panel
        title="Unconfirmed claims"
        description="Statements that were taken off the website, or that nobody has confirmed. The agents must not make them. Confirm one only when you can prove it."
        flush
      >
        {unverifiedClaims.length ? (
          <ul>
            {unverifiedClaims.map((claim) => (
              <li
                key={claim}
                className="flex items-start justify-between gap-4 border-b px-4 py-3 text-sm last:border-0"
              >
                <span className="min-w-0 flex-1 pt-1 wrap-anywhere">{claim}</span>
                <ConfirmAction
                  action={confirmClaimAction}
                  hidden={{ claim }}
                  trigger="Confirm"
                  aria-label={`Confirm: ${claim}`}
                  confirm={{
                    title: "Is this true, and can you prove it?",
                    description: (
                      <>
                        <p className="font-medium text-foreground wrap-anywhere">{claim}</p>
                        <p className="mt-2">
                          It moves to the approved list, and the agents will now state it to
                          prospects. A false claim about certifications, clients or size can be
                          unlawful.
                        </p>
                      </>
                    ),
                    label: "Yes, approve it",
                  }}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="Nothing left to confirm"
            description="Every claim on this list has been confirmed."
          />
        )}
      </Panel>
    </div>
  );
}

function ApprovedClaim({ claim, places }: { claim: string; places: Place[] }) {
  const elsewhere = places.length > 0 && (
    <p className="mt-2 text-warning">
      It is also said in {places.map((p) => p.label).join(", ")}. Until you change it there, the
      agents may go on saying it.
    </p>
  );
  return (
    <li className="flex items-start justify-between gap-4 border-b px-4 py-3 text-sm last:border-0">
      <span className="min-w-0 flex-1 pt-1 wrap-anywhere">{claim}</span>
      <span className="flex shrink-0 gap-1">
        <ConfirmAction
          action={editClaimAction}
          hidden={{ claim }}
          variant="ghost"
          size="icon-sm"
          aria-label={`Edit: ${claim}`}
          trigger={<Pencil aria-hidden />}
          confirm={{
            title: "Edit this claim",
            description: (
              <>
                <p>
                  The agents will state the new wording to prospects. Emails that wait are checked
                  again, and those that no longer pass are blocked.
                </p>
                {elsewhere}
              </>
            ),
            label: "Save claim",
          }}
        >
          <TextField name="text" label="Claim" rows={3} maxLength={300} defaultValue={claim} />
        </ConfirmAction>
        <ConfirmAction
          action={removeClaimAction}
          hidden={{ claim }}
          variant="ghost"
          size="icon-sm"
          destructive
          aria-label={`Remove: ${claim}`}
          trigger={<Trash2 aria-hidden />}
          confirm={{
            title: "Remove this claim?",
            description: (
              <>
                <p className="font-medium text-foreground wrap-anywhere">{claim}</p>
                <p className="mt-2">
                  It is taken off the approved list. Emails that wait for approval or are approved
                  are checked again, and those that no longer pass are blocked.
                </p>
                <p className="mt-2">
                  The checks recognise figures about the company, prices, client names, certificates
                  and awards, not every promise. Read what waits if it may still say this.
                </p>
                {elsewhere}
              </>
            ),
            label: "Remove claim",
          }}
        />
      </span>
    </li>
  );
}

/** The other parts of the fact sheet: what the agents are told besides the claims. */
function CompanyTexts({ settings }: { settings: Settings }) {
  const { oneLiner, location, offers, forbiddenTerms, stack, calendarUrl } = settings.facts;
  return (
    <div className="grid items-start gap-3 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-3">
        <div id="about" className="scroll-mt-16">
          <Panel title="The company in short" description="Every agent reads this.">
            <SaveForm
              action={aboutAction}
              version={versionOf("about", settings)}
              label="Save description"
            >
              <TextField
                name="oneLiner"
                label="What Linwerk is"
                rows={3}
                maxLength={300}
                required
                defaultValue={oneLiner}
              />
              <TextField
                name="location"
                label="Where it is"
                maxLength={100}
                required
                defaultValue={location}
              />
            </SaveForm>
          </Panel>
        </div>
        <Panel title="Words and stack">
          <SaveForm
            action={vocabularyAction}
            version={versionOf("words", settings)}
            label="Save words and stack"
          >
            <TextField
              name="forbiddenTerms"
              label="Words the agents never use, one per line"
              rows={6}
              defaultValue={forbiddenTerms.join("\n")}
              hint="An email, post or article with one of them is blocked. A word that stands in a text the agents work from cannot be on this list: the claims, the offers and the other texts on this tab, the segments, the content pillars, who LinkedIn posts speak for, and the sender's name, title and website."
            />
            <TextField
              name="stack"
              label="Technologies Linwerk works in, one line per group"
              rows={6}
              required
              defaultValue={stack.join("\n")}
            />
          </SaveForm>
        </Panel>
        <Panel title="Booking link">
          <SaveForm
            action={bookingAction}
            version={versionOf("booking", settings)}
            label="Save link"
          >
            <TextField
              name="calendarUrl"
              label="Where a prospect can book a call"
              type="url"
              maxLength={300}
              defaultValue={calendarUrl}
              hint="The agents offer it when they answer someone who showed interest, not in a first email or a follow-up. Leave it empty when there is none."
            />
          </SaveForm>
        </Panel>
      </div>
      <Panel
        title="Offers"
        description="What is sold. The agents state these texts as fact, as they do the approved claims."
        flush
      >
        <ul>
          {offers.map((o) => (
            <OfferRow key={o.key} offer={o} />
          ))}
        </ul>
      </Panel>
    </div>
  );
}

function OfferRow({ offer: o }: { offer: Settings["facts"]["offers"][number] }) {
  return (
    <li
      id={`offer-${o.key}`}
      className="flex scroll-mt-16 flex-col gap-2 border-b px-4 py-4 last:border-0"
    >
      <h3 className="text-sm font-medium wrap-anywhere">{o.name}</h3>
      <p className="max-w-prose text-sm text-muted-foreground wrap-anywhere">{o.pitch}</p>
      <Disclosure
        strong
        label={
          <>
            Edit<span className="sr-only"> {o.name}</span>
          </>
        }
      >
        <SaveForm
          action={offerAction}
          version={itemVersion(o)}
          hidden={{ key: o.key }}
          label="Save offer"
          confirm={{
            title: "Change this offer?",
            description:
              "The agents state it to prospects and in public content as a fact about Linwerk. It has to be true, and you have to be able to prove it.",
            label: "Save offer",
          }}
        >
          <TextField name="name" label="Name" maxLength={80} required defaultValue={o.name} />
          <TextField
            name="pitch"
            label="What is offered"
            rows={5}
            maxLength={600}
            required
            defaultValue={o.pitch}
          />
        </SaveForm>
      </Disclosure>
    </li>
  );
}
