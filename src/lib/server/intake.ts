import "server-only";
import { after } from "next/server";
import { alertTeam } from "@/lib/server/alert";
import { addMessage, type NewMessage } from "@/lib/server/messages";
import { sendDue } from "@/lib/server/outbox";
import { allow, forgetExpired, visitorKey } from "@/lib/server/rate-limit";
import { isHuman } from "@/lib/server/turnstile";

const HOUR = 3600;
/** One visitor may send each form this many times an hour (an office can share one address). */
const PER_VISITOR = 5;
/** A last resort per form and hour, far above real use, so a flood from many addresses cannot fill the database. */
const PER_FORM = 300;

export type Fields = Record<string, unknown>;

/** A form's text value: trimmed, cut to `max`, and without NUL characters, which Postgres cannot store. */
export const str = (v: unknown, max: number) =>
  typeof v === "string" ? v.replaceAll("\0", "").trim().slice(0, max) : "";

type Problem = "invalid" | "origin" | "large" | "robot" | "busy" | "server";
const STATUS: Record<Problem, number> = {
  invalid: 400,
  origin: 403,
  large: 413,
  robot: 403,
  busy: 429,
  server: 500,
};
const PLAIN: Record<Problem, string> = {
  invalid: "Something in the form is missing or not right. Go back and check it.",
  origin: "The form was not sent from our site.",
  large: "What you sent is too large.",
  robot: "We could not check that you are a person.",
  busy: "You have sent several messages already. Try again in an hour.",
  server: "Something went wrong on our side.",
};

/** The page's script asks for JSON; a browser without it posts the form itself and needs a page back. */
const wantsPage = (request: Request) => request.headers.get("accept")?.includes("text/html");

export function refuse(request: Request, error: Problem): Response {
  const status = STATUS[error];
  if (!wantsPage(request)) return Response.json({ error }, { status });
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Not sent · Linwerk</title><body style="font:18px/1.5 sans-serif;max-width:34em;margin:4em auto;padding:0 1em"><h1>Not sent</h1><p>${PLAIN[error]}</p><p>You can also write to <a href="mailto:info@linwerk.com">info@linwerk.com</a>.</p>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

export function thank(request: Request): Response {
  if (!wantsPage(request)) return Response.json({ ok: true });
  return new Response(null, { status: 303, headers: { Location: "/thanks" } });
}

/** A browser names the site a request comes from; anything else than this very host is refused. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // not a browser: nothing to protect a visitor from
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** The body, or null once it is longer than `max` bytes, whatever its headers claim. */
async function readUpTo(request: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length")) > max) return null;
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** The fields of a posted form, as JSON or as a browser posts it; or the reason to refuse it. */
export async function readFields(request: Request, max: number): Promise<Fields | Problem> {
  if (!sameOrigin(request)) return "origin";
  const type = request.headers.get("content-type") ?? "";
  try {
    const body = await readUpTo(request, max);
    if (!body) return "large";
    if (type.startsWith("application/json")) {
      const data: unknown = JSON.parse(new TextDecoder().decode(body));
      return data && typeof data === "object" && !Array.isArray(data)
        ? (data as Fields)
        : "invalid";
    }
    return Object.fromEntries(
      await new Response(body, { headers: { "Content-Type": type } }).formData(),
    );
  } catch {
    return "invalid";
  }
}

/** A field people never see. Only a bot fills it, and it is told all went well. */
export const isTrap = (fields: Fields) => Boolean(str(fields.website, 200));

/**
 * What every form does with a valid message: the visitor's allowance is checked, the message is saved for the admin
 * panel, and the answer goes out; the emails follow after it. Saved is sent: a failed email is tried again later.
 */
export async function accept(request: Request, fields: Fields, m: NewMessage): Promise<Response> {
  const form = m.topic === "application" ? "apply" : m.topic === "request" ? "request" : "contact";
  try {
    if (!(await allow(`${form}:${visitorKey(request.headers)}`, PER_VISITOR, HOUR)))
      return refuse(request, "busy");
    if (!(await isHuman(str(fields["cf-turnstile-response"], 2048))))
      return refuse(request, "robot");
    if (!(await allow(`${form}:all`, PER_FORM, HOUR))) {
      // one alert an hour, not one for every refused message
      if (await allow(`${form}:alert`, 1, HOUR))
        after(() =>
          alertTeam(`the ${form} form passed ${PER_FORM} messages in an hour and is refusing more`),
        );
      return refuse(request, "busy");
    }
    await addMessage(m);
  } catch (err) {
    console.error(`${form}: the message was not saved`, err);
    after(() => alertTeam(`the ${form} form could not save a message`));
    return refuse(request, "server");
  }
  after(async () => {
    await sendDue().catch((err) => console.error("outbox: could not send", err));
    await forgetExpired().catch(() => {});
  });
  return thank(request);
}
