import {
  CircleAlert,
  MessageSquareText,
  ShieldCheck,
  StickyNote,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Disclosure } from "@/components/admin/disclosure";
import { FailureText } from "@/components/admin/failure-text";
import { GuardNotes } from "@/components/admin/guard-notes";
import { Markdown } from "@/components/admin/markdown";
import { StatusBadge, ToneBadge } from "@/components/admin/status-badge";
import { TextLink } from "@/components/admin/text-link";
import { count, duration, sentence } from "@/lib/admin/format";
import type { GuardVerdict } from "@/lib/growth/types";
import type { Product, TraceStep } from "@/lib/server/growth/admin/agents";
import { JsonBlock } from "./json-block";

const TOOLS: Record<string, string> = {
  web_search: "Searched the web",
  web_fetch: "Read a web page",
  known_companies: "Looked up known companies",
  save_company: "Saved a company",
  save_contact: "Saved a contact",
  find_email: "Looked up an email address",
  save_draft: "Saved a draft email",
  save_linkedin_note: "Wrote a LinkedIn note",
  skip: "Skipped a person",
  classify: "Classified the reply",
  draft_reply: "Drafted an answer",
  handoff: "Handed it to you",
  save_idea: "Saved an idea",
  save_article: "Saved an article",
  save_post: "Saved a LinkedIn post",
  read_draft: "Read a draft",
  read_content: "Read content",
  read_playbook: "Read a playbook",
  read_results: "Read results",
  add_lesson: "Added a lesson",
  retire_lesson: "Retired a lesson",
  propose_playbook: "Wrote a new playbook version",
  start_experiment: "Started an experiment",
  conclude_experiment: "Concluded an experiment",
  read_metrics: "Read the numbers",
  read_companies: "Read companies",
  read_emails: "Read emails",
  read_activity: "Read what happened",
  read_learning: "Read what was learned",
  read_settings: "Read the settings",
  submit_report: "Submitted the report",
  submit_answer: "Submitted the answer",
};

/** Tools whose answer says what the rules made of the text. */
const CHECKED = new Set([
  "save_draft",
  "draft_reply",
  "save_linkedin_note",
  "save_article",
  "save_post",
]);

const toolName = (name: string) => TOOLS[name] ?? sentence(name);

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const words = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** A stored value that was too long to keep whole (clip in store/runs.ts). */
const clipped = (value: unknown) => {
  const v = object(value);
  return v.clipped === true && typeof v.head === "string" && typeof v.chars === "number"
    ? { head: v.head, chars: v.chars }
    : null;
};

function Value({ label, value }: { label: string; value: unknown }) {
  const cut = clipped(value);
  return cut ? (
    <JsonBlock
      label={`${label} (only the start was kept; it had ${count(cut.chars)} characters)`}
      value={cut.head}
    />
  ) : (
    <JsonBlock label={label} value={value} />
  );
}

/** How many lines are shown before the rest is folded away: one run can write dozens of drafts. */
const SHOWN = 8;

export function Products({ items }: { items: Product[] }) {
  if (items.length <= SHOWN + 2) return <ProductList items={items} />;
  return (
    <div className="flex flex-col gap-2">
      <ProductList items={items.slice(0, SHOWN)} />
      <Disclosure label={`Show ${count(items.length - SHOWN)} more`}>
        <ProductList items={items.slice(SHOWN)} />
      </Disclosure>
    </div>
  );
}

