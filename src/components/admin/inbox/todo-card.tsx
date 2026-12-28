import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { CopyButton } from "@/components/admin/copy-button";
import { SelectField, TextField } from "@/components/admin/form-fields";
import { GuardNotes } from "@/components/admin/guard-notes";
import { AskAgain } from "@/components/admin/outreach/ask-again";
import { Brief } from "@/components/admin/outreach/brief";
import { ResearchCompany } from "@/components/admin/outreach/research-company";
import { EraseButton } from "@/components/admin/pipeline/erase";
import { StatusBadge } from "@/components/admin/status-badge";
import { ExternalLink, Linkified, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { links } from "@/lib/admin/links";
import { CONNECTION_NOTE_LIMIT } from "@/lib/growth/quality";
import { OUTCOMES, type Todo } from "@/lib/server/growth/admin/inbox";
import {
  dismissHandoffAction,
  finishHandoffAction,
  markNoteSentAction,
  rejectNoteAction,
} from "@/app/(admin)/admin/(panel)/inbox/actions";
import { cn } from "@/lib/utils";
import { Answer, ConversationToggle, MessageText } from "./messages";
import { NoteDesk } from "./note-desk";
import { PersonLine } from "./person-line";

const outcomes = Object.entries(OUTCOMES).map(([value, label]) => ({ value, label }));

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2 text-sm text-warning">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h4 className="text-xs font-medium text-muted-foreground">{children}</h4>;
}

/** How far the answer is that was asked for in place of the one that was turned down. */
function NextAnswer({ next }: { next: NonNullable<Todo["nextAnswer"]> }) {
  return (
    <p className="text-sm">
      {next.running
        ? "Another answer is being written."
        : `You asked for another answer. ${next.tried ? "An earlier try did not work, and it is tried again." : "It has not started yet."}`}{" "}
      It appears here when it is ready.
    </p>
  );
}

/** The way to another answer: how far one is, the button that asks for one, or why none can be asked for. */
function AnotherAnswer({ todo }: { todo: Todo }) {
  const { handoff: h, answer, reply, nextAnswer } = todo;
  if (nextAnswer) return <NextAnswer next={nextAnswer} />;
  // No other answer is written to somebody who asked not to be contacted, which the to-do says above.
  if (todo.stopped) return null;
  if (todo.answerProblem)
    return <p className="text-sm wrap-anywhere text-muted-foreground">{todo.answerProblem}</p>;
  const label = `Ask again: ${h.title}`;
  if (answer && todo.answerKey !== null)
    return (
      <div>
        <AskAgain kind="answer" id={answer.id} seen={todo.answerKey} label={label} />
      </div>
    );
  return todo.mayAskAnother && reply ? (
    <div>
      <AskAgain kind="another" id={reply.id} label={label} />
    </div>
  ) : null;
}

/** For someone who wrote to us: the newest research on their company, and a way to get some that is newer. */
function LatestResearch({ todo: { handoff: h, brief, researchProblem } }: { todo: Todo }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      <Brief
        brief={brief}
        beside="answer"
        person={h.contact_name}
        level={4}
        renewable={h.company_id !== null && researchProblem === null}
      />
      {h.company_id !== null && (
        <ResearchCompany
          company={{ id: h.company_id, name: h.company_name ?? "the company" }}
          problem={researchProblem}
          label={`Research this company: ${h.title}`}
        />
      )}
    </div>
  );
}

