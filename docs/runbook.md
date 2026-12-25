# Runbook

The growth system (outreach, articles, `/api/growth/tick`) has its own runbook: [growth/runbook.md](growth/runbook.md).

## Watching the site

Point an uptime monitor at `https://linwerk.com/api/health` and set `ALERT_WEBHOOK_URL`. Without the webhook, alerts
are only in the Vercel logs, on lines that start with `ALERT`.

## An alert says

| Alert                                   | Do this                                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the email for message N failed          | Check Resend (status, key, domain). It is tried again; the message is in the panel, Website messages (`/admin/messages`). When the alert says "no more attempts", nothing more is sent: open the message there and answer it |
| the form could not save a message       | The database is unreachable: check Neon and `DATABASE_URL`. That message is lost                                                                                                                                             |
| the form passed 300 messages in an hour | A flood. Switch on Turnstile, or block the source in the Vercel firewall                                                                                                                                                     |
| wrong admin passwords                   | Someone is guessing. Set a longer `ADMIN_PASSWORD` and redeploy                                                                                                                                                              |
| `<error>` in `<route>` (digest N)       | An unhandled error on the server. Search the Vercel logs for the digest: the full error is there                                                                                                                             |
| the daily job failed                    | Read the logs of `/api/cron`; run it again from Vercel's Cron page                                                                                                                                                           |

If only the growth system's tables cannot be read, the panel says so and `/api/health` stays ok. Website messages, the
export and the Activity log go on working. See [growth/runbook.md](growth/runbook.md#6-when-something-goes-wrong).

## Undoing a release

Promote the previous deployment in Vercel. Schema changes only add things, so the previous release keeps working.

Once outreach emails have gone out, do not go back to a release without the growth system: the unsubscribe links in
those emails would stop working. Use "Stop everything" in Settings instead.

## Before switching on deletion

The daily job logs `retention: would delete N` with the message ids. Look those up, then set `RETENTION_DELETE=1`.
Applications without a deletion date are never deleted by the job; the panel marks them.

## A person asks for their data, or to be forgotten

Search their full email address in Website messages (`/admin/messages`). The panel then offers an export and an erase for that address. CV files
are downloaded separately. Copies of notification emails stay in the team's inboxes: delete those by hand.

If we may have written to them, also follow [growth/runbook.md](growth/runbook.md#removing-a-persons-data-on-request),
"Removing a person's data on request". Each erasure leaves the other's records alone, so do both.

## Restoring the database

The copy has forgotten the opt-outs and the sent emails since it was made. Follow
[growth/runbook.md](growth/runbook.md#backups), "Backups", before `DATABASE_URL` points to it.

Restore to a new Neon branch, check it with a preview deployment, then change `DATABASE_URL`. Practise this once.

## Turning on the second factor for the panel

Make a secret with `node -e "const a='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';console.log([...crypto.getRandomValues(new Uint8Array(32))].map(b=>a[b%32]).join(''))"`.
Add it to an authenticator app by hand (time-based, 6 digits) on each person's phone, then set it as
`ADMIN_TOTP_SECRET` in Vercel (Production, Sensitive) and redeploy. Keep a copy in the password manager.

## A personal data breach

1. Contain it: use "Stop everything" in Settings. Change `ADMIN_PASSWORD`, the Neon password, the Resend key, the
   passwords of the outreach mailboxes, the Anthropic key, the LinkedIn token and `CRON_SECRET`, and redeploy. Change
   `GROWTH_SECRET` only if it leaked: it breaks the unsubscribe links in emails already sent.
2. Keep the evidence before it expires: export the Vercel logs and the Activity log, which is kept for one year:
   `psql "$DATABASE_URL" -c "\copy admin_log to 'admin_log.csv' csv header"`.
3. Work out whose data was affected; the Activity log, view "Sign-ins and personal data", says which CVs and exports
   were opened.
4. Under GDPR the authority has to be told within 72 hours of finding out, unless a risk to people is unlikely. Ask
   the lawyer the same day.
