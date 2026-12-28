/* What a failed run, job or question stored, put into plain words. */

import { KILL_SWITCH_STOP } from "@/lib/growth/types";

export interface Failure {
  /** The text before the model's error, for example `Scout: "prospect" failed 2 times. ` */
  before: string;
  /** What happened, as a sentence. */
  plain: string;
  /** The error as it was stored, to be shown below as a detail. */
  raw: string;
  /** The text after it. */
  after: string;
}

/**
 * The harness stores every error of the model API in this form (llm/loop.ts). The chief of staff puts it in the middle
 * of a text: before "You can ask it again." in an answer, before "These are the key numbers" in a morning report.
 */
const MODEL_ERROR =
  /The model API answered (an error|\d{3}): [\s\S]*?(?=\s+(?:You can ask it again\.|These are the key numbers)|$)/;

type Cause = "key" | "credit" | "busy" | "request" | "unreachable" | "broken";

const CAUSES: Record<Cause, string> = {
  key: "The model service did not accept the API key.",
  credit: "The account at the model service has no credit left, or has reached its spending limit.",
  busy: "The model service was too busy or had a fault.",
  request: "The model service did not accept the request.",
  unreachable: "The model service could not be reached.",
  broken: "The model service stopped with an error.",
};

function causeOf(status: string, raw: string): Cause {
  if (/credit balance|usage limits?\b|billing_error/i.test(raw)) return "credit";
  if (status === "401" || status === "403") return "key";
  if (/^(?:429|5\d\d)$/.test(status) || /overloaded_error|rate_limit_error/.test(raw))
    return "busy";
  if (status !== "an error") return "request";
  // Without a status there was no answer, unless the service broke off in the middle of one.
  return /connection|timed out|fetch failed/i.test(raw) ? "unreachable" : "broken";
}

/** Finds an error of the model service in a stored text; null when there is none and the text can be shown as it is. */
export function modelFailure(text: string): Failure | null {
  const match = MODEL_ERROR.exec(text);
  if (!match) return null;
  const [raw, status] = match;
  return {
    before: text.slice(0, match.index),
    plain: CAUSES[causeOf(status, raw)],
    raw,
    after: text.slice(match.index + raw.length),
  };
}

/** True for a failed run and for a job that never began one, for as long as records are kept. */
export const TELL =
  "tell whoever looks after the system. The error itself is kept in the system's records.";

/** What a person can do about each cause. `again` is how they ask once more, `Again` the same as a new sentence. */
const REMEDIES: Record<Cause, (again: string, Again: string) => string> = {
  key: (again) =>
    `A valid key has to be put into the system's hosting settings first. Then ${again}.`,
  credit: (again) => `Add credit or raise the limit there first. Then ${again}.`,
  busy: (again) => `This usually passes. Wait a while, then ${again}.`,
  unreachable: (again) =>
    `This usually passes. Wait a while, then ${again}. If it happens again, ${TELL}`,
  request: () => `Asking once more is unlikely to help, so ${TELL}`,
  broken: (_, Again) => `${Again}. If it happens again, ${TELL}`,
};