/** The note as it stands. Without research, or with words that have to change, it may not be sent or copied from here. */
function NoteText({ todo: { handoff: h, brief, noteFixes } }: { todo: Todo }) {
  return (
    <section className="flex flex-col items-start gap-1.5">
      <Heading>{brief ? "Note to send" : "The note"}</Heading>
      {h.draft ? (
        <MessageText text={h.draft} className="border-l-2 border-foreground pl-3" />
      ) : (
        <p className="text-sm text-muted-foreground">No note was drafted.</p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {brief && h.draft && !noteFixes.length && <CopyButton text={h.draft} label="Copy note" />}
        {h.linkedin_url ? (
          <ExternalLink href={h.linkedin_url} className="text-sm">
            Open their LinkedIn profile
          </ExternalLink>
        ) : (
          <span className="text-sm text-muted-foreground">No LinkedIn profile on record.</span>
        )}
      </div>
    </section>
  );
}

/** What a person can decide about a LinkedIn note, besides dismissing it. */
function NoteDecisions({ todo, who }: { todo: Todo; who: string }) {
  const { handoff: h, brief, noteKey } = todo;
  if (noteKey === null) return null;
  // Only what has happened already is recorded for a note without research, so that also holds for one that must not
  // be sent now.
  const sentBefore = !brief && (
    <ConfirmAction
      action={markNoteSentAction}
      hidden={{ id: h.id, seen: noteKey, alreadySent: "on" }}
      trigger="I sent it before"
      aria-label={`I sent it before: ${h.title}`}
      confirm={{
        title: "Did you send this note already?",
        description: `Only say yes if it has gone out on LinkedIn. It is then recorded, so that ${who} is not written to twice and counts towards the limit for ${h.company_name ?? "the company"}.`,
        label: "Yes, I sent it",
      }}
    />
  );
  if (todo.noteProblem) return sentBefore;
  return (
    <>
      {brief && !todo.noteFixes.length && (
        <ConfirmAction
          action={markNoteSentAction}
          hidden={{ id: h.id, seen: noteKey }}
          trigger="Mark as sent"
          aria-label={`Mark as sent: ${h.title}`}
          confirm={{
            title: `Have you sent the note to ${who}?`,
            description:
              "This closes the to-do and records that they were contacted on LinkedIn. The panel sends nothing itself.",
            label: "Mark as sent",
          }}
        />
      )}
      {todo.againProblem ? (
        <p className="w-full text-sm wrap-anywhere text-muted-foreground">{todo.againProblem}</p>
      ) : (
        <AskAgain
          kind="note"
          id={h.id}
          seen={noteKey}
          researched={brief !== null}
          label={`Ask again: ${h.title}`}
        />
      )}
      {sentBefore}
      <ConfirmAction
        action={rejectNoteAction}
        hidden={{ id: h.id, seen: noteKey }}
        trigger="Reject"
        aria-label={`Reject: ${h.title}`}
        confirm={{
          title: `Reject the note to ${who}?`,
          description:
            "It is not sent. The agent does not write to them again by itself; you can ask for another note on the company's page.",
          label: "Reject",
        }}
      >
        <TextField
          name="reason"
          label="Why? The agent and the coach learn from it."
          rows={3}
          maxLength={500}
          required
        />
      </ConfirmAction>
    </>
  );
}

/** One thing a person has to do: who, what they wrote, what the agent says about it, and how to close it. */
export function TodoCard({ todo }: { todo: Todo }) {
  const { handoff: h, reply, answer } = todo;
  const note = h.kind === "linkedin_touch";
  const who = h.contact_name ?? h.contact_email ?? h.company_name ?? "this person";
  const waiting = answer && ["draft", "pending_approval"].includes(answer.status);
  // Research belongs to the to-dos that end in a message. The server loads it for these alone.
  const answering = h.kind === "meeting" || h.kind === "reply_needed";

  const about = h.brief && (
    <section className="flex min-w-0 flex-col gap-1.5">
      <Heading>{note ? "Why this person" : "Brief"}</Heading>
      <p className="max-w-prose text-sm/relaxed whitespace-pre-line wrap-anywhere text-muted-foreground">
        <Linkified>{h.brief}</Linkified>
      </p>
    </section>
  );
  const thread = todo.thread.length > 1 && <ConversationToggle messages={todo.thread} who={who} />;
  const dismiss = (
    <ConfirmAction
      action={dismissHandoffAction}
      hidden={{ id: h.id }}
      variant="ghost"
      trigger="Dismiss"
      aria-label={`Dismiss: ${h.title}`}
      confirm={{
        title: `Dismiss the to-do about ${who}?`,
        description:
          "It moves to Done without an outcome. Nothing is sent and nothing else changes. You can open it again there.",
        label: "Dismiss",
      }}
    />
  );

  return (
    <li className="flex flex-col gap-3 border-b px-4 py-4 last:border-0">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <StatusBadge kind="handoffKind" value={h.kind} />
          <h3 className="min-w-0 text-sm font-semibold wrap-anywhere">{h.title}</h3>
          <span className="text-xs text-muted-foreground sm:ml-auto">
            Added <Time at={h.created_at} />
          </span>
        </div>
        <PersonLine
          name={h.contact_name}
          title={h.contact_title}
          email={h.contact_email}
          linkedin={note ? null : h.linkedin_url}
          companyId={h.company_id}
          companyName={h.company_name}
          status={todo.contactStatus}
        />
      </div>

      {todo.noteProblem && <Notice>Do not send this note: {todo.noteProblem}. Dismiss it.</Notice>}
      {todo.noteFixes.length > 0 && (
        <Notice>
          Do not send this note as it is. Edit it{todo.againProblem ? "" : " or ask again"}. Change
          this first: {todo.noteFixes.join("; ")}.
        </Notice>
      )}
      {todo.noteWarnings.length > 0 && (
        <GuardNotes guard={{ ok: true, blocks: [], warnings: todo.noteWarnings }} />
      )}
      {!note && todo.stopped && (
        <Notice>They asked not to be contacted. Write only to answer what they asked.</Notice>
      )}
      {/* A note that must not be sent says why above, and somebody who asked not to be contacted counts for more. */}
      {todo.companyStop && !todo.noteProblem && !todo.stopped && (
        <Notice>
          Outreach to {h.company_name} has been stopped since <Time at={todo.companyStop.at} />
          {todo.companyStop.reason && `: ${todo.companyStop.reason}`}. Write only to answer what
          they asked.
        </Notice>
      )}
      {note && !todo.noteProblem && todo.colleagueAnswered && (
        <Notice>
          Someone else at {h.company_name} has already written back. Check the company before
          sending.
        </Notice>
      )}
      {todo.newer && (
        <Notice>
          They have written again since.{" "}
          <TextLink href={`${links.inbox}/${todo.newer.id}`}>Read the latest message</TextLink>
        </Notice>
      )}

      {note && !todo.noteProblem && todo.noteKey !== null ? (
        <NoteDesk
          id={h.id}
          seen={todo.noteKey}
          title={h.title}
          note={h.draft ?? ""}
          editable={todo.brief !== null}
          limit={CONNECTION_NOTE_LIMIT}
          read={<NoteText todo={todo} />}
          aside={
            <>
              {about}
              <Brief
                brief={todo.brief}
                beside="note"
                person={h.contact_name}
                level={4}
                renewable={todo.againProblem === null}
              />
            </>
          }
          thread={thread}
          decisions={
            <>
              <NoteDecisions todo={todo} who={who} />
              {dismiss}
            </>
          }
        />
      ) : (
        <>
          {/* A note that must not be sent has nothing for the first column. */}
          <div
            className={cn(
              "grid min-w-0 gap-4",
              !todo.noteProblem && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
            )}
          >
            <div className="flex min-w-0 flex-col gap-4 empty:hidden">
              {reply && (
                <section className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <Heading>What they wrote</Heading>
                    <Time at={reply.at} className="text-xs text-muted-foreground" />
                  </div>
                  <MessageText
                    text={reply.text}
                    clamp
                    label={`What ${who} wrote`}
                    className="border-l-2 border-foreground pl-3"
                  />
                  {todo.replyTo && (
                    <p className="text-sm wrap-anywhere text-muted-foreground">
                      They asked for answers at {todo.replyTo}.
                    </p>
                  )}
                </section>
              )}
              {answer && (
                <div className="flex flex-col gap-3">
                  <Answer message={answer} />
                  <AnotherAnswer todo={todo} />
                </div>
              )}
              {!answer && !note && h.draft && (
                <section className="flex flex-col items-start gap-1.5">
                  <Heading>Suggested answer</Heading>
                  <MessageText
                    text={h.draft}
                    clamp
                    label="The suggested answer"
                    className="border-l-2 border-border pl-3 text-muted-foreground"
                  />
                  <p className="text-sm text-muted-foreground">
                    It is not queued to send. Copy it if you answer by hand.
                  </p>
                  <CopyButton text={h.draft} label="Copy answer" />
                </section>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-4 empty:hidden">
              {about}
              {answering && <LatestResearch todo={todo} />}
            </div>
          </div>

          {thread}

          <div className="flex flex-wrap items-center gap-2">
            {!note && (
              <ConfirmAction
                action={finishHandoffAction}
                hidden={{ id: h.id }}
                trigger="Mark done"
                aria-label={`Mark done: ${h.title}`}
                confirm={{
                  title: `Mark the to-do about ${who} as done?`,
                  description: (
                    <>
                      <p>
                        If you booked a meeting, {h.company_name ?? "the company"} moves to the
                        Meeting stage. Not a fit sets {h.company_name ?? "the company"} aside:
                        follow-ups to everyone there end, unsent emails are cancelled and dates to
                        come back to them are cleared. The other outcomes are only recorded.
                      </p>
                      {waiting && (
                        <p className="mt-2 text-warning">
                          An answer is still waiting for approval in Outreach. Closing this neither
                          sends nor rejects it.
                        </p>
                      )}
                    </>
                  ),
                  label: "Mark done",
                }}
              >
                <SelectField
                  name="outcome"
                  label="How did it end?"
                  options={outcomes}
                  placeholder="Choose an outcome"
                />
                <TextField name="note" label="Note (optional)" rows={2} maxLength={300} />
              </ConfirmAction>
            )}
            {note && <NoteDecisions todo={todo} who={who} />}
            {dismiss}
            {todo.erasable && h.contact_id !== null && (
              <EraseButton contactId={h.contact_id} name={who} />
            )}
            {reply && (
              <TextLink href={`${links.inbox}/${reply.id}`} className="ml-1 text-sm">
                Open the reply
              </TextLink>
            )}
          </div>
        </>
      )}
    </li>
  );
}
