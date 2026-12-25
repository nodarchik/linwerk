import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { choice, flag, id, optionalText, text } from "@/lib/admin/fields";
import { mailFailure } from "@/lib/admin/failure";
import { plural, usd } from "@/lib/admin/format";
import { links } from "@/lib/admin/links";
import { statusOf } from "@/lib/admin/status";
import { countryName, senderProblems } from "@/lib/growth/compliance";
import { mailboxKind } from "@/lib/growth/compliance-rules";
import { fold } from "@/lib/growth/fold";
import { forbiddenIn } from "@/lib/growth/quality";
import {
  AGENT_LABELS,
  mergeSettings,
  type Pillar,
  type Segment,
  type Settings,
} from "@/lib/growth/settings";
import {
  AGENT_IDS,
  REGIONS,
  type AgentId,
  type Email,
  type GuardVerdict,
} from "@/lib/growth/types";
import { one, q, tx } from "../db";
import { hasDemoData } from "../demo";
import { judgeStoredCopy } from "../guards";
import { pausedWork, planHold } from "../mail/holds";
import { readMailboxes } from "../mail/mailboxes";
import { bouncePause, dailyCap, mailboxStart, mailboxTrouble } from "../mail/sender";
import { hasSecret } from "../mail/unsubscribe";
import { hasCronSecret, lastTick, schedulePreview, type TickReport } from "../orchestrator/api";
import { health, type Health } from "../orchestrator/health";
import { standstill } from "../orchestrator/runner";
import {
  acceptStated,
  publishedStating,
  says,
  statedBy,
  WITHDRAWN,
  withdrawnList,
  type Withdrawn,
} from "../publish/claims";
import { allPublished, getContent } from "../store/content";
import { getCompany, getContact } from "../store/crm";
import { logEvent } from "../store/runs";
import { getSettings, saveSettings, type SettingsPatch } from "../store/settings";
import { explain, Refusal, refuseWhileStopped, type ActionSpec } from "./perform";
import { budgetState, tickIsLate } from "./scheduler";
import { TROUBLE_SIDE } from "./shell";

/* What the settings screen changes. Each form is one ActionSpec below: its schema, and a save that touches only the
   keys the form shows. The page's actions.ts wraps them with the sign-in check. */

const DAY_MS = 86_400_000;

const spec = <S extends z.ZodType>(s: Pick<ActionSpec<S>, "input" | "run">) => s;

// ---------------------------------------------------------------------------------------------------------------------
// Saving

/** The part of the settings each form shows. */
const PARTS = {
  budget: (s: Settings) => [s.dailyBudgetUsd, s.timezone],
  sender: (s: Settings) => s.sender,
  regions: (s: Settings) => s.regions,
  limits: (s: Settings) => [
    s.scout.minFitScore,
    s.scout.runsPerDay,
    s.scout.companiesPerRun,
    s.outreach.maxContactsPerCompany,
    s.outreach.draftsPerRun,
    s.outreach.sequenceDays,
  ],
  retention: (s: Settings) => s.retention,
  marketing: (s: Settings) => [
    s.marketing.blogPerWeek,
    s.marketing.linkedinPerWeek,
    s.marketing.linkedinVoice,
  ],
  report: (s: Settings) => s.report,
  sending: (s: Settings) => {
    // The mode has its own buttons, and the system writes the start of the warm-up itself.
    const { mode, warmupStartedAt, ...shown } = s.sending;
    void mode;
    void warmupStartedAt;
    return shown;
  },
  defaults: (s: Settings) => [s.model, s.effort],
  review: (s: Settings) => s.outreach.llmReview,
  about: (s: Settings) => [s.facts.oneLiner, s.facts.location],
  words: (s: Settings) => [s.facts.forbiddenTerms, s.facts.stack],
  booking: (s: Settings) => s.facts.calendarUrl,
};
export type SettingsPart = keyof typeof PARTS;

const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 16);

/**
 * Names the values a form was filled from. The form sends it back as `seen`, so that a page left open since somebody
 * else's change cannot quietly put the old values back.
 */
export const versionOf = (part: SettingsPart, s: Settings) => fingerprint(PARTS[part](s));
export const agentVersion = (agent: AgentId, s: Settings) => fingerprint(s.agents[agent]);
export const itemVersion = (item: Segment | Pillar | Settings["facts"]["offers"][number]) =>
  fingerprint(item);

const seen = z.string({ error: "Reload the page and try again" }).max(40);
/** The risky choices the person said yes to in the dialog, as SaveForm sends them. */
const sure = optionalText(100);

function mustMatch(sent: string, now: string) {
  if (sent !== now) {
    throw new Refusal(
      "These settings were changed after you opened this page, so nothing was saved. Look at the current values and make your change again.",
    );
  }
}

function mustBeSure(confirmed: string, choice: string) {
  if (!confirmed.split(",").includes(choice))
    throw new Refusal("This change has to be confirmed first, so nothing was saved.");
}

/**
 * Saves what `patch` makes of the settings in force, and notes it in the activity feed. saveSettings runs the function
 * with the other saves held off, so what it checks there (mustMatch) is still so when it writes.
 */
async function save(note: string, patch: (s: Settings) => SettingsPatch): Promise<void> {
  await saveSettings(patch);
  await logEvent("settings.changed", note);
}

// ---------------------------------------------------------------------------------------------------------------------
// Fields

/** Text for one line: line breaks and runs of spaces become one space, so it cannot break the email it goes into. */
const line = (max: number, what: string) =>
  text(max, what).transform((v) => v.replace(/\s+/g, " "));
const optionalLine = (max: number) => optionalText(max).transform((v) => v.replace(/\s+/g, " "));

const whole = (min: number, max: number) =>
  z
    .string({ error: "Write a number" })
    .trim()
    // Not z.coerce: it reads an empty field as 0.
    .regex(/^\d{1,6}$/, "Write a whole number")
    .transform(Number)
    .pipe(z.number().min(min, `At least ${min}`).max(max, `At most ${max}`));

/** One item per line. `check` returns what is wrong with an item, or null. */
const lines = (o: {
  min: number;
  max: number;
  length: number;
  empty: string;
  check?: (item: string) => string | null;
}) =>
  optionalText(o.max * (o.length + 1)).transform((v, ctx) => {
    const items = [
      ...new Set(
        v
          .split("\n")
          .map((i) => i.trim().replace(/\s+/g, " "))
          .filter(Boolean),
      ),
    ];
    const long = items.find((i) => i.length > o.length);
    const problem =
      items.length < o.min
        ? o.empty
        : items.length > o.max
          ? `At most ${o.max} lines`
          : long
            ? `Keep each line under ${o.length} characters`
            : items.map((i) => o.check?.(i) ?? null).find(Boolean);
    if (!problem) return items;
    ctx.addIssue({ code: "custom", message: problem });
    return z.NEVER;
  });

/** An IANA name such as Asia/Tbilisi, in its usual spelling, or null. Offsets such as +04:00 are not names. */
export function zoneName(value: string): string | null {
  if (!/^[a-z][\w+/-]*$/i.test(value)) return null;
  try {
    const { timeZone } = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions();
    const usual = Intl.supportedValuesOf("timeZone").find(
      (z) => z.toLowerCase() === value.toLowerCase(),
    );
    return usual ?? timeZone;
  } catch {
    return null;
  }
}

