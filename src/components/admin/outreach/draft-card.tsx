import type { ReactNode } from "react";
import { Disclosure } from "@/components/admin/disclosure";
import { GuardNotes } from "@/components/admin/guard-notes";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { ExternalLink, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { exactTime, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import {
  heldBack,
  packRefs,
  recipientOf,
  refOf,
  wasEdited,
  type Draft,
} from "@/lib/server/growth/admin/emails";
import { checkRecipient, isSharedMailbox } from "@/lib/server/growth/guards";
import { stepOf } from "@/lib/server/growth/targets";
import { AddressChoice } from "./address-choice";
import { AskAgain } from "./ask-again";
import { Brief } from "./brief";
import { DraftDesk } from "./draft-desk";
import { SelectDraft } from "./draft-selection";
import { AddedText, EmailText, Exchanged } from "./email-text";
import { ResearchCompany } from "./research-company";
import { countryName, nameOf, stopChoice, touchLabel } from "./words";

/** One draft with everything needed to decide about it: the research beside the message, and what the checks said. */
export async function DraftCard({ draft, settings }: { draft: Draft; settings: Settings }) {
  const { email, contact, company, answers, earlier, brief, newerBrief } = draft;
  const shared = !contact || isSharedMailbox(contact);
  const address = recipientOf(draft) ?? "no address";
  const who = nameOf(contact);
  const at = company?.name ?? "an unknown company";
  const country = countryName(contact?.country ?? company?.country);
  const isReply = email.kind === "reply";
  const blocked = email.status === "blocked";
  const touches = settings.outreach.sequenceDays.length;
  const again = await mayAskAgain(draft, settings);

  return (
    <Panel
      flush
      title={
        <span className="wrap-anywhere">
          {who},{" "}
          {company ? <TextLink href={links.company(company.id)}>{company.name}</TextLink> : at}
        </span>
      }
      description={
        <span className="wrap-anywhere">
          {[contact?.title, country, address].filter(Boolean).join(" · ")}
        </span>
      }
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <ToneBadge tone={isReply ? "info" : "neutral"}>{touchLabel(email, touches)}</ToneBadge>
          {/* Without a name the title says it already. */}
          {contact?.full_name && (
            <ToneBadge>{shared ? "General mailbox" : "Named person's address"}</ToneBadge>
          )}
          {contact && contact.email_status !== "valid" && (
            <StatusBadge kind="address" value={contact.email_status} />
          )}
          <SelectDraft
            value={packRefs([refOf(email)])}
            label={`Select the draft for ${who}, ${at}`}
          />
        </span>
      }
    >
      <DraftDesk
        id={email.id}
        seen={draft.key}
        subject={draft.subject}
        subjectFixed={draft.subjectFixed}
        body={email.body_text}
        blocked={blocked}
        // Nothing goes to a potential client without research, so there is nothing to approve or to edit either.
        stopped={draft.stops.length > 0 || (!isReply && !brief)}
        outdated={!blocked && draft.fixes.length > 0}
        stop={stopChoice(contact, company)}
        address={
          isReply && (
            <AddressChoice id={email.id} seen={draft.key} to={address} instead={draft.instead} />
          )
        }
        approve={{
          title: `Approve the ${isReply ? "answer" : "email"} to ${at}?`,
          description: approval(draft, address, country, settings),
          label: "Approve",
        }}
        again={
          again &&
          (isReply ? (
            <AskAgain kind="answer" id={email.id} seen={draft.key} />
          ) : (
            <AskAgain kind="message" id={email.id} seen={draft.key} researched={brief !== null} />
          ))
        }
        reject={{
          title: blocked
            ? `Discard the draft for ${at}?`
            : `Reject the ${isReply ? "answer" : "email"} to ${at}?`,
          description: isReply
            ? "This answer is not sent. The conversation stays in the Inbox for you to answer, unless you choose below that they are not to be contacted again."
            : "It is not sent. The agent may write a new draft with your reason in mind. Choose below if they are not to be contacted again.",
          label: blocked ? "Discard draft" : "Reject draft",
        }}
        research={
          <>
            <Brief
              brief={newerBrief ?? brief}
              beside={isReply ? "answer" : "message"}
              person={contact?.full_name}
              remark={
                newerBrief &&
                `The answer was written with older research.${again ? " Ask again to have one written with this." : ""}`
              }
            />
            {newerBrief && (
              <Disclosure label="Research this answer was written with">
                <Brief brief={brief} beside="older" person={contact?.full_name} />
              </Disclosure>
            )}
            {isReply && company && <ResearchCompany company={company} />}
          </>
        }
        before={
          (answers || earlier.length > 0) && (
            <div className="flex flex-col gap-3 border-b pb-4">
              {answers && <Exchanged email={answers} from="They wrote" />}
              {earlier.length > 0 && (
                <Disclosure
                  label={
                    answers
                      ? `The rest of the conversation, ${plural(earlier.length, "email", "emails")}`
                      : `Earlier in this thread, ${plural(earlier.length, "email", "emails")}`
                  }
                >
                  <div className="flex flex-col gap-5">
                    {earlier.map((e) => (
                      <Exchanged key={e.id} email={e} from="They wrote" />
                    ))}
                  </div>
                </Disclosure>
              )}
            </div>
          )
        }
        read={<EmailText subject={draft.subject} opening={draft.opening} body={email.body_text} />}
        added={<AddedText label="Added below when it is sent">{draft.footer}</AddedText>}
        checks={<Reasons draft={draft} />}
      />
    </Panel>
  );
}

/**
 * Whether asking for another one can help. Not when the person may not be written to at all: the action would refuse.
 * The fit score does not count here, because whoever asks has chosen the company.
 */
async function mayAskAgain(
  { email, contact, company, stops }: Draft,
  settings: Settings,
): Promise<boolean> {
  if (!stops.length) return true;
  if (email.kind === "reply" || !contact || !company) return false;
  const chosen = { ...company, chosen_at: company.chosen_at ?? new Date() };
  return (await checkRecipient({ contact, company: chosen }, stepOf(contact), settings)).ok;
}

/** What approving does to this email, for the question before it. */
function approval(draft: Draft, address: string, country: string | null, settings: Settings) {
  const { windowStartHour: from, windowEndHour: to, weekdaysOnly } = settings.sending;
  const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const when =
    draft.email.kind === "reply"
      ? "An answer goes out at once, at any hour."
      : `${draft.notBefore ? `It is not sent before ${exactTime(draft.notBefore, settings.timezone)}. After that it` : "It"} goes out between ${hour(from)} and ${hour(to)} their time${country ? ` (${country})` : ""}${weekdaysOnly ? ", on a working day" : ""}, within the daily limits.`;
  return `To ${address}. ${heldBack(settings, draft.company?.is_demo ?? false) ?? when}`;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 text-sm">
      <h3 className="text-muted-foreground">{title}</h3>
      <div className="mt-0.5 wrap-anywhere">{children}</div>
    </section>
  );
}

