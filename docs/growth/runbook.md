# Growth system runbook

For the developer who deploys and maintains the growth system. It covers setting up, going live, daily operation, faults and maintenance. What we send, to whom and why is in the other [growth documents](README.md); this one is about keeping the machine running. The website, its daily job, the sign-in to the panel and restoring the database are in the [site's runbook](../runbook.md).

**How far to trust it.** What the software does was read in the code on 25 December 2026. The commands marked "tested" were run against an empty local Postgres 16 database. The hosting plan was read from the account: it is Pro. Vercel has built a preview of every pushed commit without an error, but nobody has opened one yet, and the schedule has never called a deployed version. Those preview builds had `DATABASE_URL`, because the account holds that variable for Production, Preview and Development alike. A build now reads the blog's articles from the database but changes nothing in it. Earlier versions of this branch also made the tables during a build, so the schema `growth` most probably exists in that database already; nobody has looked into it. The first request to a preview that needs the database makes or updates the tables too. Nothing has been run against a real model, mailbox, LinkedIn account or Resend account. The provider pages could not be opened from the session in which this was written (Vercel's and Microsoft's sites were blocked by its network settings), so every fact about a provider comes from a search result or a documentation extract and carries this mark: **(S)**. Check those facts on the linked page before you rely on them. None of this is legal advice.

**Panel or command.** Most things are done in the admin panel. Automatic browser tests open its screens with demo data; a few parts that the demo data does not show have not been seen there. Where it helps, this document also gives a command or an SQL statement that does the same without the panel.

## The two tools you need at hand

**A shell function for the system's own code.** Run it from the root of the repository, in bash, with Node 22 or later and `npm install` done. Paste it into the terminal once per session:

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

| What                                            | Who gets it                                                             | Why, and what to watch for                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel account on the **Pro** plan              | In place: the team is on Pro, as read from the account in December 2026 | Do not go down to Hobby. The schedule runs every five minutes and one call may take up to 800 seconds. Hobby allows one run every 15 minutes and 300 seconds, and is meant for personal, non-commercial use **(S)** ([schedules](https://vercel.com/docs/cli/schedules))                                                          |
| Postgres database                               | Developer                                                               | The one the website already uses. The role must be allowed to create a schema                                                                                                                                                                                                                                                     |
| Anthropic API key                               | Developer                                                               | The agents do nothing without it. The account must allow the web search and web fetch tools, which an administrator can switch off in the Claude Console **(S)** ([web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool))                                                                    |
| A separate domain for outreach                  | Developer buys, founder approves                                        | See below                                                                                                                                                                                                                                                                                                                         |
| One mailbox on that domain                      | Founder accepts the provider's terms in writing, developer sets it up   | It must allow sign-in with a password over SMTP and IMAP. See [which providers work](#which-mailbox-providers-work). Start with one                                                                                                                                                                                               |
| Resend account with a verified sending domain   | Developer                                                               | Already used by the website's forms, for the mail to the team and a receipt to the sender. It also mails the morning report and the emails about trouble. Never use it for outreach: Resend and the other transactional services that were checked forbid cold email ([evidence](research.md#what-the-providers-contracts-allow)) |
| LinkedIn company page and developer application | Founder owns the page, developer applies                                | Optional. Without it, a person posts approved texts by hand. Approval takes time and may be refused                                                                                                                                                                                                                               |
| Written answer from a Georgian lawyer           | Founder                                                                 | Whether named people abroad may be written to. Until then `namedContacts` stays off, and the plan sends nothing to general mailboxes either, because the lawyer is asked about those too. The software does not enforce the second part ([decision 1](compliance.md#decision-1-georgias-own-law))                                 |
| Sender's real name, title and postal address    | Founder                                                                 | Every email carries them. Without the name and the postal address nothing is sent                                                                                                                                                                                                                                                 |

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

These are the variables of the growth system and the ones it shares with the website, checked on 25 December 2026 against a search for `process.env` in `src/`. The website's others, such as `ADMIN_TOTP_SECRET`, `ALERT_WEBHOOK_URL` and `RETENTION_DELETE`, are in the [README](../../README.md#deploying). Run the search again after an upgrade:

```bash
grep -rhoE "process\.env\.[A-Z_]+" src | sort -u
```

"Required" means that the setup check counts the system as not ready without it. `ADMIN_PASSWORD` is not part of that check, but without it nobody can use the panel.

| Name                    | Required           | What it is for                                                                                                                                                                        | Format                                                                                     | How to get it                                                                           | Without it                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Yes                | Everything is stored there, including the settings and the website's form messages                                                                                                    | `postgres://user:password@host/database?sslmode=require`                                   | From the database provider                                                              | Nothing runs, and nobody can sign in to the panel. The website itself works, but form messages are not saved: the sender is told that the message was not sent                                                                                                                                                                  |
| `ANTHROPIC_API_KEY`     | Yes                | The agents' model                                                                                                                                                                     | The key as issued                                                                          | Claude Console. Create one key for this system alone, so that it can be withdrawn alone | No agent runs and nothing is planned. Reading mail, sending approved emails, publishing and the daily erasure go on                                                                                                                                                                                                             |
| `CRON_SECRET`           | Yes                | Vercel sends it with every scheduled call: to `/api/growth/tick`, and to the website's daily job `/api/cron`. Both compare it                                                         | Random text, 16 characters or more                                                         | `openssl rand -hex 32`                                                                  | Both routes answer a plain 404 and neither job runs. If it is set but shorter than 16 characters, only the daily job runs. The reason is in the server log and in Settings, Health. The panel then refuses both the dry run and live sending                                                                                    |
| `GROWTH_SECRET`         | Yes                | Signs the unsubscribe links                                                                                                                                                           | Random text, 16 characters or more. Shorter counts as not set                              | `openssl rand -hex 32`. Use another value than for `CRON_SECRET`                        | No email leaves, not even in a rehearsal. Unsubscribe requests get an error (503) instead of a false "invalid link"                                                                                                                                                                                                             |
| `OUTREACH_MAILBOXES`    | Yes                | The mailboxes that outreach is sent from and replies are read in                                                                                                                      | A JSON list on one line, [see below](#the-mailbox-variable)                                | From the mailbox provider                                                               | Live sending is refused. A rehearsal still works. No replies are read                                                                                                                                                                                                                                                           |
| `ADMIN_PASSWORD`        | Yes, for the panel | The one shared password of `/admin`                                                                                                                                                   | A long passphrase. The code asks for no minimum length, so nothing warns about a short one | A password manager                                                                      | The panel is off and nobody can approve anything                                                                                                                                                                                                                                                                                |
| `ADMIN_TOTP_SECRET`     | No, but advised    | The panel then also asks for a code from an authenticator app                                                                                                                         | A secret in base32                                                                         | As the [site's runbook](../runbook.md#turning-on-the-second-factor-for-the-panel) says  | The password alone opens a panel that can send mail and spend money                                                                                                                                                                                                                                                             |
| `RESEND_API_KEY`        | No                 | Emails the morning report and the warnings about trouble, and the website's form messages: to the team, and a receipt to the sender. A form email that fails is tried up to six times | The key as issued                                                                          | Resend                                                                                  | The report is only in the panel (Reports, `/admin/reports`). Form messages are saved but not emailed                                                                                                                                                                                                                            |
| `CONTACT_TO`            | No                 | Who receives form messages, and the morning report when the settings name nobody                                                                                                      | Addresses separated by commas                                                              | Decide                                                                                  | The recipients written in `src/lib/server/mail.ts` are used                                                                                                                                                                                                                                                                     |
| `CONTACT_FROM`          | No                 | Sender of mail to the team                                                                                                                                                            | `Name <address@domain>`, on a domain verified in Resend                                    | Decide                                                                                  | The sender written in `src/lib/server/mail.ts` is used                                                                                                                                                                                                                                                                          |
| `LINKEDIN_ACCESS_TOKEN` | No                 | Publishes approved LinkedIn posts                                                                                                                                                     | The token as issued                                                                        | [LinkedIn step](#step-5-linkedin-optional). It lasts 60 days **(S)**                    | Approved posts wait for a person to post them by hand                                                                                                                                                                                                                                                                           |
| `LINKEDIN_AUTHOR_URN`   | No                 | Whose posts they are. Needed together with the token                                                                                                                                  | `urn:li:organization:` followed by the page's number                                       | [LinkedIn step](#step-5-linkedin-optional)                                              | As above                                                                                                                                                                                                                                                                                                                        |
| `LINKEDIN_API_VERSION`  | No                 | Fixes the version of LinkedIn's interface                                                                                                                                             | Year and month, such as `202609`                                                           | LinkedIn's documentation                                                                | The system uses the version of three months ago, and tries four and five months ago if LinkedIn does not know it. Leave it unset unless publishing fails for this reason                                                                                                                                                        |
| `HUNTER_API_KEY`        | No                 | Finds and checks business addresses of named people                                                                                                                                   | The key as issued                                                                          | Hunter                                                                                  | The scout relies on published addresses. **Keep it unset** until the founder has decided on it ([D19](compliance.md#still-open)). The [notice for prospects](compliance.md#7-the-privacy-notice-for-prospects) says that we may use an address finder. An address counts only if Hunter names the public page where it was seen |
| `NODE_ENV`              | No                 | In production the panel's cookie is sent over HTTPS only                                                                                                                              | `production`                                                                               | Set by Next.js. Do not set it yourself                                                  | Nothing to do                                                                                                                                                                                                                                                                                                                   |

`RESEND_API_URL` and `TURNSTILE_VERIFY_URL` are for the tests: leave them unset in production. `NEXT_PHASE`, `NEXT_RUNTIME` and `ON_VERCEL` are set by Next.js and by the build. Not read by the application: `DOCKER` (in `next.config.ts`, for the development container) and `TEST_DATABASE_URL` (the tests). The Anthropic library itself also reads variables such as `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`. Do not set them in production.

**Where to set them.** In the Vercel project, for the **Production** environment only, marked as sensitive. A preview deployment that had the production database could change real data. `DATABASE_URL` is in that state now: as read from the account on 24 December 2026, the database integration has set it for Production, Preview and Development alike, and whether previews get a database of their own could not be read. A preview has no panel password, and the schedule calls production only **(S)**, so a preview runs no agent. But its first request that needs the database brings the tables there up to date with the preview's code, it reads the blog's articles, and it stores what the website's forms send. Decide whether to keep that or to give previews their own database. A change takes effect only after a new deployment **(S)**. From the command line: `vercel env add NAME --environment production --sensitive` **(S)**.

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

**The system ships stopped:** the kill switch is on until somebody releases it. Behind it the agents are on, and all regions but OTHER and all five segments are open. **As soon as the switch is released with the schedule, the database and the model key in place, the scout starts researching and spending.** That is why the regions, the segments and the scout are set first and the switch is released last.

**What a merge into `main` does by itself.** Vercel deploys the production branch at once, also when the checks on GitHub fail, unless branch protection requires `check` and `test`. The new panel is live from that moment, under the password that the website's panel already has. `/privacy/prospects` is public and in the sitemap. The first request that needs the database makes the tables of the growth system; a build never does. `CRON_SECRET` may exist already, for the website's daily job: with 16 characters or more the schedule starts with the deployment, and each call only records that the system is stopped, unless a stored settings row says `"killSwitch": false` (next paragraph). If it is missing, `/api/cron` and `/api/growth/tick` are both refused.

### Before the merge: settings that a preview may have left

The kill switch is on by default, but a saved value goes before the default. If somebody ever switched it on and off again in a panel that ran on the production database, `false` is stored there, and the agents would start with the first scheduled call after the merge. So look before you merge. Tested:

```bash
psql "$DATABASE_URL" -c "select value->'killSwitch' as kill_switch, value->'facts' as facts from growth.settings"
```

- **"relation does not exist", no row, or an empty `kill_switch`:** nothing is stored, and the system starts stopped.
- **`true`:** it starts stopped.
- **`false`:** run the statement under [To stop everything](#to-stop-everything) before the merge.
- **`facts` is not empty:** the lists saved there replace the shipped ones. After the merge, compare them with the shipped lists in `src/lib/growth/settings.ts`.

Earlier versions of this branch also counted failed sign-ins in `growth.kv`. Nothing reads or removes those rows any more. If the table exists, delete them:

```sql
delete from growth.kv where key like 'signin:%';
```

### When each step is due

As set by the [plan](strategy.md#the-90-day-plan). The steps are numbered by subject, and step 11 comes before some of the others:

| By                      | Steps                                                |
| ----------------------- | ---------------------------------------------------- |
| 8 January 2027 (week 1) | 1, 2, 6 and 7, then 11                               |
| 15 January              | 3 and 4                                              |
| Week of 18 January      | 9, by the sales lead, who then switches the scout on |
| 22 January              | 8, the values that the founder supplies              |
| When wanted             | 5 and 10                                             |

### Step 1: The database

1. Set `DATABASE_URL` in your terminal. The tables are made at the first query: first the website's, in `public`, then the growth system's, in a schema of their own called `growth`. They may be there already, made for a preview ("How far to trust it" at the top of this page says why); that changes nothing in the steps below, unless settings were saved there too: see the [check before the merge](#before-the-merge-settings-that-a-preview-may-have-left).
2. Keep everything stopped, close the regions that wait and switch the scout off until week 3. The [plan](strategy.md#the-90-day-plan) starts with the US alone. Tested, except for the part about the scout, which was only read in the code:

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
3. Set `ANTHROPIC_API_KEY` too and deploy again. The kill switch keeps the agents still.

**The model and the account's data terms.** The model in the shipped settings is `claude-opus-5-6`. According to Anthropic's API reference, as read on 10 December 2026, it is only served to an account that allows 30 days of data retention **(S)**. An account under zero data retention gets an error and has to choose `claude-opus-5-5` in Settings, Agents, "Model for all agents", unless Anthropic has agreed otherwise in writing. This is a statement about a provider's terms, which change, and nothing in this repository proves it. The owner checks it before the first run.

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

`vercel.json` declares two jobs, in two lists:

| Job                     | List in Vercel | What it calls      | When                     |
| ----------------------- | -------------- | ------------------ | ------------------------ |
| The website's daily job | Cron Jobs      | `/api/cron`        | Once a day, at 03:17 UTC |
| `growth-tick`           | Schedules      | `/api/growth/tick` | Every five minutes       |

**Look at both lists after the first deployment.** Schedules are Vercel's newer kind of timed call **(S)**. The rest of this step is about `growth-tick`; the daily job is in the [site's runbook](../runbook.md).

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
| 404    | Refused: the secret does not match the deployed one, is not set in this deployment, or has fewer than 16 characters. In the last two cases the server log and Settings, Health say so                                        |
| 500    | The database could not be reached or set up. The reason is in `stopped`                                                                                                                                                      |

### Step 7: Sign in and check the setup

Open `/admin` and sign in with `ADMIN_PASSWORD`. If `ADMIN_TOTP_SECRET` is set, it also asks for the code from the authenticator app. There is one password for everybody and no user names: the Activity log ties what was done to a sign-in, not to a person. A sign-in lasts 12 hours. After five tries from one place it refuses for 15 minutes. The [site's runbook](../runbook.md#turning-on-the-second-factor-for-the-panel) says how to turn the code on.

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

The list holds 66 companies. **26 of them are in countries closed to cold email (10 in Saudi Arabia), and the 5 British ones cannot be written to until their legal form is on record.** "Import starter list" on Pipeline (`/admin/pipeline`) takes a company only if its country is open at that moment, by its rule and its region, and its segment is switched on. The dialog says how many it takes, and names the countries and the segments it leaves out. So set the regions and segments first.

Press it again each time a region or a segment is switched on. Under the plan it takes these, counted by running the preview with the settings of each week and named contacts off:

| Week | Switched on by then               | New companies               |
| ---- | --------------------------------- | --------------------------- |
| 3    | US; funded scale-ups and agencies | 11                          |
| 8    | AI segment, if approved           | 5                           |
| 9    | UK                                | 2                           |
| 11   | EU                                | 3, or 5 with the AI segment |
| 12   | MENA and the Gulf segment         | 6, or 8 with the AI segment |

Mid-market adds 10 in all: 6 in the US, 3 in the UK and 1 in Spain, which is closed to email, so 9 by the button. With everything as shipped the button takes 40 of the 66, and 22 with only the US open and all segments on. If a dialog shows such a number in week 3, a switch is wrong: cancel.

**Check:** the message says "Starter list: 11 added, 0 updated, 0 skipped" and what was left out, and the companies are in Pipeline with the stage "new". Running it again is safe: companies the scout has researched, stopped ones, and those on the do-not-contact list are left alone.

**Once named contacts are on, the button also takes companies in blocked countries,** for LinkedIn notes, as soon as their region and segment are on: 8 with the EU and 10 more with MENA. The plan [holds them back](outreach-plan.md#the-starter-prospect-list) until the lawyer has answered. In that case only, import by command and name the countries. Tested:

```bash
growth 'import list from "@/data/growth/starter-prospects.json";
import { importStarterProspects } from "@/lib/server/growth/seed";
console.log(await importStarterProspects(
  list.filter((c) => ["FR", "IE", "SE", "LT"].includes(c.country))))'
```

It follows the regions and segments as the button does. With the EU open and the AI segment off it prints `{ added: 3, updated: 0, skipped: 0, closed: {}, segmentsOff: { 'Teams shipping AI features': 2 } }`. For the UAE the list is `["AE"]`.

The scout researches imported companies first, six at a time, four times a day, and leaves out those in a country that has been closed since. Nobody is contacted because of the file alone.

### Step 10: Demo data (for looking around only)

Demo data fills every screen with invented companies. **While it is loaded nothing runs:** no agent, no mail, no publishing. It can be loaded only into a pipeline without real companies, so use a separate database, or do it before step 9.

- **Load:** the button on Pipeline (`/admin/pipeline`) when it is empty, or `growth 'import { loadDemoData } from "@/lib/server/growth/demo"; console.log(await loadDemoData())'`. Tested: 40 companies.
- **Clear:** the button on the same page, or `growth 'import { clearDemoData } from "@/lib/server/growth/demo"; await clearDemoData()'`. It removes the demo and nothing else. A playbook written by hand, changed settings and entries on the do-not-contact list stay, also when they were made while the demo was loaded.

**Check:** the header of the panel shows "Demo data" while it is loaded, and no longer after clearing.

### Step 11: Release the kill switch

In week 1, when steps 1, 2, 6 and 7 are checked and Settings shows the scout off, two segments on and only the US region on, switch the kill switch off in Settings ("Start again"), or save `{ killSwitch: false }` with the shell function. Sending stays off. The mailbox, the sender's details and the starter list follow later, and the setup check shows what is still missing. The agents start at the next slot of the [timetable](#5-daily-and-weekly-operation).

**Check:** the next morning Reports (`/admin/reports`) has a report, the Agents page (`/admin/agents`) shows a run of the chief that ended well, and the Overview shows the spend. In the week of 18 January, after step 9, the sales lead switches the scout on in Settings, Agents. Within a day, Agents shows a run of the scout that ended well.

## 4. Going live in stages

`sending.mode` has three values. The change is made on the Operations tab of Settings (`/admin/settings`). For live sending the panel asks you to type "send live". It refuses while the sender's details, a mailbox with IMAP, `GROWTH_SECRET` or `CRON_SECRET` are missing, while demo data is loaded, or while the kill switch is on. The dry run needs the same, except for the mailbox. The box also says that the panel cannot check the law, and asks for the lawyer's written answer. The shell function checks none of this.

| Stage     | From                                                              | What happens                                                                    |
| --------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `off`     | The start                                                         | Agents research and draft. Approved emails wait. Replies are still read         |
| `dry_run` | After the practice drafts, on a test company. It needs no mailbox | Approved emails go through every check and are recorded as sent. Nothing leaves |
| `live`    | 1 February 2027, if the gate on 29 January is passed              | Email leaves, 5 a day at first                                                  |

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
5. The founder sets the mode back to `off`. Then remove the test companies, their emails and their entries on the do-not-contact list, in this order. The panel cannot delete a company, or an entry that came from an opt-out. Put your test domains in the third line, several as `('one.example'), ('two.example')`. Tested in `psql`, also after an opt-out and with a company that was held by a message naming it:

```sql
begin;
create temp table test_domain (domain text) on commit drop;
insert into test_domain values ('test-domain.example');

create temp table test_company on commit drop as
  select id from growth.companies where domain in (select domain from test_domain);
create temp table test_contact on commit drop as
  select id, email from growth.contacts where company_id in (select id from test_company);
create temp table test_email on commit drop as
  select id from growth.emails
  where company_id in (select id from test_company) or contact_id in (select id from test_contact);

delete from growth.events where
     (ref_type = 'company' and ref_id in (select id from test_company))
  or (ref_type = 'contact' and ref_id in (select id from test_contact))
  or (ref_type = 'email' and ref_id in (select id from test_email))
  or (ref_type = 'handoff' and ref_id in (select id from growth.handoffs
        where company_id in (select id from test_company)))
  or data->>'domain' in (select domain from test_domain);
delete from growth.suppressions where value in (select email from test_contact)
  or value in (select domain from test_domain)
  or split_part(value, '@', 2) in (select domain from test_domain);
delete from growth.emails where id in (select id from test_email);
delete from growth.companies where id in (select id from test_company);
commit;
```

The to-dos about the test companies go with them. One can stay in Inbox: "Someone we cannot place asked not to be contacted", if you wrote from an address the system did not know. It collects such messages from everybody, so read its lines before you dismiss it, and remove your own address from the list with `delete from growth.suppressions where value = 'your-address'`.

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

| What waits                                                                                                        | Where                                 | Who                                                 | How long (assumptions from the plan)                        |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| Replies and interested people, and to-dos that hold a company until somebody closes them. Nothing answers for you | Inbox, `/admin/inbox`                 | Sales lead, at 09:00, 19:00 and 22:00               | Depends on the reply                                        |
| Email drafts                                                                                                      | Outreach, `/admin/outreach`           | Sales lead, at 09:30 and 16:00                      | 5 minutes a draft, one hour a day at 12 emails              |
| LinkedIn notes to send by hand                                                                                    | Inbox, `/admin/inbox`                 | Founder, Tuesday and Thursday                       | A few minutes each                                          |
| Articles and posts                                                                                                | Content, `/admin/content`             | Technical reviewer and founder, Wednesday to Friday | [About 4.5 hours a week](marketing.md#time-it-takes) in all |
| Lessons, playbook changes, experiments to start or conclude                                                       | Learning, `/admin/learning`           | Owners, in the Friday review                        | Part of 45 minutes                                          |
| Published pieces that say something the fact sheet no longer carries                                              | Overview, and Settings, Facts         | Founder                                             | Minutes                                                     |
| Messages from the website's forms                                                                                 | Website messages, `/admin/messages`   | Sales lead                                          | The same day                                                |
| Failed runs and failed emails                                                                                     | Agents, `/admin/agents`, and Outreach | Developer, daily                                    | Minutes, unless something is broken                         |

Never automatic: a LinkedIn post, whatever the settings, and a LinkedIn note to a person. While the coach is in review, its lessons, playbooks, experiments, conclusions and retirements all wait in Learning. In auto none of them does. A person can restore a lesson ("Bring back") or end an experiment ("Conclude") at any time.

### The developer's week

| Day       | What                                                                                                                                                                                                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every day | Overview: is the last scheduler call recent, did any run fail, is the spend inside the budget                                                                                                                                                                                                                |
| Thursday  | With the sales lead, look through the outreach mailbox, including spam. The system acts on an opt-out from people it does not know, and raises a to-do when such a message names a company we wrote to, but it does not store their mail and does not read the spam folder, so only this look finds the rest |
| Friday    | Take a backup ([section 7](#backups)). Compare the week's spend with the Claude Console                                                                                                                                                                                                                      |
| Monthly   | Days left on the LinkedIn token; package updates; one trial restore of a backup every three months                                                                                                                                                                                                           |

## 6. When something goes wrong

**Look in this order:** the banner and "Recent activity" on the Overview, the Scheduler panel on Agents, the setup check in Settings, then the function's log in Vercel.

### To stop everything

| How                                                                                                                | What to do                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| In the panel                                                                                                       | Settings (`/admin/settings`), Operations tab, "Stop everything"                                                               |
| In the database, also when the panel says that the growth system's data cannot be read, or when nobody can sign in | The statement below                                                                                                           |
| If neither can be reached                                                                                          | `vercel schedules disable growth-tick` **(S)**, or withdraw the Anthropic key and change the mailbox password at the provider |

Tested:

```sql
insert into growth.settings (key, value) values ('main', '{"killSwitch": true}')
on conflict (key) do update set value = growth.settings.value || excluded.value, updated_at = now();
```

It is on in a new installation, also while nothing has been saved in the settings. The kill switch stops agents at their next step and email before the next message. What is under way ends first: an answer a model is already writing, whose work is kept, the one email or post being handed over, and one round of reading mail. An email, answer, article, lesson, playbook or experiment that an agent on "Auto" finishes in that moment waits for a person. Companies the scout saves in that moment are kept as usual. It also stops reading mail and the daily erasure. **Opt-outs sent as a reply are therefore not recorded until it is off again;** the unsubscribe link keeps working. To stop only email, switch sending off in Settings, Operations: replies and opt-outs are still read.

### Symptoms

| Symptom                                                         | What the system does by itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | What the panel shows                                                                                                                                                                                     | What to do                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Nothing runs**                                                | Waits. Slots older than four hours are dropped                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | "The scheduler has stopped calling", or a recent call with a reason: "The kill switch is on", "Demo data is loaded", "ANTHROPIC_API_KEY is not set". The setup check marks the missing part              | With a reason shown, remove the cause. Without calls: is the schedule enabled in Vercel, is the last production deployment good, did `CRON_SECRET` change without a deployment, or is it missing or too short (both answer 404)? Then run one turn by hand. If calls arrive but one agent is still, look on Agents whether it is switched off                                                                                                                |
| **No morning report**                                           | A failed run is tried once more after 5 minutes. If the chief has written nothing an hour after its time, a report with numbers only is written, and at once when there is no key or no budget. An email that fails is tried again after 15, 30 and 60 minutes and then every two hours, up to 16 hours after the report's hour                                                                                                                                                                                                                                                                                                                              | Reports has it, or says that today's report is not written yet. Recent activity says when the email failed                                                                                               | Report there but no email: check `RESEND_API_KEY`, the verified domain and the recipients, and send it from the report's page. No report at all: kill switch, demo data, chief switched off, or the scheduler. Then have today's report written with the button in Reports                                                                                                                                                                                   |
| **Emails are not going out**                                    | Keeps approved emails and tries each turn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | The header shows the sending mode. Outreach shows the next email, the mailboxes and what is missing. The Health tab says why no email was sent at the last call                                          | Normal causes: outside 08:00 to 16:00 at the recipient's, a weekend, the day's cap, one email per company domain in 24 hours, 4 minutes between emails, a segment that is switched off or an open to-do about the company (both "On hold"), not approved yet. Also: a mailbox could not be read in the last 15 minutes, which holds first emails and follow-ups back. Otherwise: mode off, sender's details, `GROWTH_SECRET` or `OUTREACH_MAILBOXES` missing |
| **Emails are withdrawn or blocked**                             | Checks recipient and wording again just before sending. A recipient who may not be written to: withdrawn. A wording that breaks a rule by now, such as a claim taken off the fact sheet: blocked. An email that no person read, and that now has only the recipient's own record behind a certificate, a partnership or an award: back to Needs approval                                                                                                                                                                                                                                                                                                     | Outreach, view Rejected, Blocked or Needs approval, with the reason                                                                                                                                      | Usually right: opted out, company stopped, region off, someone at the company replied. Blocked ones can be corrected ("Fix and approve"). For "legal form", see [below](#research-a-company-again)                                                                                                                                                                                                                                                           |
| **Sending paused itself**                                       | From 20 emails in 7 days on, a bounce rate above 3% sets the mode to off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Sending is off, and "Sending paused itself: … bounced" in Recent activity                                                                                                                                | Find out why the addresses were wrong, and take out similar ones. The dialog "Go live" names the bounces and says when they drop under the limit by themselves. **Going live accepts them:** from then on only later emails count, so nothing stops you from going on too early. Do not raise the limit                                                                                                                                                      |
| **A mailbox cannot sign in, or is over its provider's limit**   | Sending: the mailbox rests for 15 minutes, then longer each time, up to 4 hours. Its emails wait unharmed, and only the sign-in is tried. Trouble with the sign-in ends when the server accepts it again; any other trouble ends only when an email has really left. Reading: tried each turn; no mail is lost, and first emails and follow-ups wait in all mailboxes meanwhile                                                                                                                                                                                                                                                                              | The state of the mailbox in Outreach and Settings, Operations, and an entry in Recent activity. After half an hour the owners get an email. The setup check stays green, because it only checks the form | Test the sign-in as in [step 4](#connect-it). A changed account password revokes Google's app passwords. Look in the provider's administration for a suspension; if there is one, switch sending off and tell the founder. Then new password and deploy. The emails go on by themselves, at the latest when the rest is over. Read the mailbox by hand until then                                                                                            |
| **One email is refused again and again**                        | It is tried after 15 minutes, 30 minutes, 1, 2, 4 and 8 hours and then every 12 hours, and given up after more than five tries over at least a day. When the reason is in words the system does not know, the mailbox rests as well: the email is given up after a day if it is the only one, after a week if several are refused and nothing gets through, and never more than one a day for each mailbox. If the receiving server says that the address does not exist, the address goes on the do-not-contact list at once. A refusal that is about our own address, our server or a filter puts nobody there. A refusal of the text itself fails at once | Outreach, view Failed, with the server's words, and Recent activity                                                                                                                                      | Read the reason. "Try again" puts it back under Needs approval, "Set aside" closes it                                                                                                                                                                                                                                                                                                                                                                        |
| **LinkedIn publishing fails**                                   | The post goes back to waiting for approval with the reason. It is not tried again by itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The post in Content with LinkedIn's answer. The setup check stays green                                                                                                                                  | 401: the token has ended; create a new one, deploy, approve again. 403: permission or page role. 426: set `LINKEDIN_API_VERSION`. "May have been posted": look at the page first. If the post is there, use "Mark as posted" in Content; if not, approve it again                                                                                                                                                                                            |
| **The model key is wrong**                                      | Each run fails, is tried once more, then ends as failed. After three failed jobs in a row the owners get an email. Mail, sending and publishing go on. A reply nobody could read becomes a task for a person after an hour                                                                                                                                                                                                                                                                                                                                                                                                                                   | Failed runs on Agents with "The model API answered 401". The setup check stays green                                                                                                                     | New key, deploy, then start the missing work on Agents. An answer of 400 that mentions web search means that the tool is switched off in the Claude Console                                                                                                                                                                                                                                                                                                  |
| **The model refuses**                                           | The run ends as "refused" and is not tried again. The next slot is a new attempt                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The run on Agents with its trace                                                                                                                                                                         | Read the trace. Once is nothing. If it repeats with one company or topic, take that out. If it repeats everywhere, look at the last change to a playbook                                                                                                                                                                                                                                                                                                     |
| **The budget is reached**                                       | No new run starts, and a run under way stops and keeps what it has saved. Mail, sending and publishing go on. It resumes at 04:00 Tbilisi time                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | "The daily budget of $… is used up"                                                                                                                                                                      | Usually nothing. Look at which agent spent it. Lower the scout's runs before you raise the budget. After a raise, the agents go on at the next turn                                                                                                                                                                                                                                                                                                          |
| **The database is down**                                        | Each call fails with 500 and does nothing. Nothing is sent, because nothing can be read. The unsubscribe link and button give an error, not a false success                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | "The database does not answer". Nobody can sign in, so the panel's kill switch cannot be reached either                                                                                                  | See the provider's status page. Nothing needs restarting: the next turn goes on. Emails cut off while being sent are marked failed and not repeated. Opt-out attempts made meanwhile are lost unless the person tries again, so look in the mailbox. Form messages from the website in that time are not saved: the visitor is told that the message was not sent, and an alert goes out ([site's runbook](../runbook.md#an-alert-says))                     |
| **The growth system's tables cannot be read, and the rest can** | The website goes on, and so do its forms and the daily job. Each call of `growth-tick` fails with 500, so no agent runs and nothing is sent. `/blog` keeps its last copy, and `/sitemap.xml` answers with an error until the tables can be read again                                                                                                                                                                                                                                                                                                                                                                                                        | "The growth system's data cannot be read". `/api/health` is ok. Website messages, the export, CVs and the Activity log work; the other pages can show an error under the banner                          | A migration or a table of the schema `growth` is at fault, and the server log names it. Repair it. Until then the kill switch can only be set with the SQL above                                                                                                                                                                                                                                                                                             |
| **A wrong email went out**                                      | Nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Outreach                                                                                                                                                                                                 | Kill switch first. Email cannot be called back. The sales lead writes to the person by hand. Then find the cause                                                                                                                                                                                                                                                                                                                                             |

### Undoing an action

SQL is given only where the panel has no function for it.

| Action                                                                          | How to undo it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kill switch on                                                                  | Switch it off. The next turn reads the waiting mail before it sends, so opt-outs count first. Approved emails then go out within the limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Sending to `off`, or the pause                                                  | Set it to live again, after a pause once the cause is found                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Rehearsal                                                                       | Undone by the system at the first live turn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Email approved by mistake                                                       | Outreach, view Scheduled: "Do not send". If it is due at any moment, set sending to `off` first. A sent email cannot be undone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Region, segment or `namedContacts` on                                           | Switch it off. Approved emails to a closed region are withdrawn when their time comes. Unsent emails to named people are blocked at once. Approved emails in a segment that is switched off are held until it is on again; take them out with "Do not send" if they should never go                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Address on the do-not-contact list                                              | Pipeline, view "Do not contact". The panel removes an entry that was our own decision or came from a bounce, not one from an opt-out or a complaint. **Never remove an entry made because the person asked for it**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Reply read as an opt-out by mistake                                             | Inbox, the reply's page: "This was no opt-out". Where the message is not stored, "Lift the stop" on the company's page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Company held because a stranger's message names it                              | Read the message in the mailbox, then "Mark done" on the to-do. That ends the hold and brings nobody back: withdrawn emails and ended sequences stay ended. A developer can [take the company up again](#take-up-a-company-again-after-a-strangers-message)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Outreach to a company stopped                                                   | The company's page in Pipeline: "Lift the stop". Whoever objected stays on the do-not-contact list, and ended sequences do not start again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Company marked won, lost or "Not a fit"                                         | The company's page: "Put back"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Article published by mistake                                                    | Content, on the article's own page: "Unpublish". It goes back to waiting for approval                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| LinkedIn post published by mistake                                              | Delete it on LinkedIn                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Lesson or playbook accepted                                                     | Learning (`/admin/learning`): retire the lesson, or activate the earlier version under Playbooks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Starter list imported too widely, because a region or segment was on by mistake | Switch it off. Companies in a closed country are not researched. For the rest, before the scout has researched them, name the countries that came in by mistake: `delete from growth.companies c where source = 'starter list' and stage = 'new' and fit_score is null and country in ('AE') and outreach_stopped_at is null and not exists (select 1 from growth.contacts k where k.company_id = c.id);` Tested. For a segment, put `segment = 'gulf-digital'` in the place of the country. Companies somebody has stopped, or added a contact to, stay: deleting one would delete the stop with it, and the next import would bring the company back as one that may be written to. If the statement took companies you wanted, press "Import starter list" again |
| A person's details erased                                                       | Cannot be undone, except from a backup                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### Queue a failed email again

Trouble with a mailbox uses up no emails: they wait until it works again. So an email in Outreach, view Failed, was refused for itself or its sending was cut off.

- **It surely never left:** "Try again" moves it back to Needs approval, where a person approves it again or corrects it. "Set aside" closes it.
- **It may have arrived,** because its sending was cut off: the panel does not offer to send it again. Look in the sent folder of the mailbox. The sequence goes on by itself.

All checks are made again before sending.

### Research a company again

Open the company in Pipeline and press "Research again". It is researched in the next run of the scout, before all others, and its fit score can change. The panel refuses it for a company that was written to already, that was stopped, or whose country is closed. If a related company is stopped while the job waits, it is skipped and costs nothing.

The scout also goes back by itself, in turns with its search for new companies, when the record lacks something the settings ask for:

- a British company without a legal form on record, or without the page that states it;
- a company without anybody on record, after `namedContacts` is switched on;
- a ready company for which no address was found, once;
- a company that was below the bar for the fit score, after the bar was lowered.

Each company gets such a look once in 30 days at most, and each costs a research run. If you know the legal form or the country yourself, enter it on the company's page under "Correct the country or the legal form". The form needs the page that states it. An imported company that three runs could not finish is given up, and Recent activity says so.

### Take up a company again after a stranger's message

A message from somebody unknown that names a company ends the emails to everybody on record there, and closing the to-do "Does this ask us to stop writing to ...?" does not bring them back. The panel has no button for it. **Use these two statements only when a person has read the message and is sure that it was no opt-out, and after the to-do is marked done.** Take a [backup](#backups) first.

Save the first one as `find.sql`. It lists the holds of one company, tested:

```sql
select v.id as event_id, v.created_at, c.name, v.summary, v.data->'stopped' as people
from growth.events v join growth.companies c on c.id = v.ref_id
where v.type = 'company.sequences_stopped' and v.ref_type = 'company' and c.domain = :'domain'
order by v.id desc;
```

```bash
psql "$DATABASE_URL" -v domain=example.com -f find.sql
```

Save the second one as `restore.sql`. It puts back the people whom one hold stopped, tested:

```sql
with hold as (
  update growth.events v
  set data = v.data || jsonb_build_object('restored_at', now())
  from growth.companies c
  where v.id = :event_id and v.type = 'company.sequences_stopped' and v.ref_type = 'company' and c.id = v.ref_id
    and v.summary like 'A message from an address we do not know names them%'
    and not v.data ? 'restored_at'
    and c.outreach_stopped_at is null and c.stage in ('qualified', 'contacted')
    and not exists (select 1 from growth.suppressions s where s.kind = 'domain'
      and right('.' || c.domain, length(s.value) + 1) = '.' || s.value)
    and not exists (select 1 from growth.emails e where e.company_id = c.id and e.direction = 'in'
      and e.created_at >= v.created_at)
    and not exists (select 1 from growth.events o where o.ref_type = 'company' and o.ref_id = c.id and o.id > v.id
      and o.type in ('company.sequences_stopped', 'company.outreach_stopped', 'company.do_not_contact')
      and o.summary not like 'A message from an address we do not know names them%')
    and not exists (select 1 from growth.handoffs h where h.company_id = c.id and h.kind <> 'linkedin_touch'
      and (h.status = 'open' or (h.created_at >= v.created_at
        and h.title not like 'Does this ask us to stop writing to %')))
  returning v.ref_id as company_id, v.data->'stopped' as people
)
update growth.contacts k
set status = p.was, updated_at = now(),
  next_step_at = case when p.was = 'in_sequence' then greatest(now(),
    k.last_contacted_at + make_interval(days =>
      (:'days'::int[])[k.sequence_step + 1] - (:'days'::int[])[k.sequence_step]),
    (select max(e.send_after) from growth.emails e where e.contact_id = k.id and e.direction = 'out'
      and e.kind = 'sequence' and e.step = k.sequence_step and e.status = 'cancelled'
      and e.reject_reason = 'A message that names them may be an opt-out')) end
from hold, jsonb_to_recordset(hold.people) as p(id int, was text)
where k.id = p.id and k.company_id = hold.company_id and k.status = 'finished' and k.purged_at is null
  and not exists (select 1 from growth.suppressions s where s.kind = 'email' and s.value = lower(k.email))
returning k.id, k.status, k.next_step_at;
```

```bash
psql "$DATABASE_URL" -v event_id=123 -v days='{0,4,10}' -f restore.sql
```

`event_id` is the number from the first statement. `days` are the days of the emails as in Settings, Targeting; `{0,4,10}` is the default. The answer lists each person who was put back. If several messages stopped people there, run it once for each event.

- **The withdrawn emails stay withdrawn.** The outreach agent writes new ones, which wait for approval while it is in review.
- **"(0 rows)" means that nothing was changed.** Then leave it. It happens when a to-do about the company is still open, when the company is or was stopped since, is on the do-not-contact list or is no longer at Qualified or Contacted, when somebody there has written since or a delivery notice came in, when another kind of to-do about it was opened since, or when the statement was run before.
- **It does not undo** an opt-out, a stop made by a person, or the hold after an answer from an unknown address.
- If a related record of the company is stopped, the people are put back, but nothing is sent to them.
- An email that was leaving at the very moment of the hold is not sent twice, but that person then gets nothing more.
- If somebody had sent an absence note before the hold, the day they come back can be lost, and the follow-up may reach them while they are away. This case was not tried.
- The record of the hold is deleted with the other work records, after 90 days by default. After that this way is gone.

## 7. Upgrades and maintenance

### Deploying a new version

1. Run `npm run types`, `npm run lint`, `npm run format:check` and `npm run test:growth`, then `npm run build` and `npm test`. Both test commands take their database from `TEST_DATABASE_URL`, and each needs one of its own: `npm run test:growth` empties its database completely and refuses one whose name does not have `test` as a word of its own. Never point either at real data. GitHub runs all of these for every pull request and also checks the packages with `npm audit` and `npm audit signatures` (`.github/workflows/ci.yml`).
2. If the version contains a migration, take a [backup](#backups).
3. Deploy. A turn that is under way is not a danger: work that was cut off is picked up after 20 minutes, and an email that was being sent is marked failed rather than sent twice.
4. Check that the next scheduler call is good.

**Migrations** are in two lists: the website's in `src/lib/server/migrations.ts`, noted in `public.schema_migrations`, and the growth system's in `src/lib/server/growth/schema.ts`, noted in `growth.migrations`. They run by themselves at the first query of the new version, never during a build. Each list is one transaction under a lock, so two servers cannot run it at once. A statement of the website's list may take 15 seconds, one of the growth list five minutes. A fault in the growth list leaves the website's tables usable. A preview with the same `DATABASE_URL` runs the migrations of its own version at its first request. Add a new entry at the end; never edit an old one. There is no way back in the code: after `vercel rollback` **(S)** the old version runs on the new tables. So make changes that the previous version can live with, such as a new column, and drop old columns one version later.

**New defaults** reach an installation only for fields nobody has saved. Lists count as one field: once the segments or claims have been changed, new default segments or claims do not appear.

**Changing the retention periods** means changing the text of `/privacy/prospects` too. It states the defaults: 30 days, 12 months, 2 years and 90 days. A change in the panel does not reach the page, and Settings, "Data, report and content", says so while the two differ. The page also names 30 days after a "come back" date. That is a fixed number in `retention.ts`, so nothing warns if a developer changes it.

### Changing a secret

For each: create the new value, set it in Vercel, deploy, check, then withdraw the old one.

| Secret                             | What changing it breaks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GROWTH_SECRET`                    | **Every unsubscribe link in emails already sent stops working.** The page says that the link does not work and gives the address to write to; the mail program's one-click button gets an error. A reply of "unsubscribe" still works. The code knows one secret at a time. US law wants an opt-out to work for 30 days after sending, Canadian law for 60. So change it only if it has leaked. The leak itself lets someone unsubscribe others, no more. If you can, stop sending 60 days before; if not, the sales lead reads the mailbox daily for 60 days |
| `CRON_SECRET`                      | Nothing lasting. Calls of `growth-tick` and of the website's daily job fail with 404 until the new version is live. If the daily job was due in that time, run it again from Vercel's Cron page. Update your own scripts                                                                                                                                                                                                                                                                                                                                      |
| `ANTHROPIC_API_KEY`                | Nothing, if the old key lives until the new version is live                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `OUTREACH_MAILBOXES`               | Nothing lasting. Between the change at the provider and the deployment the mailbox cannot sign in, and its emails wait. If the **address** changes, follow-ups come from another mailbox than the first email, and nobody reads the old one: keep both entries until the sequences have ended                                                                                                                                                                                                                                                                 |
| `DATABASE_URL`                     | Everything stands still between the change at the provider and the deployment. Have the new value ready                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ADMIN_PASSWORD`                   | Everyone is signed out at once. Change it when somebody leaves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ADMIN_TOTP_SECRET`                | Everyone has to add the new secret to the authenticator app. Sign-ins that are running go on: only a new password ends them                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `LINKEDIN_ACCESS_TOKEN`            | Nothing. Due every 60 days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `RESEND_API_KEY`, `HUNTER_API_KEY` | Nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### Backups

The system makes no backups. Everything is in the database, including the do-not-contact list, which is the part you must never lose.

- **The provider's history.** On Neon, a paid project keeps one day by default and can keep more: up to 7 days on Launch and 30 on Scale. Raise it in the project's settings **(S)** ([Neon](https://neon.com/docs/postgres/backup-restore/history-window)).
- **A weekly copy,** made by the developer every Friday and before each migration, tested: `pg_dump "$DATABASE_URL" -n growth -n public -Fc -f linwerk.dump`. Use a `pg_dump` that is not older than the server. The copy holds the growth system and the website's own tables. To restore it into a new, empty database: `pg_restore --no-owner -d "$NEW_DATABASE_URL" linwerk.dump`, tested. It ends with one error, `schema "public" already exists`, the line `errors ignored on restore: 1` and exit code 1. That one is expected, because every new database has that schema, and the data is there; any other error is not. Restore `public` as a whole, because its table `schema_migrations` belongs to the others. The files hold personal data, CVs included: encrypt them, and delete them after 30 days, or erased people live on in them.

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

**3. Search the rest, if the name is a rare or an ordinary one.** The search for names finds spellings without special letters (Lukasz for Łukasz), but misses some others ([known limits](#known-limits)). The developer runs this once with part of the address and once with the surname. Tested; `t::text` searches every column:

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
union all select 'lessons', id from growth.lessons t where t::text ilike :'find'
union all select 'contacts', id from growth.contacts t where t::text ilike :'find'
union all select 'playbooks', id from growth.playbooks t where t::text ilike :'find'
union all select 'experiments', id from growth.experiments t where t::text ilike :'find'
union all select 'do-not-contact notes', id from growth.suppressions t where note ilike :'find';
```

Read each row before you change it: a namesake is somebody else. Then, by place:

- **Steps, reports, and jobs that are done or have failed:** delete them, for example `delete from growth.steps where id in (12, 13);`. For a job that is waiting or running, look again once it has run.
- **Runs:** do not delete them, because today's spend is counted from them. Empty their text, the title too, which for a question to the chief is the question itself: `update growth.runs set title = 'Question', input = null, summary = null, error = null where id = 12;`
- **Events:** do not delete them. Meetings, won clients and the hold after a stranger's message are read from them. Take the name out.
- **Everything else:** change an email that has not been sent, a piece in Content, a lesson and a company's record in the panel. Every version of a playbook is kept and an edit makes a new one, so take the name out of the old ones with SQL, and likewise out of handoffs, sent and received emails, experiments and notes.

Taking a name out means replacing it in each column that holds it. `\x` and `select * from growth.handoffs where id = 12;` show which those are. A column that has no name in it stays as it is:

```sql
\set name 'surname'
update growth.events set summary = regexp_replace(summary, :'name', '[erased]', 'gi'),
  data = regexp_replace(data::text, :'name', '[erased]', 'gi')::jsonb where id in (12);
update growth.handoffs set title = regexp_replace(title, :'name', '[erased]', 'gi'),
  brief = regexp_replace(brief, :'name', '[erased]', 'gi'),
  draft = regexp_replace(draft, :'name', '[erased]', 'gi') where id in (12);
update growth.playbooks set body = regexp_replace(body, :'name', '[erased]', 'gi'),
  change_note = regexp_replace(change_note, :'name', '[erased]', 'gi') where id in (12);
update growth.companies set summary = regexp_replace(summary, :'name', '[erased]', 'gi'),
  notes = regexp_replace(notes, :'name', '[erased]', 'gi') where id in (12);
update growth.contacts set notes = regexp_replace(notes, :'name', '[erased]', 'gi') where id in (12);
```

Then run the search again. It should find nothing, apart from people of the same name.

**4. What they sent through the website.** The button in Pipeline does not reach it, and the one in Website messages does not reach the growth system, so do both. Search the whole email address in Website messages (`/admin/messages`). If they want a copy, press "Export everything from this address" first and download any CV. Then press "Erase everything from this address".

**5. Everything outside the database:** the outreach mailbox (inbox, sent and trash), form messages and morning reports in the team's mail, LinkedIn messages, and backups, which run out after 30 days. What the model provider keeps depends on its terms, which were not checked here.

**6. The founder answers the person** and notes the date.

**A request that arrives by email** is recognised by its wording and becomes a task in Inbox that names the deadline of one month, also when the person's details were erased before. The unsubscribe link in an old email works after the erasure too.

## Known limits

What the software does not do, or not surely, and what to do about it by hand. These points were known when this was last checked, on 25 December 2026.

**Before you switch outreach, inbox or marketing to "Auto", read the first table.** In review a person reads each text and catches what the checks miss. In auto only a second reading by a model stands behind them, and no real model has done that yet.

### Texts and claims

| Limit                                                                                                                                                                                                                                                                                                                                                                                                                  | What to do or watch                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| The check for claims about us goes by the wording, in English. It misses a company name in lower case or with a number in it, and a denial that implies a certificate ("we have no ISO 27001 findings open"). Other kinds of hyphens and apostrophes and invisible characters do not mislead it. A word disguised on purpose does: letters of another alphabet that look the same, or digits for letters ("guarant33") | Read each text while the agents are in review. In auto, read a sample of ten a week in Outreach, view Sent, and in Content, view Published |
| It is strict in places. "We work with" a software product is refused as a client name unless the product is in the stack. A list of certificates we do not hold is refused when it is set with commas                                                                                                                                                                                                                  | Add the product in Settings, Facts, "Words and stack", or reword the sentence                                                              |
| An email may not name another firm's web address, not even as the source of news                                                                                                                                                                                                                                                                                                                                       | Name the publication without its address                                                                                                   |
| When a claim is changed or removed, the panel lists published pieces that still say it. It can miss a quite different wording                                                                                                                                                                                                                                                                                          | Read the published pieces yourself after such a change                                                                                     |
| **That search does not cover the articles built into the website or the site's own pages.** The built-in article "We're open: senior engineers, on your terms" states four of the approved claims: no recruitment fee, CVs in two business days, a quote in two business days, engineers within weeks                                                                                                                  | If one of these is withdrawn, the developer changes that article (`src/data/articles.ts`) and the pages in the code                        |
| Nothing published is taken down by itself. A LinkedIn post cannot be changed or deleted from the panel                                                                                                                                                                                                                                                                                                                 | Decide in Settings, Facts, or on the Overview. Change a post on LinkedIn by hand                                                           |
| Nobody compares the figures in an article with their sources, in review or in auto. The code only makes sure that each has a source                                                                                                                                                                                                                                                                                    | The technical reviewer opens the sources                                                                                                   |
| What the coach teaches the other agents is checked by its wording. In auto, a lesson that bends a rule in unusual words can take effect. It also refuses some harmless lessons                                                                                                                                                                                                                                         | Keep the coach in review, or read Learning every week. Reword a lesson that was refused wrongly ("Edit and accept")                        |
| A person's name is found in a company's record only next to a job title, and not behind a foreign one or in a line such as "Open role: Head of Data, Jane Sample."                                                                                                                                                                                                                                                     | If you see a name in a company's text, have the developer remove it                                                                        |
| The scout is sometimes refused a harmless record, because two words read like a name: "VP Engineering, Fort Worth"                                                                                                                                                                                                                                                                                                     | Nothing. It words the sentence anew                                                                                                        |
| A true sentence about the recipient can be refused as a claim of ours: "As a Microsoft Gold Partner you get ...", "With $20 million in the bank ...", "Your plans page says $49 a month". In a trial with invented sentences, about half of the honest ones about a certificate were refused. A record that says "No SOC 2 exceptions were noted" blocks them too                                                      | Reword it so that it begins with "You" or "Your", or leave the certificate or the amount out                                               |
| When a company holds a certificate, a false sentence beside it can pass: "You are SOC 2 certified; so is the bench.", "Your SOC 2 certified squad starts in two weeks."                                                                                                                                                                                                                                                | Read every draft with such a warning to its end. It always waits for a person                                                              |
| A certificate that the record calls planned, lost or somebody else's can still count as theirs: "Plans to be SOC 2 certified by 2027", "No longer SOC 2 certified"                                                                                                                                                                                                                                                     | Check on the company's record that they hold it, as the warning asks                                                                       |
| A claim about Linwerk without a known pattern passes: "Our engineers are certified.", "We are insured for ten million."                                                                                                                                                                                                                                                                                                | Read for such sentences. This is the main reason to stay on review                                                                         |
| Subjects are refused for words the recipient itself uses, such as "Cash handling", "Free delivery" or "urgent care", unless its record has the same two words side by side                                                                                                                                                                                                                                             | Reword the subject                                                                                                                         |
| The recipient's own web address counts as the one link an email may hold                                                                                                                                                                                                                                                                                                                                               | Name the company instead                                                                                                                   |

### Whom we write to

| Limit                                                                                                                                                                                                                                        | What to do or watch                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| A company entered by hand with a fit at or above the bar is ready for outreach at once, also when the scout is in review                                                                                                                     | Enter a lower fit if it should wait                                                         |
| Once named contacts are on, the import of the starter list takes companies in countries closed to email                                                                                                                                      | See [step 9](#step-9-import-the-starter-list)                                               |
| The starter list is thin in Europe and the Gulf: 5 companies in the EU and 8 in the UAE can be written to. Five of its signals have no page behind them                                                                                      | The scout looks for more and checks each company again. Allow it time before a region opens |
| Somebody whose details were erased, and who is found again at an address that is not on the do-not-contact list, is not recognised                                                                                                           | Leave "Never write to them again" ticked when you erase somebody who objected               |
| An entry for a whole domain made with the reason "Asked not to be contacted" cannot be removed in the panel. It also holds any record of the company above that domain, such as its parent, for good when the domain itself is not on record | Check the domain before you add it. The developer can remove it                             |

### Sending

| Limit                                                                                                                                                                                                                                                                                                                                                            | What to do or watch                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| The hours follow one fixed time for each country. In summer emails arrive an hour later on the recipient's clock. The whole US counts as Eastern time, so an email can reach California from 05:00. Public holidays are not known                                                                                                                                | Switch sending off before a holiday in the country you write to                                         |
| An email whose sending was cut off, or which the server did not confirm, is never sent again. It may or may not have arrived                                                                                                                                                                                                                                     | Look in the mailbox's sent folder                                                                       |
| Answers use up the day's limit of the mailbox                                                                                                                                                                                                                                                                                                                    | Expect fewer first emails on days with many answers                                                     |
| A server that refuses in words the system does not know is taken for trouble with the mailbox from the second refusal in a row. One email a day can be used up in finding out                                                                                                                                                                                    | Read the reason in Outreach, view Failed                                                                |
| Several emails that are all refused in unknown words are given up only after a week, one a day, and the owners get an email about the mailbox each day until then. A provider's limit on our account in foreign words ("Sendelimit überschritten") is among the words not known                                                                                  | Read the reason in the banner on Outreach. Take the emails out with "Do not send" if they are the cause |
| An email that is only ever answered with "try later" (code 421) is given up after about a day when no other waits                                                                                                                                                                                                                                                | "Try again" in Outreach, view Failed                                                                    |
| The common ways to say that an address is dead are known in English, German and French. With other words the email is tried for about a day and then fails, and the address is not put on the do-not-contact list. "Account disabled", "is no longer with the company" and "5.7.1 mailbox unavailable" are among the words that are not taken for it             | Add the address by hand if the reason is clear                                                          |
| A bare "550 mailbox unavailable" counts as a dead address and puts the person on the do-not-contact list for good, although some servers say it for a rule of their own. The same goes for a few reasons beside it that the system does not know, such as "malware", "suspicious" or "STARTTLS required", and for a reason that is written into an email address | If you know that the address works, remove the entry in Pipeline, view "Do not contact"                 |
| When our own provider refuses every email in words that sound like a dead address, the mailbox does not rest. The brake for bounces acts only from 20 emails on                                                                                                                                                                                                  | If several people bounce on one day, switch sending off and read the reasons                            |
| A failure notice that gives the reason and our own address in one line is not read as a dead address. The person can be written to again after a week                                                                                                                                                                                                            | If you see such a notice in the mailbox, stop writing to that person                                    |
| When a claim is withdrawn, an approved email that nobody read can still stand under Scheduled, although it now needs a person. It does not leave: it returns to Needs approval when its turn comes                                                                                                                                                               | Look at Needs approval after such a change                                                              |
| A mailbox that was just added can cause one email that says cold email is held back                                                                                                                                                                                                                                                                              | Nothing, if it stops within the hour                                                                    |
| The system cannot see spam complaints                                                                                                                                                                                                                                                                                                                            | See [stop rules](outreach-plan.md#measures-and-stop-rules)                                              |

### Incoming mail

| Limit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | What to do or watch                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The spam folder is not read. Recent activity only says that something new is there                                                                                                                                                                                                                                                                                                                                                                                                    | Look through it every Thursday                                                                                                                                                                                                                                       |
| Mail from people the system does not know is not stored. It becomes a to-do only when it asks to stop, asks about their data, names a company we wrote to or holds a copy of our email to one. The rest is missed, which includes an interested person who writes from a private address without answering our email                                                                                                                                                                  | Look through the inbox of the mailbox every Thursday                                                                                                                                                                                                                 |
| Opt-outs are recognised by lists of wordings in six languages. An unusual one, such as "Bitte keine Mails am Wochenende" or "erst wieder im März", is read as an ordinary reply and goes to the inbox agent and to a person. The sequence is stopped either way                                                                                                                                                                                                                       | Read the to-do list each working day                                                                                                                                                                                                                                 |
| **An advertisement can stop a company.** A stranger's "Stop sending invoices to example.com by post, use our portal" is taken for an opt-out of that company                                                                                                                                                                                                                                                                                                                          | If you see it in the message, "Lift the stop" on the company's page, or "This was no opt-out" on the message if Inbox has it                                                                                                                                         |
| **A stranger's message that names a company we wrote to ends the emails to everybody on record there for good,** also to those who had none yet, and also when it is an advertisement or comes from a former employee. It does so at every company it names. Until the to-do is closed, nobody there gets a first email or a follow-up. Closing it brings nobody back: only people added later can be written to, unless the company was stopped or somebody there has replied before | Read it in the mailbox and close the to-do the same day. If it asks us to stop, stop the company on its page first. If it was no opt-out, a developer can [take the company up again](#take-up-a-company-again-after-a-strangers-message); there is no button for it |
| Each further message that names the company opens one more to-do with the same title, and the hold ends only when all of them are closed                                                                                                                                                                                                                                                                                                                                              | Read and close each of them                                                                                                                                                                                                                                          |
| If one message lies in two of our mailboxes and its to-do is closed before the second is read, a person added in between is stopped without a new to-do                                                                                                                                                                                                                                                                                                                               | Recent activity shows it                                                                                                                                                                                                                                             |
| An acknowledgement from a ticket system that does not mark itself as automatic, and that repeats the address we wrote to, holds that company                                                                                                                                                                                                                                                                                                                                          | As with an advertisement: read it and close the to-do                                                                                                                                                                                                                |
| **A message that names one person at a small mail provider, or whose sender signs with an address there, also ends the emails to other companies whose contacts use that provider,** up to five, when the provider is not on the system's list of shared ones                                                                                                                                                                                                                         | If several of these to-dos come from one message, look at the part of the address after the @. A developer can take the others up again                                                                                                                              |
| When a company is on record under two related web addresses and a message names one, the other is held only while the to-do is open, and is written to again after that                                                                                                                                                                                                                                                                                                               | If the message asks us to stop, stop the company on its page. That covers both                                                                                                                                                                                       |
| **An absence note can start a stopped person again.** It happens after a stranger's message or a doubtful automatic answer, once the to-do is closed, when that person sends an absence note that is not marked as automatic and the inbox agent reads it                                                                                                                                                                                                                             | Whoever should get nothing more: stop the person or the company on the company's page, and do not only close the to-do                                                                                                                                               |
| A company can be named in a way the system does not see: by a web address one level above or below the email domain we wrote to when the website on record is another one, inside a tracking link, in the run-together cells of some emails without a text part, or in a forwarded copy of our email with an unusual heading. After the 200th address or web address in a message it looks no further. The next email then still leaves                                               | Look through the inbox of the mailbox every Thursday. Read the to-do "Someone we cannot place asked not to be contacted"                                                                                                                                             |
| A removal request sent through a mailing tool is missed when it names only a web address, says only that somebody has left, or says "Please unsubscribe" with the address only in the signature                                                                                                                                                                                                                                                                                       | The same look every Thursday                                                                                                                                                                                                                                         |
| Some honest questions about stored data are not recognised in everyday words, such as "Who sold you my email address?". They come as an ordinary reply, without the date of one month. From somebody unknown they are not seen at all                                                                                                                                                                                                                                                 | Answer such a question within a month all the same                                                                                                                                                                                                                   |
| A customer who asks "Who gave you my address?", or who needs "restriction of processing" in their product, gets a to-do with a date of one month. The reply itself is read as usual                                                                                                                                                                                                                                                                                                   | Answer the reply, and close the to-do if it is no request about their data                                                                                                                                                                                           |
| A stranger who asks about data and names a company is stored as a reply of that company, although nobody knows whether they belong to it                                                                                                                                                                                                                                                                                                                                              | Ask who they are before you tell them anything about the company or its people                                                                                                                                                                                       |
| An unusual automatic answer counts as an answer, so that person's details are kept two years and not one                                                                                                                                                                                                                                                                                                                                                                              | Erase the details by hand if it was a mere notice                                                                                                                                                                                                                    |
| An absence note that only says when the office reopens gives no return date. The sequence waits five days                                                                                                                                                                                                                                                                                                                                                                             | Nothing, as a rule                                                                                                                                                                                                                                                   |
| An absence note that also asks where we got the address ends the person's sequence instead of putting it off                                                                                                                                                                                                                                                                                                                                                                          | Answer the question. The sequence does not go on                                                                                                                                                                                                                     |
| An opt-out with a remark, a limit or a long confidentiality notice becomes a to-do although the stop is already made                                                                                                                                                                                                                                                                                                                                                                  | Read it and mark it done                                                                                                                                                                                                                                             |
| Sales mail of other firms sometimes adds a line to the to-do "Someone we cannot place may have asked not to be contacted"                                                                                                                                                                                                                                                                                                                                                             | Read its lines, then dismiss it                                                                                                                                                                                                                                      |
| "This was no opt-out" is refused when more is on record than that message, or when somebody's own message says only that                                                                                                                                                                                                                                                                                                                                                              | Lift the stop on the company's page. The person stays on the list                                                                                                                                                                                                    |
| Nothing is read while the kill switch is on                                                                                                                                                                                                                                                                                                                                                                                                                                           | Read the mailboxes by hand each working day                                                                                                                                                                                                                          |

### Erasing people

| Limit                                                                                                                                                                                                                                                                                            | What to do or watch                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| The erasure does not reach copies in the mailboxes, in the team's own mail and in backups                                                                                                                                                                                                        | Delete them by hand on request                                             |
| In texts about others, rare spellings of a name can stay ("J.-P." for Jean-Pierre, an initial with a surname, a surname before the first name), and so can a surname alone in a company's text. A name that is also an ordinary word may be left where it is not clear ("Mr Miles", "ian_stone") | Use the search in [the section above](#removing-a-persons-data-on-request) |
| Ordinary text that equals an erased person's name can lose those words, mostly in capitals: "MARK PRICE CHANGES IN RED", "May Day"                                                                                                                                                               | Nothing. "[erased]" shows where                                            |
| An erasure that meets other work on the same company can be refused by the database                                                                                                                                                                                                              | Press the button again. Nothing was erased                                 |
| A message that arrives in the moment of the erasure can be kept with its address until the period for messages is over                                                                                                                                                                           | Nothing. It goes by itself                                                 |

### Content, panel and reports

| Limit                                                                                                                                                                                  | What to do or watch                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A schedule that never starts cannot report itself                                                                                                                                      | Check it on the day of the first deployment, and look at the last call on the Overview every day |
| Emails about trouble need Resend. Without it only the panel shows trouble                                                                                                              | Set `RESEND_API_KEY`                                                                             |
| If the database is down just after an article was published, a page of the blog can show an error until it is back                                                                     | Nothing. It heals by itself                                                                      |
| LinkedIn's access ends after 60 days without a warning                                                                                                                                 | The reminder for day 50 ([step 5](#step-5-linkedin-optional))                                    |
| With a late hour for the report, such as 23:00, the Reports page can speak of the wrong day after midnight                                                                             | Keep the report in the morning                                                                   |
| The website has no visitor statistics, so nobody can look up the views of an article                                                                                                   | Leave the field empty, or use the request counts of the host                                     |
| One password for everybody, plus an authenticator code when that is switched on. The Activity log ties an action to a sign-in, not to a person, and a new password signs everybody out | Agree who approves                                                                               |
| The Activity log writes an entry before the action is done, also when the action is then refused, for instance because everything is stopped                                           | Read it as what was asked for, not as proof that it worked                                       |
| The panel needs JavaScript. Only the sign-in works without it                                                                                                                          | Use an ordinary browser                                                                          |
| The coach's experiments are not a fair draw, and the numbers of the first months are too small to prove anything                                                                       | Do not decide on them alone                                                                      |
| Each question to the chief stands alone, apart from the last three questions of the day                                                                                                | Put what it needs into the question                                                              |
| Recent activity counts people as "sequences": "2 sequences stopped" includes somebody who has had no email yet                                                                         | Nothing                                                                                          |
| In the demo data, one run says that it saved 2 emails and lists 79 things as coming from it                                                                                            | Nothing. It happens only with demo data                                                          |
