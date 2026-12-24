import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { choice, flag, optionalText, text } from "@/lib/admin/fields";
import { plural, usd } from "@/lib/admin/format";
import { statusOf } from "@/lib/admin/status";
import { senderProblems } from "@/lib/growth/compliance";
import { AGENT_LABELS, type Pillar, type Segment, type Settings } from "@/lib/growth/settings";
import { AGENT_IDS, REGIONS, type AgentId } from "@/lib/growth/types";
import { hasDemoData } from "../demo";
import { readMailboxes } from "../mail/mailboxes";
import { hasSecret } from "../mail/unsubscribe";
import { lastTick, schedulePreview, type TickReport } from "../orchestrator/api";
import { health, type Health } from "../orchestrator/health";
import { standstill } from "../orchestrator/runner";
import { acquireLease, logEvent, releaseLease } from "../store/runs";
import { getSettings, isKilled, saveSettings, type SettingsPatch } from "../store/settings";
import { explain, Refusal, refuseWhileStopped, type ActionSpec } from "./perform";
import { tickIsLate } from "./scheduler";

/* What the settings screen changes. Each form is one ActionSpec below: its schema, and a save that touches only the
   keys the form shows. The page's actions.ts wraps them with the sign-in check. */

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
export const itemVersion = (item: Segment | Pillar) => fingerprint(item);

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

const LEASE = "settings";

/** saveSettings reads and then writes: two saves at the same moment would lose one of them, so they take turns. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; !(await acquireLease(LEASE, 15)); attempt++) {
    if (attempt === 20) throw new Refusal("Another change is being saved. Try again in a moment.");
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    return await work();
  } finally {
    await releaseLease(LEASE);
  }
}

/** Reads the settings in force, saves what `patch` makes of them, and notes it in the activity feed. */
async function save(
  note: string,
  patch: (s: Settings) => SettingsPatch | Promise<SettingsPatch>,
): Promise<void> {
  await inTurn(async () => saveSettings(await patch(await getSettings())));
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
    if (on) {
      // At once, without waiting for a turn. A save that was under way may still write over it, so look again after.
      await saveSettings({ killSwitch: true });
      await inTurn(async () => {
        if (!(await isKilled())) await saveSettings({ killSwitch: true });
      }).catch((err) => console.error("[admin] the kill switch could not be checked", err));
      await logEvent("settings.changed", "The kill switch was switched on");
      return "Everything is stopped";
    }
    await save("The kill switch was switched off", () => ({ killSwitch: false }));
    return "The kill switch is off";
  },
});

/** What has to be put right before real email may be sent; empty when nothing is missing. */
export async function liveBlockers(settings: Settings): Promise<string[]> {
  const out = senderProblems(settings).map((p) => p.replace(/^Settings: t/, "T"));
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
  if (!hasSecret())
    out.push(
      "GROWTH_SECRET is not set (at least 16 characters), so unsubscribe links cannot be signed",
    );
  if (await hasDemoData()) out.push("Demo data is loaded: clear it on the Pipeline page");
  if (settings.killSwitch) out.push("The kill switch is on: switch it off first");
  return out;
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
    await save(`Sending mode: ${label.toLowerCase()}`, async (s) => {
      if (mode === "live") {
        const missing = await liveBlockers(s);
        if (missing.length) throw new Refusal(`Sending cannot go live yet. ${missing.join(". ")}.`);
      }
      return { sending: { mode } };
    });
    return {
      off: "Sending is off",
      dry_run: "Sending is a dry run now: nothing leaves",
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

// ---------------------------------------------------------------------------------------------------------------------
// Agents

/** Agents that write to people, or publish, without anybody reading it first when they are on "auto". */
export const OUTWARD: AgentId[] = ["outreach", "inbox", "marketing"];
/** Its reports go to the owners only, so there is nothing to approve and the setting has no effect. */
export const hasAutonomy = (agent: AgentId) => agent !== "chief";
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** What the forms send for "the system's choice"; it is stored as null. */
export const DEFAULT_CHOICE = "default";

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
    await save(
      `${name}: ${[enabled ? "on" : "off", mode, `model ${model}`, `effort ${effort}`].filter(Boolean).join(", ")}`,
      (s) => {
        const now = s.agents[agent];
        mustMatch(seen, agentVersion(agent, s));
        if (mode === "auto" && now.autonomy !== "auto" && OUTWARD.includes(agent))
          mustBeSure(sure, "auto");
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
    return `${name} saved`;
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
      return { sender: next };
    });
    return "Sender saved";
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// Targeting

export const NAMED_PHRASE = "a lawyer has confirmed this";
const isNamedPhrase = typedAs(NAMED_PHRASE);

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
    return on
      ? "Named people may be contacted where the country rules allow it"
      : "Only general mailboxes are contacted";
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
  }),
  run: async ({ seen, gaps, minFitScore, runsPerDay, maxContactsPerCompany, draftsPerRun }) => {
    const sequenceDays = gaps.reduce((days, gap) => [...days, days.at(-1)! + gap], [0]);
    await save(
      `Limits: fit score ${minFitScore}, ${plural(maxContactsPerCompany, "person", "people")} per company, emails on days ${sequenceDays.join(", ")}`,
      (s) => {
        mustMatch(seen, versionOf("limits", s));
        return {
          scout: { minFitScore, runsPerDay },
          outreach: { maxContactsPerCompany, draftsPerRun, sequenceDays },
        };
      },
    );
    return "Limits saved";
  },
});

