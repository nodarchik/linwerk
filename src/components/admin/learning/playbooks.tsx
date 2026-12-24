import { BookOpen, Pencil } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { AgentBadge, agentName } from "@/components/admin/agent-badge";
import { Banner } from "@/components/admin/banner";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { EmptyState } from "@/components/admin/empty-state";
import { TextField } from "@/components/admin/form-fields";
import { Markdown } from "@/components/admin/markdown";
import { Pager } from "@/components/admin/pager";
import { Panel } from "@/components/admin/panel";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { Time } from "@/components/admin/time";
import { VersionField } from "@/components/admin/version-field";
import { Button } from "@/components/ui/button";
import {
  activatePlaybookAction,
  rejectPlaybookAction,
  savePlaybookAction,
} from "@/app/(admin)/admin/(panel)/learning/actions";
import { count } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { viewHref, type View } from "@/lib/admin/view";
import type { AgentId, Playbook } from "@/lib/growth/types";
import {
  MAX_PLAYBOOK_CHARS,
  playbooksByAgent,
  type AgentPlaybooks,
} from "@/lib/server/growth/admin/learning";
import { DiffView } from "./diff-view";

const AUTHORS: Record<string, string> = {
  seed: "Starting version",
  coach: "Coach",
  person: "Written by hand",
  demo: "Demo data",
};

const PER_PAGE = 10;

export interface PlaybookChoice {
  agent: AgentId | null;
  /** Write by hand. */
  edit: boolean;
  /** An earlier version to read. */
  version: number | null;
  /** The number of the version written by hand that has just been saved. */
  saved: number | null;
  view: View;
}

const hrefFor = (agent: AgentId, change: Record<string, string | number> = {}) =>
  viewHref(links.learning, { view: "playbooks", agent }, change);

export async function Playbooks({ choice }: { choice: PlaybookChoice }) {
  const all = await playbooksByAgent();
  // Without a choice: where something waits, else the first that has anything to read.
  const shown =
    all.find((a) => a.agent === choice.agent) ??
    all.find((a) => a.proposed.length) ??
    all.find((a) => a.versions.length) ??
    all[0];
  const { agent, active, versions, proposed } = shown;
  const name = agentName(agent);
  const next = (versions[0]?.version ?? 0) + 1;
  // A rejected version may be read like an earlier one, but not put in force.
  const old = versions.find(
    (v) => v.version === choice.version && (v.status === "retired" || v.status === "rejected"),
  );

  return (
    <>
      <AgentPicker all={all} current={agent} />

      {/* First, because the link that asks for it is at the foot of the page. */}
      {old && !choice.edit && (
        <Panel
          flush
          title={`Version ${old.version}, compared with what is in force`}
          description={<Origin playbook={old} />}
          actions={
            <>
              <Button asChild variant="ghost" size="sm">
                <Link href={hrefFor(agent)}>Close</Link>
              </Button>
              {old.status === "retired" && <Activate playbook={old} active={active} />}
            </>
          }
        >
          <div className="pt-3">
            <DiffView before={active?.body ?? ""} after={old.body} />
          </div>
        </Panel>
      )}

      {active && choice.saved === active.version && !choice.edit && (
        <Banner tone="success" title={`Saved as version ${active.version}`}>
          It is in force. {name} works by it from its next run.
        </Banner>
      )}

      {!choice.edit &&
        proposed.map((p) => (
          <Proposal key={p.id} proposal={p} active={active} primary={proposed.length === 1} />
        ))}

      {choice.edit ? (
        <Editor agent={agent} active={active} next={next} />
      ) : (
        <Panel
          title={active ? `In force: version ${active.version}` : "No version in force"}
          description={active && <Origin playbook={active} />}
          actions={
            <Button asChild variant="outline" size="sm">
              <Link href={hrefFor(agent, { edit: 1 })}>
                <Pencil aria-hidden />
                {active ? "Edit by hand" : "Write one"}
              </Link>
            </Button>
          }
        >
          {active ? (
            <div className="flex flex-col gap-3">
              <ChangeNote note={active.change_note} />
              <Markdown source={active.body} />
            </div>
          ) : (
            <EmptyState
              icon={BookOpen}
              title={`${name} has no playbook in force`}
              description="Each agent is given a first version on the first scheduled run."
            />
          )}
        </Panel>
      )}

      {versions.length > 0 && !choice.edit && <History shown={shown} view={choice.view} />}
    </>
  );
}

function AgentPicker({ all, current }: { all: AgentPlaybooks[]; current: AgentId }) {
  return (
    <nav aria-label="Agent" className="flex flex-wrap gap-1.5">
      {all.map(({ agent, proposed }) => (
        <Button
          key={agent}
          asChild
          size="sm"
          variant={agent === current ? "secondary" : "outline"}
          className={agent === current ? "border border-ring" : undefined}
        >
          <Link href={hrefFor(agent)} aria-current={agent === current ? "true" : undefined}>
            {agentName(agent)}
            {proposed.length > 0 && (
              <ToneBadge tone="warning">
                {count(proposed.length)}
                <span className="sr-only"> proposed</span>
              </ToneBadge>
            )}
          </Link>
        </Button>
      ))}
    </nav>
  );
}

