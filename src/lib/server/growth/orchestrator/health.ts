import "server-only";
import { senderProblems } from "@/lib/growth/compliance";
import { hasDatabase } from "@/lib/server/db";
import { ensureSchema } from "../db";
import { hasEmailFinder } from "../enrich";
import { hasModelKey } from "../llm/model";
import { readMailboxes } from "../mail/mailboxes";
import { hasSecret } from "../mail/unsubscribe";
import { hasLinkedIn } from "../publish/linkedin";
import { getSettings } from "../store/settings";
import { hasCronSecret } from "./api";

export type HealthPart =
  | "database"
  | "model"
  | "schedule"
  | "unsubscribe"
  | "mailboxes"
  | "sender"
  | "linkedin"
  | "team_email"
  | "email_finder";

export interface HealthCheck {
  part: HealthPart;
  /** Configured and, for the database, answering. */
  ok: boolean;
  /** Whether the system cannot do its work without it. The others switch a feature on. */
  required: boolean;
  /** What to set. The same text whatever the state, so that it gives nothing away about a value. */
  setup: string;
  /** What it is for. */
  purpose: string;
  /** What is wrong, where more is known than "not set". */
  problems: string[];
}

export interface Health {
  /** Every required part is in place. */
  ok: boolean;
  checks: HealthCheck[];
  mailboxes: { sending: number; reading: number };
}

/**
 * Which parts of the system are configured, for the settings screen. Names, counts and yes or no only: nothing here may
 * carry a secret, its length or a piece of it.
 */
export async function health(): Promise<Health> {
  const databaseUp =
    hasDatabase() &&
    (await ensureSchema().then(
      () => true,
      () => false,
    ));
  const settings = databaseUp ? await getSettings().catch(() => null) : null;
  const { mailboxes, problem } = readMailboxes();
  const reading = mailboxes.filter((m) => m.imap).length;
  const sender = settings ? senderProblems(settings) : ["The settings could not be read"];

  const check = (
    part: HealthPart,
    ok: boolean,
    required: boolean,
    purpose: string,
    setup: string,
    problems: string[] = [],
  ): HealthCheck => ({ part, ok, required, purpose, setup, problems });

  const checks = [
    check(
      "database",
      databaseUp,
      true,
      "Everything is stored in Postgres",
      "DATABASE_URL",
      hasDatabase() && !databaseUp ? ["The database does not answer"] : [],
    ),
    check("model", hasModelKey(), true, "The agents work with Claude", "ANTHROPIC_API_KEY"),
    check(
      "schedule",
      hasCronSecret(),
      true,
      "Vercel starts the agents every few minutes and proves itself with this secret",
      "CRON_SECRET, a random text of at least 16 characters, and the schedule growth-tick in Vercel",
      process.env.CRON_SECRET && !hasCronSecret() ? ["CRON_SECRET is too short"] : [],
    ),
    check(
      "unsubscribe",
      hasSecret(),
      true,
      "Signs the unsubscribe links; no email leaves without it",
      "GROWTH_SECRET, a random text of at least 16 characters",
    ),
    check(
      "mailboxes",
      mailboxes.length > 0 && reading === mailboxes.length,
      true,
      "Outreach is sent from these mailboxes and replies are read in them",
      "OUTREACH_MAILBOXES, with smtp and imap for each mailbox",
      [
        ...(problem ? [problem] : []),
        ...(reading < mailboxes.length
          ? [
              `Replies cannot be read in ${mailboxes.length - reading} of ${mailboxes.length}: imap is missing`,
            ]
          : []),
      ],
    ),
    check(
      "sender",
      !sender.length,
      true,
      "Every email names who sends it and gives a postal address",
      "The sender's name and postal address on the settings page",
      sender,
    ),
    check(
      "linkedin",
      hasLinkedIn(),
      false,
      "Publishes approved posts; without it a person posts them by hand",
      "LINKEDIN_ACCESS_TOKEN and LINKEDIN_AUTHOR_URN",
    ),
    check(
      "team_email",
      Boolean(process.env.RESEND_API_KEY),
      false,
      "Emails the morning report; without it the report is in the panel only",
      "RESEND_API_KEY",
    ),
    check(
      "email_finder",
      hasEmailFinder(),
      false,
      "Looks up published business addresses the scout does not find itself",
      "HUNTER_API_KEY. First name Hunter in the privacy notice: it receives the names that are looked up",
      hasEmailFinder()
        ? [
            "Names are sent to Hunter, and the addresses come from it: the privacy notice must name it for both",
          ]
        : [],
    ),
  ];
  return {
    ok: checks.every((c) => c.ok || !c.required),
    checks,
    mailboxes: { sending: mailboxes.length, reading },
  };
}
