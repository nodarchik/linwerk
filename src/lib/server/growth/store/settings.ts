import "server-only";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import { one, q } from "../db";

/** A partial copy of the settings: only the fields to change. */
export type SettingsPatch = {
  [K in keyof Settings]?: Settings[K] extends object ? Partial<Settings[K]> : Settings[K];
};

const KEY = "main";

/** The saved overrides, without the defaults. */
async function stored(): Promise<Record<string, unknown>> {
  const row = await one<{ value: Record<string, unknown> }>(
    "select value from growth.settings where key = $1",
    [KEY],
  );
  return row?.value ?? {};
}

/** The settings in force: the defaults with the saved changes laid over them. */
export async function getSettings(): Promise<Settings> {
  return mergeSettings(DEFAULT_SETTINGS, await stored());
}

/** Saves changes and returns the settings in force. Only what differs from the stored copy is written. */
export async function saveSettings(patch: SettingsPatch): Promise<Settings> {
  const next = mergeSettings(await stored(), patch as Record<string, unknown>);
  await q(
    `insert into growth.settings (key, value) values ($1, $2::jsonb)
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [KEY, JSON.stringify(next)],
  );
  return mergeSettings(DEFAULT_SETTINGS, next);
}

/** Whether everything is stopped. Read on its own because the agent loop checks it between turns. */
export async function isKilled(): Promise<boolean> {
  const row = await one<{ k: boolean | null }>(
    "select (value->>'killSwitch')::boolean as k from growth.settings where key = $1",
    [KEY],
  );
  return row?.k === true;
}