const zone = text(60, "a time zone").transform((v, ctx) => {
  const name = zoneName(v);
  if (name) return name;
  ctx.addIssue({ code: "custom", message: "Not a known time zone. Write one like Asia/Tbilisi" });
  return z.NEVER;
});

const isEmail = (v: string) => z.email().safeParse(v).success;

const website = text(200, "the address of the website").transform((v, ctx) => {
  const url = /^https:\/\/\S+$/i.test(v) && URL.canParse(v) ? new URL(v) : null;
  if (url && url.hostname.includes(".") && !url.username && !url.search && !url.hash)
    return url.href.replace(/\/+$/, "");
  ctx.addIssue({ code: "custom", message: "Write the whole address, starting with https://" });
  return z.NEVER;
});

/** Typed words count whatever their capitals and spaces. */
const typedAs = (phrase: string) =>
  z
    .string({ error: `Type "${phrase}" to confirm` })
    .refine(
      (v) => v.trim().replace(/\s+/g, " ").toLowerCase() === phrase,
      `Type "${phrase}" to confirm`,
    );

// ---------------------------------------------------------------------------------------------------------------------
// Operations

export const killSwitch = spec({
  input: z.object({ on: flag }),
  run: async ({ on }) => {
    await save(`The kill switch was switched ${on ? "on" : "off"}`, () => ({ killSwitch: on }));
    return on ? "Everything is stopped" : "The kill switch is off";
  },
});

/** Without these the sender skips every round, a rehearsal included. */
function sendingBasics(settings: Settings): { sender: string[]; secret: string[] } {
  return {
    sender: senderProblems(settings).map((p) => p.replace(/^Settings: t/, "T")),
    secret: hasSecret()
      ? []
      : [
          "GROWTH_SECRET is not set (at least 16 characters), so unsubscribe links cannot be signed",
        ],
  };
}

/** Only the scheduler calls the sender, and its route answers nobody without this. */
const unscheduled = () =>
  hasCronSecret()
    ? []
    : ["CRON_SECRET is not set (at least 16 characters), so the scheduler cannot call the sender"];

/** What has to be put right before real email may be sent; empty when nothing is missing. */
export async function liveBlockers(settings: Settings): Promise<string[]> {
  const basics = sendingBasics(settings);
  const out = [...basics.sender];
  const { mailboxes, problem } = readMailboxes();
  const deaf = mailboxes.filter((m) => !m.imap).length;
  if (problem) out.push(problem);
  else if (!mailboxes.length)
    out.push("No mailbox to send from is configured: set OUTREACH_MAILBOXES");
  // Every email says that a reply with "unsubscribe" stops it, so the replies have to be read.
  if (deaf)
    out.push(
      `Replies cannot be read in ${plural(deaf, "mailbox", "mailboxes")}: imap is missing in OUTREACH_MAILBOXES`,
    );
  out.push(...basics.secret, ...unscheduled());
  if (await hasDemoData()) out.push("Demo data is loaded: clear it on the Pipeline page");
  if (settings.killSwitch) out.push("The kill switch is on: switch it off first");
  return out;
}

/** What would leave a dry run doing nothing at all; empty when it can start. */
export async function dryRunBlockers(settings: Settings): Promise<string[]> {
  const { sender, secret } = sendingBasics(settings);
  const out = [...sender, ...secret, ...unscheduled()];
  if (await hasDemoData()) out.push("Demo data is loaded: clear it on the Pipeline page");
  if (settings.killSwitch) out.push("The kill switch is on: switch it off first");
  return out;
}

/** What is missing although Go live is not refused for it: without the model's key nothing new is written. */
export async function alsoMissing(): Promise<string[]> {
  const { checks } = await health();
  return checks.some((c) => c.part === "model" && !c.ok)
    ? ["ANTHROPIC_API_KEY is not set, so the agents write nothing new"]
    : [];
}

/** What going live starts, as things stand now. Read only: the dialog shows it before the person says yes. */
export interface GoLivePlan {
  /** Each with how many it may send a day at present, and when its own warm-up began. */
  mailboxes: { address: string; cap: number; since: Date | null }[];
  /** Approved emails of a sequence, and approved answers to people who wrote to us. */
  emails: number;
  answers: number;
  /** How many of both can leave within the next 24 hours, at the most. */
  today: number;
  /** Where the recipients of the approved emails are, the largest first. */
  countries: { name: string; emails: number }[];
  auto: AgentId[];
  named: boolean;
  /** What else keeps email from going out, although Go live is not refused for it. */
  also: string[];
  /**
   * Too many of the week's emails bounced, or null. `accepted`: going live means accepting them. It does only after the
   * sender has paused itself for them; until then the next scheduler call still switches sending off.
   */
  bounces: { sent: number; bounced: number; clearsAt: Date | null; accepted: boolean } | null;
}

export async function goLivePlan(settings: Settings, now = new Date()): Promise<GoLivePlan> {
  const approved = await q<Email>(
    // A follow-up to somebody who was only rehearsed is cancelled when sending goes live, so it is not counted.
    `select * from growth.emails e where direction = 'out' and status = 'approved'
       and not (kind = 'sequence' and exists (select 1 from growth.emails r where r.contact_id = e.contact_id
         and r.direction = 'out' and r.kind = 'sequence' and r.transport = 'dry_run' and r.status = 'sent'))
     order by id`,
  );
  const soon = new Date(now.getTime() + DAY_MS);
  const paused = await pausedWork(settings);
  const countries = new Map<string, number>();
  let answers = 0;
  let due = 0;
  for (const email of approved) {
    const [contact, company] = await Promise.all([
      email.contact_id === null ? null : getContact(email.contact_id),
      email.company_id === null ? null : getCompany(email.company_id),
    ]);
    const name = countryName(contact?.country ?? company?.country);
    countries.set(name, (countries.get(name) ?? 0) + 1);
    if (email.kind === "reply") answers += 1;
    else if (
      (!email.send_after || email.send_after <= soon) &&
      !(company && (await planHold({ email, company }, paused)))
    )
      due += 1;
  }
  let room = 0;
  const mailboxes = [];
  const unread: string[] = [];
  for (const box of readMailboxes().mailboxes) {
    const since = await mailboxStart(box.address);
    const cap = dailyCap(settings, now, since);
    // What it sent in the last 24 hours is not taken off: each of those frees its place again within the next 24, and
    // those of a rehearsal do as soon as sending goes live.
    room += dailyCap(settings, soon, since);
    mailboxes.push({ address: box.address, cap, since });
    // The sender holds every first email back while any mailbox may hold an opt-out nobody reads.
    if (!box.imap)
      unread.push(
        `${box.address} has no imap setting, so its answers are never read and no first email or follow-up is sent`,
      );
  }
  const [bounces, onceLive, trouble, missing] = await Promise.all([
    bouncePause(settings, now),
    bouncePause({ ...settings, sending: { ...settings.sending, mode: "live" } }, now),
    mailboxTrouble(),
    alsoMissing(),
  ]);
  return {
    mailboxes,
    emails: approved.length - answers,
    answers,
    today: answers + Math.min(due, room),
    countries: [...countries]
      .map(([name, emails]) => ({ name, emails }))
      .sort((a, b) => b.emails - a.emails || a.name.localeCompare(b.name, "en")),
    auto: AGENT_IDS.filter(
      (a) => hasAutonomy(a) && settings.agents[a].enabled && settings.agents[a].autonomy === "auto",
    ),
    named: settings.outreach.namedContacts,
    also: [
      ...missing,
      ...unread,
      ...trouble.map((t) => `${t.address} ${TROUBLE_SIDE[t.side]}: ${mailFailure(t.reason)}`),
    ],
    bounces: bounces.over ? { ...bounces, accepted: !onceLive.over } : null,
  };
}

