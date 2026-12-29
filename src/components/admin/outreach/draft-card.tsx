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
import { isSharedMailbox } from "@/lib/server/growth/guards";
import { AddressChoice } from "./address-choice";
import { AskAgain } from "./ask-again";
import { Brief } from "./brief";
import { DraftDesk } from "./draft-desk";
import { SelectDraft } from "./draft-selection";
import { AddedText, EmailText, Exchanged } from "./email-text";
import { ResearchCompany } from "./research-company";
import { countryName, nameOf, stopChoice, touchLabel } from "./words";

/** The line that opens the research an answer was written with, where newer research stands above it. */
const OWN_RESEARCH = "Research this answer was written with";

/** One draft with everything needed to decide about it: the research beside the message, and what the checks said. */
export function DraftCard({ draft, settings }: { draft: Draft; settings: Settings }) {
  const { email, contact, company, answers, earlier, brief, newerBrief } = draft;
  const shared = !contact || isSharedMailbox(contact);
  const address = recipientOf(draft) ?? "no address";
  const who = nameOf(contact);
  const at = company?.name ?? "an unknown company";
  const country = countryName(contact?.country ?? company?.country);
  const isReply = email.kind === "reply";
  const blocked = email.status === "blocked";
  const touches = settings.outreach.sequenceDays.length;
  const problem = isReply ? draft.answerProblem : draft.againProblem;
  const again = problem === null;
  // Nothing goes to a potential client without research, so there is nothing to approve or to edit either.
  const stopped = draft.stops.length > 0 || (!isReply && !brief);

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
        stopped={stopped}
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
        // The checks on this card have said it already where they hold every reason.
        noAgain={draft.againSaid ? null : problem}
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
              renewable={isReply ? company !== null && draft.researchProblem === null : again}
              stopped={stopped}
              remark={
                newerBrief &&
                `The answer was written with older research.${again ? " Ask again to have one written with this." : ""}`
              }
            />
            {newerBrief && (
              <Disclosure label={OWN_RESEARCH}>
                <Brief brief={brief} beside="older" person={contact?.full_name} renewable={false} />
              </Disclosure>
            )}
            {isReply && company && (
              <ResearchCompany company={company} problem={draft.researchProblem} />
            )}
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

const NOT_APPROVED = "that is not on the approved fact sheet";

/**
 * Whether every claim that has to change is one the owner may approve in Settings. The check adds a remark to a figure
 * that the research or their record has: it is the reader's, and must never get onto the facts about Linwerk.
 */
function mayBeOurs(fixes: string[]): boolean {
  const claims = fixes.filter((f) => f.includes(NOT_APPROVED));
  return claims.length > 0 && claims.every((f) => f.endsWith(NOT_APPROVED));
}

/** Why it was written, what it is built on, and what the checks said. */
function Reasons({ draft }: { draft: Draft }) {
  const { email, contact, why, stops, fixes, news } = draft;
  const stored = email.guard?.blocks ?? [];
  // What stops it now. The second reading is not repeated, so what it refused holds while the text is the same.
  const now = [
    ...new Set([...stored.filter((b) => b.startsWith("Reviewer:")), ...stops, ...fixes]),
  ];
  const guard = email.guard && {
    ...email.guard,
    ok: email.guard.ok && !now.length,
    blocks: now,
    warnings: [...new Set([...email.guard.warnings, ...news])],
  };
  // The agent may have been refused it, or the sender have sent it back. A rule or a setting may have changed since,
  // but it need not be over: nothing here looks again for a text that a colleague has had, or for a signature.
  // It is told beside a claim that is refused now as well, or the owner mends the claim and never hears of the rest.
  // The same reason may stand there with another remark after the semicolon. While a stop holds, nothing can be approved.
  const reasonOf = (block: string) => block.split(";")[0];
  const refused = new Set(now.map(reasonOf));
  const before =
    email.status === "blocked" && !stops.length
      ? stored.filter((b) => !refused.has(reasonOf(b)))
      : [];
  // The checks judge an answer by the research it was written with, and not by the newer research that stands first.
  const which = [...(guard?.blocks ?? []), ...(guard?.warnings ?? [])].some((text) =>
    /\bthe research\b/.test(text),
  );
  return (
    <>
      {draft.notBefore && (
        <Part title="Not sent before">
          <Time at={draft.notBefore} exact />. Until then the days between two emails are not over,
          they are away, or an email to them came back.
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
        {draft.newerBrief && which && (
          <p className="text-sm text-muted-foreground">
            Here “the research” means the older research, under “{OWN_RESEARCH}”.
          </p>
        )}
        {/* Before the old reasons: one of them may name a figure of theirs, which must never get onto our facts. */}
        {!stops.length && mayBeOurs(fixes) && (
          <p className="text-sm text-muted-foreground">
            If this is true of Linwerk, approve it in{" "}
            <TextLink href={links.settingsSection("facts")}>Settings, under facts</TextLink>. Then
            come back and approve the draft.
          </p>
        )}
        {before.length > 0 && (
          <Part title="What stopped it before">
            <ul className="flex flex-col gap-1">
              {before.map((reason, i) => (
                <li key={i}>{reason}</li>
              ))}
            </ul>
            <p className="mt-2">
              The checks do not refuse the text for this now, but it may still hold: they do not
              look again at everything the agent is held to.{" "}
              {now.length
                ? "Correct this too if it still holds."
                : "Choose “Fix and approve”. Correct what stands here if it still holds, and leave the text as it is if it does not."}
              {guard?.warnings.length ? " Look at the points under “Check this” first." : ""}
            </p>
          </Part>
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