/** Why it was written, what it is built on, and what the checks said. */
function Reasons({ draft }: { draft: Draft }) {
  const { email, contact, why, stops, fixes, news } = draft;
  // What was found when it was written, with what has changed since: "passed" next to "may not be sent" would mislead.
  const guard = email.guard && {
    ...email.guard,
    ok: email.guard.ok && !stops.length && !fixes.length,
    blocks: [...new Set([...email.guard.blocks, ...stops, ...fixes])],
    warnings: [...email.guard.warnings, ...news],
  };
  return (
    <>
      {draft.notBefore && (
        <Part title="Not sent before">
          <Time at={draft.notBefore} exact />. Until then the days between two emails are not over,
          they are away, or their server had sent an email back.
        </Part>
      )}
      {why && <Part title="Why the agent wrote it">{why}</Part>}
      {contact?.email_source && (
        <Part title="Where the address was found">
          <ExternalLink href={contact.email_source} />
        </Part>
      )}
      {email.variant && <Part title="Variant">{email.variant}</Part>}
      <div className="flex flex-col gap-3">
        <GuardNotes guard={guard} />
        {!stops.length && guard?.blocks.some((b) => b.includes("fact sheet")) && (
          <p className="text-sm text-muted-foreground">
            If the claim is true, approve it in{" "}
            <TextLink href={links.settingsSection("facts")}>Settings, under facts</TextLink>. Then
            come back and approve the draft.
          </p>
        )}
      </div>
      {wasEdited(email) && (
        <Disclosure label="What the agent wrote first">
          <p className="text-sm/relaxed whitespace-pre-wrap wrap-anywhere">{email.original_body}</p>
        </Disclosure>
      )}
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground lg:mt-auto">
        <span>
          Written <Time at={email.created_at} />
        </span>
        {email.run_id !== null && (
          <TextLink href={links.run(email.run_id)}>The run that wrote it</TextLink>
        )}
        {email.kind === "reply" && <TextLink href={links.inbox}>Open Inbox</TextLink>}
      </p>
    </>
  );
}
