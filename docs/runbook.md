# Runbook

## Watching the site

Point an uptime monitor at `https://linwerk.com/api/health` and set `ALERT_WEBHOOK_URL`. Without the webhook, alerts
are only in the Vercel logs, on lines that start with `ALERT`.

## An alert says

| Alert                                   | Do this                                                                           |
| --------------------------------------- | --------------------------------------------------------------------------------- |
| the email for message N failed          | Check Resend (status, key, domain). It is tried again; the message is in `/admin` |
| the form could not save a message       | The database is unreachable: check Neon and `DATABASE_URL`. That message is lost  |
| the form passed 300 messages in an hour | A flood. Switch on Turnstile, or block the source in the Vercel firewall          |
| wrong admin passwords                   | Someone is guessing. Set a longer `ADMIN_PASSWORD` and redeploy                   |
| the daily job failed                    | Read the logs of `/api/cron`; run it again from Vercel's Cron page                |

## Undoing a release

Promote the previous deployment in Vercel. Schema changes only add things, so the previous release keeps working.

## Before switching on deletion

The daily job logs `retention: would delete N` with the message ids. Look those up, then set `RETENTION_DELETE=1`.
Applications without a deletion date are never deleted by the job; the panel marks them.

## A person asks for their data, or to be forgotten

Search their full email address in `/admin`. The panel then offers an export and an erase for that address. CV files
are downloaded separately. Copies of notification emails stay in the team's inboxes: delete those by hand.

## Restoring the database

Restore to a new Neon branch, check it with a preview deployment, then change `DATABASE_URL`. Practise this once.

## Turning on the second factor for the panel

Make a secret with `node -e "const a='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';console.log([...crypto.getRandomValues(new Uint8Array(32))].map(b=>a[b%32]).join(''))"`.
Add it to an authenticator app by hand (time-based, 6 digits) on each person's phone, then set it as
`ADMIN_TOTP_SECRET` in Vercel (Production, Sensitive) and redeploy. Keep a copy in the password manager.

## A personal data breach

1. Contain it: change `ADMIN_PASSWORD`, the Neon password and the Resend key, and redeploy.
2. Keep the evidence: export the Vercel logs and the panel's activity list before they expire.
3. Work out whose data was affected; the panel's activity list says which CVs and exports were opened.
4. Under GDPR the authority has to be told within 72 hours of finding out, unless a risk to people is unlikely. Ask
   the lawyer the same day.
