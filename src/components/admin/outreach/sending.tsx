import type { ReactNode } from "react";
import { Banner } from "@/components/admin/banner";
import { DataTable } from "@/components/admin/data-table";
import { EmptyState } from "@/components/admin/empty-state";
import { Meter } from "@/components/admin/meter";
import { Panel } from "@/components/admin/panel";
import { StatGrid, StatTile } from "@/components/admin/stat-tile";
import { TextLink } from "@/components/admin/text-link";
import { Time } from "@/components/admin/time";
import { count, percent, plural } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import type { Settings } from "@/lib/growth/settings";
import {
  ENOUGH_TO_COMPARE,
  RESULT_DAYS,
  type SendingState,
} from "@/lib/server/growth/admin/emails";
import { TROUBLE_SIDE } from "@/lib/server/growth/admin/shell";
import type { Breakdown } from "@/lib/server/growth/store/metrics";

const SENDING_ID = "sending";

const MODE = { off: "Off", dry_run: "Dry run", live: "Live" };
const MODE_HINT = {
  off: "Approved emails wait",
  dry_run: "Everything happens, but nothing leaves",
  live: "Approved emails go out",
};

/** What is wrong with sending: it stopped itself, something is missing, or a mailbox does not work. */
export function SendingBanners({ state }: { state: SendingState }) {
  return (
    <>
      <SendingStopped state={state} />
      {state.trouble.length > 0 && <MailboxTrouble trouble={state.trouble} />}
    </>
  );
}