export const LIVE_PHRASE = "send live";
const isLivePhrase = typedAs(LIVE_PHRASE);

export const sendingMode = spec({
  input: z
    .object({ mode: choice(["off", "dry_run", "live"]), typed: z.string().max(100).optional() })
    .superRefine((v, ctx) => {
      if (v.mode === "live" && !isLivePhrase.safeParse(v.typed).success)
        ctx.addIssue({
          code: "custom",
          path: ["typed"],
          message: `Type "${LIVE_PHRASE}" to confirm`,
        });
    }),
  run: async ({ mode }) => {
    if (mode === "dry_run") await refuseWhileStopped();
    const label = statusOf("sending", mode).label;
    let stillMissing: string[] = [];
    let bouncing = false;
    if (mode !== "off") {
      const settings = await getSettings();
      const missing = await (mode === "live" ? liveBlockers : dryRunBlockers)(settings);
      if (missing.length) {
        const refused =
          mode === "live" ? "Sending cannot go live yet" : "A dry run would do nothing yet";
        throw new Refusal(`${refused}. ${missing.join(". ")}.`);
      }
      // A rehearsal needs no mailbox, so say what live sending will still ask for.
      if (mode === "dry_run")
        stillMissing = [...(await liveBlockers(settings)), ...(await alsoMissing())];
      // Seen as it stands now: once the mode is live, the sender takes these bounces as accepted.
      bouncing = mode === "live" && (await bouncePause(settings)).over;
    }
    await save(`Sending mode: ${label.toLowerCase()}`, (s) => {
      // Both can have changed since they were looked at above.
      if (mode !== "off") {
        const { sender } = sendingBasics(s);
        if (s.killSwitch) sender.push("The kill switch is on: switch it off first");
        if (sender.length) throw new Refusal(`Sending was left as it is. ${sender.join(". ")}.`);
      }
      return { sending: { mode } as Settings["sending"] };
    });
    if (mode === "live") {
      const after = await bouncePause(await getSettings());
      if (after.over)
        return `Sending is live, but the next scheduler call switches it off again: ${after.bounced} of ${after.sent} emails bounced in 7 days. Switch it on once more after that to accept them`;
      if (bouncing)
        return "Sending is live. You have accepted the bounces so far: only emails sent from now on count towards the limit";
    }
    return {
      off: "Sending is off",
      dry_run: `Sending is a dry run now: nothing leaves${
        stillMissing.length ? `. Before live sending: ${stillMissing.join(". ")}.` : ""
      }`,
      live: "Sending is live",
    }[mode];
  },
});

export const budget = spec({
  input: z.object({
    seen,
    dailyBudgetUsd: z
      .string({ error: "Write an amount" })
      .trim()
      .regex(/^\d{1,4}(?:\.\d{1,2})?$/, "Write an amount in dollars, such as 25 or 12.50")
      .transform(Number)
      .pipe(z.number().min(1, "At least $1").max(500, "At most $500")),
    timezone: zone,
  }),
  run: async ({ seen, dailyBudgetUsd, timezone }) => {
    await save(`Daily model budget ${usd(dailyBudgetUsd)}, time zone ${timezone}`, (s) => {
      mustMatch(seen, versionOf("budget", s));
      return { dailyBudgetUsd, timezone };
    });
    return "Budget and time zone saved";
  },
});

/** An amount with at most one decimal, in per cent. */
const percentage = z
  .string({ error: "Write a percentage" })
  .trim()
  .regex(/^\d{1,2}(?:\.\d)?$/, "Write a percentage, such as 3 or 2.5")
  .transform(Number)
  .pipe(z.number().min(0.5, "At least 0.5").max(10, "At most 10"));

