import "server-only";
import { z } from "zod";

/**
 * The mailboxes outreach is sent from and replies are read in. They live in the OUTREACH_MAILBOXES environment
 * variable as a JSON array, never in the database or the repository:
 *
 *   [{ "address": "nika@getlinwerk.com", "name": "Nika at Linwerk", "pass": "app password",
 *      "smtp": { "host": "smtp.gmail.com", "port": 465 }, "imap": { "host": "imap.gmail.com", "port": 993 } }]
 *
 * `user` defaults to the address. Port 465 (SMTP) and 993 (IMAP) use TLS from the start; 587 upgrades with STARTTLS.
 * Without `imap` nothing is sent from the mailbox but answers: an opt-out would arrive there unread.
 * These must be mailboxes on a domain kept for outreach, not the main domain: see docs/growth/runbook.md.
 */
const server = z.object({ host: z.string().min(1), port: z.number().int().positive() });
const mailbox = z.object({
  address: z.string().email(),
  name: z.string().min(1).optional(),
  user: z.string().min(1).optional(),
  pass: z.string().min(1),
  smtp: server,
  imap: server.optional(),
});

export interface Mailbox {
  address: string;
  name: string;
  user: string;
  pass: string;
  smtp: { host: string; port: number };
  imap: { host: string; port: number } | null;
}

export interface MailboxConfig {
  mailboxes: Mailbox[];
  /** Why the variable could not be used; null when it is fine or simply not set. */
  problem: string | null;
}

export function readMailboxes(raw = process.env.OUTREACH_MAILBOXES): MailboxConfig {
  if (!raw?.trim()) return { mailboxes: [], problem: null };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { mailboxes: [], problem: "OUTREACH_MAILBOXES is not valid JSON" };
  }
  const parsed = z.array(mailbox).min(1).safeParse(json);
  if (!parsed.success) {
    // Paths only: the values are credentials and must not reach a log or a screen.
    const where = parsed.error.issues.map((i) => i.path.join(".") || "(root)").join(", ");
    return {
      mailboxes: [],
      problem: `OUTREACH_MAILBOXES has missing or wrong fields at: ${where}`,
    };
  }
  return {
    mailboxes: parsed.data.map((m) => ({
      address: m.address.toLowerCase(),
      name: m.name ?? m.address,
      user: m.user ?? m.address,
      pass: m.pass,
      smtp: m.smtp,
      imap: m.imap ?? null,
    })),
    problem: null,
  };
}
