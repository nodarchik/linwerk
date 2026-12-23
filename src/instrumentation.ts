import type { Instrumentation } from "next";

/** Unhandled server errors reach a person. Only the route and the error's kind are sent, never its message. */
export const onRequestError: Instrumentation.onRequestError = async (err, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { alertTeam } = await import("@/lib/server/alert");
  const digest = (err as { digest?: string }).digest;
  await alertTeam(
    `${err instanceof Error ? err.name : "an error"} in ${context.routePath}${digest ? ` (digest ${digest})` : ""}`,
  );
};