/** Mailboxes that cannot send or cannot be read. Emails are not lost by it: they wait and are tried again. */
function MailboxTrouble({ trouble }: { trouble: SendingState["trouble"] }) {
  // One that can neither send nor be read is in the list twice.
  const addresses = new Set(trouble.map((t) => t.address)).size;
  return (
    <Banner
      tone="danger"
      title={
        addresses === 1
          ? `The mailbox ${trouble[0].address} does not work`
          : `${count(addresses)} mailboxes do not work`
      }
      actions={<TextLink href={links.settingsSection("health")}>Check the setup</TextLink>}
    >
      <ul className="flex flex-col gap-1">
        {trouble.map((t) => (
          <li key={`${t.address} ${t.side}`}>
            <span className="font-medium">
              {addresses > 1 && `${t.address} `}
              {addresses > 1 ? TROUBLE_SIDE[t.side] : capital(TROUBLE_SIDE[t.side])}:{" "}
            </span>
            {t.reason.replace(/[.\s]+$/, "")}. Since <Time at={t.since} />
            {t.nextTry && t.nextTry > new Date() && (
              <>
                , next try <Time at={t.nextTry} />
              </>
            )}
            .
          </li>
        ))}
      </ul>
      <p className="mt-1">Approved emails are not lost: they wait until the mailbox works again.</p>
    </Banner>
  );
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** What stops sending although it is on, or that it switched itself off. Nothing when all is as the owner set it. */
function SendingStopped({ state }: { state: SendingState }) {
  if (state.paused)
    return (
      <Banner
        tone="danger"
        title="Sending switched itself off because too many emails bounced"
        actions={<TextLink href={links.settings}>Open settings</TextLink>}
      >
        {state.paused.why}, <Time at={state.paused.at} />. Find out where the bad addresses came
        from before you turn it on again.
      </Banner>
    );
  const blocking = state.rehearsal
    ? state.problems.filter((p) => !p.includes("OUTREACH_MAILBOXES"))
    : state.problems;
  if (state.mode === "off" || !blocking.length) return null;
  return (
    <Banner
      tone="danger"
      title="Sending is on, but nothing can go out"
      actions={<TextLink href={links.settingsSection("health")}>Check the setup</TextLink>}
    >
      {blocking.join(". ")}.
    </Banner>
  );
}

/** A tile for words and times: like <StatTile>, whose figure can only be a number or a string. */
function WordTile({ label, value, hint }: { label: string; value: ReactNode; hint: ReactNode }) {
  return (
    <div className="-mr-px -mb-px flex min-w-0 flex-col gap-1 border-r border-b p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="flex flex-col gap-1">
        <span className="text-2xl font-semibold tracking-tight">{value}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </dd>
    </div>
  );
}

/** The state of sending in one row. */
function SendingTiles({ state, settings }: { state: SendingState; settings: Settings }) {
  const { mailboxes, bounces } = state;
  const sent = mailboxes.reduce((sum, m) => sum + m.sent, 0);
  const limit = mailboxes.reduce((sum, m) => sum + m.cap, 0);
  const pauseAt = settings.sending.pauseAtBounceRate;
  const next = nextEmail(state);
  return (
    <StatGrid>
      <WordTile
        label="Sending"
        value={MODE[state.mode]}
        hint={
          <>
            {MODE_HINT[state.mode]}. <TextLink href={links.settings}>Change it</TextLink>
          </>
        }
      />
      <WordTile label="Next email" value={next.value} hint={next.hint} />
      <StatTile
        label="Sent in the last 24 hours"
        value={mailboxes.length ? `${count(sent)} of ${count(limit)}` : "–"}
        hint={
          mailboxes.length
            ? `${plural(mailboxes.length, "mailbox", "mailboxes")}, each with a limit of its own`
            : "No mailbox is configured"
        }
      >
        {mailboxes.length > 0 && (
          <Meter value={sent} max={limit} label={`${sent} of ${limit} emails sent`} />
        )}
      </StatTile>
      <StatTile
        label="Bounced in 7 days"
        value={percent(bounces.bounced, bounces.sent, 1)}
        hint={`${count(bounces.bounced)} of ${count(bounces.sent)} sent. Sending stops above ${percent(pauseAt, 1)}`}
      >
        {bounces.sent > 0 && (
          <Meter
            value={bounces.rate}
            max={pauseAt}
            label={`${percent(bounces.bounced, bounces.sent, 1)} bounced, sending stops above ${percent(pauseAt, 1)}`}
          />
        )}
      </StatTile>
    </StatGrid>
  );
}

/** When the next approved email leaves, or why none will. */
function nextEmail(state: SendingState): { value: ReactNode; hint: string; held?: string } {
  const { waiting, mailboxes, trouble } = state;
  // Trouble with reading does not stop a mailbox from sending: what that holds back is in `unread`.
  const broken = (address: string) =>
    trouble.some(
      (t) =>
        t.address === address && t.side === "send" && t.nextTry !== null && t.nextTry > new Date(),
    );
  const queue = [
    `${count(waiting.total)} scheduled`,
    waiting.due > 0 && `${count(waiting.due)} due now`,
    waiting.demo > 0 && `${count(waiting.demo)} demo, never sent`,
  ]
    .filter(Boolean)
    .join(", ");
  const held = state.stopped
    ? state.stopped
    : state.mode === "off"
      ? "Sending is off"
      : state.schedulerLate
        ? "The scheduler is not calling"
        : mailboxes.length > 0 && mailboxes.every((m) => broken(m.address))
          ? "No mailbox works at the moment"
          : mailboxes.length > 0 && mailboxes.every((m) => m.sent >= m.cap)
            ? "The daily limit is used up"
            : // Unread mail holds no answer back: one that is due goes, whatever waits behind it.
              state.unread && waiting.cold > 0 && !waiting.answersDue
              ? state.unread
              : state.heldByPlan;
  if (!waiting.total)
    return {
      value: "None",
      hint: waiting.demo
        ? "The scheduled ones are demo data and never sent"
        : "Nothing is scheduled",
    };
  if (held) return { value: "On hold", hint: `${held}. ${queue}`, held };
  if (waiting.due > 0) return { value: "Within minutes", hint: queue };
  return { value: <Time at={waiting.next} />, hint: queue };
}

/** The state of sending in one line, for the top of the page: the drafts come first there, the figures at the end. */
export function SendingLine({ state }: { state: SendingState }) {
  const { value, held } = nextEmail(state);
  // That sending is off stands right before it.
  const why = state.mode === "off" && !state.stopped ? undefined : held;
  return (
    <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
      <span>
        Sending: <span className="font-medium text-foreground">{MODE[state.mode]}</span>
      </span>
      <span>
        Next email: <span className="font-medium text-foreground">{value}</span>
        {why && `. ${why}`}
      </span>
      <TextLink href={`#${SENDING_ID}`}>Limits, bounces and results</TextLink>
    </p>
  );
}

/** Everything about sending: the figures, the mailboxes and which approach works. */
export function SendingSection(props: {
  state: SendingState;
  settings: Settings;
  variants: Breakdown[];
}) {
  return (
    <section
      id={SENDING_ID}
      aria-labelledby="sending-title"
      className="flex scroll-mt-20 flex-col gap-3"
    >
      <h2 id="sending-title" className="text-sm font-semibold">
        Sending
      </h2>
      <SendingTiles state={props.state} settings={props.settings} />
      <div className="grid gap-3 lg:grid-cols-2">
        <Mailboxes state={props.state} settings={props.settings} />
        <Variants rows={props.variants} />
      </div>
    </section>
  );
}

/** Each mailbox against its limit, and what is missing from the setup. */
function Mailboxes({ state, settings }: { state: SendingState; settings: Settings }) {
  const { mailboxes, problems, rehearsal } = state;
  const { dailyCapPerMailbox } = settings.sending;
  return (
    <Panel
      title="Mailboxes"
      description="Sent in the last 24 hours, against the limit for each"
      actions={<TextLink href={links.settingsSection("health")}>Setup</TextLink>}
    >
      <div className="flex flex-col gap-4 text-sm">
        {mailboxes.length > 0 && (
          <ul className="flex flex-col gap-3">
            {mailboxes.map((m) => (
              <li key={m.address} className="flex flex-col gap-1.5">
                <span className="flex flex-wrap items-baseline justify-between gap-x-4">
                  <span className="min-w-0 wrap-anywhere">
                    {rehearsal ? "Dry run, without a mailbox" : m.address}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {count(m.sent)} of {count(m.cap)}
                    {m.last && (
                      <>
                        , last <Time at={m.last} />
                      </>
                    )}
                  </span>
                </span>
                <Meter
                  value={m.sent}
                  max={m.cap}
                  label={`${m.sent} of ${m.cap} emails sent from ${m.address}`}
                />
              </li>
            ))}
          </ul>
        )}
        {mailboxes.some((m) => m.cap < dailyCapPerMailbox) && (
          <p className="text-muted-foreground">
            The limit starts low, so that mail servers learn to trust a new mailbox, and grows each
            week to {count(dailyCapPerMailbox)}.
          </p>
        )}
        {problems.length > 0 && (
          <div>
            <p className="font-medium">Missing before emails can go out</p>
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
              {problems.map((p) => (
                <li key={p} className="wrap-anywhere">
                  {p}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Panel>
  );
}

/** The approaches of first emails side by side, with a caution while chance decides the difference. */
function Variants({ rows }: { rows: Breakdown[] }) {
  const few = rows.some((r) => r.contacted < ENOUGH_TO_COMPARE);
  const share = (n: number, of: number) => (
    <>
      {count(n)} <span className="text-muted-foreground">({percent(n, of)})</span>
    </>
  );
  return (
    <Panel
      title="Results by variant"
      description={`First emails of the last ${RESULT_DAYS} days`}
      actions={<TextLink href={links.learningView("experiments")}>Experiments</TextLink>}
      flush
    >
      <DataTable
        label="Results by variant"
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          {
            key: "variant",
            header: "Variant",
            className: "min-w-0",
            cell: (r) => (r.key === "none" ? "No label" : r.key),
          },
          { key: "sent", header: "Written to", align: "right", cell: (r) => count(r.contacted) },
          {
            key: "replied",
            header: "Replied",
            align: "right",
            cell: (r) => share(r.replied, r.contacted),
          },
          {
            key: "positive",
            header: "Positive",
            align: "right",
            cell: (r) => share(r.positive, r.contacted),
          },
        ]}
        empty={
          <EmptyState
            title="No results yet"
            description="Each approach the agent tries appears here once its first emails are sent."
          />
        }
      />
      {rows.length > 0 && few && (
        <p className="border-t px-4 py-3 text-sm text-warning">
          Too few to compare. Below about {ENOUGH_TO_COMPARE} people for each variant, one or two
          replies make the whole difference.
        </p>
      )}
    </Panel>
  );
}
