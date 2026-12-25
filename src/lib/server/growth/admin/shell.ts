import "server-only";
import { cache } from "react";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import type { SectionKey } from "@/lib/admin/links";
import { hasDatabase } from "../../db";
import { countUnread } from "../../messages";
import { inTime } from "../db";
import { hasDemoData } from "../demo";
import { pending, type Pending } from "../store/metrics";
import { getSettings } from "../store/settings";
import { logFailure } from "../redact";

/** The settings, read once per request however many components ask. */
export const panelSettings: () => Promise<Settings> = cache(getSettings);

/** What waits for a person, read once per request. */
export const panelPending: () => Promise<Pending> = cache(pending);

/** How a mailbox in mailboxTrouble() is in trouble: one that can neither send nor be read is in that list twice. */
export const TROUBLE_SIDE = { send: "cannot send", read: "cannot be read" } as const;

export interface PanelState {
  /** missing: DATABASE_URL is not set. down: it is set, but the database does not answer. */
  database: "ok" | "missing" | "down";
  /**
   * down: the website's tables can be read, but the growth system's cannot. The parts of the panel that need only the
   * website's work as usual. What is said here about the growth system is then a default and must not be shown.
   */
  growth: "ok" | "down";
  timezone: string;
  /** When this was read, in milliseconds: the first "now" of every relative time on the page. */
  readAt: number;
  killSwitch: boolean;
  sendingMode: Settings["sending"]["mode"];
  demo: boolean;
  /** What waits for a person, per section, for the menu. */
  waiting: Partial<Record<SectionKey, number>>;
}

/** What is said while the growth system's tables cannot be read. */
const withoutGrowth = (database: PanelState["database"]): PanelState => ({
  database,
  growth: "down",
  timezone: DEFAULT_SETTINGS.timezone,
  readAt: Date.now(),
  killSwitch: false,
  sendingMode: "off",
  demo: false,
  waiting: {},
});

/**
 * What the frame around every page shows. Never throws: without a database the panel says so instead of a page. A fault
 * in the growth system's tables alone does not close it: messages from the website still have to be answered.
 */
export async function panelState(): Promise<PanelState> {
  if (!hasDatabase()) return withoutGrowth("missing");
  let messages: number;
  try {
    messages = await countUnread();
  } catch (err) {
    logFailure("[admin] the database could not be read", err);
    return withoutGrowth("down");
  }
  try {
    const [settings, p, demo] = await inTime(
      Promise.all([panelSettings(), panelPending(), hasDemoData()]),
    );
    return {
      database: "ok",
      growth: "ok",
      timezone: settings.timezone,
      readAt: Date.now(),
      killSwitch: settings.killSwitch,
      sendingMode: settings.sending.mode,
      demo,
      waiting: {
        outreach: p.emails,
        inbox: p.handoffs,
        content: p.content,
        learning: p.lessons + p.playbooks + p.experiments,
        messages,
      },
    };
  } catch (err) {
    logFailure("[admin] the growth system's data could not be read", err);
    return { ...withoutGrowth("ok"), waiting: { messages } };
  }
}
