import "server-only";
import type { z } from "zod";
import type { ActionState } from "@/lib/admin/action-state";
import { NotNow } from "../orchestrator/api";
import { stoppedBy } from "../orchestrator/runner";
import { LinkedInError } from "../publish/linkedin";
import { logFailure, redact } from "../redact";
import { getSettings } from "../store/settings";

// What an action does once the person is known to be signed in. Apart from action.ts because that one needs Next's
// request, which a test does not have: modules that a test loads import Refusal from here.

/**
 * Something the person asked for cannot be done. The message is shown to them as it is, so write it in plain words.
 * `field` names the field of the form it is about; the message then stands under that field.
 */
export class Refusal extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

export interface ActionSpec<S extends z.ZodType> {
  /** What the form may send. Build it from src/lib/admin/fields.ts; unknown fields are dropped. */
  input: S;
  /**
   * Does the work and returns the confirmation to show ("Approved. It goes out at 09:00."). Throw a Refusal to say
   * why not. redirect() may be called at the end.
   */
  run: (input: z.output<S>) => Promise<string>;
  /** Pages of the public site that change with it, for example /blog. The whole panel is refreshed in any case. */
  revalidate?: (input: z.output<S>) => string[];
  /** For the log: the message from the website's forms that this is about. Never the id of anything else. */
  messageId?: (input: z.output<S>) => number;
}

/** FormData as a plain object: a repeated name becomes an array, and line breaks are \n as everywhere else. */
export function formObject(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of new Set(form.keys())) {
    if (name.startsWith("$ACTION")) continue; // React's own fields
    // Browsers send \r\n from a textarea; an unedited text must stay equal to the stored one.
    const values = form
      .getAll(name)
      .map((v) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n") : v));
    out[name] = values.length > 1 ? values : values[0];
  }
  return out;
}

const UNREACHABLE = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "57P01",
  "57P03",
  "53300",
]);

const codeOf = (err: unknown): string =>
  typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";

/** What pg says, without a code, when a connection cannot be made in time or breaks. */
const LOST_CONNECTION = /^(connection terminated|timeout exceeded when trying to connect)/i;

/** Whether an error means that the database (or another service) did not answer. */
const isUnreachable = (err: unknown) =>
  UNREACHABLE.has(codeOf(err)) || (err instanceof Error && LOST_CONNECTION.test(err.message));

/** A refusal can quote a whole LinkedIn note or list several reasons, and its words are all ours. */
const LONGEST = { refusal: 1000, other: 400 };

/** The first line of a text, with a sign where the rest is left out. */
const firstLine = (text: string, max: number) => {
  const line = text.split("\n")[0];
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/**
 * The words to show for an error. Messages our own code wrote are shown; those of a library or the database are not:
 * they can quote a query, a host or a credential. The log has the whole error.
 */
export function explain(err: unknown): string {
  if (isUnreachable(err)) return "The database did not answer. Try again in a minute.";
  const ours =
    err instanceof Refusal ||
    err instanceof NotNow ||
    err instanceof LinkedInError ||
    // The backend's stores and helpers throw a plain Error with a written sentence. A library's has a class or a code.
    (err instanceof Error && Object.getPrototypeOf(err) === Error.prototype && !codeOf(err));
  if (ours)
    return firstLine(
      redact((err as Error).message),
      err instanceof Refusal ? LONGEST.refusal : LONGEST.other,
    );
  return "Something went wrong and this did not finish. The server log has the details.";
}

/**
 * The part of an action that does not depend on the request: parse, run, turn an error into words. `letThrough` throws
 * the errors that are not failures: redirect() and notFound() work by throwing.
 */
export async function performAction<S extends z.ZodType>(
  spec: Pick<ActionSpec<S>, "input" | "run">,
  form: FormData,
  letThrough: (err: unknown) => void = () => {},
): Promise<ActionState> {
  const parsed = await spec.input.safeParseAsync(formObject(form));
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) fields[issue.path.join(".")] ??= issue.message;
    return { status: "error", message: parsed.error.issues[0].message, fields };
  }
  try {
    return { status: "ok", message: await spec.run(parsed.data) };
  } catch (err) {
    letThrough(err);
    if (!(err instanceof Refusal || err instanceof NotNow))
      logFailure("[admin] action failed", err);
    const message = explain(err);
    const field = err instanceof Refusal ? err.field : undefined;
    return { status: "error", message, ...(field && { fields: { [field]: message } }) };
  }
}

/** Refuses to go on while the kill switch is on or demo data is loaded. For actions that send, publish or run. */
export async function refuseWhileStopped(): Promise<void> {
  const why = await stoppedBy(await getSettings());
  if (why) throw new Refusal(`${why}.`);
}