export const sendingLimits = spec({
  input: z
    .object({
      seen,
      dailyCapPerMailbox: whole(1, 100),
      warmupStartCap: whole(1, 50),
      warmupWeeklyStep: whole(0, 25),
      windowStartHour: whole(0, 23),
      windowEndHour: whole(1, 24),
      weekdaysOnly: flag,
      gapMinutes: whole(1, 240),
      maxPerCompanyDomainPerDay: whole(1, 5),
      bouncePercent: percentage,
      publicBaseUrl: website,
    })
    .superRefine((v, ctx) => {
      if (v.windowEndHour <= v.windowStartHour)
        ctx.addIssue({
          code: "custom",
          path: ["windowEndHour"],
          message: "The last hour has to be after the first",
        });
      if (v.warmupStartCap > v.dailyCapPerMailbox)
        ctx.addIssue({
          code: "custom",
          path: ["warmupStartCap"],
          message: "The first week cannot be above the daily limit",
        });
    }),
  run: async ({ seen, gapMinutes, bouncePercent, ...next }) => {
    await save(
      `Sending limits: up to ${next.dailyCapPerMailbox} a mailbox a day, ${next.warmupStartCap} in the first week, bounce limit ${bouncePercent}%`,
      (s) => {
        mustMatch(seen, versionOf("sending", s));
        return {
          sending: {
            ...next,
            minGapSeconds: gapMinutes * 60,
            pauseAtBounceRate: bouncePercent / 100,
          } as Settings["sending"],
        };
      },
    );
    return "Sending limits saved";
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// The words the agents never use

/** It has no form: an email signs with the company of the Sender tab, the prompts name this one. */
const COMPANY = "the name of the company";

/**
 * Every text of the settings that is quoted to an agent whose writing is checked for these words, by the tab and the
 * label it has on this page. Whoever quotes another one in a prompt adds it here. Left out are the texts that only the
 * chief reads, whose reports are not checked, and those the system itself puts under an email.
 */
export function agentTexts({ facts, segments, marketing, sender }: Settings) {
  const at = (place: string, ...texts: string[]) => texts.map((text) => ({ place, text }));
  return [
    ...at(COMPANY, facts.company),
    ...at("Facts, “What Linwerk is”", facts.oneLiner),
    ...at("Facts, “Where it is”", facts.location),
    ...facts.offers.flatMap((o) => [
      ...at(`Facts, the offer “${o.name}”, “Name”`, o.name),
      ...at(`Facts, the offer “${o.name}”, “What is offered”`, o.pitch),
    ]),
    ...at("Facts, “Approved claims”", ...facts.approvedClaims),
    ...at("Facts, “Technologies Linwerk works in”", ...facts.stack),
    ...at("Facts, “Where a prospect can book a call”", facts.calendarUrl),
    ...segments.flatMap((s) => {
      const field = (label: string) => `Targeting, the segment “${s.name}”, “${label}”`;
      return [
        ...at(field("Name"), s.name),
        ...at(field("Who they are"), s.description),
        ...at(field("What to lead with"), s.angle),
        ...at(field("Job titles to look for"), ...s.titles),
        ...at(field("Signs that they need engineers now"), ...s.signals),
      ];
    }),
    ...marketing.pillars.flatMap((p) => [
      ...at(`Data, report and content, the pillar “${p.name}”, “Name”`, p.name),
      ...at(`Data, report and content, the pillar “${p.name}”, “What it covers”`, p.description),
    ]),
    ...at("Data, report and content, “LinkedIn posts speak for”", marketing.linkedinVoice),
    ...at("Sender, “Name”", sender.name),
    ...at("Sender, “Title”", sender.title),
    ...at("Sender, “Website”", sender.website),
  ];
}

export const wordClashes = (s: Settings) =>
  agentTexts(s).flatMap(({ place, text }) =>
    forbiddenIn(text, s.facts.forbiddenTerms).map((c) => ({ ...c, place })),
  );

/** `patch` puts no word onto the list of words not to use and into a text the agents work from at once. */
function mustNotClash(s: Settings, patch: SettingsPatch): SettingsPatch {
  const before = wordClashes(s);
  // What clashed already, for example through the shell function, does not stand in the way of another change.
  const clash = wordClashes(mergeSettings(s, patch)).find(
    (c) => !before.some((b) => b.term === c.term && b.sentence === c.sentence),
  );
  if (!clash) return patch;
  const { term, place, sentence } = clash;
  if (s.facts.forbiddenTerms.includes(term))
    throw new Refusal(
      `“${term}” is on the list of words the agents never use, under Words and stack, and stands in ${place}. Word this differently, or take the word off that list first.`,
    );
  if (place === COMPANY)
    throw new Refusal(`“${term}” stands in ${place}. Leave the word off this list.`);
  // The quotation comes last and is cut: a message has 400 characters.
  const quoted = sentence.length > 70 ? `${sentence.slice(0, 70)}…` : sentence;
  throw new Refusal(
    `“${term}” stands in ${place}. Change that text first, or leave the word off this list. It says: “${quoted}”`,
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Agents

/** Agents that write to people, or publish, without anybody reading it first when they are on "auto". */
export const OUTWARD: AgentId[] = ["outreach", "inbox", "marketing"];
/** Its reports go to the owners only, so there is nothing to approve and the setting has no effect. */
export const hasAutonomy = (agent: AgentId) => agent !== "chief";
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** What the forms send for "the system's choice"; it is stored as null. */
export const DEFAULT_CHOICE = "default";

/**
 * Companies that reach the fit score and still have the stage "new": they wait for a person to qualify them, because
 * the scout saved them on "review" or because the bar was lowered afterwards. Outreach never writes to them until then.
 */
export async function companiesAwaitingDecision(minFitScore: number): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.companies
     where stage = 'new' and fit_score >= $1 and outreach_stopped_at is null`,
    [minFitScore],
  );
  return row?.n ?? 0;
}

/** The sentence that says so, with a space before it, or nothing when none waits. */
async function awaitingNote(): Promise<string> {
  const n = await companiesAwaitingDecision((await getSettings()).scout.minFitScore);
  return n
    ? ` ${plural(n, "company with a high enough fit score waits", "companies with a high enough fit score wait")} in Pipeline for your decision.`
    : "";
}

/** What was done, and what followed from it when anything did. A message without a second sentence has no full stop. */
const withNote = (done: string, note: string) => (note ? `${done}.${note}` : done);

/**
 * Approved emails that an agent approved by itself. Outreach writes the sequence and the inbox agent the answers, so
 * these are the ones the sender holds back once the agent is on "review" again.
 */
async function approvedByItself(agent: "outreach" | "inbox"): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.emails
     where direction = 'out' and status = 'approved' and approved_by = 'auto' and (kind = 'reply') = $1`,
    [agent === "inbox"],
  );
  return row?.n ?? 0;
}

export const agentSettings = spec({
  input: z.object({
    seen,
    sure,
    agent: choice(AGENT_IDS),
    enabled: flag,
    autonomy: choice(["review", "auto"]).optional(),
    model: text(100, "a model"),
    effort: choice([DEFAULT_CHOICE, ...EFFORTS]),
  }),
  run: async ({ seen, sure, agent, enabled, autonomy, model, effort }) => {
    const { name } = AGENT_LABELS[agent];
    const mode = hasAutonomy(agent) ? autonomy : undefined;
    let takenBack = false;
    await save(
      `${name}: ${[enabled ? "on" : "off", mode, `model ${model}`, `effort ${effort}`].filter(Boolean).join(", ")}`,
      (s) => {
        const now = s.agents[agent];
        mustMatch(seen, agentVersion(agent, s));
        if (mode === "auto" && now.autonomy !== "auto" && OUTWARD.includes(agent))
          mustBeSure(sure, "auto");
        takenBack = mode === "review" && now.autonomy === "auto";
        // One without a price would run without being counted against the budget.
        if (model !== DEFAULT_CHOICE && !Object.hasOwn(s.prices, model))
          throw new Refusal("This model has no price on file. Choose one from the list.");
        return {
          agents: {
            [agent]: {
              enabled,
              autonomy: mode ?? now.autonomy,
              model: model === DEFAULT_CHOICE ? null : model,
              effort: effort === DEFAULT_CHOICE ? null : effort,
            },
          },
        };
      },
    );
    const held =
      takenBack && (agent === "outreach" || agent === "inbox") ? await approvedByItself(agent) : 0;
    if (held)
      return `${name} saved. ${plural(held, "approved email that no person read is", "approved emails that no person read are")} not sent: ${held === 1 ? "it goes" : "they go"} back to waiting for your approval.`;
    if (agent === "scout" && mode === "review")
      return withNote(`${name} saved`, await awaitingNote());
    return `${name} saved`;
  },
});

/** The model and effort of every agent that has none of its own. */
export const defaultModel = spec({
  input: z.object({ seen, model: text(100, "a model"), effort: choice(EFFORTS) }),
  run: async ({ seen, model, effort }) => {
    await save(`Default model ${model}, effort ${effort}`, (s) => {
      mustMatch(seen, versionOf("defaults", s));
      if (!Object.hasOwn(s.prices, model))
        throw new Refusal("This model has no price on file. Choose one from the list.");
      return { model, effort };
    });
    return "Default model saved";
  },
});

export const outreachReview = spec({
  input: z.object({ seen, sure, llmReview: choice(["on", "off"]) }),
  run: async ({ seen, sure, llmReview }) => {
    await save(`Second reading of drafts switched ${llmReview}`, (s) => {
      mustMatch(seen, versionOf("review", s));
      if (llmReview === "off" && s.outreach.llmReview) mustBeSure(sure, "off");
      return { outreach: { llmReview: llmReview === "on" } };
    });
    return llmReview === "on" ? "Drafts are read a second time" : "Drafts are read once only";
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Sender

export const sender = spec({
  input: z.object({
    seen,
    sure,
    name: optionalLine(80),
    title: optionalLine(80),
    company: line(80, "the company's name"),
    postalAddress: optionalText(300).transform((v) =>
      v
        .split("\n")
        .map((l) => l.trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .join("\n"),
    ),
    website,
    aiDisclosure: choice(["auto_only", "always", "never"]),
    commercialLine: optionalLine(200),
  }),
  run: async ({ seen, sure, ...next }) => {
    await save("The sender's details were changed", (s) => {
      mustMatch(seen, versionOf("sender", s));
      if (next.aiDisclosure === "never" && s.sender.aiDisclosure !== "never")
        mustBeSure(sure, "never");
      if (s.sending.mode === "live" && senderProblems({ ...s, sender: next }).length)
        throw new Refusal(
          "Sending is live, so the name and the postal address cannot be empty. Switch sending off first.",
        );
      return mustNotClash(s, { sender: next });
    });
    return "Sender saved";
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Targeting

export const NAMED_PHRASE = "a lawyer has confirmed this";
const isNamedPhrase = typedAs(NAMED_PHRASE);

/** Why an email or a note to a named person is not sent once the switch is off. */
const NAMED_OFF = '"Contacting named people" was switched off in Settings';

/** Unsent emails to named people, by the same test of the address that judgeRecipient uses. */
async function unsentToNamed(): Promise<{ id: number; guard: GuardVerdict | null }[]> {
  const rows = await q<{ id: number; to: string | null; guard: GuardVerdict | null }>(
    `select e.id, coalesce(k.email, e.to_addr) as "to", e.guard from growth.emails e
     left join growth.contacts k on k.id = e.contact_id
     where e.direction = 'out' and e.kind <> 'reply' and e.status in ('draft', 'pending_approval', 'approved')`,
  );
  return rows.filter((r) => r.to && mailboxKind(r.to) === "named");
}

/** What switching named people off withdraws, for the dialog that asks first. */
export async function namedWaiting(): Promise<{ notes: number; emails: number }> {
  const [notes, emails] = await Promise.all([
    one<{ n: number }>(
      `select count(*)::int as n from growth.handoffs where kind = 'linkedin_touch' and status = 'open'`,
    ),
    unsentToNamed(),
  ]);
  return { notes: notes?.n ?? 0, emails: emails.length };
}

/**
 * The switch is how the owners stop all writing to named people, so what already waits goes too: a note a teammate
 * could still copy and send, and an email that somebody could still approve.
 */
async function withdrawNamed(): Promise<{ notes: number; emails: number }> {
  const closed = await q(
    `update growth.handoffs set status = 'dismissed', closed_at = now()
     where kind = 'linkedin_touch' and status = 'open' returning id`,
  );
  let emails = 0;
  for (const email of await unsentToNamed()) {
    const guard: GuardVerdict = {
      ...email.guard,
      ok: false,
      blocks: [NAMED_OFF],
      warnings: email.guard?.warnings ?? [],
    };
    const row = await one(
      `update growth.emails set status = 'blocked', approved_by = null, approved_body = null, guard = $2::jsonb,
         updated_at = now()
       where id = $1 and status in ('draft', 'pending_approval', 'approved') returning id`,
      [email.id, JSON.stringify(guard)],
    );
    if (row) emails += 1;
  }
  return { notes: closed.length, emails };
}

export const namedContacts = spec({
  input: z.object({ on: flag, typed: z.string().max(100).optional() }).superRefine((v, ctx) => {
    if (v.on && !isNamedPhrase.safeParse(v.typed).success)
      ctx.addIssue({
        code: "custom",
        path: ["typed"],
        message: `Type "${NAMED_PHRASE}" to confirm`,
      });
  }),
  run: async ({ on }) => {
    await save(`Contacting named people was switched ${on ? "on" : "off"}`, () => ({
      outreach: { namedContacts: on },
    }));
    if (on) return "Named people may be contacted where the country rules allow it";
    // After the switch is saved, so that no run that starts meanwhile adds to it. What a run already under way still
    // saves cannot leave: approving, sending and marking a note as sent all look at the switch.
    const { notes, emails } = await withdrawNamed();
    const done = [
      ...(notes ? [`${plural(notes, "LinkedIn note", "LinkedIn notes")} closed`] : []),
      ...(emails ? [`${plural(emails, "unsent email", "unsent emails")} set to Blocked`] : []),
    ];
    return `Only general mailboxes are contacted${done.length ? `. ${done.join(" and ")}.` : ""}`;
  },
});

const regionFlags = Object.fromEntries(REGIONS.map((r) => [r, flag])) as Record<
  (typeof REGIONS)[number],
  typeof flag
>;

export const regions = spec({
  input: z.object({ seen, ...regionFlags }),
  run: async ({ seen, ...next }) => {
    const on = REGIONS.filter((r) => next[r]);
    await save(`Regions switched on: ${on.join(", ") || "none"}`, (s) => {
      mustMatch(seen, versionOf("regions", s));
      return { regions: next };
    });
    return on.length ? "Regions saved" : "Every region is off, so nobody is looked for or emailed";
  },
});

/** "4, 6" is a follow-up 4 days after the first email and another one 6 days after that. */
const gaps = optionalText(60).transform((v, ctx) => {
  const parts = v.split(/[\s,;]+/).filter(Boolean);
  const days = parts.map(Number);
  const problem = parts.some((p) => !/^\d{1,3}$/.test(p))
    ? "Write numbers of days, such as 4, 6"
    : days.length > 4
      ? "At most 4 follow-ups"
      : days.some((d) => d < 2 || d > 60)
        ? "Wait between 2 and 60 days before each"
        : null;
  if (!problem) return days;
  ctx.addIssue({ code: "custom", message: problem });
  return z.NEVER;
});

/** The stored form counts every touch from the first email; the form shows the days between them. */
export const gapsOf = (sequenceDays: number[]) =>
  sequenceDays.slice(1).map((d, i) => d - sequenceDays[i]);

export const limits = spec({
  input: z.object({
    seen,
    minFitScore: whole(40, 100),
    maxContactsPerCompany: whole(1, 5),
    gaps,
    draftsPerRun: whole(1, 20),
    runsPerDay: whole(1, 12),
    companiesPerRun: whole(1, 20),
  }),
  run: async ({ seen, gaps, maxContactsPerCompany, draftsPerRun, ...scout }) => {
    const { minFitScore } = scout;
    let lowered = false;
    const sequenceDays = gaps.reduce((days, gap) => [...days, days.at(-1)! + gap], [0]);
    await save(
      `Limits: fit score ${minFitScore}, ${plural(maxContactsPerCompany, "person", "people")} per company, emails on days ${sequenceDays.join(", ")}`,
      (s) => {
        mustMatch(seen, versionOf("limits", s));
        lowered = minFitScore < s.scout.minFitScore;
        return {
          scout,
          outreach: { maxContactsPerCompany, draftsPerRun, sequenceDays },
        };
      },
    );
    return withNote("Limits saved", lowered ? await awaitingNote() : "");
  },
});

const key = z.string({ error: "This item could not be found" }).min(1).max(100);

/** A list with one item changed; the others, and what the form does not show of this one, stay as they are. */
function withItem<T extends { key: string }>(items: T[], key: string, change: (item: T) => T): T[] {
  if (!items.some((i) => i.key === key))
    throw new Refusal("This one no longer exists. Reload the page.");
  return items.map((i) => (i.key === key ? change(i) : i));
}

/** What the activity feed calls an item: the owners know its name and have never seen its key. */
const nameOf = (items: { key: string; name: string }[], key: string) =>
  items.find((i) => i.key === key)?.name ?? key;

/** Two of a kind with one name cannot be told apart in a list. `own` is the key of the one being edited. */
function mustHaveOwnName(
  kind: "segment" | "pillar",
  items: { key: string; name: string }[],
  name: string,
  own?: string,
) {
  const others = items.filter((i) => i.key !== own).map((i) => i.name);
  if (has(others, name)) throw new Refusal(`There is a ${kind} with this name already.`, "name");
}

export const segmentSwitch = spec({
  input: z.object({ key, enabled: flag }),
  run: async ({ key, enabled }) => {
    const name = nameOf((await getSettings()).segments, key);
    await save(`Segment "${name}" switched ${enabled ? "on" : "off"}`, (s) => ({
      segments: withItem(s.segments, key, (i) => ({ ...i, enabled })),
    }));
    return enabled ? "Segment switched on" : "Segment switched off";
  },
});

const segmentRegionFlags = Object.fromEntries(REGIONS.map((r) => [`region_${r}`, flag])) as Record<
  `region_${(typeof REGIONS)[number]}`,
  typeof flag
>;

export const segment = spec({
  input: z.object({
    seen,
    key,
    name: line(80, "a name"),
    offer: choice(["outstaffing", "delivery", "audit"]),
    description: line(800, "who these companies are"),
    angle: line(500, "what to lead with"),
    titles: lines({ min: 1, max: 15, length: 80, empty: "Write at least one job title" }),
    signals: lines({ min: 1, max: 15, length: 200, empty: "Write at least one signal" }),
    ...segmentRegionFlags,
  }),
  run: async ({ seen, key, name, offer, description, angle, titles, signals, ...flags }) => {
    const regions = REGIONS.filter((r) => flags[`region_${r}`]);
    if (!regions.length) throw new Refusal("Choose at least one region for this segment.");
    const next = { name, offer, description, angle, titles, signals, regions };
    await save(`Segment "${name}" was edited`, (s) =>
      mustNotClash(s, {
        segments: withItem(s.segments, key, (i) => {
          mustMatch(seen, itemVersion(i));
          mustHaveOwnName("segment", s.segments, name, key);
          return { ...i, ...next };
        }),
      }),
    );
    return "Segment saved";
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Facts

const MAX_CLAIMS = 60;
const claimText = line(300, "a claim");
/** A stored claim, as the page showed it. It names the row: a position would point elsewhere after another change. */
const claim = z.string({ error: "This claim could not be found" }).min(1).max(2000);

const plain = (s: string) =>
  fold(s)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.]+$/, "");
const has = (list: string[], text: string) => list.some((c) => plain(c) === plain(text));

function mustBeNew(s: Settings, text: string, except?: string) {
  if (
    has(
      s.facts.approvedClaims.filter((c) => c !== except),
      text,
    )
  )
    throw new Refusal("This claim is on the approved list already.");
  if (has(s.facts.unverifiedClaims, text))
    throw new Refusal("This claim is on the unconfirmed list. Confirm it there if it is true.");
}

function mustBeApproved(s: Settings, claim: string) {
  if (!s.facts.approvedClaims.includes(claim))
    throw new Refusal("This claim was changed or removed already.");
}

// A claim is often said a second time: in an offer, in the one-line description, in what a segment leads with. Removing
// it from the list takes it out of none of those, so they are searched and named.

/** A text of the fact sheet or the targeting that the agents read, and where its form is. */
export interface Place {
  label: string;
  href: string;
}

/** Where the texts the agents read still say what `claim` says. `except` is the wording that took its place. */
export function statedElsewhere(settings: Settings, claim: string, except?: string): Place[] {
  const { facts, segments } = settings;
  const about = (anchor: string) => `${links.settingsSection("facts")}#${anchor}`;
  const texts: (Place & { text: string })[] = [
    { label: "the one-line description", href: about("about"), text: facts.oneLiner },
    { label: "the location", href: about("about"), text: `Based in ${facts.location}.` },
    ...facts.offers.map((o) => ({
      label: `the offer “${o.name}”`,
      href: about(`offer-${o.key}`),
      text: o.pitch,
    })),
    ...segments.map((s) => ({
      label: `the segment “${s.name}”`,
      href: `${links.settingsSection("targeting")}#segment-${s.key}`,
      text: s.angle,
    })),
    ...facts.approvedClaims
      .filter((c) => c !== claim && c !== except)
      .map((c) => ({ label: "another approved claim", href: about("claims"), text: c })),
  ];
  const found = texts.filter((t) =>
    t.text.split(/(?<=[.!?])\s+/).some((sentence) => says(sentence, claim)),
  );
  return found
    .filter((t, i) => found.findIndex((u) => u.label === t.label) === i)
    .map(({ label, href }) => ({ label, href }));
}

/** "the offer “A” and the segment “B”". */
const namesOf = (places: Place[]) =>
  new Intl.ListFormat("en-GB").format(places.map((p) => p.label));

/** Reads the list and writes what `change` makes of it, one caller at a time, or one claim would push out another. */
const changeWithdrawn = (change: (list: Withdrawn[]) => Withdrawn[]) =>
  tx(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.withdrawn'))");
    const { rows } = await client.query<{ value: Withdrawn[] }>(
      "select value from growth.kv where key = $1",
      [WITHDRAWN],
    );
    await client.query(
      `insert into growth.kv (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [WITHDRAWN, JSON.stringify(change(rows[0]?.value ?? []))],
    );
  });

const rememberWithdrawn = (next: Withdrawn) =>
  changeWithdrawn((list) => [next, ...list.filter((w) => w.claim !== next.claim)].slice(0, 30));

/** Claims no longer approved that another text still says. One disappears when that text is changed. */
export async function stillStated(
  settings: Settings,
): Promise<{ claim: string; places: Place[] }[]> {
  return (await withdrawnList())
    .filter((w) => !w.settled && !has(settings.facts.approvedClaims, w.claim))
    .map((w) => ({ claim: w.claim, places: statedElsewhere(settings, w.claim, w.replacedBy) }))
    .filter((w) => w.places.length);
}

/** The owner has looked and the texts are right as they are. What is published is accepted piece by piece. */
export const dismissWithdrawn = spec({
  input: z.object({ claim }),
  run: async ({ claim }) => {
    await changeWithdrawn((list) =>
      list.map((w) => (w.claim === claim ? { ...w, settled: true } : w)),
    );
    return "Taken off this list";
  },
});

/**
 * Checks every email that waits, approved or not, against the rules in force now, and blocks those that no longer
 * pass: a draft carries the verdict of the day it was written, and the sender does not read the words again.
 */
export async function recheckWaiting(): Promise<{ blocked: number }> {
  const settings = await getSettings();
  const waiting = await q<Email>(
    `select * from growth.emails where direction = 'out' and status in ('pending_approval', 'approved') order by id`,
  );
  let blocked = 0;
  for (const email of waiting) {
    const [contact, company] = await Promise.all([
      email.contact_id === null ? null : getContact(email.contact_id),
      email.company_id === null ? null : getCompany(email.company_id),
    ]);
    if (!contact || !company) continue;
    const verdict = await judgeStoredCopy(email, { contact, company }, settings);
    if (verdict.ok) continue;
    // Only the text that was read: an edit made meanwhile has been checked with the new rules already.
    const row = await one(
      `update growth.emails set status = 'blocked', approved_by = null, approved_body = null, guard = $2::jsonb,
         updated_at = now()
       where id = $1 and status in ('pending_approval', 'approved') and subject = $3 and body_text = $4
       returning id`,
      [email.id, JSON.stringify({ ...email.guard, ...verdict }), email.subject, email.body_text],
    );
    if (row) blocked += 1;
  }
  if (blocked)
    await logEvent(
      "email.blocked",
      `${plural(blocked, "waiting email no longer passes", "waiting emails no longer pass")} the checks after a change in Settings`,
      { agent: "outreach" },
    );
  return { blocked };
}

export const addClaim = spec({
  input: z.object({ text: claimText }),
  run: async ({ text }) => {
    await save(`Approved claim added: ${text}`, (s) => {
      mustBeNew(s, text);
      if (s.facts.approvedClaims.length >= MAX_CLAIMS)
        throw new Refusal(`At most ${MAX_CLAIMS} approved claims. Remove one first.`);
      return mustNotClash(s, {
        facts: { approvedClaims: [...s.facts.approvedClaims, text] },
      });
    });
    return "Claim added. The agents may state it from now on";
  },
});

/** What is out already and says something the fact sheet does not carry, for the message after a change to it. */
async function alreadyOut(): Promise<string> {
  const stated = await publishedStating((await getSettings()).facts);
  if (!stated.length) return "";
  const named = stated.slice(0, 3).map((p) => `“${p.title}”`);
  if (stated.length > named.length) named.push(`${stated.length - named.length} more`);
  return ` ${plural(stated.length, "published piece says", "published pieces say")} something the fact sheet does not carry: ${new Intl.ListFormat("en-GB").format(named)}. Nothing is taken down by itself: edit, take down or accept each under Published on this page.`;
}

/** Changes the fact sheet and then holds every email that waits, and everything published, against it. */
async function narrow(
  note: string,
  patch: (s: Settings) => SettingsPatch,
  withdrawn?: Withdrawn,
): Promise<string> {
  await save(note, patch);
  if (withdrawn) await rememberWithdrawn(withdrawn);
  const { blocked } = await recheckWaiting();
  const emails = blocked
    ? ` ${plural(blocked, "waiting email no longer passes", "waiting emails no longer pass")} the checks and ${blocked === 1 ? "is" : "are"} now Blocked.`
    : "";
  return `${emails}${await alreadyOut()}`;
}

/** A person has looked at a published piece and it stays as it is. That holds for what they were shown, and no more. */
export const acceptClaims = spec({
  input: z.object({ id, mark: z.string().max(40) }),
  run: async ({ id, mark }) => {
    const item = await getContent(id);
    if (item?.status !== "published") throw new Refusal("This piece is not published any more.");
    const stated = await statedBy(item, (await getSettings()).facts);
    if (!stated) return "Nothing on it waits for you any more";
    if (stated.mark !== mark)
      throw new Refusal(
        "The piece or the fact sheet has changed since this page was opened. Read what it says now, then decide.",
      );
    await acceptStated(stated);
    await logEvent("content.claims_accepted", `Left published as it is: "${item.title}"`, {
      refType: "content",
      refId: id,
    });
    return "Accepted. You are asked again if the piece or what it claims changes";
  },
});

export const editClaim = spec({
  input: z.object({ claim, text: claimText }),
  run: async ({ claim, text }) => {
    // A full stop or a capital changes nothing that another text could still say.
    const same = plain(claim) === plain(text);
    const note = await narrow(
      `Approved claim changed: ${text}`,
      (s) => {
        mustBeApproved(s, claim);
        mustBeNew(s, text, claim);
        return mustNotClash(s, {
          facts: { approvedClaims: s.facts.approvedClaims.map((c) => (c === claim ? text : c)) },
        });
      },
      same ? undefined : { claim, replacedBy: text },
    );
    if (same) return withNote("Claim saved", note);
    const places = statedElsewhere(await getSettings(), claim, text);
    const again = places.length
      ? ` The old wording is still said in ${namesOf(places)}. Change it there too.`
      : "";
    return withNote("Claim saved", `${note}${again}`);
  },
});

export const removeClaim = spec({
  input: z.object({ claim }),
  run: async ({ claim }) => {
    const note = await narrow(
      `Approved claim removed: ${claim}`,
      (s) => {
        mustBeApproved(s, claim);
        return { facts: { approvedClaims: s.facts.approvedClaims.filter((c) => c !== claim) } };
      },
      { claim },
    );
    const places = statedElsewhere(await getSettings(), claim);
    // The same can be said in words that share none with the claim, so silence about a piece is no all-clear.
    const read = (await allPublished(1)).length
      ? " Published pieces are searched for it, but not for every wording: read them if in doubt."
      : "";
    return places.length
      ? `Removed from the approved list.${note} The same is still said in ${namesOf(places)}. Change it there, or the agents go on saying it.${read}`
      : `Removed from the approved list.${note} The agents also read the offers, the one-line description and the segments: check them if in doubt.${read}`;
  },
});

export const confirmClaim = spec({
  input: z.object({ claim }),
  run: async ({ claim }) => {
    await save(`Claim confirmed: ${claim}`, (s) => {
      const { approvedClaims, unverifiedClaims } = s.facts;
      if (!unverifiedClaims.includes(claim))
        throw new Refusal("This claim is no longer on the unconfirmed list.");
      return mustNotClash(s, {
        facts: {
          approvedClaims: has(approvedClaims, claim) ? approvedClaims : [...approvedClaims, claim],
          unverifiedClaims: unverifiedClaims.filter((c) => c !== claim),
        },
      });
    });
    return "Claim confirmed. The agents may state it from now on";
  },
});

export const offer = spec({
  input: z.object({ seen, key, name: line(80, "a name"), pitch: line(600, "what is offered") }),
  run: async ({ seen, key, ...next }) => {
    const note = await narrow(`The offer "${next.name}" was edited`, (s) =>
      mustNotClash(s, {
        facts: {
          offers: withItem(s.facts.offers, key, (o) => {
            mustMatch(seen, itemVersion(o));
            return { ...o, ...next };
          }),
        },
      }),
    );
    return withNote("Offer saved", note);
  },
});

export const about = spec({
  input: z.object({
    seen,
    oneLiner: line(300, "what the company is, in one or two sentences"),
    location: line(100, "where the company is"),
  }),
  run: async ({ seen, ...next }) => {
    const note = await narrow("The description of the company was changed", (s) => {
      mustMatch(seen, versionOf("about", s));
      return mustNotClash(s, { facts: next });
    });
    return withNote("Description saved", note);
  },
});

export const vocabulary = spec({
  input: z.object({
    seen,
    forbiddenTerms: lines({ min: 0, max: 60, length: 60, empty: "" }),
    stack: lines({
      min: 1,
      max: 20,
      length: 120,
      empty: "Write at least one line about the stack",
    }),
  }),
  run: async ({ seen, ...next }) => {
    const note = await narrow("The words not to use and the stack were changed", (s) => {
      mustMatch(seen, versionOf("words", s));
      return mustNotClash(s, { facts: next });
    });
    return withNote("Words and stack saved", note);
  },
});

/** A booking link may carry a query, as calendar services write them. Empty means there is none. */
const bookingLink = optionalText(300).transform((v, ctx) => {
  if (!v) return "";
  const url = /^https:\/\/\S+$/i.test(v) && URL.canParse(v) ? new URL(v) : null;
  if (url && url.hostname.includes(".") && !url.username) return v;
  ctx.addIssue({ code: "custom", message: "Write the whole address, starting with https://" });
  return z.NEVER;
});

export const booking = spec({
  input: z.object({ seen, calendarUrl: bookingLink }),
  run: async ({ seen, calendarUrl }) => {
    const note = await narrow(
      calendarUrl ? "The booking link was changed" : "The booking link was removed",
      (s) => {
        mustMatch(seen, versionOf("booking", s));
        return mustNotClash(s, { facts: { calendarUrl } });
      },
    );
    return withNote(calendarUrl ? "Booking link saved" : "There is no booking link now", note);
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Data, content and the report

export const retention = spec({
  input: z.object({
    seen,
    neverContactedDays: whole(1, 365),
    // Unsubscribe links are checked against the stored address and must work for 60 days.
    noResponseDays: whole(60, 1095),
    answeredDays: whole(90, 1825),
    traceDays: whole(7, 365),
  }),
  run: async ({ seen, ...next }) => {
    await save(
      `Details are kept ${plural(next.neverContactedDays, "day", "days")} (never written to), ${plural(next.noResponseDays, "day", "days")} (no answer) and ${plural(next.answeredDays, "day", "days")} (answered); agents' work records ${plural(next.traceDays, "day", "days")}`,
      (s) => {
        mustMatch(seen, versionOf("retention", s));
        return { retention: next };
      },
    );
    return "Periods saved";
  },
});

export const marketing = spec({
  input: z.object({
    seen,
    blogPerWeek: whole(0, 7),
    linkedinPerWeek: whole(0, 7),
    linkedinVoice: line(200, "who the posts speak for"),
  }),
  run: async ({ seen, ...next }) => {
    await save(
      `Per week: ${plural(next.blogPerWeek, "article", "articles")}, ${plural(next.linkedinPerWeek, "post", "posts")}`,
      (s) => {
        mustMatch(seen, versionOf("marketing", s));
        return mustNotClash(s, { marketing: next });
      },
    );
    return "Content plan saved";
  },
});

const MAX_PILLARS = 8;
const pillarFields = {
  name: line(100, "a name"),
  description: line(600, "what it covers"),
};

export const pillar = spec({
  input: z.object({ seen, key, ...pillarFields }),
  run: async ({ seen, key, ...next }) => {
    await save(`Content pillar "${next.name}" was edited`, (s) =>
      mustNotClash(s, {
        marketing: {
          pillars: withItem(s.marketing.pillars, key, (i) => {
            mustMatch(seen, itemVersion(i));
            mustHaveOwnName("pillar", s.marketing.pillars, next.name, key);
            return { ...i, ...next };
          }),
        },
      }),
    );
    return "Pillar saved";
  },
});

export const addPillar = spec({
  input: z.object(pillarFields),
  run: async (next) => {
    await save(`Content pillar "${next.name}" was added`, (s) => {
      const { pillars } = s.marketing;
      if (pillars.length >= MAX_PILLARS)
        throw new Refusal(`At most ${MAX_PILLARS} pillars. Remove one first.`);
      mustHaveOwnName("pillar", pillars, next.name);
      // Articles keep the key of their pillar, so a new one never takes a key that is in use.
      const base =
        next.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || "pillar";
      let free = base;
      for (let n = 2; pillars.some((p) => p.key === free); n++) free = `${base}-${n}`;
      return mustNotClash(s, {
        marketing: { pillars: [...pillars, { key: free, ...next }] },
      });
    });
    return "Pillar added";
  },
});

export const removePillar = spec({
  input: z.object({ key }),
  run: async ({ key }) => {
    const name = nameOf((await getSettings()).marketing.pillars, key);
    await save(`Content pillar "${name}" was removed`, (s) => {
      const { pillars } = s.marketing;
      const left = pillars.filter((p) => p.key !== key);
      if (left.length === pillars.length) throw new Refusal("This pillar was removed already.");
      if (!left.length) throw new Refusal("The marketing agent needs at least one pillar.");
      return { marketing: { pillars: left } };
    });
    return "Pillar removed";
  },
});

export const report = spec({
  input: z.object({
    seen,
    hour: whole(0, 23),
    email: flag,
    recipients: lines({
      min: 0,
      max: 10,
      length: 200,
      empty: "",
      check: (v) => (isEmail(v) ? null : `"${v}" is not an email address`),
    }),
  }),
  run: async ({ seen, ...next }) => {
    await save(
      `Morning report at ${String(next.hour).padStart(2, "0")}:00, email ${next.email ? "on" : "off"}`,
      (s) => {
        mustMatch(seen, versionOf("report", s));
        return { report: next };
      },
    );
    return "Report settings saved";
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Health

const STEP_NAMES: Record<keyof TickReport["steps"], string> = {
  setup: "Getting ready",
  recover: "Clearing up runs that were cut off",
  inbox: "Reading the mailboxes",
  send: "Sending",
  publish: "Publishing",
  retention: "The daily clean-up",
  comeBacks: "Bringing back people who asked for later",
  alerts: "Telling the team what stands still",
  plan: "Planning the agents' work",
  run: "Running the agents",
  report: "Finishing the morning report",
  leftovers: "Handing over what was left",
};

export interface HealthView {
  health: Health;
  tick: {
    at: Date;
    ms: number;
    late: boolean;
    /** Why it did nothing, or why work was left waiting. */
    stopped: string | null;
    held: string | null;
    /** Why no email went out, when none was attempted. */
    sendSkipped: string | null;
    /** The steps that failed, in words. What went wrong is in the server log: an error can quote a host or a user. */
    failed: string[];
    unreadMailboxes: number;
  } | null;
  /** Why no agent can run now, or null. */
  standstill: string | null;
  next: { agent: AgentId; enabled: boolean; kind: string | null; at: Date | null }[];
  /** Today's model budget is used up: nothing new starts before this. */
  heldUntil: Date | null;
}

/** Every sentence that comes from elsewhere goes through explain(), which takes the values of secrets out. */
const clean = (s: string | null | undefined) => (s ? explain(new Refusal(s)) : null);

/** A tick that could not start quotes the database's own error, which is for the log. */
const whyStopped = (s: string | null) =>
  s?.startsWith("The tick could not start")
    ? "It could not start. The server log has the error"
    : clean(s);

export async function healthView(settings: Settings, now = new Date()): Promise<HealthView> {
  const [parts, tick, stopped, budget] = await Promise.all([
    health(),
    lastTick(),
    standstill(settings),
    budgetState(),
  ]);
  const slots = schedulePreview(settings, now);
  const steps = tick?.steps ?? {};
  return {
    health: parts,
    tick: tick && {
      at: new Date(tick.finishedAt),
      ms: tick.ms,
      late: tickIsLate(tick, now),
      stopped: whyStopped(tick.stopped),
      held: clean(tick.held),
      sendSkipped: clean(steps.send?.result?.skipped),
      failed: (Object.keys(STEP_NAMES) as (keyof typeof STEP_NAMES)[])
        .filter((s) => steps[s]?.error)
        .map((s) => STEP_NAMES[s]),
      unreadMailboxes: steps.inbox?.result?.errors.length ?? 0,
    },
    standstill: clean(stopped),
    heldUntil: budget.usedUp ? budget.resetsAt : null,
    next: AGENT_IDS.map((agent) => ({
      agent,
      enabled: settings.agents[agent].enabled,
      kind: slots[agent]?.kind ?? null,
      at: slots[agent]?.at ?? null,
    })),
  };
}
