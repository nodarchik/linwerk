# Growth system runbook

For the developer who deploys and maintains the growth system. It covers setting up, going live, daily operation, faults and maintenance. What we send, to whom and why is in the other [growth documents](README.md); this one is about keeping the machine running.

**How far to trust it.** What the software does was read in the code on 24 December 2026. The commands marked "tested" were run against an empty local Postgres 16 database. The hosting plan was read from the account: it is Pro. Vercel has built a preview of every pushed commit without an error, but nobody has opened one yet, and the schedule has never called a deployed version. Nothing has been run against a real model, mailbox, LinkedIn account or Resend account. The provider pages could not be opened from the session in which this was written (Vercel's and Microsoft's sites were blocked by its network settings), so every fact about a provider comes from a search result or a documentation extract and carries this mark: **(S)**. Check those facts on the linked page before you rely on them. None of this is legal advice.

**Panel or command.** Most things are done in the admin panel. Its screens have been checked in a browser with demo data, except for a few parts that the demo data does not show. Where it helps, this document also gives a command or an SQL statement that does the same without the panel.

## The two tools you need at hand

**A shell function for the system's own code.** Run it from the root of the repository, in bash, with Node 20.9 or later and `npm install` done. Paste it into the terminal once per session:

```bash
export DATABASE_URL='postgres://…'   # the database you mean to change
growth() {
  node --conditions=react-server --import tsx --input-type=module -e "$1; process.exit(0)"
}
```

Example, tested: change settings. Only the fields you name are changed; the rest keep their value.

```bash
growth 'import { saveSettings } from "@/lib/server/growth/store/settings";
await saveSettings({ dailyBudgetUsd: 10, regions: { UK: false } })'
```

Lists, such as the segments or the report recipients, are replaced as a whole. The panel checks what you type and records the change in Recent activity; this command does neither.

**Use a checkout of the version that is deployed.** The first query of any command also runs database migrations the checkout has and the database lacks. Set only `DATABASE_URL` in that terminal unless a step asks for more.

**`psql` with the same connection string**, for the queries below. The last things that happened, tested:

```bash
psql "$DATABASE_URL" -c "select created_at, type, summary from growth.events order by id desc limit 20"
```

## 1. Before you start

### What you need