const key = z.string({ error: "This item could not be found" }).min(1).max(100);

/** A list with one item changed; the others, and what the form does not show of this one, stay as they are. */
function withItem<T extends { key: string }>(items: T[], key: string, change: (item: T) => T): T[] {
  if (!items.some((i) => i.key === key))
    throw new Refusal("This one no longer exists. Reload the page.");
  return items.map((i) => (i.key === key ? change(i) : i));
}

export const segmentSwitch = spec({
  input: z.object({ key, enabled: flag }),
  run: async ({ key, enabled }) => {
    await save(`Segment "${key}" switched ${enabled ? "on" : "off"}`, (s) => ({
      segments: withItem(s.segments, key, (i) => ({ ...i, enabled })),
    }));
    return enabled ? "Segment switched on" : "Segment switched off";
  },
});

export const segment = spec({
  input: z.object({
    seen,
    key,
    name: line(80, "a name"),
    offer: choice(["outstaffing", "delivery", "audit"]),
    description: line(800, "who these companies are"),
    angle: line(500, "what to lead with"),
    titles: lines({ min: 1, max: 15, length: 80, empty: "Write at least one job title" }),
  }),
  run: async ({ seen, key, ...next }) => {
    await save(`Segment "${next.name}" was edited`, (s) => ({
      segments: withItem(s.segments, key, (i) => {
        mustMatch(seen, itemVersion(i));
        return { ...i, ...next };
      }),
    }));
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
  s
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

export const addClaim = spec({
  input: z.object({ text: claimText }),
  run: async ({ text }) => {
    await save(`Approved claim added: ${text}`, (s) => {
      mustBeNew(s, text);
      if (s.facts.approvedClaims.length >= MAX_CLAIMS)
        throw new Refusal(`At most ${MAX_CLAIMS} approved claims. Remove one first.`);
      return { facts: { approvedClaims: [...s.facts.approvedClaims, text] } };
    });
    return "Claim added. The agents may state it from now on";
  },
});

export const editClaim = spec({
  input: z.object({ claim, text: claimText }),
  run: async ({ claim, text }) => {
    await save(`Approved claim changed: ${text}`, (s) => {
      mustBeApproved(s, claim);
      mustBeNew(s, text, claim);
      return {
        facts: { approvedClaims: s.facts.approvedClaims.map((c) => (c === claim ? text : c)) },
      };
    });
    return "Claim saved";
  },
});

export const removeClaim = spec({
  input: z.object({ claim }),
  run: async ({ claim }) => {
    await save(`Approved claim removed: ${claim}`, (s) => {
      mustBeApproved(s, claim);
      return { facts: { approvedClaims: s.facts.approvedClaims.filter((c) => c !== claim) } };
    });
    return "Claim removed. The agents no longer state it";
  },
});

export const confirmClaim = spec({
  input: z.object({ claim }),
  run: async ({ claim }) => {
    await save(`Claim confirmed: ${claim}`, (s) => {
      const { approvedClaims, unverifiedClaims } = s.facts;
      if (!unverifiedClaims.includes(claim))
        throw new Refusal("This claim is no longer on the unconfirmed list.");
      return {
        facts: {
          approvedClaims: has(approvedClaims, claim) ? approvedClaims : [...approvedClaims, claim],
          unverifiedClaims: unverifiedClaims.filter((c) => c !== claim),
        },
      };
    });
    return "Claim confirmed. The agents may state it from now on";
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
  }),
  run: async ({ seen, ...next }) => {
    await save(
      `Details are kept ${plural(next.neverContactedDays, "day", "days")} (never written to) and ${plural(next.noResponseDays, "day", "days")} (no answer)`,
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
        return { marketing: next };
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
    await save(`Content pillar "${next.name}" was edited`, (s) => ({
      marketing: {
        pillars: withItem(s.marketing.pillars, key, (i) => {
          mustMatch(seen, itemVersion(i));
          return { ...i, ...next };
        }),
      },
    }));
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
      if (
        has(
          pillars.map((p) => p.name),
          next.name,
        )
      )
        throw new Refusal("There is a pillar with this name already.");
      // Articles keep the key of their pillar, so a new one never takes a key that is in use.
      const base =
        next.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || "pillar";
      let free = base;
      for (let n = 2; pillars.some((p) => p.key === free); n++) free = `${base}-${n}`;
      return { marketing: { pillars: [...pillars, { key: free, ...next }] } };
    });
    return "Pillar added";
  },
});

export const removePillar = spec({
  input: z.object({ key }),
  run: async ({ key }) => {
    await save(`Content pillar "${key}" was removed`, (s) => {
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
  plan: "Planning the agents' work",
  run: "Running the agents",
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
}

/** Every sentence that comes from elsewhere goes through explain(), which takes the values of secrets out. */
const clean = (s: string | null | undefined) => (s ? explain(new Refusal(s)) : null);

/** A tick that could not start quotes the database's own error, which is for the log. */
const whyStopped = (s: string | null) =>
  s?.startsWith("The tick could not start")
    ? "It could not start. The server log has the error"
    : clean(s);

export async function healthView(settings: Settings, now = new Date()): Promise<HealthView> {
  const [parts, tick, stopped] = await Promise.all([health(), lastTick(), standstill(settings)]);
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
    next: AGENT_IDS.map((agent) => ({
      agent,
      enabled: settings.agents[agent].enabled,
      kind: slots[agent]?.kind ?? null,
      at: slots[agent]?.at ?? null,
    })),
  };
}