function ProductList({ items }: { items: Product[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((p) => (
        <li key={p.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
          <span className="text-muted-foreground">{p.what}</span>
          <TextLink href={p.href} className="line-clamp-2 min-w-0 wrap-anywhere">
            {p.title}
          </TextLink>
          {p.status?.kind === "email" && <StatusBadge kind="email" value={p.status.value} />}
          {p.status?.kind === "content" && <StatusBadge kind="content" value={p.status.value} />}
          {p.status?.kind === "handoff" && <StatusBadge kind="handoff" value={p.status.value} />}
          {p.status?.kind === "lesson" && <StatusBadge kind="lesson" value={p.status.value} />}
        </li>
      ))}
    </ul>
  );
}

/** What the model said, what it asked for and why it stopped there. */
function ModelStep({ step }: { step: TraceStep }) {
  const out = object(step.output);
  const cut = clipped(step.output);
  if (cut) return <Value label="What the model said and asked for" value={step.output} />;
  const text = typeof out.text === "string" ? out.text : "";
  const calls = (Array.isArray(out.calls) ? out.calls : []).map(object);
  const usage = object(out.usage);
  const stop = typeof out.stop_reason === "string" ? out.stop_reason : "";
  const searches = calls.filter((c) => c.tool === "web_search" || c.tool === "web_fetch");
  const others = calls.filter((c) => c.tool !== "web_search" && c.tool !== "web_fetch");
  const n = (key: string) => (typeof usage[key] === "number" ? count(usage[key] as number) : "0");
  return (
    <>
      {text ? (
        <Markdown source={text} />
      ) : (
        !calls.length && <p className="text-muted-foreground">No words this turn.</p>
      )}
      {searches.length > 0 && (
        <ul className="flex flex-col gap-1 text-muted-foreground">
          {searches.map((c, i) => {
            const input = object(c.input);
            const what = input.query ?? input.url;
            return (
              <li key={i} className="wrap-anywhere">
                {toolName(String(c.tool))}
                {typeof what === "string" && `: ${what}`}
              </li>
            );
          })}
        </ul>
      )}
      {others.length > 0 && (
        <p className="text-muted-foreground">
          Then: {others.map((c) => toolName(String(c.tool)).toLowerCase()).join(", ")}
        </p>
      )}
      {stop === "max_tokens" && <p className="text-warning">Cut off by the length limit.</p>}
      {stop === "refusal" && <p className="text-destructive">The model declined here.</p>}
      {stop === "pause_turn" && (
        <p className="text-muted-foreground">Paused during a web search and went on.</p>
      )}
      {out.usage !== undefined && (
        <p className="text-xs text-muted-foreground">
          Tokens: {n("input")} in, {n("output")} out, {n("cache_read")} read from cache,{" "}
          {n("cache_write")} written to cache
        </p>
      )}
    </>
  );
}

function ToolStep({ step }: { step: TraceStep }) {
  const out = object(step.output);
  const blocks = words(out.problems);
  const warnings = [...words(out.warnings), ...words(out.worth_a_look)];
  const verdict: GuardVerdict | null =
    step.ok && step.name && CHECKED.has(step.name) && ("warnings" in out || "problems" in out)
      ? { ok: blocks.length === 0, blocks, warnings }
      : step.ok && step.name && CHECKED.has(step.name) && "worth_a_look" in out
        ? { ok: true, blocks, warnings }
        : null;
  return (
    <>
      {!step.ok && typeof out.error === "string" && (
        <p className="whitespace-pre-wrap wrap-anywhere text-destructive">{out.error}</p>
      )}
      {verdict && (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-muted-foreground">Rule check</p>
          <GuardNotes guard={verdict} />
        </div>
      )}
      <Disclosure label="Input and result" className="flex flex-col gap-3">
        <Value label="Input" value={step.input} />
        <Value label="Result" value={step.output} />
      </Disclosure>
    </>
  );
}

const VERDICTS = {
  pass: { label: "Passed", tone: "success" },
  revise: { label: "Asked for changes", tone: "warning" },
  reject: { label: "Turned down", tone: "danger" },
} as const;

/** A second reading of a draft: its verdict and what it found. */
function GuardStep({ step }: { step: TraceStep }) {
  const out = object(step.output);
  const verdict = VERDICTS[out.verdict as keyof typeof VERDICTS];
  const issues = words(out.issues);
  const subject = object(step.input).subject;
  return (
    <>
      <p className="flex flex-wrap items-center gap-2">
        {verdict ? (
          <ToneBadge tone={verdict.tone}>{verdict.label}</ToneBadge>
        ) : (
          <ToneBadge tone={step.ok ? "success" : "danger"}>
            {step.ok ? "Passed" : "Failed"}
          </ToneBadge>
        )}
        {typeof subject === "string" && (
          <span className="min-w-0 wrap-anywhere text-muted-foreground">Draft: {subject}</span>
        )}
      </p>
      {issues.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {issues.map((issue, i) => (
            <li key={i} className="wrap-anywhere">
              {issue}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ErrorStep({ step }: { step: TraceStep }) {
  const out = object(step.output);
  const message = out.error ?? out.message;
  return typeof message === "string" ? (
    <p className="wrap-anywhere text-destructive">
      <FailureText text={message} />
    </p>
  ) : (
    <Value label="Error" value={step.output} />
  );
}

function looks(step: TraceStep): { icon: LucideIcon; title: string } {
  switch (step.type) {
    case "model":
      return { icon: MessageSquareText, title: "Model" };
    case "tool":
    case "server_tool":
      return { icon: Wrench, title: toolName(step.name ?? "tool") };
    case "guard":
      return { icon: ShieldCheck, title: "Second reading by the model" };
    case "error":
      return {
        icon: CircleAlert,
        title: step.name === "retry" ? "Connection problem, tried again" : "Error",
      };
    default:
      return { icon: StickyNote, title: "Note" };
  }
}

/** The colours of a step's icon. A second reading that only asks for changes is not a failure. */
function tint(step: TraceStep) {
  if (step.ok) return "bg-accent text-accent-foreground";
  if (step.type === "guard" && object(step.output).verdict === "revise")
    return "bg-warning-soft text-warning";
  return "bg-danger-soft text-destructive";
}

/** The steps of a run in the order they happened. */
export function Trace({ steps, startedAt }: { steps: TraceStep[]; startedAt: Date }) {
  return (
    <ol aria-label="Steps">
      {steps.map((step, i) => {
        const { icon: Icon, title } = looks(step);
        const after = step.created_at.getTime() - startedAt.getTime();
        return (
          <li key={step.id} className="flex gap-3 border-b px-4 py-4 text-sm last:border-0">
            <span
              className={`flex size-6 shrink-0 items-center justify-center rounded-md ${tint(step)}`}
            >
              <Icon className="size-3.5" aria-hidden />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
                <h3 className="font-medium">
                  <span className="sr-only">Step {i + 1}: </span>
                  {title}
                </h3>
                {!step.ok && step.type !== "guard" && <ToneBadge tone="danger">Failed</ToneBadge>}
                <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">
                  {after >= 1000 ? `at ${duration(after)}` : "at the start"}
                  {step.ms !== null &&
                    ` · ${step.ms < 1000 ? "under 1 s" : duration(step.ms)} long`}
                </span>
              </div>
              {step.type === "model" ? (
                <ModelStep step={step} />
              ) : step.type === "tool" || step.type === "server_tool" ? (
                <ToolStep step={step} />
              ) : step.type === "guard" ? (
                <GuardStep step={step} />
              ) : step.type === "error" ? (
                <ErrorStep step={step} />
              ) : (
                <Value label="Details" value={step.output} />
              )}
              {step.made.length > 0 && <Products items={step.made} />}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
