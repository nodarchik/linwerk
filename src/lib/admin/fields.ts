import { z } from "zod";

/** Building blocks for the zod schemas of actions, with error messages a person can act on. */

/** A row id. The largest one a column can hold is the limit: above it a query fails instead of finding nothing. */
export const id = z.coerce
  .number({ error: "This item could not be found" })
  .int("This item could not be found")
  .positive("This item could not be found")
  .max(2_147_483_647, "This item could not be found");

/** Text that must be there: trimmed, with a limit. `what` completes "Write ...": text(500, "a reason"). */
export const text = (max: number, what = "something here") =>
  z
    .string({ error: `Write ${what}` })
    .trim()
    .min(1, `Write ${what}`)
    .max(max, `Keep it under ${max.toLocaleString("en-US")} characters`);

/** Text that may be missing or empty; it becomes "". */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep it under ${max.toLocaleString("en-US")} characters`)
    .default("");

/** A checkbox or a switch: off when the field is missing, which is how a form sends it. */
export const flag = z
  .string()
  .optional()
  .transform((v) => v === "on" || v === "1" || v === "true");

/** One of a fixed list. */
export const choice = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values, { error: "Choose one of the options" });

/** Several values under one name: none, one or many, always as an array. */
export const many = <T extends z.ZodType>(item: T, max = 200) =>
  z.preprocess(
    (v) => (v === undefined || v === "" ? [] : Array.isArray(v) ? v : [v]),
    z.array(item).max(max, `At most ${max}`),
  );