| What                                            | Who gets it                                                             | Why, and what to watch for                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel account on the **Pro** plan              | In place: the team is on Pro, as read from the account in December 2026 | Do not go down to Hobby. The schedule runs every five minutes and one call may take up to 800 seconds. Hobby allows one run every 15 minutes and 300 seconds, and is meant for personal, non-commercial use **(S)** ([schedules](https://vercel.com/docs/cli/schedules))                          |
| Postgres database                               | Developer                                                               | The one the website already uses. The role must be allowed to create a schema                                                                                                                                                                                                                     |
| Anthropic API key                               | Developer                                                               | The agents do nothing without it. The account must allow the web search and web fetch tools, which an administrator can switch off in the Claude Console **(S)** ([web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool))                                    |
| A separate domain for outreach                  | Developer buys, founder approves                                        | See below                                                                                                                                                                                                                                                                                         |
| One mailbox on that domain                      | Founder accepts the provider's terms in writing, developer sets it up   | It must allow sign-in with a password over SMTP and IMAP. See [which providers work](#which-mailbox-providers-work). Start with one                                                                                                                                                               |
| Resend account with a verified sending domain   | Developer                                                               | Already used by the website's forms. It also mails the morning report. Never use it for outreach: Resend and the other transactional services that were checked forbid cold email ([evidence](research.md#what-the-providers-contracts-allow))                                                    |
| LinkedIn company page and developer application | Founder owns the page, developer applies                                | Optional. Without it, a person posts approved texts by hand. Approval takes time and may be refused                                                                                                                                                                                               |
| Written answer from a Georgian lawyer           | Founder                                                                 | Whether named people abroad may be written to. Until then `namedContacts` stays off, and the plan sends nothing to general mailboxes either, because the lawyer is asked about those too. The software does not enforce the second part ([decision 1](compliance.md#decision-1-georgias-own-law)) |
| Sender's real name, title and postal address    | Founder                                                                 | Every email carries them. Without the name and the postal address nothing is sent                                                                                                                                                                                                                 |

**Why the main domain is never used for outreach.** Mail providers judge a domain by what is sent from it. If prospects mark outreach as spam, a reputation that is damaged should not be the one that carries offers, contracts and invoices to clients. For the same reason, do not use the account that holds the company's everyday mail: a provider that objects to cold email can suspend the account. The software does not check this. It sends from whatever address is in `OUTREACH_MAILBOXES`.

### What it costs to run

| Item                                  | What is known                                                                                                                                                                                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model, including web searches         | Capped by the setting `dailyBudgetUsd`, **25 US dollars a day by default**. That is at most about 750 dollars in 30 days. Real use is unknown because nothing has run yet. The cap can be passed slightly: it is checked before each model turn, and two runs can be under way at once |
| Vercel Pro, database, domain, mailbox | Prices were not checked. The [strategy](strategy.md#what-each-channel-costs-in-90-days) asks the developer for them by 8 January 2027                                                                                                                                                  |
| Email finder (Hunter)                 | Optional, and used only for named people. Leave it out for now                                                                                                                                                                                                                         |
| People's time                         | About one hour a day once 12 emails a day are being approved ([how this is worked out](outreach-plan.md#how-to-approve-a-draft))                                                                                                                                                       |

The budget day is a UTC day, so it starts again at 04:00 in Tbilisi. Spend is calculated from the price table in the settings (`prices`, `webSearchUsdPer1000`), not from Anthropic's invoice. Compare the two at the end of the first week and whenever prices change. A model that is missing from the table is counted at the price of the dearest one in it, so the budget still stops it, but the figure is wrong. The panel refuses such a model; the command does not.

## 2. Environment variables

These are all the variables the code reads, checked on 24 December 2026 against a search for `process.env` in `src/`. Run the search again after an upgrade:

```bash
grep -rhoE "process\.env\.[A-Z_]+" src | sort -u
```

"Required" means that the setup check counts the system as not ready without it. `ADMIN_PASSWORD` is not part of that check, but without it nobody can use the panel.

| Name                    | Required           | What it is for                                                                     | Format                                                              | How to get it                                                                           | Without it                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Yes                | Everything is stored there, including the settings and the website's form messages | `postgres://user:password@host/database?sslmode=require`            | From the database provider                                                              | Nothing runs. The panel says "No database is configured". The website itself works, but form messages are not saved                                                                                                                                                                                                             |
| `ANTHROPIC_API_KEY`     | Yes                | The agents' model                                                                  | The key as issued                                                   | Claude Console. Create one key for this system alone, so that it can be withdrawn alone | No agent runs and nothing is planned. Reading mail, sending approved emails, publishing and the daily erasure go on                                                                                                                                                                                                             |
| `CRON_SECRET`           | Yes                | Vercel sends it with every scheduled call, and the route compares it               | Random text, 16 characters or more                                  | `openssl rand -hex 32`                                                                  | The route answers 503 and the system stands still. The same if it is shorter. The panel then refuses both the dry run and live sending                                                                                                                                                                                          |
| `GROWTH_SECRET`         | Yes                | Signs the unsubscribe links                                                        | Random text, 16 characters or more. Shorter counts as not set       | `openssl rand -hex 32`. Use another value than for `CRON_SECRET`                        | No email leaves, not even in a rehearsal. Unsubscribe requests get an error (503) instead of a false "invalid link"                                                                                                                                                                                                             |
| `OUTREACH_MAILBOXES`    | Yes                | The mailboxes that outreach is sent from and replies are read in                   | A JSON list on one line, [see below](#the-mailbox-variable)         | From the mailbox provider                                                               | Live sending is refused. A rehearsal still works. No replies are read                                                                                                                                                                                                                                                           |
| `ADMIN_PASSWORD`        | Yes, for the panel | The one shared password of `/admin`                                                | A long passphrase, 10 characters or more. Shorter counts as not set | A password manager                                                                      | The panel is closed and nobody can approve anything                                                                                                                                                                                                                                                                             |
| `RESEND_API_KEY`        | No                 | Emails the morning report, and the website's form messages                         | The key as issued                                                   | Resend                                                                                  | The report is only in the panel (Reports, `/admin/reports`). Form messages are saved but not emailed                                                                                                                                                                                                                            |
| `CONTACT_TO`            | No                 | Who receives form messages, and the morning report when the settings name nobody   | Addresses separated by commas                                       | Decide                                                                                  | The recipients written in `src/lib/server/mail.ts` are used                                                                                                                                                                                                                                                                     |
| `CONTACT_FROM`          | No                 | Sender of mail to the team                                                         | `Name <address@domain>`, on a domain verified in Resend             | Decide                                                                                  | The sender written in `src/lib/server/mail.ts` is used                                                                                                                                                                                                                                                                          |
| `LINKEDIN_ACCESS_TOKEN` | No                 | Publishes approved LinkedIn posts                                                  | The token as issued                                                 | [LinkedIn step](#step-5-linkedin-optional). It lasts 60 days **(S)**                    | Approved posts wait for a person to post them by hand                                                                                                                                                                                                                                                                           |
| `LINKEDIN_AUTHOR_URN`   | No                 | Whose posts they are. Needed together with the token                               | `urn:li:organization:` followed by the page's number                | [LinkedIn step](#step-5-linkedin-optional)                                              | As above                                                                                                                                                                                                                                                                                                                        |
| `LINKEDIN_API_VERSION`  | No                 | Fixes the version of LinkedIn's interface                                          | Year and month, such as `202609`                                    | LinkedIn's documentation                                                                | The system uses the version of three months ago, and tries four and five months ago if LinkedIn does not know it. Leave it unset unless publishing fails for this reason                                                                                                                                                        |
| `HUNTER_API_KEY`        | No                 | Finds and checks business addresses of named people                                | The key as issued                                                   | Hunter                                                                                  | The scout relies on published addresses. **Keep it unset** until the founder has decided on it ([D19](compliance.md#still-open)). The [notice for prospects](compliance.md#7-the-privacy-notice-for-prospects) says that we may use an address finder. An address counts only if Hunter names the public page where it was seen |
| `NODE_ENV`              | No                 | In production the panel's cookie is sent over HTTPS only                           | `production`                                                        | Set by Next.js. Do not set it yourself                                                  | Nothing to do                                                                                                                                                                                                                                                                                                                   |

Not read by the application: `DOCKER` (in `next.config.ts`, for the development container) and `TEST_DATABASE_URL` (the tests). The Anthropic library itself also reads variables such as `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`. Do not set them in production.

**Where to set them.** In the Vercel project, for the **Production** environment only, marked as sensitive. A preview deployment that had the production database could change real data. A change takes effect only after a new deployment **(S)**. From the command line: `vercel env add NAME --environment production --sensitive` **(S)**.

Settings are not environment variables. They are one row in the table `growth.settings` and take effect at the next turn, without a deployment.

### The mailbox variable

One line in Vercel; shown here on several for reading. The values are examples.

```json
[
  {
    "address": "sender@outreach-domain.example",
    "name": "The sender's real name",
    "user": "sender@outreach-domain.example",
    "pass": "app password",
    "smtp": { "host": "smtp.gmail.com", "port": 465 },
    "imap": { "host": "imap.gmail.com", "port": 993 }
  }
]
```

- `name` is what recipients see. `name` and `user` may be left out; both then default to the address.
- `port` is a number, without quotes. Port 465 (SMTP) and 993 (IMAP) are encrypted from the start; on 587 the system insists on an encrypted connection before it signs in. Use no other ports.
- `imap` may be left out as far as the format goes, but do not: every email promises that a reply of "unsubscribe" works, and without IMAP nobody reads it. The setup check and the panel's live switch both refuse a mailbox without it.
- **One wrong entry makes the whole variable unusable,** and then no mailbox works. The setup check names the place, such as `0.smtp.port`, where 0 is the first mailbox. It never shows the values.

## 3. Setup, in order

The agents and the schedule are on in the shipped settings, and all regions but OTHER are open. **As soon as the schedule, the database and the model key are all in place, the scout starts researching and spending.** That is why the kill switch comes before the key.

**When each step is due** under the [plan](strategy.md#the-90-day-plan). The steps are numbered by subject, and step 11 comes before some of the others:

| By                      | Steps                                               |
| ----------------------- | --------------------------------------------------- |
| 8 January 2027 (week 1) | 1, 2, 6 and 7, then 11                              |
| 15 January              | 3 and 4                                             |
| Week of 18 January      | 9, after which the sales lead switches the scout on |
| 22 January              | 8, the values that the founder supplies             |
| When wanted             | 5 and 10                                            |

### Step 1: The database

1. Set `DATABASE_URL` in your terminal. The tables are made at the first query, in a schema of their own called `growth`; the website's table stays in `public`.
2. Switch everything off, close the regions that wait and switch the scout off until week 3. The [plan](strategy.md#the-90-day-plan) starts with the US alone. Tested, except for the part about the scout, which was only read in the code:

```bash
growth 'import { saveSettings } from "@/lib/server/growth/store/settings";
await saveSettings({ killSwitch: true, agents: { scout: { enabled: false } },
  regions: { EU: false, UK: false, MENA: false, OTHER: false } })'
```

3. Switch off the three segments that wait, with the command in [step 8](#step-8-fill-in-settings).

**Check:** `psql "$DATABASE_URL" -c "select id from growth.migrations" -c "select value from growth.settings"` shows migrations 1, 2 and 3, `"killSwitch": true`, the scout with `"enabled": false`, and two segments that are enabled.

If it fails with "permission denied", the role may not create a schema.

### Step 2: The secrets

1. Generate `CRON_SECRET` and `GROWTH_SECRET` separately with `openssl rand -hex 32` and keep both in the password manager.
2. Set `DATABASE_URL`, `CRON_SECRET`, `GROWTH_SECRET`, `ADMIN_PASSWORD` and `RESEND_API_KEY` in Vercel, and deploy to production.
3. Set `ANTHROPIC_API_KEY` too and deploy again. The kill switch from step 1 keeps the agents still.

**Check:** the address `/admin` asks for the password and accepts it.

### Step 3: The outreach domain and its DNS records

1. Buy a domain that people recognise as the company's, and use it for nothing else.
2. Publish the records below. **They are typical values for Google Workspace, as examples (S).** Copy the real ones from your provider's administration pages.

| Purpose                                 | Type | Name                | Typical value                                                        | Source                                                                                                                                                      |
| --------------------------------------- | ---- | ------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mail for the domain reaches the mailbox | MX   | `@`                 | `smtp.google.com`, priority 1                                        | Only a community post was seen. Confirm it at [Google's MX page](https://support.google.com/a/answer/174125)                                                |
| SPF: which servers may send             | TXT  | `@`                 | `v=spf1 include:_spf.google.com ~all`. One SPF record per domain     | [Set up SPF](https://knowledge.workspace.google.com/admin/security/set-up-spf)                                                                              |
| DKIM: signs each message                | TXT  | `google._domainkey` | `v=DKIM1; k=rsa; p=…`, a 2048-bit key generated in the Admin console | [Set up DKIM](https://knowledge.workspace.google.com/admin/security/set-up-dkim). It may take 24 to 72 hours before a key can be generated for a new domain |
| DMARC: what to do with mail that fails  | TXT  | `_dmarc`            | `v=DMARC1; p=none; rua=mailto:dmarc@outreach-domain.example`         | [Set up DMARC](https://knowledge.workspace.google.com/admin/security/set-up-dmarc). Add it at least 48 hours after SPF and DKIM work. Begin with `p=none`   |

**Check:** `dig +short TXT outreach-domain.example`, `dig +short TXT google._domainkey.outreach-domain.example`, `dig +short TXT _dmarc.outreach-domain.example` and `dig +short MX outreach-domain.example` return the records. Then write from the new mailbox to a mailbox at another provider and open the message source: SPF, DKIM and DMARC must all say "pass". Answer that message and see the answer arrive.

**The unsubscribe link.** Links in emails point to the setting `sending.publicBaseUrl`, by default the main website. To have them match the sender's domain, add the outreach domain to the Vercel project and enter it in Settings, Operations, under "Address the unsubscribe links point to". Whichever address you use must serve the site itself, without a redirect: a mail client's unsubscribe button sends a POST, and the standard forbids answering it with a redirect **(S)** ([RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html)).

**Check:** this must print `400`, the answer to an invalid link. `503` means that `GROWTH_SECRET` or the database is missing. `301`, `307` or `308` means a redirect, so use the address it points to.

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST 'https://the-address-you-chose/api/growth/unsubscribe?t=x'
```

### Step 4: The mailbox

#### Which mailbox providers work

The code signs in with a user name and a password, over both SMTP and IMAP. It does not support OAuth, Google's and Microsoft's newer kind of sign-in.

| Provider                                           | Works with this code          | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Workspace                                   | Yes, with an **app password** | The normal password has not worked since 1 May 2025 **(S)** ([Google](https://knowledge.workspace.google.com/admin/apps/control-access-to-less-secure-apps)). Switch on 2-Step Verification for the account, create an [app password](https://support.google.com/mail/answer/185833) and use that. It is not available with Advanced Protection, and it is revoked when the account's password changes **(S)**. An administrator may have to allow IMAP (not confirmed) |
| Microsoft 365                                      | **No**                        | IMAP with a password is switched off for good **(S)** ([Microsoft](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/pop3-and-imap4/pop3-and-imap4)), so replies and opt-outs could not be read. SMTP with a password is being switched off from the end of January 2027 **(S)** ([Microsoft](https://techcommunity.microsoft.com/blog/exchange/reminder-smtp-auth-basic-authentication-will-be-disabled-by-default-soon/4583078))       |
| An ordinary mail host with SMTP and IMAP passwords | Usually                       | Zoho Mail is one example **(S)**: `smtppro.zoho.com` on 465, `imappro.zoho.com` on 993, with an app-specific password ([Zoho](https://www.zoho.com/mail/help/imap-access.html)). Its terms on cold email were not checked                                                                                                                                                                                                                                               |
| Resend, Postmark, SendGrid, Mailgun, Amazon SES    | **No**                        | Their terms forbid cold email, and they are not mailboxes: there is no inbox to read                                                                                                                                                                                                                                                                                                                                                                                    |

"Works" here is technical. Google's terms ban unsolicited mass email, and no provider was found that clearly allows cold email. The founder accepts that risk in writing by 15 January 2027 ([how to choose](outreach-plan.md#choosing-the-mailbox-provider)).

#### Connect it

1. Create one mailbox in the sender's real name.
2. Write the [variable](#the-mailbox-variable). In your terminal, `export OUTREACH_MAILBOXES='[…]'` and test the sign-in. This sends nothing. It was tested only against a closed port:

```bash
growth '
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { readMailboxes } from "@/lib/server/growth/mail/mailboxes";
const { mailboxes, problem } = readMailboxes();
console.log(mailboxes.length, "mailboxes", problem ?? "");
for (const m of mailboxes) {
  const auth = { user: m.user, pass: m.pass };
  const smtp = nodemailer.createTransport({ ...m.smtp, secure: m.smtp.port === 465, requireTLS: m.smtp.port === 587, auth });
  console.log(m.address, "SMTP", await smtp.verify().then(() => "ok", (e) => e.message));
  if (!m.imap) { console.log(m.address, "IMAP is missing"); continue; }
  const imap = new ImapFlow({ ...m.imap, secure: m.imap.port === 993, auth, logger: false });
  imap.on("error", () => {});
  console.log(m.address, "IMAP", await imap.connect().then(() => imap.logout()).then(() => "ok", (e) => e.message));
}'
```

3. When both lines say "ok", set the variable in Vercel and deploy.
4. The sales lead uses the mailbox for ordinary mail with colleagues and partners for two weeks before the first campaign. This is vendor advice, not a tested fact.

**Know this about reading.** The system reads the inbox folder only, not spam. The first time it opens a mailbox it takes nothing and remembers where the inbox ends, so older mail is never imported. New mail in the spam folder is noted in Recent activity, once a day at most, so that somebody looks. Before cold email leaves, every mailbox must have been read to its end within the last 15 minutes. If one cannot be read, first emails and follow-ups wait in all of them, because an opt-out may be lying there. Answers still go out.

### Step 5: LinkedIn (optional)

Skip this at first. Without it an approved post waits in Content (`/admin/content`), and a person posts it by hand. Everything LinkedIn-related here is **(S)**.

1. **Read the terms.** LinkedIn's [API terms](https://www.linkedin.com/legal/l/api-terms-of-use) forbid automating posts. In this system an agent writes and a person approves every single post; whether LinkedIn accepts that is for the founder to decide before anyone applies.
2. **Create an application** in LinkedIn's developer portal, connected to the company page, and request the product **Community Management API**. It must be the only product on the application, so create a new one for it. It is open only to registered legal organisations and for commercial use ([review requirements](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review)).
3. **Pass the review.** Access begins with a Development tier, which is limited and meant for testing. The Standard tier needs a form and a screen recording, and LinkedIn checks the organisation, its website and its page ([access tiers](https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access)). How long this takes was not found.
4. **Create the token** with the token generator in the [developer portal tools](https://learn.microsoft.com/en-us/linkedin/shared/authentication/developer-portal-tools), with the permission `w_organization_social`. The person who signs in must be an administrator or content administrator of the page.
5. **Find the page's number.** It usually stands in the address of the page's administration view (not confirmed). `LINKEDIN_AUTHOR_URN` is `urn:li:organization:` plus that number.
6. **Before you set the two variables, look at approved posts whose time has passed.** Anything still "approved" is published at the next turn, including a post that somebody already put on LinkedIn by hand:

```bash
psql "$DATABASE_URL" -c "select id, title, scheduled_at from growth.content where channel = 'linkedin' and status = 'approved'"
```

For each one that is already online, open it in Content and use "Mark as posted". Do this **before** you set the variables: once LinkedIn is connected, the panel refuses the mark.

**Check:** approve one harmless post and wait for the next turn. It appears on the page, and Recent activity on the Overview (`/admin`) says so.

**Renewal is by hand.** An access token lasts 60 days ([authorization](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow)). Refresh tokens exist only for approved partners, and the code does not use them. The system does not warn before the token ends. The developer puts a reminder in the calendar for day 50, creates a new token, replaces the variable and deploys.

### Step 6: The schedule

`vercel.json` declares a Vercel schedule named `growth-tick`. It calls `/api/growth/tick` every five minutes. Schedules are what Vercel now offers in place of cron jobs **(S)**, so look for them under that name.

The team's account is on the Pro plan, which allows what the system needs **(S)**:

| What the system needs                    | Why                                                                                         | Pro **(S)**                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------- |
| A run every five minutes (`*/5 * * * *`) | Sending keeps a gap of 4 minutes between emails, and replies should stop a sequence quickly | Yes, with up to a minute of delay |
| Functions of up to 800 seconds           | One run of an agent takes minutes, and a turn may hold several                              | Yes                               |

The schedule itself has not run yet. It starts with the first production deployment that has `CRON_SECRET`, so check it that day.

**Check that calls arrive:**

- In the panel: Agents (`/admin/agents`) has a Scheduler panel with the last call and what it did. The Overview warns when no call has come for 15 minutes. After more than an hour without a finished turn the owners get an email, but only once calls come again: **a schedule that never starts cannot report itself.**
- In the database, tested: `psql "$DATABASE_URL" -c "select value->>'finishedAt' as finished, value->>'stopped' as stopped, value->>'held' as held from growth.kv where key = 'tick:last'"`. With the kill switch on, `stopped` says "The kill switch is on". That is right at this point.
- In Vercel **(S)**: `vercel schedules list` and `vercel schedules executions list growth-tick --since 1d`.

**Run one turn by hand.** This is a real turn: it reads mail, runs agents, spends money and, when sending is live, sends email. The route answers as soon as mail is read and what was due has been sent and published. The agents run after that, so their part is not in the answer: look at the Scheduler panel on Agents.

```bash
curl -sS --max-time 820 -H "Authorization: Bearer $CRON_SECRET" https://www.example.com/api/growth/tick
```

| Answer | Meaning                                                                                                                                                                                                                      |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | The first part ran. Read `stopped` (why nothing was done) and `steps` (each with a `result` or an `error`). A failed step is still a 200. Why no agent was started (`held`) is known only at the end, in the Scheduler panel |
| 401    | The secret does not match the deployed one                                                                                                                                                                                   |
| 500    | The database could not be reached or set up. The reason is in `stopped`                                                                                                                                                      |
| 503    | `CRON_SECRET` is not set in this deployment, or has fewer than 16 characters                                                                                                                                                 |

### Step 7: Sign in and check the setup

Open `/admin` and sign in with `ADMIN_PASSWORD`. There is one password for everybody and no user names, so the record does not show who approved what. The sign-in lasts seven days.

The setup check is the Health tab of Settings (`/admin/settings?section=health`). It also shows the last scheduler call and why no email was sent. The check covers the parts of the table in section 2, plus the sender's details. **It only looks whether a value is there and has the right form.** Apart from the database, it does not try whether a key or password works. The same check from your terminal sees your terminal's variables, not Vercel's:

```bash
growth 'import { health } from "@/lib/server/growth/orchestrator/health";
console.dir(await health(), { depth: 4 })'
```

### Step 8: Fill in Settings

The founder supplies the values, the developer checks them, both by 22 January 2027. The screen is Settings (`/admin/settings`). It has seven tabs: Operations (kill switch, sending mode, budget, time zone, mailboxes, sending limits), Agents (the model for all, and each agent's autonomy, model and effort), Sender, Targeting (named people, regions, limits, segments), Facts (claims, the company in short, words and stack, booking link, offers), "Data, report and content", and Health.

| Setting                            | Default                                                             | What to enter                                                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `sender.name`, `sender.title`      | Empty                                                               | The real person who sends and answers                                                                                                          |
| `sender.postalAddress`             | Empty                                                               | A real postal address of the company                                                                                                           |
| `sender.website`                   | The main website                                                    | Links in the morning report and to the privacy notice use it                                                                                   |
| `sender.aiDisclosure`              | `auto_only`                                                         | Leave it. `never` is a question for the lawyer                                                                                                 |
| `sender.commercialLine`            | "This is a business enquiry from {company}; you can opt out below." | Leave it, or reword it. Do not empty it: it says that the email is commercial ([D17](compliance.md#settled-in-the-code-on-23-and-24-december)) |
| `timezone`                         | `Asia/Tbilisi`                                                      | The timetable and the report follow it. The budget day does not                                                                                |
| `report.hour`, `report.recipients` | 8, and nobody                                                       | Who gets the morning report. When empty, it goes to `CONTACT_TO` or, without that, to the recipients written in the code                       |
| `regions`                          | EU, UK, US and MENA on, OTHER off                                   | US only until 1 March 2027 ([dates](compliance.md#after-sending-starts))                                                                       |
| `segments`                         | All five on                                                         | Funded scale-ups and agencies only at first                                                                                                    |
| `dailyBudgetUsd`                   | 25                                                                  | Lower it for the first days, for example to 10. The developer sets it on 1 March from February's real spend                                    |
| `outreach.namedContacts`           | Off                                                                 | On only after the lawyer's written yes                                                                                                         |
| `outreach.draftsPerRun`            | 6, three times each working day                                     | 2 from 1 February and 4 from 8 February, so that one person can read everything. The sales lead changes it on the evening of the Friday before |
| `agents.*.autonomy`                | Scout and chief `auto`, the others `review`                         | Leave it. With `review`, every outward email, article and post waits for a person                                                              |

Only a few settings have no form and need the shell function: the price table (`prices`, `webSearchUsdPer1000`), the list of unconfirmed claims, and the clock of the warm-up (`sending.warmupStartedAt`). Everything else is on one of the tabs. Keep the sending limits as shipped.

The segments are switched in Settings, Targeting ("Switch off", "Switch on"). The same by command, tested; the two that stay on are listed:

```bash
growth 'import { getSettings, saveSettings } from "@/lib/server/growth/store/settings";
const on = ["scaleup-hiring", "agency-overflow"];
const { segments } = await getSettings();
await saveSettings({ segments: segments.map((s) => ({ ...s, enabled: on.includes(s.key) })) })'
```

**Check:** Settings shows the values, or `psql "$DATABASE_URL" -c "select value from growth.settings"`, which lists only what differs from the defaults.

### Step 9: Import the starter list

The list holds 66 companies. **26 of them are in countries closed to cold email (10 in Saudi Arabia), and the 5 British ones cannot be written to until their legal form is on record.** The button on Pipeline (`/admin/pipeline`) leaves out every country that is closed at that moment, by its rule or because its region is off, and its dialog says which. With the regions as shipped it takes 40 of the 66.

**The button does not look at segments.** With only the US open it would take 22 companies, 11 of them in segments that are still switched off, and the scout would spend money on them. Once named contacts are on, it also takes companies in blocked countries, for LinkedIn notes. So while a segment waits, the developer imports in stages, by command. Later, with all segments on and named contacts off, press the button again each time a region opens. In the week of 18 January, the 11 US companies in the two live segments, tested:

```bash
growth 'import list from "@/data/growth/starter-prospects.json";
import { importStarterProspects } from "@/lib/server/growth/seed";
const segments = ["scaleup-hiring", "agency-overflow"];
console.log(await importStarterProspects(
  list.filter((c) => c.country === "US" && segments.includes(c.segment))))'
```

**Check:** it prints `{ added: 11, updated: 0, skipped: 0, closed: {} }`, and the companies are in Pipeline with the stage "new". Running it again is safe: companies the scout has researched, and those on the do-not-contact list, are left alone. For later groups change the filter; [the plan](strategy.md#the-90-day-plan) gives the dates.

The scout researches imported companies first, six at a time, four times a day, and leaves out those in a country that has been closed since. Nobody is contacted because of the file alone.

### Step 10: Demo data (for looking around only)

Demo data fills every screen with invented companies. **While it is loaded nothing runs:** no agent, no mail, no publishing. It can be loaded only into a pipeline without real companies, so use a separate database, or do it before step 9.

- **Load:** the button on Pipeline (`/admin/pipeline`) when it is empty, or `growth 'import { loadDemoData } from "@/lib/server/growth/demo"; console.log(await loadDemoData())'`. Tested: 40 companies.
- **Clear:** the button on the same page, or `growth 'import { clearDemoData } from "@/lib/server/growth/demo"; await clearDemoData()'`. It removes the demo and nothing else.

**Check:** the header of the panel shows "Demo data" while it is loaded, and no longer after clearing.

### Step 11: Release the kill switch

In week 1, when steps 1, 2, 6 and 7 are checked and Settings shows the scout off, two segments on and only the US region on, switch the kill switch off in Settings ("Start again"), or save `{ killSwitch: false }` with the shell function. Sending stays off. The mailbox, the sender's details and the starter list follow later, and the setup check shows what is still missing. The agents start at the next slot of the [timetable](#5-daily-and-weekly-operation).

**Check:** the next morning Reports (`/admin/reports`) has a report, the Agents page (`/admin/agents`) shows a run of the chief that ended well, and the Overview shows the spend. In the week of 18 January, after step 9, the sales lead switches the scout on in Settings, Agents. Within a day, Agents shows a run of the scout that ended well.

## 4. Going live in stages

`sending.mode` has three values. The change is made on the Operations tab of Settings (`/admin/settings`). For live sending the panel asks you to type "send live". It refuses while the sender's details, a mailbox with IMAP, `GROWTH_SECRET` or `CRON_SECRET` are missing, while demo data is loaded, or while the kill switch is on. The dry run needs the same, except for the mailbox. The shell function checks none of this.

| Stage     | From                                                 | What happens                                                                    |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| `off`     | The start                                            | Agents research and draft. Approved emails wait. Replies are still read         |
| `dry_run` | When the mailbox is ready, on a test company         | Approved emails go through every check and are recorded as sent. Nothing leaves |
| `live`    | 1 February 2027, if the gate on 29 January is passed | Email leaves, 5 a day at first                                                  |

### Stage 1: off

The sales lead reads practice drafts in the week of 25 January. **Do not approve them.** An approved email waits while sending is off and leaves when sending goes live. Reject them all on 29 January ([how](outreach-plan.md#rehearsal)). One approved by mistake can be taken out in Outreach, view Scheduled, with "Do not send".

**Before the next stage, check:** the setup check has no required part missing; the morning report arrives; the agents' runs end without errors.

### Stage 2: rehearsal

Rehearse with a test company of your own, not with prospects. Going live undoes a rehearsal, but that code has never run in production.

1. Create the test company in Pipeline with "Add a company": the website is a domain you own, the country US, a segment that is switched on, and a fit of 100 so that it comes first. The form also asks for a piece of news and its page; use a page of your own. A company entered by hand at or above the bar is ready for outreach at once.
2. On the company's page, "Add a mailbox": a **general mailbox** at that domain, such as info@, and the page where it stands. The domain must be able to receive mail. Free-mail addresses and personal addresses are refused by the rules, which is right.
3. Start the outreach agent with "Write drafts" on Agents (`/admin/agents`), or wait for its next slot. The draft waits in Outreach, view Needs approval. Approve it. This also tests the model, the second reading and the approval.
4. Set the mode to dry run and wait for the next turn. The company counts as American, so the email goes only between 17:00 and 01:00 Tbilisi time on a working day. Outside those hours it is put off to the next window.

**Look at:** the text stored for the email, in Outreach (`/admin/outreach?view=sent`) or with `select status, transport, from_addr, body_text from growth.emails order by id desc limit 1`. The status is `sent`, the transport is `dry_run`, and the text ends with the sender's name, the company, the postal address, the line that says it is a business enquiry, and an unsubscribe link to the right address. If nothing happens, `select value->'steps'->'send' from growth.kv where key = 'tick:last'` gives the reason, and so does the Health tab.

A rehearsal follows the same hours, the same cap of 5 a day and the same gap as live sending. It does not test the mailbox.

### Stage 3: live, to yourselves

This is done by 28 January 2027. Steps 9 to 12 of the [checklist](compliance.md#10-before-sending-is-switched-on) must be done first: the sender's details, the mailbox, the do-not-contact list and the rehearsal. The lawyer's answer is not needed for it, because the test goes only to mailboxes of your own. Make sure that no email to a real prospect is approved: Outreach, view Scheduled, must be empty. By command, this must return 0:

```bash
psql "$DATABASE_URL" -c "select count(*) from growth.emails where status = 'approved'"
```

1. The founder sets the mode to live. At the next turn the rehearsed emails are cancelled, people return to where they were, and Recent activity on the Overview says how many.
2. Add two or three test companies as in stage 2, at different mail providers, and approve the drafts for them.
3. When an email arrives, check the sender, the footer and the message source (SPF, DKIM and DMARC pass). Reply to one: it must appear in Inbox (`/admin/inbox`) within about ten minutes.
4. On another, use the unsubscribe link, and on a third the mail program's unsubscribe button. Within a minute the company's page in Pipeline must say that outreach is stopped, and the address must be in the view "Do not contact". Emails leave at least four minutes apart, so allow a turn for each.
5. The founder sets the mode back to `off`. Then remove the test companies, their emails and their entries on the do-not-contact list, in this order. The panel cannot delete a company, or an entry that came from an opt-out. Put your test domains in all three places. The statements were tested with another condition in place of the domains:

```sql
delete from growth.suppressions where kind = 'email' and value in (
  select k.email from growth.contacts k join growth.companies c on c.id = k.company_id where c.domain in ('test-domain.example'));
delete from growth.emails where company_id in (select id from growth.companies where domain in ('test-domain.example'));
delete from growth.companies where domain in ('test-domain.example');
```

6. The first live email has started the clock of the warm-up of its mailbox. Start it afresh, so that the real first week has 5 emails a day. This holds for every mailbox. The command was tested; the date is set again by the next live email:

```bash
growth 'import { saveSettings } from "@/lib/server/growth/store/settings";
await saveSettings({ sending: { warmupStartedAt: null } })'
```

### Stage 4: live, one mailbox at warm-up volume

The founder sets the mode to live on 1 February 2027, if every answer at [the gate](strategy.md#the-gate-at-the-end-of-week-4) is yes.

The system allows each mailbox 5 emails in 24 hours in the first week and 5 more each week, up to 30. The plan stays at 12, because that is what one person can read in an hour. Answers to people who wrote to us are not held back by any limit, but they use up places in it.

**In the first week the developer looks every day** at Recent activity on the Overview for trouble with the mailbox and at Outreach, view Failed, and the sales lead looks into the mailbox itself for bounces and warnings from the provider.

### When to add a mailbox

Only when 30 emails a day are being read and approved, and never to get round a suspension. The plan has no date for it, and two is the most for 2027.

**Each mailbox has its own warm-up,** counted from the first email that really left it. A mailbox added in week 6 starts at 5 a day, and the old one keeps its limit. Settings, Operations, "Mailboxes", shows both. The daily limit in the settings applies to each mailbox. Each person keeps getting their emails from the mailbox that wrote first. A new mailbox may cause one email that says cold email is held back, until it has been read to its end for the first time.

## 5. Daily and weekly operation

### What the system does by itself

Times are in the time zone of the settings, Tbilisi by default.

| When                                  | What                                                                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Every five minutes                    | Reads the mailboxes, sends approved emails that are due, publishes approved content, starts due agents                                      |
| First turn of the day                 | Erases people whose storage period is over, deletes old work records, and raises a task for people who asked to be contacted later          |
| 02:00                                 | Coach studies replies, edits and rejections                                                                                                 |
| 06:00, 09:30, 13:00, 16:30, every day | Scout researches imported companies first. After that it looks for new ones, in turns with companies on record that are worth a second look |
| 07:00, 11:00, 15:00, working days     | Outreach writes first emails and follow-ups                                                                                                 |
| 08:00, every day                      | Chief writes the morning report                                                                                                             |
| Monday 08:30                          | Marketing plans the week                                                                                                                    |
| Tuesday 09:00                         | Marketing writes the article                                                                                                                |
| Wednesday, Thursday and Friday 10:00  | Marketing writes one LinkedIn post each day, with a proposed day and hour                                                                   |
| Later working days, same hours        | Marketing tries again what the week still lacks, two extra tries at most for the plan, the article and the posts each                       |
| When a reply arrives                  | Inbox agent sorts it, drafts an answer and raises a task                                                                                    |

A slot that could not run is caught up within four hours, then dropped.

### What arrives every morning

The morning report, of 150 to 300 words, by email and in Reports (`/admin/reports`): what needs a decision, yesterday's numbers, what was learned, problems. If the model fails, a plain list of numbers comes instead, an hour later. Without a key or a budget it comes at the usual hour. An email that fails is tried again for up to 16 hours. **If no report has come by 09:30, something is wrong;** see [section 6](#6-when-something-goes-wrong).

### Emails about trouble

Some trouble cannot wait for the report. The people who get the morning report then get an email of its own, at most one a day for each kind: the scheduler had stopped for more than an hour, sending has switched itself off, a mailbox has not worked for half an hour or cold email is held back because a mailbox cannot be read, or the last three jobs of the agents failed. They need the same two things as the report by email: `RESEND_API_KEY`, and "Send it by email" switched on in Settings, "Data, report and content".

### What waits for a person

The Overview (`/admin`) lists all of it under "Needs you today".

| What waits                                                           | Where                                 | Who                                                 | How long (assumptions from the plan)                        |
| -------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| Replies and interested people. Nothing answers for you               | Inbox, `/admin/inbox`                 | Sales lead, at 09:00, 19:00 and 22:00               | Depends on the reply                                        |
| Email drafts                                                         | Outreach, `/admin/outreach`           | Sales lead, at 09:30 and 16:00                      | 5 minutes a draft, one hour a day at 12 emails              |
| LinkedIn notes to send by hand                                       | Inbox, `/admin/inbox`                 | Founder, Tuesday and Thursday                       | A few minutes each                                          |
| Articles and posts                                                   | Content, `/admin/content`             | Technical reviewer and founder, Wednesday to Friday | [About 4.5 hours a week](marketing.md#time-it-takes) in all |
| Lessons, playbook changes, experiments to start or conclude          | Learning, `/admin/learning`           | Owners, in the Friday review                        | Part of 45 minutes                                          |
| Published pieces that say something the fact sheet no longer carries | Overview, and Settings, Facts         | Founder                                             | Minutes                                                     |
| Failed runs and failed emails                                        | Agents, `/admin/agents`, and Outreach | Developer, daily                                    | Minutes, unless something is broken                         |

Never automatic: a LinkedIn post, whatever the settings, and a LinkedIn note to a person. While the coach is in review, its lessons, playbooks, experiments, conclusions and retirements all wait in Learning. In auto none of them does. A person can restore a lesson ("Bring back") or end an experiment ("Conclude") at any time.

### The developer's week

| Day       | What                                                                                                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every day | Overview: is the last scheduler call recent, did any run fail, is the spend inside the budget                                                                                                                                            |
| Thursday  | With the sales lead, look through the outreach mailbox, including spam. The system acts on an opt-out from people it does not know, but it does not store their mail and does not read the spam folder, so only this look finds the rest |
| Friday    | Take a backup ([section 7](#backups)). Compare the week's spend with the Claude Console                                                                                                                                                  |
| Monthly   | Days left on the LinkedIn token; package updates; one trial restore of a backup every three months                                                                                                                                       |

## 6. When something goes wrong

**Look in this order:** the banner and "Recent activity" on the Overview, the Scheduler panel on Agents, the setup check in Settings, then the function's log in Vercel.

### To stop everything

| How                       | What to do                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| In the panel              | Settings (`/admin/settings`), Operations tab, "Stop everything"                                                               |
| In the database           | The statement below                                                                                                           |
| If neither can be reached | `vercel schedules disable growth-tick` **(S)**, or withdraw the Anthropic key and change the mailbox password at the provider |

Tested:

```sql
insert into growth.settings (key, value) values ('main', '{"killSwitch": true}')
on conflict (key) do update set value = growth.settings.value || excluded.value, updated_at = now();
```

The kill switch stops agents at their next step and email before the next message. It also stops reading mail and the daily erasure. **Opt-outs sent as a reply are therefore not recorded until it is off again;** the unsubscribe link keeps working. To stop only email, switch sending off in Settings, Operations: replies and opt-outs are still read.

### Symptoms

| Symptom                                                       | What the system does by itself                                                                                                                                                                                                                                                                                                  | What the panel shows                                                                                                                                                                                     | What to do                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nothing runs**                                              | Waits. Slots older than four hours are dropped                                                                                                                                                                                                                                                                                  | "The scheduler has stopped calling", or a recent call with a reason: "The kill switch is on", "Demo data is loaded", "ANTHROPIC_API_KEY is not set". The setup check marks the missing part              | With a reason shown, remove the cause. Without calls: is the schedule enabled in Vercel, is the last production deployment good, did `CRON_SECRET` change without a deployment (401), is it missing (503)? Then run one turn by hand. If calls arrive but one agent is still, look on Agents whether it is switched off                                                                                              |
| **No morning report**                                         | A failed run is tried once more after 5 minutes. If the chief has written nothing an hour after its time, a report with numbers only is written, and at once when there is no key or no budget. An email that fails is tried again after 15, 30 and 60 minutes and then every two hours, up to 16 hours after the report's hour | Reports has it, or says that today's report is not written yet. Recent activity says when the email failed                                                                                               | Report there but no email: check `RESEND_API_KEY`, the verified domain and the recipients, and send it from the report's page. No report at all: kill switch, demo data, chief switched off, or the scheduler. Then have today's report written with the button in Reports                                                                                                                                           |
| **Emails are not going out**                                  | Keeps approved emails and tries each turn                                                                                                                                                                                                                                                                                       | The header shows the sending mode. Outreach shows the next email, the mailboxes and what is missing. The Health tab says why no email was sent at the last call                                          | Normal causes: outside 08:00 to 16:00 at the recipient's, a weekend, the day's cap, one email per company domain in 24 hours, 4 minutes between emails, a segment that is switched off ("On hold"), not approved yet. Also: a mailbox could not be read in the last 15 minutes, which holds first emails and follow-ups back. Otherwise: mode off, sender's details, `GROWTH_SECRET` or `OUTREACH_MAILBOXES` missing |
| **Emails are withdrawn or blocked**                           | Checks recipient and wording again just before sending. A recipient who may not be written to: withdrawn. A wording that breaks a rule by now, such as a claim taken off the fact sheet: blocked                                                                                                                                | Outreach, view Rejected or Blocked, with the reason                                                                                                                                                      | Usually right: opted out, company stopped, region off, someone at the company replied. Blocked ones can be corrected ("Fix and approve"). For "legal form", see [below](#research-a-company-again)                                                                                                                                                                                                                   |
| **Sending paused itself**                                     | From 20 emails in 7 days on, a bounce rate above 3% sets the mode to off                                                                                                                                                                                                                                                        | Sending is off, and "Sending paused itself: … bounced" in Recent activity                                                                                                                                | Find out why the addresses were wrong, and take out similar ones. The dialog "Go live" names the bounces and says when they drop under the limit by themselves. **Going live accepts them:** from then on only later emails count, so nothing stops you from going on too early. Do not raise the limit                                                                                                              |
| **A mailbox cannot sign in, or is over its provider's limit** | Sending: the mailbox rests for 15 minutes, then longer each time, up to 4 hours. Its emails wait unharmed, and only the sign-in is tried. Reading: tried each turn; no mail is lost, and first emails and follow-ups wait in all mailboxes meanwhile                                                                            | The state of the mailbox in Outreach and Settings, Operations, and an entry in Recent activity. After half an hour the owners get an email. The setup check stays green, because it only checks the form | Test the sign-in as in [step 4](#connect-it). A changed account password revokes Google's app passwords. Look in the provider's administration for a suspension; if there is one, switch sending off and tell the founder. Then new password and deploy. The emails go on by themselves, at the latest when the rest is over. Read the mailbox by hand until then                                                    |
| **One email is refused again and again**                      | It is tried after 15 minutes, 30 minutes, 1, 2, 4 and 8 hours and then every 12 hours, and given up after more than five tries over at least a day. If the receiving server says that the address does not exist, the address goes on the do-not-contact list at once. A refusal of the text itself fails at once               | Outreach, view Failed, with the server's words                                                                                                                                                           | Read the reason. "Try again" puts it back under Needs approval, "Set aside" closes it                                                                                                                                                                                                                                                                                                                                |
| **LinkedIn publishing fails**                                 | The post goes back to waiting for approval with the reason. It is not tried again by itself                                                                                                                                                                                                                                     | The post in Content with LinkedIn's answer. The setup check stays green                                                                                                                                  | 401: the token has ended; create a new one, deploy, approve again. 403: permission or page role. 426: set `LINKEDIN_API_VERSION`. "May have been posted": look at the page first. If the post is there, use "Mark as posted" in Content; if not, approve it again                                                                                                                                                    |
| **The model key is wrong**                                    | Each run fails, is tried once more, then ends as failed. After three failed jobs in a row the owners get an email. Mail, sending and publishing go on. A reply nobody could read becomes a task for a person after an hour                                                                                                      | Failed runs on Agents with "The model API answered 401". The setup check stays green                                                                                                                     | New key, deploy, then start the missing work on Agents. An answer of 400 that mentions web search means that the tool is switched off in the Claude Console                                                                                                                                                                                                                                                          |
| **The model refuses**                                         | The run ends as "refused" and is not tried again. The next slot is a new attempt                                                                                                                                                                                                                                                | The run on Agents with its trace                                                                                                                                                                         | Read the trace. Once is nothing. If it repeats with one company or topic, take that out. If it repeats everywhere, look at the last change to a playbook                                                                                                                                                                                                                                                             |
| **The budget is reached**                                     | No new run starts, and a run under way stops and keeps what it has saved. Mail, sending and publishing go on. It resumes at 04:00 Tbilisi time                                                                                                                                                                                  | "The daily budget of $… is used up"                                                                                                                                                                      | Usually nothing. Look at which agent spent it. Lower the scout's runs before you raise the budget. After a raise, the agents go on at the next turn                                                                                                                                                                                                                                                                  |
| **The database is down**                                      | Each call fails with 500 and does nothing. Nothing is sent, because nothing can be read. The unsubscribe link and button give an error, not a false success                                                                                                                                                                     | "The database does not answer"                                                                                                                                                                           | See the provider's status page. Nothing needs restarting: the next turn goes on. Emails cut off while being sent are marked failed and not repeated. Opt-out attempts made meanwhile are lost unless the person tries again, so look in the mailbox. Form messages from the website in that time are not saved                                                                                                       |
| **A wrong email went out**                                    | Nothing                                                                                                                                                                                                                                                                                                                         | Outreach                                                                                                                                                                                                 | Kill switch first. Email cannot be called back. The sales lead writes to the person by hand. Then find the cause                                                                                                                                                                                                                                                                                                     |

### Undoing an action

SQL is given only where the panel has no function for it.

| Action                                  | How to undo it                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kill switch on                          | Switch it off. The next turn reads the waiting mail before it sends, so opt-outs count first. Approved emails then go out within the limits                                                                                                                                         |
| Sending to `off`, or the pause          | Set it to live again, after a pause once the cause is found                                                                                                                                                                                                                         |
| Rehearsal                               | Undone by the system at the first live turn                                                                                                                                                                                                                                         |
| Email approved by mistake               | Outreach, view Scheduled: "Do not send". If it is due at any moment, set sending to `off` first. A sent email cannot be undone                                                                                                                                                      |
| Region, segment or `namedContacts` on   | Switch it off. Approved emails to a closed region are withdrawn when their time comes. Unsent emails to named people are blocked at once. Approved emails in a segment that is switched off are held until it is on again; take them out with "Do not send" if they should never go |
| Address on the do-not-contact list      | Pipeline, view "Do not contact". The panel removes an entry that was our own decision or came from a bounce, not one from an opt-out or a complaint. **Never remove an entry made because the person asked for it**                                                                 |
| Reply read as an opt-out by mistake     | Inbox, the reply's page: "This was no opt-out"                                                                                                                                                                                                                                      |
| Outreach to a company stopped           | The company's page in Pipeline: "Lift the stop". Whoever objected stays on the do-not-contact list, and ended sequences do not start again                                                                                                                                          |
| Company marked won, lost or "Not a fit" | The company's page: "Put back"                                                                                                                                                                                                                                                      |
| Article published by mistake            | Content, on the article's own page: "Unpublish". It goes back to waiting for approval                                                                                                                                                                                               |
| LinkedIn post published by mistake      | Delete it on LinkedIn                                                                                                                                                                                                                                                               |
| Lesson or playbook accepted             | Learning (`/admin/learning`): retire the lesson, or activate the earlier version under Playbooks                                                                                                                                                                                    |
| Starter list imported too widely        | Before the scout has researched them: `delete from growth.companies where source = 'starter list' and stage = 'new' and fit_score is null;`                                                                                                                                         |
| A person's details erased               | Cannot be undone, except from a backup                                                                                                                                                                                                                                              |

### Queue a failed email again

Trouble with a mailbox uses up no emails: they wait until it works again. So an email in Outreach, view Failed, was refused for itself or its sending was cut off.

- **It surely never left:** "Try again" moves it back to Needs approval, where a person approves it again or corrects it. "Set aside" closes it.
- **It may have arrived,** because its sending was cut off: the panel does not offer to send it again. Look in the sent folder of the mailbox. The sequence goes on by itself.

All checks are made again before sending.

### Research a company again

Open the company in Pipeline and press "Research again". It is researched in the next run of the scout, before all others, and its fit score can change. The panel refuses it for a company that was written to already, that was stopped, or whose country is closed.

The scout also goes back by itself, in turns with its search for new companies, when the record lacks something the settings ask for:

- a British company without a legal form on record, or without the page that states it;
- a company without anybody on record, after `namedContacts` is switched on;
- a ready company for which no address was found, once;
- a company that was below the bar for the fit score, after the bar was lowered.

Each company gets such a look once in 30 days at most, and each costs a research run. If you know the legal form or the country yourself, enter it on the company's page under "Correct the country or the legal form". The form needs the page that states it. An imported company that three runs could not finish is given up, and Recent activity says so.

## 7. Upgrades and maintenance

### Deploying a new version

1. Run `npm test` and `npm run typecheck`. Most of the growth tests need `TEST_DATABASE_URL`, an empty Postgres database that they may wipe. Never point it at real data.
2. If the version contains a migration, take a [backup](#backups).
3. Deploy. A turn that is under way is not a danger: work that was cut off is picked up after 20 minutes, and an email that was being sent is marked failed rather than sent twice.
4. Check that the next scheduler call is good.

**Migrations** are in `src/lib/server/growth/schema.ts`. They run by themselves at the first query of the new version, all in one transaction and under a lock, so two servers cannot run them at once. Add a new entry at the end; never edit an old one. There is no way back in the code: after `vercel rollback` **(S)** the old version runs on the new tables. So make changes that the previous version can live with, such as a new column, and drop old columns one version later.

**New defaults** reach an installation only for fields nobody has saved. Lists count as one field: once the segments or claims have been changed, new default segments or claims do not appear.

**Changing the retention periods** means changing the text of `/privacy/prospects` too. It states the defaults: 30 days, 12 months, 2 years and 90 days. A change in the panel does not reach the page, and Settings, "Data, report and content", says so while the two differ.

### Changing a secret

For each: create the new value, set it in Vercel, deploy, check, then withdraw the old one.

| Secret                             | What changing it breaks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GROWTH_SECRET`                    | **Every unsubscribe link in emails already sent stops working.** The page says that the link does not work and gives the address to write to; the mail program's one-click button gets an error. A reply of "unsubscribe" still works. The code knows one secret at a time. US law wants an opt-out to work for 30 days after sending, Canadian law for 60. So change it only if it has leaked. The leak itself lets someone unsubscribe others, no more. If you can, stop sending 60 days before; if not, the sales lead reads the mailbox daily for 60 days |
| `CRON_SECRET`                      | Nothing lasting. Calls fail with 401 until the new version is live. Update your own scripts                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ANTHROPIC_API_KEY`                | Nothing, if the old key lives until the new version is live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `OUTREACH_MAILBOXES`               | Nothing lasting. Between the change at the provider and the deployment the mailbox cannot sign in, and its emails wait. If the **address** changes, follow-ups come from another mailbox than the first email, and nobody reads the old one: keep both entries until the sequences have ended                                                                                                                                                                                                                                                                 |
| `DATABASE_URL`                     | Everything stands still between the change at the provider and the deployment. Have the new value ready                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ADMIN_PASSWORD`                   | Everyone is signed out at once. Change it when somebody leaves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `LINKEDIN_ACCESS_TOKEN`            | Nothing. Due every 60 days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `RESEND_API_KEY`, `HUNTER_API_KEY` | Nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### Backups

The system makes no backups. Everything is in the database, including the do-not-contact list, which is the part you must never lose.

- **The provider's history.** On Neon, a paid project keeps one day by default and can keep more: up to 7 days on Launch and 30 on Scale. Raise it in the project's settings **(S)** ([Neon](https://neon.com/docs/postgres/backup-restore/history-window)).
- **A weekly copy,** made by the developer every Friday and before each migration, tested: `pg_dump "$DATABASE_URL" -n growth -Fc -f growth.dump`. Use a `pg_dump` that is not older than the server. The website's form messages are in `public.contact_messages` and need a copy of their own. The files hold personal data: encrypt them, and delete them after 30 days, or erased people live on in them.

**Restoring an old copy is dangerous.** It has forgotten the emails sent and the opt-outs received since, so the system would write to those people again. In this order:

1. Disable the schedule in Vercel, or make the website use the restored database only after item 2.
2. Set the kill switch in the restored database, with the SQL in section 6.
3. If the old database can still be read, copy over what is newer in `growth.suppressions`. If not, go through the mailbox for opt-outs since the copy and add them in Pipeline, view "Do not contact". Opt-outs made with the link cannot be recovered this way.
4. Compare the mailbox's sent folder with `growth.emails`, and mark the people written to since then as not to be contacted.
5. Only then release the kill switch.

### Removing a person's data on request

The founder decides and answers within 30 days, as the website promises. The sales lead carries it out in the panel.

**1. Erase the details.** Open the company in Pipeline. Under "Contacts", erase the person's details and type "erase" to confirm. Leave "Never write to them again" ticked: it stops outreach to the company and puts the address on the do-not-contact list, which is the one thing that is kept. The button empties the messages between us, and takes the name, the address and the profile link out of tasks, activity, work records, reports, company texts, lessons, playbooks and unpublished content. It cannot be undone. If an email to the person is being sent at that moment, the panel asks you to try again in a few minutes.

**2. If the person is not on record,** they may have been erased already, or they wrote for a shared mailbox such as info@. Add the address in Pipeline, view "Do not contact", with the reason "Asked not to be contacted".

**3. Search the rest, if the name is a rare or an ordinary one.** The search for names misses some spellings ([known limits](#known-limits)). The developer runs this once with part of the address and once with the surname. Tested; `t::text` searches every column:

```sql
\set find '%surname%'
select 'steps' as place, id from growth.steps t where t::text ilike :'find'
union all select 'runs', id from growth.runs t where t::text ilike :'find'
union all select 'reports', id from growth.reports t where t::text ilike :'find'
union all select 'jobs', id from growth.jobs t where t::text ilike :'find'
union all select 'events', id from growth.events t where t::text ilike :'find'
union all select 'companies', id from growth.companies t where t::text ilike :'find'
union all select 'handoffs', id from growth.handoffs t where t::text ilike :'find'
union all select 'emails', id from growth.emails t where t::text ilike :'find'
union all select 'content', id from growth.content t where t::text ilike :'find'
union all select 'lessons', id from growth.lessons t where t::text ilike :'find';
```

Delete the steps and reports it finds, for example `delete from growth.steps where id in (12, 13)`. Correct a company's summary by hand. Do not delete runs: today's spend is counted from them. Empty their text instead: `update growth.runs set input = null, summary = null, error = null where id = 12`.

**4. Everything outside the database:** the outreach mailbox (inbox, sent and trash), morning reports in the owners' mail, `public.contact_messages` if the person used a form on the website, LinkedIn messages, and backups, which run out after 30 days. What the model provider keeps depends on its terms, which were not checked here.

**5. The founder answers the person** and notes the date.

**A request that arrives by email** is recognised by its wording and becomes a task in Inbox that names the deadline of one month, also when the person's details were erased before. The unsubscribe link in an old email works after the erasure too.

## Known limits

What the software does not do, or not surely, and what to do about it by hand. These points were known when this was written on 24 December 2026.

**Before you switch outreach, inbox or marketing to "Auto", read the first table.** In review a person reads each text and catches what the checks miss. In auto only a second reading by a model stands behind them, and no real model has done that yet.

### Texts and claims

| Limit                                                                                                                                                                                                                                                                                                 | What to do or watch                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| The check for claims about us goes by the wording, in English. It misses a company name in lower case or with a number in it, and a denial that implies a certificate ("we have no ISO 27001 findings open")                                                                                          | Read each text while the agents are in review. In auto, read a sample of ten a week in Outreach, view Sent, and in Content, view Published |
| It is strict in places. "We work with" a software product is refused as a client name unless the product is in the stack. A list of certificates we do not hold is refused when it is set with commas                                                                                                 | Add the product in Settings, Facts, "Words and stack", or reword the sentence                                                              |
| An email may not name another firm's web address, not even as the source of news                                                                                                                                                                                                                      | Name the publication without its address                                                                                                   |
| When a claim is changed or removed, the panel lists published pieces that still say it. It can miss a quite different wording                                                                                                                                                                         | Read the published pieces yourself after such a change                                                                                     |
| **That search does not cover the articles built into the website or the site's own pages.** The built-in article "We're open: senior engineers, on your terms" states four of the approved claims: no recruitment fee, CVs in two business days, a quote in two business days, engineers within weeks | If one of these is withdrawn, the developer changes that article (`src/data/articles.ts`) and the pages in the code                        |
| Nothing published is taken down by itself. A LinkedIn post cannot be changed or deleted from the panel                                                                                                                                                                                                | Decide in Settings, Facts, or on the Overview. Change a post on LinkedIn by hand                                                           |
| Nobody compares the figures in an article with their sources, in review or in auto. The code only makes sure that each has a source                                                                                                                                                                   | The technical reviewer opens the sources                                                                                                   |
| What the coach teaches the other agents is checked by its wording. In auto, a lesson that bends a rule in unusual words can take effect. It also refuses some harmless lessons                                                                                                                        | Keep the coach in review, or read Learning every week. Reword a lesson that was refused wrongly ("Edit and accept")                        |
| With named contacts off, a person's name is found in a company's record only next to a job title                                                                                                                                                                                                      | If you see a name in a company's text, have the developer remove it                                                                        |

### Whom we write to

| Limit                                                                                                                              | What to do or watch                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A company entered by hand with a fit at or above the bar is ready for outreach at once, also when the scout is in review           | Enter a lower fit if it should wait                                           |
| The import of the starter list goes by country, not by segment                                                                     | See [step 9](#step-9-import-the-starter-list)                                 |
| Somebody whose details were erased, and who is found again at an address that is not on the do-not-contact list, is not recognised | Leave "Never write to them again" ticked when you erase somebody who objected |
| An entry for a whole domain made with the reason "Asked not to be contacted" cannot be removed in the panel                        | Check the domain before you add it. The developer can remove it               |

### Sending

| Limit                                                                                                                                                                                                                             | What to do or watch                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| The hours follow one fixed time for each country. In summer emails arrive an hour later on the recipient's clock. The whole US counts as Eastern time, so an email can reach California from 05:00. Public holidays are not known | Switch sending off before a holiday in the country you write to |
| An email whose sending was cut off, or which the server did not confirm, is never sent again. It may or may not have arrived                                                                                                      | Look in the mailbox's sent folder                               |
| Answers use up the day's limit of the mailbox                                                                                                                                                                                     | Expect fewer first emails on days with many answers             |
| A server that refuses in words the system does not know is taken for trouble with the mailbox from the second refusal in a row. One email a day can be used up in finding out                                                     | Read the reason in Outreach, view Failed                        |
| A mailbox whose only waiting emails are refused every time keeps resting, and the owners get an email about it each day. The next good email ends it                                                                              | Reject the emails that are refused ("Do not send")              |
| Some servers say that an address is dead without a clear code. Such an email is tried for about a day and then fails, and the address is not put on the do-not-contact list                                                       | Add the address by hand if the reason is clear                  |
| A mailbox that was just added can cause one email that says cold email is held back                                                                                                                                               | Nothing, if it stops within the hour                            |
| The system cannot see spam complaints                                                                                                                                                                                             | See [stop rules](outreach-plan.md#measures-and-stop-rules)      |

### Incoming mail

| Limit                                                                                                                                                                                                      | What to do or watch                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| The spam folder is not read. Recent activity only says that something new is there                                                                                                                         | Look through it every Thursday                       |
| Mail from people the system does not know is not stored, unless it asks to stop or asks about their data. This includes an interested person who writes from a private address without answering our email | Look through the inbox of the mailbox every Thursday |
| Opt-outs are recognised by lists of wordings in six languages. An unusual one goes to the inbox agent and to a person. The sequence is stopped either way                                                  | Read the to-do list each working day                 |
| An opt-out with a remark or a long confidentiality notice becomes a to-do although the stop is already made                                                                                                | Read it and mark it done                             |
| Sales mail of other firms sometimes adds a line to the to-do "may have asked not to be contacted"                                                                                                          | Dismiss it                                           |
| "This was no opt-out" is refused when more is on record than that message                                                                                                                                  | Lift the stop on the company's page                  |
| Nothing is read while the kill switch is on                                                                                                                                                                | Read the mailboxes by hand each working day          |

### Erasing people

| Limit                                                                                                                                                                                                                                                                  | What to do or watch                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| The erasure does not reach copies in the mailboxes, in the team's own mail and in backups                                                                                                                                                                              | Delete them by hand on request                                             |
| In texts about others, rare spellings of a name can stay ("J.-P." for Jean-Pierre, an initial with a surname, a surname before the first name), and so can a surname alone in a company's text. A name that is also an ordinary word may be left where it is not clear | Use the search in [the section above](#removing-a-persons-data-on-request) |
| The title of a question to the chief keeps up to 100 characters after its text is deleted                                                                                                                                                                              | Do not write people's names into questions                                 |
| A message that arrives in the moment of the erasure can be kept with its address until the period for messages is over                                                                                                                                                 | Nothing. It goes by itself                                                 |

### Content, panel and reports

| Limit                                                                                                              | What to do or watch                                                                              |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| A schedule that never starts cannot report itself                                                                  | Check it on the day of the first deployment, and look at the last call on the Overview every day |
| Emails about trouble need Resend. Without it only the panel shows trouble                                          | Set `RESEND_API_KEY`                                                                             |
| If the database is down just after an article was published, a page of the blog can show an error until it is back | Nothing. It heals by itself                                                                      |
| LinkedIn's access ends after 60 days without a warning                                                             | The reminder for day 50 ([step 5](#step-5-linkedin-optional))                                    |
| With a late hour for the report, such as 23:00, the Reports page can speak of the wrong day after midnight         | Keep the report in the morning                                                                   |
| One password for everybody. No record says who approved, and a new password signs everybody out                    | Agree who approves                                                                               |
| The coach's experiments are not a fair draw, and the numbers of the first months are too small to prove anything   | Do not decide on them alone                                                                      |
| Each question to the chief stands alone, apart from the last three questions of the day                            | Put what it needs into the question                                                              |