function Origin({ playbook }: { playbook: Playbook }) {
  return (
    <>
      {AUTHORS[playbook.created_by] ?? playbook.created_by}, <Time at={playbook.created_at} />
    </>
  );
}

function ChangeNote({ note }: { note: string }) {
  if (!note) return null;
  return (
    <p className="max-w-prose text-sm text-muted-foreground wrap-anywhere">
      What changed and why: {note}
    </p>
  );
}

function Activate({
  playbook,
  active,
  variant = "outline",
}: {
  playbook: Playbook;
  active: Playbook | null;
  variant?: "default" | "outline";
}) {
  const name = agentName(playbook.agent);
  return (
    <ConfirmAction
      action={activatePlaybookAction}
      hidden={{ id: playbook.id }}
      variant={variant}
      trigger="Activate"
      confirm={{
        title: `Activate version ${playbook.version} of the ${name} playbook?`,
        description: `${name} works by it from its next run.${
          active ? ` Version ${active.version} is kept and can be activated again.` : ""
        }`,
        label: "Activate",
      }}
    />
  );
}

function Proposal({
  proposal: p,
  active,
  primary,
}: {
  proposal: Playbook;
  active: Playbook | null;
  primary: boolean;
}) {
  return (
    <Panel
      flush
      title={
        <span className="flex flex-wrap items-center gap-2">
          Proposed: version {p.version}
          <StatusBadge kind="playbook" value={p.status} />
        </span>
      }
      description={<Origin playbook={p} />}
    >
      <div className="flex flex-col gap-3 py-3">
        <div className="flex flex-col gap-2 px-4">
          <ChangeNote note={p.change_note} />
          {active && p.version < active.version && (
            <p className="text-sm text-warning">
              Proposed before version {active.version} came into force. Activating it drops what
              changed since.
            </p>
          )}
        </div>
        <DiffView before={active?.body ?? ""} after={p.body} />
        <div className="flex flex-wrap gap-2 px-4">
          <Activate playbook={p} active={active} variant={primary ? "default" : "outline"} />
          <ConfirmAction
            action={rejectPlaybookAction}
            hidden={{ id: p.id }}
            variant="ghost"
            trigger="Reject"
            confirm={{
              title: `Reject version ${p.version} of the ${agentName(p.agent)} playbook?`,
              description: `${
                active ? `Version ${active.version} stays in force. ` : ""
              }The rejected version is kept in the history and cannot be activated any more.`,
              label: "Reject version",
            }}
          />
        </div>
      </div>
    </Panel>
  );
}

function Editor({
  agent,
  active,
  next,
}: {
  agent: AgentId;
  active: Playbook | null;
  next: number;
}) {
  const name = agentName(agent);
  return (
    <Panel
      title={`Write the ${name} playbook by hand`}
      description={`Saving stores it as version ${next} and puts it in force.`}
    >
      <ActionForm action={savePlaybookAction} hidden={{ agent }} key={agent}>
        <VersionField name="base" value={String(active?.version ?? 0)} />
        <TextField
          name="body"
          label="Playbook"
          rows={16}
          // A long playbook scrolls in its box, so that the buttons stay near.
          className="max-h-[60dvh]"
          maxLength={MAX_PLAYBOOK_CHARS}
          defaultValue={active?.body ?? ""}
          hint={`Markdown, at most ${count(MAX_PLAYBOOK_CHARS)} characters. It may only state facts from the approved list.`}
        />
        <TextField name="note" label="What changed, and why (optional)" maxLength={300} />
        <div className="flex flex-wrap gap-2">
          <SubmitButton
            confirm={{
              title: `Activate your version of the ${name} playbook?`,
              description: `It becomes version ${next}, and ${name} works by it from its next run.`,
              label: "Save and activate",
            }}
          >
            Save and activate
          </SubmitButton>
          <Button asChild variant="ghost">
            <Link href={hrefFor(agent)}>Cancel</Link>
          </Button>
        </div>
      </ActionForm>
    </Panel>
  );
}

function History({ shown, view }: { shown: AgentPlaybooks; view: View }) {
  const { agent, active, versions } = shown;
  const page = versions.slice(view.offset, view.offset + PER_PAGE);
  return (
    <Panel
      flush
      title={
        <span className="flex flex-wrap items-center gap-2">
          Versions <AgentBadge agent={agent} className="font-normal" />
        </span>
      }
    >
      <ul>
        {page.map((v) => (
          <li
            key={v.id}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-4 py-3 text-sm last:border-0"
          >
            <div className="min-w-0 flex-1 basis-56">
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Version {v.version}</span>
                <StatusBadge kind="playbook" value={v.status} />
                <span className="text-muted-foreground">
                  <Origin playbook={v} />
                </span>
              </p>
              {v.change_note && (
                <p className="text-muted-foreground wrap-anywhere">{v.change_note}</p>
              )}
            </div>
            {(v.status === "retired" || v.status === "rejected") && (
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="ghost" size="sm">
                  <Link href={hrefFor(agent, { version: v.version })}>
                    Compare<span className="sr-only"> version {v.version}</span>
                  </Link>
                </Button>
                {v.status === "retired" && <Activate playbook={v} active={active} />}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Pager
        path={links.learning}
        view={{ ...view, params: { view: "playbooks", agent } }}
        total={versions.length}
      />
    </Panel>
  );
}
