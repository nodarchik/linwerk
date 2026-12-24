/* What a failed run, job or question stored, put into plain words. */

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

function inWords(status: string, raw: string): string {
  if (status === "401" || status === "403") return "The model service did not accept the API key.";
  if (/^(?:429|5\d\d)$/.test(status) || /overloaded_error|rate_limit_error/.test(raw))
    return "The model service was too busy or had a fault.";
  if (status !== "an error") return "The model service did not accept the request.";
  // Without a status there was no answer, unless the service broke off in the middle of one.
  return /connection|timed out|fetch failed/i.test(raw)
    ? "The model service could not be reached."
    : "The model service stopped with an error.";
}

/** Finds an error of the model service in a stored text; null when there is none and the text can be shown as it is. */
export function modelFailure(text: string): Failure | null {
  const match = MODEL_ERROR.exec(text);
  if (!match) return null;
  const [raw, status] = match;
  return {
    before: text.slice(0, match.index),
    plain: inWords(status, raw),
    raw,
    after: text.slice(match.index + raw.length),
  };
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
