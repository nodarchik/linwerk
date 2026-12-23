# Growth system runbook

For the developer who deploys and maintains the growth system. It covers setting up, going live, daily operation, faults and maintenance. What we send, to whom and why is in the other [growth documents](README.md); this one is about keeping the machine running.

**How far to trust it.** What the software does was read in the code on 23 December 2026. The commands marked "tested" were run against an empty local Postgres 16 database. Nothing has been run against a real model, mailbox, LinkedIn account, Resend account or Vercel deployment. The provider pages could not be opened from the session in which this was written (Vercel's and Microsoft's sites were blocked by its network settings), so every fact about a provider comes from a search result or a documentation extract and carries this mark: **(S)**. Check those facts on the linked page before you rely on them. None of this is legal advice.

**Panel or command.** Most things are done in the admin panel, whose screens were finished on 23 December while this was being written; what is said about them comes from their code. Where it helps, this document also gives a command or an SQL statement that does the same without the panel.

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

| What                                            | Who gets it                                                           | Why, and what to watch for                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel account on the **Pro** plan              | Developer                                                             | The schedule runs every five minutes and one call may take up to 800 seconds. Hobby allows one run every 15 minutes and 300 seconds, and is meant for personal, non-commercial use **(S)** ([schedules](https://vercel.com/docs/cli/schedules))                                                   |
| Postgres database                               | Developer                                                             | The one the website already uses. The role must be allowed to create a schema                                                                                                                                                                                                                     |
| Anthropic API key                               | Developer                                                             | The agents do nothing without it. The account must allow the web search and web fetch tools, which an administrator can switch off in the Claude Console **(S)** ([web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool))                                    |
| A separate domain for outreach                  | Developer buys, founder approves                                      | See below                                                                                                                                                                                                                                                                                         |
| One mailbox on that domain                      | Founder accepts the provider's terms in writing, developer sets it up | It must allow sign-in with a password over SMTP and IMAP. See [which providers work](#which-mailbox-providers-work). Start with one                                                                                                                                                               |
| Resend account with a verified sending domain   | Developer                                                             | Already used by the website's forms. It also mails the morning report. Never use it for outreach: Resend and the other transactional services that were checked forbid cold email ([evidence](research.md#what-the-providers-contracts-allow))                                                    |
| LinkedIn company page and developer application | Founder owns the page, developer applies                              | Optional. Without it, a person posts approved texts by hand. Approval takes time and may be refused                                                                                                                                                                                               |
| Written answer from a Georgian lawyer           | Founder                                                               | Whether named people abroad may be written to. Until then `namedContacts` stays off, and the plan sends nothing to general mailboxes either, because the lawyer is asked about those too. The software does not enforce the second part ([decision 1](compliance.md#decision-1-georgias-own-law)) |
| Sender's real name, title and postal address    | Founder                                                               | Every email carries them. Without the name and the postal address nothing is sent                                                                                                                                                                                                                 |

**Why the main domain is never used for outreach.** Mail providers judge a domain by what is sent from it. If prospects mark outreach as spam, a reputation that is damaged should not be the one that carries offers, contracts and invoices to clients. For the same reason, do not use the account that holds the company's everyday mail: a provider that objects to cold email can suspend the account. The software does not check this. It sends from whatever address is in `OUTREACH_MAILBOXES`.

### What it costs to run

| Item                                  | What is known                                                                                                                                                                                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model, including web searches         | Capped by the setting `dailyBudgetUsd`, **25 US dollars a day by default**. That is at most about 750 dollars in 30 days. Real use is unknown because nothing has run yet. The cap can be passed slightly: it is checked before each model turn, and two runs can be under way at once |
| Vercel Pro, database, domain, mailbox | Prices were not checked. The [strategy](strategy.md#what-each-channel-costs-in-90-days) asks the developer for them by 8 January 2027                                                                                                                                                  |
| Email finder (Hunter)                 | Optional, and used only for named people. Leave it out for now                                                                                                                                                                                                                         |
| People's time                         | About one hour a day once 12 emails a day are being approved ([how this is worked out](outreach-plan.md#how-to-approve-a-draft))                                                                                                                                                       |

The budget day is a UTC day, so it starts again at 04:00 in Tbilisi. Spend is calculated from the price table in the settings (`prices`, `webSearchUsdPer1000`), not from Anthropic's invoice. Compare the two at the end of the first week and whenever prices change. A model that is missing from the table counts as free, so the budget would not stop it. The panel refuses such a model; the command does not.

## 2. Environment variables

These are all the variables the code reads, checked on 23 December 2026 against a search for `process.env` in `src/`. Run the search again after an upgrade:

```bash
grep -rhoE "process\.env\.[A-Z_]+" src | sort -u
```

"Required" means that the setup check counts the system as not ready without it. `ADMIN_PASSWORD` is not part of that check, but without it nobody can use the panel.

| Name                    | Required           | What it is for                                                                     | Format                                                        | How to get it                                                                           | Without it                                                                                                                                                                                                              |
| ----------------------- | ------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Yes                | Everything is stored there, including the settings and the website's form messages | `postgres://user:password@host/database?sslmode=require`      | From the database provider                                                              | Nothing runs. The panel says "No database is configured". The website itself works, but form messages are not saved                                                                                                     |
| `ANTHROPIC_API_KEY`     | Yes                | The agents' model                                                                  | The key as issued                                             | Claude Console. Create one key for this system alone, so that it can be withdrawn alone | No agent runs and nothing is planned. Reading mail, sending approved emails, publishing and the daily erasure go on                                                                                                     |
| `CRON_SECRET`           | Yes                | Vercel sends it with every scheduled call, and the route compares it               | Random text, 16 characters or more                            | `openssl rand -hex 32`                                                                  | The route answers 503 and the system stands still                                                                                                                                                                       |
| `GROWTH_SECRET`         | Yes                | Signs the unsubscribe links                                                        | Random text, 16 characters or more. Shorter counts as not set | `openssl rand -hex 32`. Use another value than for `CRON_SECRET`                        | No email leaves, not even in a rehearsal. Unsubscribe requests get an error (503) instead of a false "invalid link"                                                                                                     |
| `OUTREACH_MAILBOXES`    | Yes                | The mailboxes that outreach is sent from and replies are read in                   | A JSON list on one line, [see below](#the-mailbox-variable)   | From the mailbox provider                                                               | Live sending is refused. A rehearsal still works. No replies are read                                                                                                                                                   |
| `ADMIN_PASSWORD`        | Yes, for the panel | The one shared password of `/admin`                                                | A long passphrase                                             | A password manager                                                                      | The panel is closed and nobody can approve anything                                                                                                                                                                     |
| `RESEND_API_KEY`        | No                 | Emails the morning report, and the website's form messages                         | The key as issued                                             | Resend                                                                                  | The report is only in the panel (Reports, `/admin/reports`). Form messages are saved but not emailed                                                                                                                    |
| `CONTACT_TO`            | No                 | Who receives form messages, and the morning report when the settings name nobody   | Addresses separated by commas                                 | Decide                                                                                  | The recipients written in `src/lib/server/mail.ts` are used                                                                                                                                                             |
| `CONTACT_FROM`          | No                 | Sender of mail to the team                                                         | `Name <address@domain>`, on a domain verified in Resend       | Decide                                                                                  | The sender written in `src/lib/server/mail.ts` is used                                                                                                                                                                  |
| `LINKEDIN_ACCESS_TOKEN` | No                 | Publishes approved LinkedIn posts                                                  | The token as issued                                           | [LinkedIn step](#step-5-linkedin-optional). It lasts 60 days **(S)**                    | Approved posts wait for a person to post them by hand                                                                                                                                                                   |
| `LINKEDIN_AUTHOR_URN`   | No                 | Whose posts they are. Needed together with the token                               | `urn:li:organization:` followed by the page's number          | [LinkedIn step](#step-5-linkedin-optional)                                              | As above                                                                                                                                                                                                                |
| `LINKEDIN_API_VERSION`  | No                 | Fixes the version of LinkedIn's interface                                          | Year and month, such as `202609`                              | LinkedIn's documentation                                                                | The system uses the version of three months ago, and tries four and five months ago if LinkedIn does not know it. Leave it unset unless publishing fails for this reason                                                |
| `HUNTER_API_KEY`        | No                 | Finds and checks business addresses of named people                                | The key as issued                                             | Hunter                                                                                  | The scout relies on published addresses. **Keep it unset** while `namedContacts` is off. Before you set it, the [notice for prospects](compliance.md#7-the-privacy-notice-for-prospects) must say that a finder is used |
| `NODE_ENV`              | No                 | In production the panel's cookie is sent over HTTPS only                           | `production`                                                  | Set by Next.js. Do not set it yourself                                                  | Nothing to do                                                                                                                                                                                                           |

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

**Check:** `psql "$DATABASE_URL" -c "select id from growth.migrations" -c "select value from growth.settings"` shows migrations 1 and 2, `"killSwitch": true`, the scout with `"enabled": false`, and two segments that are enabled.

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

**The unsubscribe link.** Links in emails point to the setting `sending.publicBaseUrl`, by default the main website. To have them match the sender's domain, add the outreach domain to the Vercel project and set `publicBaseUrl` to it with the shell function. The Settings screen shows this setting but does not change it. Whichever address you use must serve the site itself, without a redirect: a mail client's unsubscribe button sends a POST, and the standard forbids answering it with a redirect **(S)** ([RFC 8058](https://www.rfc-editor.org/rfc/rfc8058.html)).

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

**Know this about reading.** The system reads the inbox folder only, not spam. The first time it opens a mailbox it takes nothing and remembers where the inbox ends, so older mail is never imported.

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

| The hosting plan must allow    | Why                                                                                         | Pro **(S)**                       | Hobby **(S)**        |
| ------------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------- | -------------------- |
| A run every five minutes       | Sending keeps a gap of 4 minutes between emails, and replies should stop a sequence quickly | Yes, with up to a minute of delay | No, every 15 minutes |
| Functions of up to 800 seconds | One run of an agent takes minutes, and a turn may hold several                              | Yes                               | No, 300 seconds      |

**Check that calls arrive:**

- In the panel: Agents (`/admin/agents`) has a Scheduler panel with the last call and what it did. The Overview warns when no call has come for 15 minutes.
- In the database, tested: `psql "$DATABASE_URL" -c "select value->>'finishedAt' as finished, value->>'stopped' as stopped, value->>'held' as held from growth.kv where key = 'tick:last'"`. With the kill switch on, `stopped` says "The kill switch is on". That is right at this point.
- In Vercel **(S)**: `vercel schedules list` and `vercel schedules executions list growth-tick --since 1d`.

**Run one turn by hand.** This is a real turn: it reads mail, runs agents, spends money and, when sending is live, sends email.

```bash
curl -sS --max-time 820 -H "Authorization: Bearer $CRON_SECRET" https://www.example.com/api/growth/tick
```

| Answer | Meaning                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | The turn ran. Read `stopped` (why nothing was done), `steps` (each with a `result` or an `error`) and `held` (why no agent was started). A failed step is still a 200 |
| 401    | The secret does not match the deployed one                                                                                                                            |
| 500    | The database could not be reached or set up. The reason is in `stopped`                                                                                               |
| 503    | `CRON_SECRET` is not set in this deployment                                                                                                                           |

### Step 7: Sign in and check the setup

Open `/admin` and sign in with `ADMIN_PASSWORD`. There is one password for everybody and no user names, so the record does not show who approved what. The sign-in lasts seven days.

The setup check is the Health tab of Settings (`/admin/settings?section=health`). It also shows the last scheduler call and why no email was sent. The check covers the parts of the table in section 2, plus the sender's details. **It only looks whether a value is there and has the right form.** Apart from the database, it does not try whether a key or password works. The same check from your terminal sees your terminal's variables, not Vercel's:

```bash
growth 'import { health } from "@/lib/server/growth/orchestrator/health";
console.dir(await health(), { depth: 4 })'
```

### Step 8: Fill in Settings

The founder supplies the values, the developer checks them, both by 22 January 2027. The screen is Settings (`/admin/settings`). It has seven tabs: Operations (kill switch, sending mode, budget, time zone), Agents, Sender, Targeting (named people, regions, limits, segments), Facts, "Data, report and content", and Health.

| Setting                            | Default                                     | What to enter                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sender.name`, `sender.title`      | Empty                                       | The real person who sends and answers                                                                                                                                      |
| `sender.postalAddress`             | Empty                                       | A real postal address of the company                                                                                                                                       |
| `sender.website`                   | The main website                            | Links in the morning report and to the privacy notice use it                                                                                                               |
| `sender.aiDisclosure`              | `auto_only`                                 | Leave it. `never` is a question for the lawyer                                                                                                                             |
| `timezone`                         | `Asia/Tbilisi`                              | The timetable and the report follow it. The budget day does not                                                                                                            |
| `report.hour`, `report.recipients` | 8, and nobody                               | Who gets the morning report. When empty, it goes to `CONTACT_TO` or, without that, to the recipients written in the code                                                   |
| `regions`                          | EU, UK, US and MENA on, OTHER off           | US only until 1 March 2027 ([dates](compliance.md#after-sending-starts))                                                                                                   |
| `segments`                         | All five on                                 | Funded scale-ups and agencies only at first. The Gulf segment's text still names Saudi Arabia and Qatar, where the rules allow no cold email. Rewrite it before it is used |
| `dailyBudgetUsd`                   | 25                                          | Lower it for the first days, for example to 10. The developer sets it on 1 March from February's real spend                                                                |
| `outreach.namedContacts`           | Off                                         | On only after the lawyer's written yes                                                                                                                                     |
| `outreach.draftsPerRun`            | 6, three times each working day             | 2 from 1 February and 4 from 8 February, so that one person can read everything. The sales lead changes it on the evening of the Friday before                             |
| `agents.*.autonomy`                | Scout and chief `auto`, the others `review` | Leave it. With `review`, every outward email, article and post waits for a person                                                                                          |

The Settings screen shows these but does not change them, so they need the shell function: the sending limits (`sending.dailyCapPerMailbox`, the warm-up, the hours, the gap, `pauseAtBounceRate`) and `sending.publicBaseUrl`. The default model and the price table are not there either, although the Agents tab can give one agent another model. Keep the sending limits as shipped.

The segments by command, tested; the two that stay on are listed:

```bash
growth 'import { getSettings, saveSettings } from "@/lib/server/growth/store/settings";
const on = ["scaleup-hiring", "agency-overflow"];
const { segments } = await getSettings();
await saveSettings({ segments: segments.map((s) => ({ ...s, enabled: on.includes(s.key) })) })'
```

**Check:** Settings shows the values, or `psql "$DATABASE_URL" -c "select value from growth.settings"`, which lists only what differs from the defaults.

### Step 9: Import the starter list

The list holds 66 companies. **26 of them are in countries closed to cold email (10 in Saudi Arabia), and the 5 British ones cannot be written to until their legal form is on record.** The button on Pipeline (`/admin/pipeline`) imports all 66 at once, and the scout then spends money on researching all of them. So the developer imports in stages, by command. In the week of 18 January, the 11 US companies in the two live segments, tested:

```bash
growth 'import list from "@/data/growth/starter-prospects.json";
import { importStarterProspects } from "@/lib/server/growth/seed";
const segments = ["scaleup-hiring", "agency-overflow"];
console.log(await importStarterProspects(
  list.filter((c) => c.country === "US" && segments.includes(c.segment))))'
```

**Check:** it prints `{ added: 11, updated: 0, skipped: 0 }`, and the companies are in Pipeline with the stage "new". Running it again is safe: companies the scout has researched, and those on the do-not-contact list, are left alone. For later groups change the filter; [the plan](strategy.md#the-90-day-plan) gives the dates.

The scout researches imported companies first, six at a time, four times a day. Nobody is contacted because of the file alone.

### Step 10: Demo data (for looking around only)

Demo data fills every screen with invented companies. **While it is loaded nothing runs:** no agent, no mail, no publishing. It can be loaded only into a pipeline without real companies, so use a separate database, or do it before step 9.

- **Load:** the button on Pipeline (`/admin/pipeline`) when it is empty, or `growth 'import { loadDemoData } from "@/lib/server/growth/demo"; console.log(await loadDemoData())'`. Tested: 40 companies.
- **Clear:** the button on the same page, or `growth 'import { clearDemoData } from "@/lib/server/growth/demo"; await clearDemoData()'`. It removes the demo and nothing else.

**Check:** the header of the panel shows "Demo data" while it is loaded, and no longer after clearing.

### Step 11: Release the kill switch

In week 1, when steps 1, 2, 6 and 7 are checked and Settings shows the scout off, two segments on and only the US region on, switch the kill switch off in Settings ("Start again"), or save `{ killSwitch: false }` with the shell function. Sending stays off. The mailbox, the sender's details and the starter list follow later, and the setup check shows what is still missing. The agents start at the next slot of the [timetable](#5-daily-and-weekly-operation).

**Check:** the next morning Reports (`/admin/reports`) has a report, the Agents page (`/admin/agents`) shows a run of the chief that ended well, and the Overview shows the spend. In the week of 18 January, after step 9, the sales lead switches the scout on in Settings, Agents. Within a day, Agents shows a run of the scout that ended well.

## 4. Going live in stages

`sending.mode` has three values. The change is made on the Operations tab of Settings (`/admin/settings`). For live sending the panel asks you to type "send live". It refuses while the sender's details, a mailbox with IMAP or `GROWTH_SECRET` are missing, while demo data is loaded, or while the kill switch is on. The shell function checks none of this.

| Stage     | From                                                 | What happens                                                                    |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| `off`     | The start                                            | Agents research and draft. Approved emails wait. Replies are still read         |
| `dry_run` | When the mailbox is ready, on a test company         | Approved emails go through every check and are recorded as sent. Nothing leaves |
| `live`    | 1 February 2027, if the gate on 29 January is passed | Email leaves, 5 a day at first                                                  |

### Stage 1: off

The sales lead reads practice drafts in the week of 25 January. **Do not approve them.** An approved email waits while sending is off and leaves when sending goes live. Reject them all on 29 January ([how](outreach-plan.md#rehearsal)). One approved by mistake can be cancelled in Outreach, view Scheduled.

**Before the next stage, check:** the setup check has no required part missing; the morning report arrives; the agents' runs end without errors.

### Stage 2: rehearsal

Rehearse with a test company of your own, not with prospects. Going live undoes a rehearsal, but that code has never run in production.

1. Create the test company. Replace both occurrences of the domain with one you own and the address with a **general mailbox** there, such as info@. Free-mail addresses and personal addresses are refused by the rules, which is right. Tested:

```sql
with company as (
  insert into growth.companies (name, domain, country, region, segment, summary, fit_score, stage, source)
  values ('Test company', 'test-domain.example', 'US', 'US', 'scaleup-hiring', 'Our own mailbox.', 90, 'qualified', 'test')
  returning id)
insert into growth.contacts (company_id, email, email_kind, country)
select id, 'info@test-domain.example', 'role', 'US' from company;
```

2. Put an approved email in the queue:

```sql
insert into growth.emails (contact_id, company_id, direction, kind, step, subject, body_text, to_addr, status, approved_by)
select k.id, k.company_id, 'out', 'sequence', k.sequence_step, 'A test', 'Hello, this is a test of our own system.', k.email, 'approved', 'person'
from growth.contacts k join growth.companies c on c.id = k.company_id where c.source = 'test';
```

3. Set the mode to dry run and wait for the next turn. The company counts as American, so the email goes only between 17:00 and 01:00 Tbilisi time on a working day. Outside those hours it is put off to the next window.

**Look at:** the text stored for the email, in Outreach (`/admin/outreach?view=sent`) or with `select status, transport, from_addr, body_text from growth.emails order by id desc limit 1`. The status is `sent`, the transport is `dry_run`, and the text ends with the sender's name, the company, the postal address and an unsubscribe link to the right address. If nothing happens, `select value->'steps'->'send' from growth.kv where key = 'tick:last'` gives the reason, and so does the Health tab.

A rehearsal follows the same hours, the same cap of 5 a day and the same gap as live sending. It does not test the mailbox.

### Stage 3: live, to yourselves

This is done by 28 January 2027. Steps 9 to 12 of the [checklist](compliance.md#10-before-sending-is-switched-on) must be done first: the sender's details, the mailbox, the do-not-contact list and the rehearsal. The lawyer's answer is not needed for it, because the test goes only to mailboxes of your own. Make sure that no email to a real prospect is approved: Outreach, view Scheduled, must be empty. By command, this must return 0:

```bash
psql "$DATABASE_URL" -c "select count(*) from growth.emails where status = 'approved'"
```

1. The founder sets the mode to live. At the next turn the rehearsed emails are cancelled, people return to where they were, and Recent activity on the Overview says how many.
2. Queue the test email again with the statement in stage 2, item 2. Use two or three test companies, at different mail providers.
3. When it arrives, check the sender, the footer and the message source (SPF, DKIM and DMARC pass). Reply to one: it must appear in Inbox (`/admin/inbox`) within about ten minutes.
4. On another, use the unsubscribe link, and on a third the mail program's unsubscribe button. Then queue one more email to each: at the next turns it must be cancelled, with "On the suppression list" among the reasons. Emails leave at least four minutes apart, so allow a turn for each.
5. The founder sets the mode back to `off`. Then remove the test companies, their emails and their entries on the do-not-contact list, in this order. The panel cannot remove an entry that came from an opt-out. Tested:

```sql
delete from growth.suppressions where kind = 'email' and value in (
  select k.email from growth.contacts k join growth.companies c on c.id = k.company_id where c.source = 'test');
delete from growth.emails where company_id in (select id from growth.companies where source = 'test');
delete from growth.companies where source = 'test';
```

6. The first live email has started the clock of the warm-up. Start it afresh, so that the real first week has 5 emails a day. Tested:

```bash
growth 'import { saveSettings } from "@/lib/server/growth/store/settings";
await saveSettings({ sending: { warmupStartedAt: null } })'
```

### Stage 4: live, one mailbox at warm-up volume

The founder sets the mode to live on 1 February 2027, if every answer at [the gate](strategy.md#the-gate-at-the-end-of-week-4) is yes.

The system allows each mailbox 5 emails in 24 hours in the first week and 5 more each week, up to 30. The plan stays at 12, because that is what one person can read in an hour. Answers to people who wrote to us are not held back by any limit.

**In the first week the developer looks every day** at Recent activity on the Overview for `mailbox.error` and failed emails, and the sales lead looks into the mailbox itself for bounces and warnings from the provider.

### When to add a mailbox

Only when 30 emails a day are being read and approved, and never to get round a suspension. The plan has no date for it, and two is the most for 2027.

**The warm-up has one clock for all mailboxes.** A mailbox added in week 6 may send 30 emails on its first day. The software has no cap per mailbox. So before you add one, lower `sending.dailyCapPerMailbox` for all, or start the clock again as in stage 3, item 6, which also puts the old mailbox back to 5. Each person keeps getting their emails from the mailbox that wrote first.

## 5. Daily and weekly operation

### What the system does by itself

Times are in the time zone of the settings, Tbilisi by default.

| When                                  | What                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Every five minutes                    | Reads the mailboxes, sends approved emails that are due, publishes approved content, starts due agents   |
| First turn of the day                 | Erases people whose storage period is over, and raises a task for people who asked to be contacted later |
| 02:00                                 | Coach studies replies, edits and rejections                                                              |
| 06:00, 09:30, 13:00, 16:30, every day | Scout researches imported companies first, then looks for new ones                                       |
| 07:00, 11:00, 15:00, working days     | Outreach writes first emails and follow-ups                                                              |
| 08:00, every day                      | Chief writes the morning report                                                                          |
| Monday 08:30                          | Marketing plans the week                                                                                 |
| Tuesday 09:00                         | Marketing writes the article                                                                             |
| Monday, Wednesday and Friday 10:00    | Marketing writes the LinkedIn posts still missing for the week                                           |
| When a reply arrives                  | Inbox agent sorts it, drafts an answer and raises a task                                                 |

A slot that could not run is caught up within four hours, then dropped.

### What arrives every morning

The morning report, of 150 to 300 words, by email and in Reports (`/admin/reports`): what needs a decision, yesterday's numbers, what was learned, problems. If the model fails, a plain list of numbers comes instead. **If no report has come by 09:00, something is wrong;** see [section 6](#6-when-something-goes-wrong).

### What waits for a person

The Overview (`/admin`) lists all of it under "Needs you today".

| What waits                                             | Where                                 | Who                                                  | How long (assumptions from the plan)                        |
| ------------------------------------------------------ | ------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| Replies and interested people. Nothing answers for you | Inbox, `/admin/inbox`                 | Sales lead, at 09:00, 19:00 and 22:00                | Depends on the reply                                        |
| Email drafts                                           | Outreach, `/admin/outreach`           | Sales lead, at 09:30 and 16:00                       | 5 minutes a draft, one hour a day at 12 emails              |
| LinkedIn notes to send by hand                         | Inbox, `/admin/inbox`                 | Founder, Tuesday and Thursday                        | A few minutes each                                          |
| Articles and posts                                     | Content, `/admin/content`             | Technical reviewer and founder, Monday and Wednesday | [About 4.5 hours a week](marketing.md#time-it-takes) in all |
| Lessons and playbook changes                           | Learning, `/admin/learning`           | Owners, in the Friday review                         | Part of 45 minutes                                          |
| Failed runs and failed emails                          | Agents, `/admin/agents`, and Outreach | Developer, daily                                     | Minutes, unless something is broken                         |

Never automatic: a LinkedIn post, whatever the settings, and a LinkedIn note to a person. **Without waiting for anyone,** the coach starts and ends experiments and retires lessons. The owners look at these on Friday in Learning, where a person can restore a lesson or conclude an experiment.

### The developer's week

| Day       | What                                                                                                                                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every day | Overview: is the last scheduler call recent, did any run fail, is the spend inside the budget                                                                           |
| Thursday  | With the sales lead, look through the outreach mailbox, including spam. Mail from people the system does not know is counted but not stored, so only this look finds it |
| Friday    | Take a backup ([section 7](#backups)). Compare the week's spend with the Claude Console                                                                                 |
| Monthly   | Days left on the LinkedIn token; package updates; one trial restore of a backup every three months                                                                      |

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

The kill switch stops agents at their next step and email before the next message. It also stops reading mail. **Opt-outs sent as a reply are therefore not recorded until it is off again;** the unsubscribe link keeps working. To stop only email, set `sending.mode` to `off`: replies and opt-outs are still read.

### Symptoms

| Symptom                       | What the system does by itself                                                                                                                                                                                                                         | What the panel shows                                                                                                                                                                        | What to do                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nothing runs**              | Waits. Slots older than four hours are dropped                                                                                                                                                                                                         | "The scheduler has stopped calling", or a recent call with a reason: "The kill switch is on", "Demo data is loaded", "ANTHROPIC_API_KEY is not set". The setup check marks the missing part | With a reason shown, remove the cause. Without calls: is the schedule enabled in Vercel, is the last production deployment good, did `CRON_SECRET` change without a deployment (401), is it missing (503)? Then run one turn by hand. If calls arrive but one agent is still, look on Agents whether it is switched off                                                                     |
| **No morning report**         | A failed run is tried once more after 5 minutes. If the model fails, a report with numbers only is written. An email that fails is not sent again by itself                                                                                            | Reports has it, or says that today's report is not written yet. Recent activity says when the email failed                                                                                  | Report there but no email: check `RESEND_API_KEY`, the verified domain and the recipients, and send it from the report's page. No report: kill switch, demo data, model key, budget used up overnight, chief switched off. Then have today's report written with the button in Reports                                                                                                      |
| **Emails are not going out**  | Keeps approved emails and tries each turn                                                                                                                                                                                                              | The header shows the sending mode. Outreach shows the next email, the mailboxes and what is missing. The Health tab says why no email was sent at the last call                             | Normal causes: outside 08:00 to 16:00 at the recipient's, a weekend, the day's cap, one email per company domain in 24 hours, 4 minutes between emails, not approved yet. Otherwise: mode off, sender's details, `GROWTH_SECRET` or `OUTREACH_MAILBOXES` missing                                                                                                                            |
| **Emails are cancelled**      | Checks each recipient again just before sending, and cancels when a rule forbids it                                                                                                                                                                    | Outreach, view Rejected, with the reason                                                                                                                                                    | Usually right: opted out, region off, someone at the company replied. For "legal form", see [below](#research-a-company-again)                                                                                                                                                                                                                                                              |
| **Sending paused itself**     | From 20 emails in 7 days on, a bounce rate above 3% sets the mode to off                                                                                                                                                                               | Sending is off, and "Sending paused itself: … bounced" in Recent activity                                                                                                                   | Find out why the addresses were wrong, and take out similar ones. **Switching it on again too early pauses it at once,** because the same seven days are counted. Wait until the bounced emails are older than seven days. Do not raise the limit                                                                                                                                           |
| **A mailbox cannot sign in**  | Sending: the email goes back in the queue for 15 minutes, and the mailbox is left alone for the rest of the turn. **After the sixth failed attempt, about 75 minutes, the email counts as failed for good.** Reading: tried each turn; no mail is lost | "Could not send from …" or a reading error in Recent activity, later emails in Outreach, view Failed. **The setup check stays green,** because it only checks the form                      | Set the mode to `off` at once, so that no more good emails are used up. Test the sign-in as in [step 4](#connect-it). A changed account password revokes Google's app passwords. Look in the provider's administration for a suspension; if there is one, stop and tell the founder. Then new password, deploy, mode live, and [queue the failed emails again](#queue-a-failed-email-again) |
| **LinkedIn publishing fails** | The post goes back to waiting for approval with the reason. It is not tried again by itself                                                                                                                                                            | The post in Content with LinkedIn's answer. The setup check stays green                                                                                                                     | 401: the token has ended; create a new one, deploy, approve again. 403: permission or page role. 426: set `LINKEDIN_API_VERSION`. "May have been posted": look at the page first. If the post is there, use "Mark as posted" in Content; if not, approve it again                                                                                                                           |
| **The model key is wrong**    | Each run fails, is tried once more, then ends as failed. Mail, sending and publishing go on. A reply nobody could read becomes a task for a person after an hour                                                                                       | Failed runs on Agents with "The model API answered 401". The setup check stays green                                                                                                        | New key, deploy, then start the missing work on Agents. An answer of 400 that mentions web search means that the tool is switched off in the Claude Console                                                                                                                                                                                                                                 |
| **The model refuses**         | The run ends as "refused" and is not tried again. The next slot is a new attempt                                                                                                                                                                       | The run on Agents with its trace                                                                                                                                                            | Read the trace. Once is nothing. If it repeats with one company or topic, take that out. If it repeats everywhere, look at the last change to a playbook                                                                                                                                                                                                                                    |
| **The budget is reached**     | No new run starts, and a run under way stops and keeps what it has saved. Mail, sending and publishing go on. It resumes at 04:00 Tbilisi time                                                                                                         | "The daily budget of $… is used up"                                                                                                                                                         | Usually nothing. Look at which agent spent it. Lower the scout's runs before you raise the budget. After a raise, the agents go on at the next turn                                                                                                                                                                                                                                         |
| **The database is down**      | Each call fails with 500 and does nothing. Nothing is sent, because nothing can be read. The unsubscribe link and button give an error, not a false success                                                                                            | "The database does not answer"                                                                                                                                                              | See the provider's status page. Nothing needs restarting: the next turn goes on. Emails cut off while being sent are marked failed and not repeated. Opt-out attempts made meanwhile are lost unless the person tries again, so look in the mailbox. Form messages from the website in that time are not saved                                                                              |
| **A wrong email went out**    | Nothing                                                                                                                                                                                                                                                | Outreach                                                                                                                                                                                    | Kill switch first. Email cannot be called back. The sales lead writes to the person by hand. Then find the cause                                                                                                                                                                                                                                                                            |

### Undoing an action

SQL is given only where the panel has no function for it.

| Action                                | How to undo it                                                                                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kill switch on                        | Switch it off. The next turn reads the waiting mail before it sends, so opt-outs count first. Approved emails then go out within the limits                                                                                  |
| Sending to `off`, or the pause        | Set it to live again, after a pause not before the seven days are over                                                                                                                                                       |
| Rehearsal                             | Undone by the system at the first live turn                                                                                                                                                                                  |
| Email approved by mistake             | Outreach, view Scheduled: cancel it. If it is due at any moment, set sending to `off` first. A sent email cannot be undone                                                                                                   |
| Region, segment or `namedContacts` on | Switch it off. Approved emails to a closed region, and to named people once `namedContacts` is off, are cancelled at sending. **Approved emails in a segment that is switched off still go out,** so cancel them in Outreach |
| Address on the do-not-contact list    | Pipeline, view "Do not contact". The panel removes only an entry that a person added there, not one from an opt-out or a bounce. **Never remove an entry made because the person asked for it**                              |
| Article published by mistake          | Content, on the article's own page: "Unpublish article". It goes back to waiting for approval                                                                                                                                |
| LinkedIn post published by mistake    | Delete it on LinkedIn                                                                                                                                                                                                        |
| Lesson or playbook accepted           | Learning (`/admin/learning`): retire the lesson, or activate the earlier version under Playbooks                                                                                                                             |
| Starter list imported too widely      | Before the scout has researched them: `delete from growth.companies where source = 'starter list' and stage = 'new' and fit_score is null;`                                                                                  |
| A person's details erased             | Cannot be undone, except from a backup                                                                                                                                                                                       |

### Queue a failed email again

First make sure that the mailbox works. In Outreach, view Failed, each email that surely never left can be moved back to "Needs approval", and a person approves it again. An email whose sending was cut off may have arrived, so the panel does not offer it.

After a long mailbox fault there may be many. This puts all that failed in the last day straight back in the queue, still approved:

```sql
update growth.emails set status = 'approved', attempts = 0, error = null, send_after = null, updated_at = now()
where status = 'failed' and sent_at is null and direction = 'out' and updated_at > now() - interval '1 day';
```

All recipient checks are made again before sending. If a newer follow-up has gone out meanwhile, the old one is cancelled by itself.

### Research a company again

The scout does not go back to a company it has already scored. Two cases need it: British companies without a legal form on record, and all researched companies after `namedContacts` is switched on. Clear the score, and the scout takes them up again. It tries each company three times at most, counting earlier tries.

```sql
update growth.companies set fit_score = null, stage = 'new', updated_at = now()
where country = 'GB' and legal_form is null and stage in ('new', 'qualified');
```

For the second case, use this condition instead: `where stage = 'qualified' and region = 'US'`. Each company costs a new research run.

## 7. Upgrades and maintenance

### Deploying a new version

1. Run `npm test` and `npm run typecheck`. Most of the growth tests need `TEST_DATABASE_URL`, an empty Postgres database that they may wipe. Never point it at real data.
2. If the version contains a migration, take a [backup](#backups).
3. Deploy. A turn that is under way is not a danger: work that was cut off is picked up after 20 minutes, and an email that was being sent is marked failed rather than sent twice.
4. Check that the next scheduler call is good.

**Migrations** are in `src/lib/server/growth/schema.ts`. They run by themselves at the first query of the new version, all in one transaction and under a lock, so two servers cannot run them at once. Add a new entry at the end; never edit an old one. There is no way back in the code: after `vercel rollback` **(S)** the old version runs on the new tables. So make changes that the previous version can live with, such as a new column, and drop old columns one version later.

**New defaults** reach an installation only for fields nobody has saved. Lists count as one field: once the segments or claims have been changed, new default segments or claims do not appear.

**Changing the retention periods** means changing the text of `/privacy/prospects` too, which states 30 days and 12 months.

### Changing a secret

For each: create the new value, set it in Vercel, deploy, check, then withdraw the old one.

| Secret                             | What changing it breaks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GROWTH_SECRET`                    | **Every unsubscribe link in emails already sent stops working.** The page says that the link does not work and gives the address to write to; the mail program's one-click button gets an error. A reply of "unsubscribe" still works. The code knows one secret at a time. US law wants an opt-out to work for 30 days after sending, Canadian law for 60. So change it only if it has leaked. The leak itself lets someone unsubscribe others, no more. If you can, stop sending 60 days before; if not, the sales lead reads the mailbox daily for 60 days |
| `CRON_SECRET`                      | Nothing lasting. Calls fail with 401 until the new version is live. Update your own scripts                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ANTHROPIC_API_KEY`                | Nothing, if the old key lives until the new version is live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `OUTREACH_MAILBOXES`               | Set sending to `off` first and live again afterwards, so that failed sign-ins do not use up approved emails. If the **address** changes, follow-ups come from another mailbox than the first email, and nobody reads the old one: keep both entries until the sequences have ended                                                                                                                                                                                                                                                                            |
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

The founder decides and answers within 30 days, as the website promises. The developer carries it out. The daily erasure works by age and does not handle requests, and there is no button.

**1. Block the address first,** so that the person is not found and written to again. The entry is the one thing that is kept. Then note the number that the second statement returns. Tested; replace the address:

```sql
insert into growth.suppressions (kind, value, reason, note)
values ('email', lower('person@company.example'), 'asked for erasure', '2 April 2027')
on conflict (kind, value) do nothing;

select id, full_name, status, company_id from growth.contacts where email = lower('person@company.example');
```

If nothing comes back, search by name: `select id, email, full_name from growth.contacts where full_name ilike '%name%'`. The details may also have been erased already.

**2. Delete the record, the emails and the activity about it.** Save this as `erase.sql` and run it with the number from step 1: `psql "$DATABASE_URL" -v person=12 -f erase.sql`. Open tasks about the person go with the record. Tested:

```sql
\set ON_ERROR_STOP on
begin;
delete from growth.events
where (ref_type = 'contact' and ref_id = :person)
   or (ref_type = 'email' and ref_id in (select id from growth.emails where contact_id = :person))
   or (ref_type = 'handoff' and ref_id in (select id from growth.handoffs where contact_id = :person));
delete from growth.emails where contact_id = :person;
delete from growth.contacts where id = :person;
commit;
```

**3. Search the rest.** The agents' traces and the stored reports can hold names and addresses, and neither this nor the daily erasure reaches them. Run it once with part of the address and once with the surname. Tested; `t::text` searches every column:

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

**Known gap.** An opt-out that arrives from an address whose record is already erased is not recorded. After a deletion on request the block from step 1 covers this. After the daily erasure nothing does, so the sales lead looks for such messages every Thursday and adds the address in Pipeline, view "Do not contact".