/** The other ends of a job or a run that the system writes for its own records, in the words of an owner. */
const ENDS: [RegExp, string | null, (again: string, Again: string) => string][] = [
  [
    /^The daily budget of \$[\d.]+ is used up$/,
    null,
    (again) =>
      `It starts afresh at 00:00 UTC. After that, or once you have raised it in Settings, ${again}.`,
  ],
  [
    new RegExp(`^${KILL_SWITCH_STOP}$`),
    "The kill switch was turned on while the agent was at work.",
    (again) => `Switch it off in Settings, then ${again}.`,
  ],
  [
    /^(?:Outreach|Inbox) is switched off$/,
    null,
    (again) => `Switch it on in Settings, under Agents, then ${again}.`,
  ],
  [
    /^The model declined this request$/,
    null,
    () =>
      "The same request will probably be declined again, so it is better written or looked up by hand.",
  ],
  [
    /^Ran out of time\b/,
    "The agent ran out of time before it had a result.",
    (_, Again) => `${Again}.`,
  ],
  [
    /^(?:Reached the limit of \d+ |The model's output was cut off |The model paused |The model stopped unexpectedly|The conversation reached the length )/,
    "The agent reached the limit of what one attempt may take before it had a result.",
    (_, Again) => `${Again}. If it ends the same way, it is better done by hand.`,
  ],
  [
    /^The function ended before the (?:job|run) finished$/,
    "The work was cut off before it was finished.",
    (_, Again) => `${Again}.`,
  ],
  [/^The (?:run|[a-z]+ agent) ended without /, null, (_, Again) => `${Again}.`],
];

/**
 * Why something a person asked for came to nothing, and what they can do about it, from what the job or its run has
 * stored. A rule of the panel or the agent's own words are sentences already and are kept. With `failed` the text is an
 * error of the system, which nobody wrote for a reader: it is left out, and stays in the records. Where nobody can ask
 * once more, `ending` in place of `again` says what follows instead, whatever the cause.
 */
export function plainReason(
  stored: string,
  how: string | { ending: string },
  failed = false,
): string {
  const text = stored.trim();
  const again = typeof how === "string" ? how : "";
  const end = (what: string, remedy: string) =>
    `${what} ${typeof how === "string" ? remedy : how.ending}`.trimEnd();
  const Again = `${again.charAt(0).toUpperCase()}${again.slice(1)}`;
  const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
  const model = MODEL_ERROR.exec(text);
  if (model) {
    const cause = causeOf(model[1], model[0]);
    return end(CAUSES[cause], REMEDIES[cause](again, Again));
  }
  const known = ENDS.find(([pattern]) => pattern.test(text));
  if (known) return end(sentence(known[1] ?? text), known[2](again, Again));
  return failed
    ? end("Something went wrong inside the system.", `${Again}. If it happens again, ${TELL}`)
    : end(sentence(text), "");
}

/** What the system's own network error says when no mail server answered. A server's own words are shown as they are. */
const NO_MAIL_SERVER: [RegExp, string][] = [
  [/\bECONNREFUSED\b/, "The mail server refused the connection"],
  [/\b(?:ENOTFOUND|EAI_AGAIN)\b/, "No mail server was found under this name"],
  [/\b(?:ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\b/, "The mail server did not answer"],
  [/\b(?:ECONNRESET|EPIPE)\b/, "The mail server broke off the connection"],
];

/** The forms the system writes them in. A server may name the same code in a sentence of its own, about its own trouble. */
const SYSTEM_ERROR =
  /^(?:It did not confirm an email: )?(?:(?:connect|read|write|getaddrinfo|query[a-z]*) )?E[A-Z_]+(?: [\w.:[\]-]+)?(?: - Local \(.*\))?$/i;

/** Why a mailbox does not work, in words, with the server that was asked: "connect ECONNREFUSED 10.0.0.1:993". */
export function mailFailure(reason: string): string {
  if (!SYSTEM_ERROR.test(reason)) return reason;
  const plain = NO_MAIL_SERVER.find(([error]) => error.test(reason))?.[1];
  if (!plain) return reason;
  const server = /(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UNREACH) (\S+)/.exec(reason)?.[1];
  return server ? `${plain} (${server})` : plain;
}

/** What becomes of a run that the model service failed: whether it left anything, and whether it is tried again. */
export function afterFailure(o: {
  /** The run ended before the model's first turn and left nothing in the records. */
  untouched: boolean;
  /** The queue entry behind the run, while it is known. */
  job: { status: string; attempts: number } | null;
  /** The timetable asked for it, so the agent gets another turn whatever became of this one. */
  scheduled: boolean;
}): string {
  const kept = o.untouched ? "Nothing was changed." : "What it had saved before that is kept.";
  switch (o.job?.status) {
    case "queued":
      return `${kept} It is tried again at the next run.`;
    case "running":
      return `${kept} It is being tried again now.`;
    case "done":
      return `${kept} It has been tried again since.`;
    case "failed": {
      const tried = o.job.attempts > 1 ? ` It was tried ${o.job.attempts} times.` : "";
      return o.scheduled
        ? `${kept}${tried} The agent starts afresh at its next time on the timetable.`
        : `${kept}${tried} It is not tried again by itself.`;
    }
    default:
      return kept;
  }
}
