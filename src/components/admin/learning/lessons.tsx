import { Check, GraduationCap, Pencil, RotateCcw, X } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { AgentBadge, agentName } from "@/components/admin/agent-badge";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { FilterBar } from "@/components/admin/filter-bar";
import { TextField } from "@/components/admin/form-fields";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { StatusBadge } from "@/components/admin/status-badge";
import { Linkified, TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import {
  acceptLessonAction,
  answerRetireAction,
  rejectLessonAction,
  restoreLessonAction,
  retireLessonAction,
  rewordLessonAction,
} from "@/app/(admin)/admin/(panel)/learning/actions";
import { percent } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { statusOptions } from "@/lib/admin/status";
import type { View } from "@/lib/admin/view";
import type { Lesson } from "@/lib/growth/types";
import { findLessons, LESSON_FILTERS, MAX_LESSON_CHARS } from "@/lib/server/growth/admin/learning";

export async function Lessons({ view }: { view: View<"agent" | "status"> }) {
  const { rows, total } = await findLessons(view);
  const narrowed = Boolean(view.filters.agent || view.filters.status);
  return (
    <>
      <FilterBar
        filters={[
          {
            name: "agent",
            label: "Agent",
            options: LESSON_FILTERS.agent.map((a) => ({ value: a, label: agentName(a) })),
          },
          { name: "status", label: "Status", options: statusOptions("lesson") },
        ]}
      />
      <Panel flush>
        {rows.length ? (
          <ul>
            {rows.map((lesson) => (
              <LessonRow key={lesson.id} lesson={lesson} />
            ))}
          </ul>
        ) : narrowed || view.page > 1 ? (
          <EmptyState
            icon={GraduationCap}
            title="No lesson matches"
            description="Choose another agent or status."
            action={<TextLink href={links.learning}>Show all lessons</TextLink>}
          />
        ) : (
          <EmptyState
            icon={GraduationCap}
            title="No lessons yet"
            description="The coach studies results and your corrections every night, and its lessons appear here."
          />
        )}
        <Pager path={links.learning} view={view} total={total} />
      </Panel>
    </>
  );
}

function LessonRow({ lesson: l }: { lesson: Lesson }) {
  const who = l.agent === "all" ? "every agent" : agentName(l.agent);
  return (
    <li className="flex flex-col gap-2 border-b px-4 py-4 last:border-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <AgentBadge agent={l.agent} />
        <StatusBadge kind="lesson" value={l.status} />
        <span className="text-muted-foreground">Confidence {percent(l.confidence, 1)}</span>
        <Time at={l.updated_at} className="whitespace-nowrap text-muted-foreground sm:ml-auto" />
      </div>
      <p className="max-w-prose text-sm/relaxed font-medium wrap-anywhere">{l.lesson}</p>
      {l.evidence && (
        <p className="max-w-prose text-sm/relaxed text-muted-foreground wrap-anywhere">
          Evidence: <Linkified>{l.evidence}</Linkified>
        </p>
      )}
      <p className="text-xs text-muted-foreground wrap-anywhere">
        Filed under {l.scope}
        {l.run_id && (
          <>
            {" · "}
            <TextLink href={links.run(l.run_id)}>The coach&apos;s run</TextLink>
          </>
        )}
      </p>

      {l.status === "active" && l.retire_proposed && (
        <RetireProposal lesson={l} why={l.retire_proposed} />
      )}

      <div className="flex flex-wrap items-start gap-2">
        {l.status === "proposed" && (
          <>
            <ActionForm action={acceptLessonAction} hidden={{ id: l.id }} className="gap-2">
              <SubmitButton variant="outline" size="sm">
                <Check aria-hidden />
                Accept
              </SubmitButton>
            </ActionForm>
            <Reword lesson={l} who={who} />
            <ConfirmAction
              action={rejectLessonAction}
              hidden={{ id: l.id }}
              variant="ghost"
              trigger={
                <>
                  <X aria-hidden />
                  Reject
                </>
              }
              confirm={{
                title: `Reject this lesson for ${who}?`,
                description: (
                  <Quoted
                    text={l.lesson}
                    then="It is never used. It stays in the list as retired."
                  />
                ),
                label: "Reject lesson",
              }}
            />
          </>
        )}
        {l.status === "active" && <Reword lesson={l} who={who} />}
        {l.status === "active" && !l.retire_proposed && (
          <ConfirmAction
            action={retireLessonAction}
            hidden={{ id: l.id }}
            variant="ghost"
            trigger="Retire"
            confirm={{
              title: `Retire this lesson for ${who}?`,
              description: (
                <Quoted
                  text={l.lesson}
                  then="It is out of use from the next run. You can bring it back."
                />
              ),
              label: "Retire lesson",
            }}
          />
        )}
        {l.status === "retired" && (
          <ActionForm action={restoreLessonAction} hidden={{ id: l.id }} className="gap-2">
            <SubmitButton variant="ghost" size="sm">
              <RotateCcw aria-hidden />
              Bring back
            </SubmitButton>
          </ActionForm>
        )}
      </div>
    </li>
  );
}

/** The coach wants a lesson out of use. It stays in force until a person has answered. */
function RetireProposal({ lesson, why }: { lesson: Lesson; why: string }) {
  return (
    <div className="flex max-w-prose flex-col items-start gap-2 border-l-2 border-warning pl-3 text-sm">
      <p className="wrap-anywhere">
        <span className="font-medium">The coach proposes to retire this lesson:</span> {why}
      </p>
      <p className="text-muted-foreground">It stays in force until you decide.</p>
      <ActionForm
        action={answerRetireAction}
        hidden={{ id: lesson.id }}
        className="gap-2"
        aria-label="Answer the proposal to retire this lesson"
      >
        <div className="flex flex-wrap gap-2">
          <SubmitButton name="answer" value="accept" variant="outline" size="sm">
            <Check aria-hidden />
            Retire it
          </SubmitButton>
          <SubmitButton name="answer" value="reject" variant="ghost" size="sm">
            Keep it
          </SubmitButton>
        </div>
      </ActionForm>
    </div>
  );
}

function Quoted({ text, then }: { text: string; then: string }) {
  return (
    <div className="flex flex-col gap-2 wrap-anywhere">
      <p>“{text}”</p>
      <p>{then}</p>
    </div>
  );
}

function Reword({ lesson, who }: { lesson: Lesson; who: string }) {
  const proposed = lesson.status === "proposed";
  return (
    <ConfirmAction
      action={rewordLessonAction}
      hidden={{ id: lesson.id }}
      variant="ghost"
      trigger={
        <>
          <Pencil aria-hidden />
          {proposed ? "Edit and accept" : "Edit"}
        </>
      }
      confirm={{
        title: `Edit the lesson for ${who}`,
        description: proposed
          ? "Saving accepts it, and it is used from the next run."
          : "The new wording is used from the next run.",
        label: proposed ? "Save and accept" : "Save",
      }}
    >
      <TextField
        name="lesson"
        label="Lesson"
        rows={4}
        maxLength={MAX_LESSON_CHARS}
        defaultValue={lesson.lesson}
        hint={`One rule, at most ${MAX_LESSON_CHARS} characters. The agent reads it exactly as written.`}
      />
    </ConfirmAction>
  );
}
