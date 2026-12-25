import "server-only";

/**
 * Tells a person that something needs them: always in the log, and through ALERT_WEBHOOK_URL (a Slack-style
 * incoming webhook) when it is set. Never put a visitor's data in `text`.
 */
export async function alertTeam(text: string) {
  console.error(`ALERT ${text}`);
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `Linwerk website: ${text}` }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    console.error("alert: the webhook did not answer");
  }
}
