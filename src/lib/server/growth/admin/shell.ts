import "server-only";
import { cache } from "react";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import type { SectionKey } from "@/lib/admin/links";
import { hasDatabase } from "../../db";
import { hasDemoData } from "../demo";
import { pending, type Pending } from "../store/metrics";
import { getSettings } from "../store/settings";
import { countUnread } from "./messages";

/** The settings, read once per request however many components ask. */
export const panelSettings: () => Promise<Settings> = cache(getSettings);

/** What waits for a person, read once per request. */
export const panelPending: () => Promise<Pending> = cache(pending);

/** How a mailbox in mailboxTrouble() is in trouble: one that can neither send nor be read is in that list twice. */
export const TROUBLE_SIDE = { send: "cannot send", read: "cannot be read" } as const;

export interface PanelState {
  /** missing: DATABASE_URL is not set. down: it is set, but the database does not answer. */
  database: "ok" | "missing" | "down";
  timezone: string;
  /** When this was read, in milliseconds: the first "now" of every relative time on the page. */
  readAt: number;
  killSwitch: boolean;
  sendingMode: Settings["sending"]["mode"];
  demo: boolean;
  /** What waits for a person, per section, for the menu. */
  waiting: Partial<Record<SectionKey, number>>;
}

const closed = (database: "missing" | "down"): PanelState => ({
  database,
  timezone: DEFAULT_SETTINGS.timezone,
  readAt: Date.now(),
  killSwitch: false,
  sendingMode: "off",
  demo: false,
  waiting: {},
});

/** What the frame around every page shows. Never throws: without a database the panel says so instead of a page. */
export async function panelState(): Promise<PanelState> {
  if (!hasDatabase()) return closed("missing");
  try {
    const [settings, p, demo, unread] = await Promise.all([
      panelSettings(),
      panelPending(),
      hasDemoData(),
      countUnread(),
    ]);
    return {
      database: "ok",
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
        messages: unread,
      },
    };
  } catch (err) {
    console.error("[admin] the database could not be read", err);
    return closed("down");
  }
}
