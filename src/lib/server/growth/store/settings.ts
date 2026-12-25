import "server-only";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import { one, tx } from "../db";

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

/**
 * Saves changes and returns the settings in force. Only what differs from the stored copy is written. Saves run one
 * after another, whoever makes them: the panel, the automatic pause and the kill switch write the same row, and a save
 * that began from an older copy would undo the one before it. A change that depends on a present value is given as a
 * function, which sees the settings as the save finds them.
 */
export function saveSettings(
  patch: SettingsPatch | ((current: Settings) => SettingsPatch),
): Promise<Settings> {
  return tx(async (client) => {
    // An advisory lock and not a row lock: before the first save there is no row to lock.
    await client.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.settings'))");
    const { rows } = await client.query<{ value: Record<string, unknown> }>(
      "select value from growth.settings where key = $1",
      [KEY],
    );
    const before = rows[0]?.value ?? {};
    const change =
      typeof patch === "function" ? patch(mergeSettings(DEFAULT_SETTINGS, before)) : patch;
    const next = mergeSettings(before, change as Record<string, unknown>);
    await client.query(
      `insert into growth.settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [KEY, JSON.stringify(next)],
    );
    return mergeSettings(DEFAULT_SETTINGS, next);
  });
}

/** Whether everything is stopped. Read on its own because the agent loop checks it between turns. */
export async function isKilled(): Promise<boolean> {
  const row = await one<{ k: boolean | null }>(
    "select (value->>'killSwitch')::boolean as k from growth.settings where key = $1",
    [KEY],
  );
  // With nothing saved the default is in force, as in getSettings.
  return row?.k ?? DEFAULT_SETTINGS.killSwitch;
}
