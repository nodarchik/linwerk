import "server-only";
import { inspect } from "node:util";
import { readMailboxes } from "./mail/mailboxes";

/*
 * What every text goes through before it is stored. This file must not import from store/: the stores import it.
 */

const HIDDEN = "[hidden]";

/** Very short values ("true", "1") are not credentials, and removing them would garble ordinary text. */
const MIN_SECRET = 8;

/** Names of variables that hold a credential. Connection strings are found by their form, whatever they are called. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASS|CREDENTIAL|MAILBOX|WEBHOOK|DATABASE_URL/i;

/** The credentials this server holds, longest first, so that one that contains another is removed whole. */
function secretValues(): string[] {
  const held = Object.entries(process.env).flatMap(([name, value]) =>
    value && (SECRET_NAME.test(name) || /^\w+:\/\/[^/\s]*:[^/\s]*@/.test(value)) ? [value] : [],
  );
  const passwords = readMailboxes().mailboxes.map((m) => m.pass);
  return [...new Set([...held, ...passwords])]
    .filter((v) => v.length >= MIN_SECRET)
    .sort((a, b) => b.length - a.length);
}

/** Credentials known by their form, for those that are not this server's own or have been changed since. */
const FORMS: [RegExp, string][] = [
  // A password in an address: postgres://user:password@host
  [/(\b\w+:\/\/)[^/\s"'@]+:[^/\s"'@]+@/g, `$1${HIDDEN}@`],
  // An address with a key among its parameters.
  [
    /([?&](?:api[_-]?key|access[_-]?token|auth|key|password|secret|token)=)[^&\s"'<>]+/gi,
    `$1${HIDDEN}`,
  ],
  // Headers. A bare "Bearer x" counts only with a digit in it, so that ordinary sentences stay as they are.
  [/(authorization["']?\s*[:=]\s*["']?(?:bearer|basic)\s+)[^\s"',]+/gi, `$1${HIDDEN}`],
  [/(\bx-api-key["']?\s*[:=]\s*["']?)[^\s"',]+/gi, `$1${HIDDEN}`],
  [/(\bbearer\s+)(?=[\w.~+/=-]*\d)[\w.~+/=-]{12,}/gi, `$1${HIDDEN}`],
  // Keys with the prefix of their issuer (sk-ant-, re_, ghp_ and the like), each with the sign that issuer uses: "re-"
  // and "sk-" also begin parts of ordinary addresses, such as /blog/what-you-re-paying-for-in-2026.
  [
    /\b(?:sk-(?:(?:ant|proj|svcacct|admin)-(?=[\w-]*\d)[\w-]{16,}|(?=[a-z]*\d)[a-z\d]{20,})|(?:sk|re|rk|pk|whsec|gh[a-z])_(?=[\w-]*\d)[\w-]{16,}|xox[a-z]-(?=[\w-]*\d)[\w-]{16,})/gi,
    HIDDEN,
  ],
];

const clean = (text: string, secrets: string[]) =>
  FORMS.reduce(
    (out, [form, instead]) => out.replace(form, instead),
    secrets.reduce((out, secret) => out.split(secret).join(HIDDEN), text),
  );

/**
 * Takes credentials out of a text: the values of this server's own secrets, keys, bearer tokens and passwords in
 * addresses. A mail server or an API may quote one back in an error. Done when a text is written, because a credential
 * that has been changed since can no longer be recognised when the text is read.
 */
export const redact = (text: string): string => clean(text, secretValues());

/**
 * What an error says. The one for a host with several addresses, none of which answered, has no words of its own: it
 * holds the errors of the single tries.
 */
export function messageOf(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.message) return err.message;
  const [first] = err instanceof AggregateError ? err.errors : [];
  return (first && messageOf(first)) || (err as { code?: string }).code || err.name;
}

/** An error as the log shows it: its stack, its plain fields such as the server's answer, and what caused it. */
function printable(err: unknown, depth = 0): string {
  if (!(err instanceof Error)) {
    // Something thrown that is no error may hold anything, itself included.
    return typeof err === "object" && err !== null ? inspect(err, { depth: 2 }) : String(err);
  }
  const fields = Object.entries(err).flatMap(([name, value]) =>
    ["string", "number", "boolean"].includes(typeof value) ? [`${name}: ${value}`] : [],
  );
  const inner = depth < 3 ? [err.cause, ...(err instanceof AggregateError ? err.errors : [])] : [];
  return [
    // The stack repeats the message as it was when the error was made.
    err.stack?.includes(err.message)
      ? err.stack
      : `${err.name}: ${err.message}\n${err.stack ?? ""}`,
    ...fields,
    ...inner.filter((e) => e !== undefined).map((e) => `caused by ${printable(e, depth + 1)}`),
  ].join("\n");
}

/**
 * Writes a failure to the server's log without credentials. The log is read by more people than the panel, so an error
 * that comes from a service goes through here and never to console.error as it is.
 */
export const logFailure = (what: string, err: unknown): void =>
  console.error(what, redact(printable(err)));

/** What Postgres refuses in text and jsonb: a NUL, and half of a character that takes two units. */
const storable = (text: string) => text.replaceAll("\0", "").toWellFormed();

/** The first `max` characters of a text, never ending in half a character, and without what Postgres refuses. */
export function clip(text: string, max: number): string {
  // The half that a cut can leave at the end is dropped; one that was in the text before becomes a replacement mark.
  const head = text.replaceAll("\0", "").slice(0, max);
  return storable(/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head);
}

/** A copy of a JSON value, as it would be stored, with every text in it redacted and fit for Postgres. */
export function redactValue(value: unknown): unknown {
  const secrets = secretValues();
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return storable(clean(v, secrets));
    if (typeof v !== "object" || v === null) return v;
    if ("toJSON" in v && typeof v.toJSON === "function") return walk(v.toJSON());
    if (Array.isArray(v)) return v.map(walk);
    return Object.fromEntries(Object.entries(v).map(([k, inner]) => [storable(k), walk(inner)]));
  };
  return walk(value);
}
