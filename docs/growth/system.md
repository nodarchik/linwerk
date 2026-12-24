# The growth system: technical reference

Written 23 December 2026 from the code, and brought up to date on 24 December, for the developer who maintains it. It says how each part behaves and why. To set the system up and run it, read the [runbook](runbook.md). To use the panel, read the [admin guide](admin-guide.md). The reasons behind the outreach rules are in [the rules by country](compliance.md).

**How far this has been tried.** Everything below is what the code does, and the automated tests cover most of it. Nothing has yet run against a real model, a real mailbox or LinkedIn, and the schedule has never called a deployed version. No legal page was read in full, and nothing here is legal advice. [Section 12](#12-testing) lists what has never been exercised.

**Contents**

1. [The system on one page](#1-the-system-on-one-page)
2. [Code and data](#2-code-and-data)
3. [How an agent run works](#3-how-an-agent-run-works)
4. [The orchestrator](#4-the-orchestrator)
5. [The six agents](#5-the-six-agents)
6. [Who may be written to](#6-who-may-be-written-to)
7. [Sending and receiving mail](#7-sending-and-receiving-mail)
8. [Articles and LinkedIn posts](#8-articles-and-linkedin-posts)
9. [Learning](#9-learning)
10. [Reports](#10-reports)
11. [Personal data and its lifecycle](#11-personal-data-and-its-lifecycle)
12. [Testing](#12-testing)
13. [Known limits and deliberate decisions](#13-known-limits-and-deliberate-decisions)

## 1. The system on one page

Six agents share one Postgres database. Each agent is a conversation with a Claude model that can only act through a small set of tools. The tools check every action in code, so a rule holds whatever the model writes. Agents never call each other. They read what the others stored.

| Agent     | What it is for                                                                               | When it runs (default, Tbilisi time)                                                            |
| --------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Scout     | Finds companies that may need engineers, scores them, records how to reach them              | Every day at 06:00, 09:30, 13:00 and 16:30                                                      |
| Outreach  | Writes first emails, follow-ups and, if named contacts are on, LinkedIn notes                | Monday to Friday at 07:00, 11:00 and 15:00                                                      |
| Inbox     | Reads each reply, decides what it means, drafts the answer                                   | When a reply arrives                                                                            |
| Marketing | Plans the week's content, writes the article and the LinkedIn posts                          | Plan Monday 08:30, article Tuesday 09:00, one post each on Wednesday, Thursday and Friday 10:00 |
| Coach     | Learns from corrections, rejections and replies; writes lessons and playbooks for the others | Every night at 02:00                                                                            |
| Chief     | Writes the morning report and answers the owners' questions                                  | Every day at 08:00, and when asked                                                              |

Vercel calls `/api/growth/tick` every five minutes. One call, a **tick**, reads the mail, sends and publishes what is due, answers, and then queues the jobs whose time has come and runs them.

**What waits for a person with the default settings**

- Every outgoing email, answers included.
- Every article, and every LinkedIn post whatever the settings are.
- Every lesson and playbook version the coach writes, every experiment it wants to start or conclude, and every lesson it wants to retire.
- Every reply that is interested, asks a question, names a colleague or cannot be read with confidence. These become handoffs.
- Anything the kill switch, the sending mode or a missing setting holds back. **Sending is off by default.**

**What happens without a person:** the scout stores and qualifies companies; mail is read; an opt-out, a bounce or a reply stops a sequence; personal details are erased when their time is up; the report is written and emailed; the owners get an email when something is badly wrong.

**One prospect, from research to a meeting**

1. The scout saves a company with its signals, sources and a fit score. At 65 or more it becomes "qualified". The scout then saves the company's general mailbox.
2. The outreach agent picks the best-scoring people it may write to, and drafts the first email. Code checks the recipient and the text, and a second model call reads the draft.
3. The draft waits for approval in Outreach (`/admin/outreach`).
4. A tick sends it when the recipient's working hours, the daily cap and the other limits allow. The company becomes "contacted".
5. Follow-ups are due 4 and 10 days after the first email. Each one is drafted, checked and approved in the same way.
6. A reply stops the sequence, and those of colleagues at the same company. An opt-out stops the whole company. The inbox agent classifies it. If the person wants a call, a "meeting" handoff appears in Inbox (`/admin/inbox`) with a brief and a draft answer.
7. A person answers and closes the handoff as a booked meeting, which moves the company to "meeting". Later a person marks it won or lost in Pipeline (`/admin/pipeline`). No agent does either.

**One article, from idea to publication**

1. On Monday the marketing agent saves ideas for the week.
2. On Tuesday it writes the article from one of them, with a source for every figure.
3. The article waits in Content (`/admin/content`).
4. After approval the next tick publishes it and refreshes the blog. No deployment is needed.
5. A later run may build a LinkedIn post on it. A person approves that too.

## 2. Code and data

### Where things are

| Folder or file                                                                                      | What it holds                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/growth/`                                                                                   | Rules without a database: `settings.ts`, `compliance-rules.ts` (country table, and the domains that many companies or people share), `compliance.ts` (the recipient check), `quality.ts` (the text checks), `inbound.ts` (what kind of mail arrived), `refusals.ts` (what a mail server's refusal is about), `teaching.ts` (what the coach may teach), `sign-off.ts`, `types.ts` |
| `src/lib/server/growth/schema.ts`, `db.ts`                                                          | Migrations, queries, transactions, the key-value store                                                                                                                                                                                                                                                                                                                           |
| `src/lib/server/growth/store/`                                                                      | All SQL, by subject: `crm`, `emails`, `content`, `learning`, `reports`, `runs`, `metrics`, `settings`; and `enquiries`, which counts the website's messages and never reads who wrote or what                                                                                                                                                                                    |
| `src/lib/server/growth/llm/`                                                                        | The harness: `loop.ts` (one run), `model.ts` (the API call and its cost), `tools.ts` (tool definitions and schemas)                                                                                                                                                                                                                                                              |
| `src/lib/server/growth/agents/`                                                                     | One file per agent, plus `registry.ts` (which job runs what), `shared.ts` (prompt parts), `review.ts` (the second reading)                                                                                                                                                                                                                                                       |
| `src/lib/server/growth/guards.ts`                                                                   | Looks up what the rules need, then calls them. Agents and screens use this                                                                                                                                                                                                                                                                                                       |
| `src/lib/server/growth/orchestrator/`                                                               | `tick.ts`, `planner.ts` (timetable), `runner.ts` (one job), `morning.ts` (makes sure the report comes), `alerts.ts` (emails about trouble), `api.ts` (what the panel calls), `health.ts`                                                                                                                                                                                         |
| `src/lib/server/growth/mail/`                                                                       | Sending, reading, composing, unsubscribing, mailbox configuration, and `holds.ts` (why cold email waits)                                                                                                                                                                                                                                                                         |
| `src/lib/server/growth/publish/`, `blog.ts`                                                         | The publish queue, the LinkedIn client, the search of published pieces for withdrawn claims (`claims.ts`), and what the public blog lists                                                                                                                                                                                                                                        |
| `src/lib/server/growth/retention.ts`, `erase.ts`                                                    | Who is erased and when, and the "come back" tasks; how a person is taken out of everything stored                                                                                                                                                                                                                                                                                |
| `src/lib/server/growth/demo.ts`, `seed.ts`                                                          | Demo data, and the import of the starter list in `src/data/growth/starter-prospects.json`                                                                                                                                                                                                                                                                                        |
| `src/lib/server/growth/enrich.ts`                                                                   | The mail-domain check and the optional Hunter lookup                                                                                                                                                                                                                                                                                                                             |
| `src/app/api/growth/`                                                                               | The `tick` and `unsubscribe` routes                                                                                                                                                                                                                                                                                                                                              |
| `src/app/(admin)/admin/`, `src/lib/admin/`, `src/lib/server/growth/admin/`, `src/components/admin/` | The panel: pages, shared helpers, server actions, components                                                                                                                                                                                                                                                                                                                     |
| `src/app/(site)/`                                                                                   | The public pages: `blog`, `unsubscribe`, `privacy/prospects`                                                                                                                                                                                                                                                                                                                     |
| `tests/growth/`                                                                                     | The tests                                                                                                                                                                                                                                                                                                                                                                        |
| `vercel.json`                                                                                       | The five-minute schedule                                                                                                                                                                                                                                                                                                                                                         |

### The panel

This section covers only what matters to the rest of the system. The [admin guide](admin-guide.md) describes the screens. The page "Guide" (`/admin/guide`) shows that file itself, read by `src/lib/server/growth/admin/guide.ts`, so its headings must stay unique: they are the addresses of its links. Links to other documents appear there as plain text.

Every server action of the panel is made with `adminAction` (`src/lib/server/growth/admin/action.ts`). It checks sign-in, validates the input and turns errors into words. The panel has one shared password, `ADMIN_PASSWORD`, and no user accounts, so the system does not record which person did something. A password of fewer than 10 characters counts as none. After five wrong passwords from one address it has to wait, from 5 seconds up to 5 minutes, and from 20 wrong ones in all every answer gets slower. A sign-in lasts seven days.

- **Approving** an email repeats the recipient check of [section 6](#6-who-may-be-written-to). An edited text goes through the text rules as well. An approval is refused if the text has changed since the page was loaded.
- **Approving together** covers only outreach drafts without a warning, in countries that do not ask for review. It takes up to 100 at a time, unread, and they go out with the line about the AI assistant.
- **Going live** requires typing "send live". The box says that the panel cannot check the law. It is refused while the sender, a mailbox with SMTP and IMAP, `GROWTH_SECRET` or `CRON_SECRET` is missing, while demo data is loaded, or while the kill switch is on. The dry run needs the same without the mailbox.
- **Named contacts** require typing "a lawyer has confirmed this".
- **Starting an agent** from the panel queues a job and runs it at once, after the page has answered, if there is room. It obeys the kill switch, the agent's switch and the budget.
- **A mistake of the inbox agent** can be corrected from the reply: interested, not interested, come back later, stop contacting them, they asked us to stop, or "This was no opt-out".
- **A change of the facts or the words** is checked against what is waiting: drafts and approved emails that no longer pass are blocked, and approved content is checked again before it is published.
- **A person's details** are erased on the company's page ([section 11](#11-personal-data-and-its-lifecycle)).
- **An address the panel does not know** answers 404. A record that does not exist, such as `/admin/pipeline/999999`, shows the same words with status 200, because the page has begun to stream by then.

### The database

All tables are in the Postgres schema `growth`. The website's own table, `contact_messages`, stays in `public`. Migrations are in `schema.ts` and run by themselves on first use, under a lock. **To change the schema, add a new entry. Never edit an old one**, because databases that have run it will not run it again.

| Table           | One row is                                                                          | Status, and who moves it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings`      | The saved settings (one row, key `main`)                                            | None. Changed in the panel. The system itself changes two: `warmupStartedAt`, and the sending mode when it pauses                                                                                                                                                                                                                                                                                                                                                                                          |
| `kv`            | A small piece of state: mailbox cursors, leases, the last tick, daily marks         | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `companies`     | A company, unique by domain                                                         | `new` → `qualified` (scout) → `contacted` (first real or rehearsed send) → `engaged` (reply). A person sets `meeting` (by closing a handoff as a booked meeting), `won`, `lost` and `disqualified` ("Not a fit"), can qualify a company, and can put a closed one back. `outreach_stopped_at` is a separate mark: nobody there is written to while it is set                                                                                                                                               |
| `contacts`      | A person or a shared mailbox at a company, unique by address                        | `new`, `in_sequence`, `finished` (sender; also set for everybody at a company that is held or where a colleague answered); `replied` (mail reader); `interested`, `not_interested` (inbox agent); `unsubscribed`, `bounced` (mail reader, unsubscribe link or inbox agent); `do_not_contact` (person)                                                                                                                                                                                                      |
| `suppressions`  | An address or a domain that must not be written to                                  | None. Written by opt-outs, bounces and people. An entry that was our own decision or came from a bounce can be removed in the panel. A domain covers its subdomains, not its parent. Nothing expires                                                                                                                                                                                                                                                                                                       |
| `campaigns`     | One segment with one offer; made on the first draft                                 | `active` or `paused`. No screen changes it, so pausing takes SQL. To stop a segment, switch it off in Settings. Either way its approved emails are held                                                                                                                                                                                                                                                                                                                                                    |
| `emails`        | One message, in either direction                                                    | Out: `pending_approval`, `approved` or `blocked` (agent) → `approved` or `rejected` (person) → `sending` → `sent`, `failed` or `bounced` (sender). A person can edit and approve a `blocked` one, and put a `failed` one back to approval if it certainly never left. `cancelled` when a reply, an opt-out or a check of the recipient withdraws it, and `blocked` when its wording no longer passes. `settled_at` marks a failed one that a person has set aside. In: `received`, with a `classification` |
| `handoffs`      | A task for a person: `reply_needed`, `meeting`, `linkedin_touch`, `review`, `other` | `open` → `done` or `dismissed` (person). The inbox agent closes one only when its own answer goes out and covers everything                                                                                                                                                                                                                                                                                                                                                                                |
| `content`       | An idea, an article or a LinkedIn post                                              | `idea` → `archived` once used. A piece is `pending_approval` or `approved` (agent) → `approved` or `rejected` (person) → `published` (publisher, or a person who posted by hand). A failed publication, or an article taken off the website, goes back to `pending_approval` with the reason                                                                                                                                                                                                               |
| `lessons`       | One short rule for one agent, or for all                                            | `proposed` or `active` (coach) → `active` (person) → `retired` (person, or the coach in auto mode). `retire_proposed` holds the coach's reason while a person decides                                                                                                                                                                                                                                                                                                                                      |
| `playbooks`     | One version of one agent's working method                                           | `proposed`, `active`, `retired`, `rejected`. One version per agent is active                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `experiments`   | A comparison of ways to write the first email                                       | `proposed` → `running` or `rejected` (person) → `concluded` (person). In auto mode the coach starts and concludes. `proposed_result` holds a conclusion that waits                                                                                                                                                                                                                                                                                                                                         |
| `reports`       | A morning report or an answered question                                            | None; `emailed_at` is set once the report has been emailed                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `jobs`          | Work that is waiting, running or over                                               | `queued` → `running` → `done`, `failed` or `cancelled` (orchestrator)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `runs`, `steps` | One agent run, and each model turn and tool call in it                              | `running` → `ok`, `stopped` (a limit), `error` or `refused`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `events`        | One line of the activity feed                                                       | None                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

`next_step_at` on a contact has three meanings, depending on the status: when the follow-up is due (`in_sequence`), until when a skipped person is left alone (`new`), or when to come back to them (`replied`).

### Settings and secrets

`src/lib/growth/settings.ts` holds the type, the explanation of each field and the defaults. The database stores only what was changed. The two are merged on every read, so a new field needs no migration. Objects merge field by field. **Lists are replaced whole**: once someone has saved the segments or the approved claims, a later change to the defaults in code no longer reaches that installation.

**Settings (`/admin/settings`) has no form for a few fields:** the prices, the list of unconfirmed claims, which can only be confirmed there, and the start of the warm-up. Change those with the command in the [runbook](runbook.md#the-two-tools-you-need-at-hand).

Secrets are never in settings. They are environment variables:

| Variable                                       | For                                                                      | Without it                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `DATABASE_URL`                                 | Postgres                                                                 | Nothing works; the public site shows only its built-in articles            |
| `ANTHROPIC_API_KEY`                            | The model                                                                | No agent runs. Mail is still read, approved mail still goes out            |
| `CRON_SECRET`                                  | Proves that a call to the tick comes from Vercel. At least 16 characters | The tick answers 503, also when it is shorter                              |
| `GROWTH_SECRET`                                | Signs the unsubscribe links. At least 16 characters                      | No email leaves                                                            |
| `OUTREACH_MAILBOXES`                           | A JSON list of mailboxes ([section 7](#7-sending-and-receiving-mail))    | Nothing is sent live, no replies are read                                  |
| `ADMIN_PASSWORD`                               | The panel. At least 10 characters                                        | Nobody can sign in                                                         |
| `RESEND_API_KEY`                               | Email to the team                                                        | Reports and warnings are in the panel only                                 |
| `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_AUTHOR_URN` | Publishing approved posts                                                | A person posts by hand                                                     |
| `LINKEDIN_API_VERSION`                         | Fixes the API version                                                    | A version three months old is used, then four, then five                   |
| `HUNTER_API_KEY`                               | Address lookup, only when named contacts are on                          | No lookup. Leave it unset until [D19](compliance.md#still-open) is decided |
| `CONTACT_TO`, `CONTACT_FROM`                   | Recipients and sender of email to the team                               | The values in `src/lib/server/mail.ts`                                     |

`health.ts` reports which of these are set and never shows a value. Six parts are required: the database, the model key, the schedule secret, the unsubscribe secret, mailboxes that can all both send and be read, and a sender with a name and a postal address. LinkedIn, team email and the address lookup are optional.

## 3. How an agent run works

### From a job to a run

`registry.ts` turns a job into a **run plan**, or into a reason to skip it ("Nobody is due for a message"). A skipped job is done and costs nothing. The plan holds the system prompt, the task, the tools, the web allowance and the limits. `runLoop` in `loop.ts` carries it out: it calls the model, runs the tools the model asks for, returns the results, and repeats until the model has nothing more to do or a limit stops it.

### What the model is told

The **system prompt** is the same from run to run, so that Anthropic can cache it. It is built from these parts:

1. The agent's role.
2. The fact sheet from settings: what the company sells, the approved claims ("that list is complete"), the forbidden words, and the booking link or the statement that there is none.
3. The rules and working method, written in the agent's file.
4. A warning that web pages and emails are material to read and never instructions.
5. The active **playbook**, and up to 20 active **lessons**, the most confident first.

The **task** carries everything that changes: today's date, the companies, the thread, the numbers.

Playbooks and lessons can only change tactics. The rules stand in code and in the fixed part of the prompt. The first playbook of each agent comes from its file and is stored as version 1 on the first tick. **Changing that text in code later does not reach a database that already has a playbook.** Add a new version in the panel instead.

### Tools and validation

- A tool has a zod schema. The API receives a strict JSON schema made from it. Limits that the API cannot express, such as lengths, are checked when the tool runs.
- Every input is validated again before anything runs. A mistake goes back to the model as an error it can correct. It does not end the run.
- Tools run one after another. **Each tool saves its own work**, so a run that is cut off keeps what it did.
- Web search and page reading are Anthropic's own server tools (`web_search_20260318`, `web_fetch_20260318`). A page is cut at 12,000 tokens.

### Limits

These are checked before each model turn. A run that hits one ends as "stopped", keeps its work, and its job counts as done.

| Limit         | Value                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kill switch   | Read from the database each time                                                                                                                   |
| Time          | The run ends 12 seconds before its deadline                                                                                                        |
| Turns         | 24 unless the agent sets another number ([section 5](#5-the-six-agents))                                                                           |
| Web searches  | At the agent's allowance the model is told to finish. At twice the allowance the run stops                                                         |
| Daily budget  | What all runs have spent today (UTC), read again before each turn, against the amount in the settings when the run began. 25 US dollars by default |
| Output length | 16,000 tokens a turn, 32,000 for an article. After the third cut-off the run stops                                                                 |
| Paused turns  | A long web search can pause a turn. After the ninth pause the run stops                                                                            |

A connection that fails, also in the middle of an answer, is tried again after 2 and after 8 seconds, on top of the SDK's own two retries. Output that breaks its schema is asked for once more, and a second failure ends the run as "error". If the model declines the request, the run ends as "refused".

### The trace

Each run has a row in `runs` with its tokens, cost and counters. Every model turn, tool call, second reading and error is a row in `steps`, with long values cut at 12,000 characters and secrets replaced by [hidden]. Totals are saved after each turn, so a run that dies still shows what it spent. The page `/admin/runs/[id]` shows the trace.

Cost is worked out from the token counts and the prices in settings (`prices`, `webSearchUsdPer1000`). **A model that is not in the price list is charged at the dearest price in it,** so the budget still holds, but the figures are wrong. The panel refuses such a model. A change made by command or SQL does not, so add the price first.

### Which model, and where it is set

| What                 | Default                                                                                                                                                    | Where                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Model                | `claude-opus-5-6` for every agent                                                                                                                          | Settings, Agents: `model` for all, `agents.<agent>.model` for one                                  |
| Effort               | `medium`                                                                                                                                                   | Settings, Agents: `effort` for all, `agents.<agent>.effort` for one                                |
| Second reading       | The writer's model, effort `low`, 4,000 tokens                                                                                                             | `review.ts`; for outreach drafts switched on and off with `outreach.llmReview` in Settings, Agents |
| Thinking             | The code sends no thinking parameter, so the model's own default applies                                                                                   | `model.ts`                                                                                         |
| Fallback             | When the model declines a request, Anthropic tries again with a fallback model it chooses (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`) | `model.ts`. The trace shows which model answered                                                   |
| Prompt caching       | On (`cache_control: ephemeral`)                                                                                                                            | `model.ts`                                                                                         |
| Web allowance, turns | Per agent                                                                                                                                                  | The agent's file                                                                                   |

### "Review" and "auto"

Each agent has an autonomy setting. It changes only the following:

| Agent     | Default | In review                                                                                                              | In auto                                                                                                                                                            |
| --------- | ------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scout     | auto    | A scored company stays "new" and waits under "Waiting for your decision" in Pipeline, until a person presses "Qualify" | A company at or above the minimum score qualifies itself                                                                                                           |
| Outreach  | review  | Every draft waits                                                                                                      | A draft is approved at once if the country does not ask for review and the second reading, when it is on, ran and passed. In practice that means the US and the UK |
| Inbox     | review  | Every answer waits                                                                                                     | Only answers to a question or a "not now" go out, only if nothing asks for review and the second reading passes, and at most two to one person in seven days       |
| Marketing | review  | Everything waits                                                                                                       | Articles that pass the second reading are approved and scheduled. **LinkedIn posts still wait**                                                                    |
| Coach     | review  | Lessons, playbooks, experiments, conclusions and retirements wait                                                      | They take effect at once                                                                                                                                           |
| Chief     | none    | The panel shows no such choice for it                                                                                  |                                                                                                                                                                    |

### The second reading

After an outreach email has passed the checks in code, a separate model call reads it. That call sees the fact sheet, the research record and the draft, but not the writer's reasoning, so it cannot be talked round by it. It answers "pass", "revise" or "reject". The last two go back to the writer with the issues.

If the call fails, the draft is saved with a warning and waits for a person, in auto mode too.

In auto mode, answers to replies and articles are read a second time as well, with a rubric of their own. The one for articles looks only at what the text says about the company, not at its figures. In review mode these have no second reading, and LinkedIn notes and posts never have one. The checks in code and a person cover them. **Before you switch an agent to auto, read the [known limits](runbook.md#known-limits).**

## 4. The orchestrator

### The tick

`GET /api/growth/tick` requires `Authorization: Bearer <CRON_SECRET>`. It answers 503 when the secret is not set or too short, and 401 when it is wrong. A tick may take 755 of the function's 800 seconds. **The route answers after step 8,** which is when Next refreshes the pages of a new article, and does the rest in `after()`. So the answer shows the first part only; the whole report is on Agents (`/admin/agents`), "Scheduler". The steps, in order:

1. **Setup.** Run migrations, store missing first playbooks, read the settings. With the kill switch on, or with demo data loaded, the tick ends here.
2. **Recover.** Jobs and runs that have been "running" for more than 20 minutes belong to a function that died. The job is queued again if it has a try left, else it fails. Scheduled jobs that waited more than four hours are cancelled.
3. **Inbox.** Read the mailboxes. This comes before sending, so that an opt-out which has just arrived stops the next email.
4. **Send** what is approved and due.
5. **Publish** what is approved and due.
6. **Retention**, once a day, in portions of up to 60 seconds a tick.
7. **Come-backs**, once a day.
8. **Alerts.** Email the owners about trouble (below).
9. **Plan.** Queue the jobs whose time has come.
10. **Run** queued jobs, one after another, while time and money last.
11. **Report.** Make sure that the morning report exists and has been emailed ([section 10](#10-reports)).
12. **Leftovers.** A reply that no agent has read after 60 minutes becomes a handoff. A question whose job is gone gets a closing sentence.

A step that fails is recorded and the next one still runs. Ticks may overlap, because one can last longer than five minutes. Leases keep two of them from sending, reading mail or publishing at the same time. The report of the last tick is in `kv` under `tick:last`. The overview warns when the last tick ended more than 15 minutes ago.

**Alerts** (`alerts.ts`) go to the people who get the morning report, if `report.email` is on and Resend is set up, at most one a day of each kind: no complete tick for more than an hour, told once ticks come again; sending has paused itself; a mailbox has been in trouble for 30 minutes, or cold email is held because a mailbox has no IMAP or was not read for 45; the last three jobs failed. A schedule that never fires cannot report itself.

### Timetable

All times are local to `timezone`. The planner works from the clock alone. If the system was down, it takes up only the latest missed slot of each kind, and only within four hours. A slot is never queued twice, nor on top of a job of the same kind that is still waiting.

| Job                       | When                                                                                                                                                                                                                                          | Priority | Minutes needed |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------- |
| `inbox/triage`            | As each reply is filed                                                                                                                                                                                                                        | 10       | 1.5            |
| Any job a person asks for | When asked                                                                                                                                                                                                                                    | 9        | As its kind    |
| `chief/ask`               | When asked                                                                                                                                                                                                                                    | 9        | 1.5            |
| `chief/daily`             | Every day at `report.hour` (08:00)                                                                                                                                                                                                            | 6        | 4              |
| `outreach/draft`          | Monday to Friday at 07:00, 11:00 and 15:00                                                                                                                                                                                                    | 4        | 4              |
| `coach/nightly`           | Every day at 02:00                                                                                                                                                                                                                            | 3        | 4              |
| `marketing/plan`          | Monday at 08:30                                                                                                                                                                                                                               | 2        | 4              |
| `marketing/blog`          | 09:00 on Tuesday. With 2 a week: Tuesday and Thursday. With 3: Monday, Wednesday and Friday. With 4: every working day but Wednesday                                                                                                          | 2        | 8              |
| `marketing/linkedin`      | 10:00 on Wednesday, Thursday and Friday at 3 a week, after the first article. With 2: Wednesday and Friday. With 1: Wednesday. Each run writes one post and proposes noon on the next free working day, the same day if there is an hour left | 2        | 4              |
| `scout/prospect`          | `runsPerDay` slots between 06:00 and 20:00, every day. By default 06:00, 09:30, 13:00 and 16:30. Each takes the next segment in turn                                                                                                          | 1        | 4              |
| `scout/enrich`            | Takes the scout's slots while imported companies in open countries wait for research. After that, every second slot while companies on record are due a second look, or every slot while no segment is on                                     | 1        | 4              |

**What the week still lacks is tried again.** The plan, the article and the posts have a target for each day. If a piece is missing, because a run saved nothing or a person rejected it, the later working days of the week try again at the same hour. In a week each kind gets at most two tries more than planned.

### Claiming, parallel runs and retries

- The job with the highest priority goes first, then the oldest. A job whose kind needs more minutes than the tick has left is not started. Nothing starts with less than 90 seconds left.
- **At most two runs are under way**, over all ticks. A run that a person starts from the panel at once may go beside them, up to four.
- One run per agent at a time. Only `triage` and `ask` may run next to another run of the same agent.
- A run that ends in an error is tried once more, after five minutes. The second failure is final and appears in the activity feed as `job.failed`. A refusal is not tried again, because it would be refused again.
- When an agent is switched off, its waiting jobs are cancelled. Replies then go to a person.
- A database statement is cut off after 30 seconds, or 300 for migrations and the daily erasure, so a slow query cannot hold up a tick.

### Why nothing is running

The tick report names the reason in `stopped` or `held`.

| Message                                                                                            | Meaning                                                                                                                 |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `stopped`: The kill switch is on                                                                   | Nothing at all happens, **not even reading mail**. Unsubscribe links still work. Opt-outs by reply wait until it is off |
| `stopped`: Demo data is loaded; the agents work again once it is removed                           | The same, so that real work does not mix with invented companies                                                        |
| `stopped`: The tick could not start: …                                                             | The database could not be reached or migrated. Vercel sees an answer with status 500                                    |
| `held`: ANTHROPIC_API_KEY is not set                                                               | Mail, sending, publishing and erasure ran. Nothing was planned or run                                                   |
| `held`: The daily budget of $… is used up                                                          | No new run until midnight UTC, which is 04:00 in Tbilisi. Mail and sending go on                                        |
| `held`: Too little time was left to start another run                                              | The next tick continues                                                                                                 |
| `held`: … runs are under way in other ticks                                                        | Both places are taken                                                                                                   |
| `held`: The jobs left wait for another run of the same agent, or need more time than this tick had | The next tick continues                                                                                                 |

## 5. The six agents

The word "refused" below means that code refuses it, whatever the model says.

### Scout (`scout.ts`)

- **Reads:** the segment it is given, the countries that are open, the fact sheet, and the web. An `enrich` run also gets up to six companies: those a person wants researched again, imported ones without a score, or ones due a second look.
- **Allowance:** 6 searches and 4 pages a turn, 36 searches a run, 40 turns, six companies a run.
- **Tools:** `known_companies`, `save_company`, `save_contact`. With named contacts and a Hunter key, also `find_email`.
- **Writes:** companies and contacts.
- **Refused:** a company in a closed country (blocked, or its region is off); one without at least one signal, or with a signal that has no web address; a segment that is off, or whose regions are all off; a mail provider's domain; a suppressed domain or a stopped company; a record that names a person, also with named contacts on, because a company's record outlives the erasure of the person; a legal form without the page that states it.
- **Refused for an address:** one that is not on the company's own domain, that has no public page as its source, that is a mailbox for another purpose such as `jobs@`, or that is in a blocked country. While named contacts are off, everything except a general mailbox is refused, and the tool has no field for a name.
- **Also:** at most six contacts per company. An address whose domain has no mail server is stored as invalid and never used.
- **A second look** (`companiesToResearchAgain`) is due, once in 30 days at most, when nobody is on record although named contacts are on, when a British company lacks its legal form or the page for it, when no address was found (once only), or when the bar for the score was lowered below the company's score. "Research again" in the panel puts a company first. A company that was written to, stopped, or is in a closed country is never taken. A job for a company related to a stopped one is skipped before the model is called.
- **It gives up** on an imported company after three runs, with the event `company.given_up`.

### Outreach (`outreach.ts`)

- **Chooses, in code, up to six people a run** (`draftsPerRun`): follow-ups that are due, then first emails to the best scores, then LinkedIn notes for at most a third of the places. It leaves out segments that are off, paused campaigns, stopped companies and demo companies.
- **Reads:** each company's research record, the thread so far, and up to two drafts of that person's which the team rejected, with the reasons.
- **Allowance:** 2 page reads a turn and no searches. Four turns per person, plus four.
- **Tools:** `save_draft`, `skip` (a new person is left alone for 30 days, someone in a sequence for 7), `save_linkedin_note`.
- **Writes:** emails, campaigns, LinkedIn handoffs.
- **Refused:** anyone who is not on the list; a second email for the same step; a text that says to a colleague what the first was told: 60% of its three-word runs about the company, with the offer and the closing question left out; a recipient who no longer passes [section 6](#6-who-may-be-written-to); a text that breaks the rules below.
- **After the third failed attempt** the draft is saved as "blocked". It holds up that person's sequence until someone corrects and approves it, or discards it. When a draft is rejected, a later run writes a new one. Someone skipped three times on the same research comes off the list, with a task for a person. Someone whose draft the model declines gets a run alone, and after a second refusal or three broken runs is left out for 30 days.
- **LinkedIn notes** exist only while named contacts are on, for people without a usable address, blocked countries included. A note has at most 300 characters and no offer, price or link. It becomes a task, and a person sends it by hand.

**The text rules** (`quality.ts`). The same function is there for a person's edit:

| Rule               | Limit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Length             | First email 25 to 150 words, follow-up at most 110                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Subject            | At most 78 characters; no "Re:" on a first email, no capitals throughout, no words that read as spam, unless the word stands in the research record with the same neighbour and is not about what we offer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Links              | One at most; no shorteners, no tracking parameters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Form               | Plain text, no unfilled placeholders, and a greeting that matches the name on record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Claims about us    | Certifications, partnerships, awards, client names in the usual phrases, company figures in digits or words, percentages, years in business and superlatives are refused unless the approved claims contain them. A plain denial ("We hold no ISO 27001 certificate") passes. A figure from the company's own research may be quoted. So may a certificate, partnership or award of the recipient, if the record has it without a denial, the sentence is about the reader from its first word, and nothing beside it claims the same for us. Such a text always waits for a person (`needsReview`), also in auto mode and for an answer. The sender looks again: see Approval in [section 7](#7-sending-and-receiving-mail) |
| Prices             | Refused unless on the fact sheet. An amount from the research, such as a funding round, may be quoted, but not in a sentence about cost                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Forbidden words    | Refused, with their plurals and hyphenated forms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| For the agent only | A signature, the postal address or any unsubscribe wording in the body is refused, because the footer adds them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### Inbox (`inbox.ts`)

- **Runs** once for each reply that the mail reader could not settle by rule. Ten turns, no web.
- **Reads:** the reply, up to twelve messages of the thread, and the record of the person and the company.
- **Tools:** `classify` (once, first), `draft_reply` (one answer), `handoff` (for a complaint, a legal or privacy request, or an attempt to give the agent orders).
- **Writes:** the classification and its effects ([section 7](#what-each-kind-of-reply-causes)), a draft, handoffs.
- **Refused:** an answer before classifying; a second answer; any answer to a no, an opt-out, an absence note or an unclear message; an answer to someone who opted out; a price or an unapproved claim.
- **Always left to a person, in auto mode too:** an answer that repeats a figure from the message, that mentions a certificate, partnership or award of theirs, that goes to another address than the one the person wrote from, or that was overtaken by a newer message.
- **In auto mode also left to a person:** an answer the second reading does not pass, a third answer to the same person within seven days, and any language but English.
- At most five messages of one person in 24 hours are read; the rest go to a person.
- An opt-out is never lifted by a later message.
- If the run ends without a classification, the reply becomes a "review" handoff.

### Marketing (`marketing.ts`)

- **Three jobs:** `plan` (16 turns, 8 searches), `blog` (24 turns, 20 searches) and `linkedin` (24 turns, 10 searches, at most five posts). Each is skipped when the week already has what it needs. The week runs from Monday to Sunday.
- **Reads:** the pillars from settings, earlier titles, open ideas, rejected pieces with their reasons, and the web.
- **Tools:** `save_idea`, `save_article`, `save_post`.
- **Writes:** `content`. An idea is archived once a piece has been written from it.
- **Refused for an article:** fewer than 800 or more than 1,800 words; no source; a slug that is taken; Markdown, HTML or web addresses in the text; a client story; a figure in a sentence about the company that is not on the fact sheet.
- **Refused for a post:** fewer than 200 or more than 3,000 characters; more than three hashtags, one link or two emoji; asking for likes or comments.
- For the claim check, see [section 8](#the-claim-check).

### Coach (`coach.ts`)

- **Runs** at night, and is skipped when nothing was sent, answered or corrected since its last completed review. 24 turns, no web. Its runs are stored with the kind `learn`.
- **Reads, writes and limits:** see [section 9](#9-learning).

### Chief (`chief.ts`)

- **Runs** each morning (16 turns) and for each question (20 turns). No web.
- **Tools:** seven that read (`read_metrics`, `read_companies`, `read_emails`, `read_content`, `read_activity`, `read_learning`, `read_settings`), and one that hands in the report or the answer.
- **Knows about the website's forms** only numbers: unread messages, and enquiries by day and topic, without job applications.
- **Writes:** reports and nothing else. It cannot change, approve or send anything.
- **Enforced:** secrets are removed from everything the tools return, each answer of a tool has a size limit, and a report has at most 10,000 characters.

## 6. Who may be written to

### The country table

`COUNTRY_RULES` in [compliance-rules.ts](../../src/lib/growth/compliance-rules.ts) decides. **No setting, prompt or lesson changes it.** The table below was printed from that module on 23 December 2026, not typed, and compared with it again on 24 December: it is the same.

- `allow`: a named business contact may be emailed, if the named-contacts switch is on.
- `role_only`: only a general mailbox such as `info@`.
- `block`: no unsolicited email at all.
- **Review:** a person approves every email to that country, in auto mode too.
- **Corporate only:** the company's legal form must be on record, with the page that states it, and must be a company, an LLP or a public body.

| Country                                     | Region | Policy      | Review | Corporate only | Law                                                                                                                   | Note                                                                                                                                                                                                                                                                           | Source                                                                                                                                                                              |
| ------------------------------------------- | ------ | ----------- | ------ | -------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| United States (US)                          | US     | `allow`     | no     | no             | CAN-SPAM Act (15 U.S.C. 7701)                                                                                         | Opt-out regime. Truthful headers and subject, a valid postal address, a working opt-out honoured within 10 business days.                                                                                                                                                      | [source](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business)                                                                                    |
| United Kingdom (GB)                         | UK     | `allow`     | no     | yes            | PECR reg. 22 and 23; UK GDPR                                                                                          | Corporate subscribers (companies, LLPs, public bodies) may be emailed without consent, sole traders and ordinary partnerships may not, even at a business address. The company's legal form must therefore be on record, and a named work address is still personal data.      | [source](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/)                                           |
| Ireland (IE)                                | EU     | `allow`     | yes    | no             | S.I. 336/2011 reg. 13                                                                                                 | An address used mainly for the recipient's business may be emailed when the message relates only to that business. That relevance is a condition of lawfulness and a model judges it, so a person approves each email.                                                         | [source](https://www.dataprotection.ie/sites/default/files/uploads/2018-11/SI336of2011.pdf)                                                                                         |
| France (FR)                                 | EU     | `allow`     | yes    | no             | Code des postes et des communications électroniques art. L34-5; CNIL guidance                                         | No prior consent when the message relates to the recipient's job, which a person confirms; they must be told where the address came from and be able to refuse. Since 2026 CNIL also limits addresses deduced from a pattern and tracking pixels, and the system uses neither. | [source](https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel)                                                                    |
| Sweden (SE)                                 | EU     | `role_only` | yes    | no             | Marketing Act (2008:486) s. 19 and 20                                                                                 | Natural persons must consent; companies are on an opt-out regime. Whether a named employee's address belongs to the person or the employer is unsettled, so only general mailboxes are used.                                                                                   | [source](https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/marknadsforingslag-2008486_sfs-2008-486/)                                               |
| Finland (FI)                                | EU     | `allow`     | yes    | no             | Act on Electronic Communications Services (917/2014) s. 200 to 202                                                    | Companies may be emailed unless they have refused, and a named employee only when their job is essentially linked to what is offered. A person confirms that link before each email.                                                                                           | [source](https://www.tietosuoja.fi/en/information-and-instructions/direct-marketing/)                                                                                               |
| Netherlands (NL)                            | EU     | `block`     | yes    | no             | Telecommunicatiewet art. 11.7                                                                                         | Companies must consent too. The exception covers only an address the company has itself published to receive such offers; an info@ address on a website is not automatically that, and nothing here can establish it.                                                          | [source](https://www.acm.nl/nl/verkoop-aan-consumenten/reclame-en-verleiden/spam-voorkomen-uw-reclame)                                                                              |
| Belgium (BE)                                | EU     | `role_only` | yes    | no             | Code of Economic Law art. XII.13; Royal Decree of 4 April 2003                                                        | Impersonal addresses of legal persons (info@, sales@) are exempt from prior consent, and the sender must prove it. A named address is not: the authority confirmed that in January 2025.                                                                                       | [source](https://economie.fgov.be/fr/themes/line/commerce-electronique/spam/questions-frequemment-posees)                                                                           |
| Italy (IT)                                  | EU     | `block`     | yes    | no             | Privacy Code art. 130; Garante guidelines on marketing and spam                                                       | Promotional email needs consent, and the rule protects every contracting party, companies included. That a company is not a data subject under the GDPR does not change it.                                                                                                    | [source](https://www.garanteprivacy.it/home/docweb/-/docweb-display/docweb/2542348)                                                                                                 |
| Portugal (PT)                               | EU     | `block`     | yes    | no             | Law 41/2004 art. 13-A and 13-B                                                                                        | Companies are on an opt-out regime, but the sender must first check a national list of objections. Nothing here checks it; named individuals need consent.                                                                                                                     | [source](https://www.assoft.org/pt/legislacao/11/lei-no-412004-de-18-de-agosto)                                                                                                     |
| Bulgaria (BG)                               | EU     | `block`     | yes    | no             | Electronic Commerce Act and Electronic Communications Act                                                             | A company's general mailbox is reported as allowed, but the sender must first check the national opt-out register. Nothing here checks it.                                                                                                                                     | [source](https://www.dlapiperdataprotection.com/guide.pdf?c=BG)                                                                                                                     |
| Norway (NO)                                 | EU     | `role_only` | yes    | no             | Marketing Control Act s. 15                                                                                           | Consent is required for natural persons, which is reported to include an employee's own work address; general addresses are allowed. An email that asks for consent is itself marketing.                                                                                       | [source](https://www.forbrukertilsynet.no/lov-og-rett/veiledninger-og-retningslinjer/forbrukertilsynets-veiledning-markedsforing-via-e-post-sms-o-l)                                |
| Germany (DE)                                | EU     | `block`     | yes    | no             | UWG s. 7(2) no. 2                                                                                                     | Advertising email needs prior express consent, with no general B2B exemption; competitors and associations send cease-and-desist letters with costs. An appeal court (Hamm, 18 U 154/22, 2023) treats an unsolicited LinkedIn message the same way.                            | [source](https://www.gesetze-im-internet.de/uwg_2004/__7.html)                                                                                                                      |
| Austria (AT)                                | EU     | `block`     | yes    | no             | TKG 2021 s. 174                                                                                                       | Consent is needed for consumers and businesses alike, and an email that asks for it is normally prohibited itself.                                                                                                                                                             | [source](https://www.wko.at/information-consulting/werbung-marktkommunikation/werbung-per-telefon-fax-e-mail-sms-was-ist-erlaubt)                                                   |
| Switzerland (CH)                            | EU     | `block`     | yes    | no             | UWG art. 3(1)(o)                                                                                                      | Mass advertising email requires prior consent.                                                                                                                                                                                                                                 | [source](https://www.fedlex.admin.ch/eli/cc/1988/223_223_223/en)                                                                                                                    |
| Poland (PL)                                 | EU     | `block`     | yes    | no             | Electronic Communications Law (PKE) art. 398, in force 10 November 2024                                               | Prior consent for direct marketing by email, and the rule covers B2B.                                                                                                                                                                                                          | [source](https://www.linklaters.com/en/insights/data-protected/data-protected---poland)                                                                                             |
| Spain (ES)                                  | EU     | `block`     | yes    | no             | LSSI art. 21                                                                                                          | Commercial email needs prior express consent or an existing customer relationship. Recent AEPD decisions apply this to B2B.                                                                                                                                                    | [source](https://www.fieldfisher.com/es-es/locations/spain/insights/bases-datos-empresariales)                                                                                      |
| Denmark (DK)                                | EU     | `block`     | yes    | no             | Marketing Practices Act s. 10                                                                                         | Prior consent for email marketing, whoever receives it: consumer, business or public body.                                                                                                                                                                                     | [source](https://forbrugerombudsmanden.dk/media/1czlccaz/spamvejledningen-2026.pdf)                                                                                                 |
| Czechia (CZ)                                | EU     | `block`     | yes    | no             | Act 480/2004 on certain information society services                                                                  | Commercial email needs consent, and the regulator says the law makes no distinction between recipients. A company's general address is covered too.                                                                                                                            | [source](https://uoou.gov.cz/cinnost/obchodni-sdeleni/casto-kladene-otazky-k-zakonu-c-4802004-sb)                                                                                   |
| Greece (GR)                                 | EU     | `block`     | yes    | no             | Law 3471/2006 art. 11                                                                                                 | The consent rule extends to companies, and the authority has fined a sender over a corporate address.                                                                                                                                                                          | [source](https://www.lawspot.gr/nomika-nea/prostimo-gia-tin-apostoli-newsletter-se-etairiki-dieythynsi-email-kai-se-dieythynsi-poy/)                                                |
| Romania (RO)                                | EU     | `block`     | yes    | no             | Law 506/2004 art. 12                                                                                                  | Prior express consent, and the rule applies to company subscribers as well.                                                                                                                                                                                                    | [source](https://lege6.ro/app/document/gu3dsnry/comunicarile-nesolicitate-lege-506-2004?dp=geztombugezds&_fl=1)                                                                     |
| Malta (MT)                                  | EU     | `block`     | yes    | no             | National rules implementing ePrivacy Directive art. 13                                                                | Consent is reported to be needed for natural and legal persons alike. This rests on a secondary source only.                                                                                                                                                                   | [source](https://revexa.io/en/blog/is-cold-email-legal-in-malta)                                                                                                                    |
| Cyprus (CY)                                 | EU     | `block`     | yes    | no             | National rules implementing ePrivacy Directive art. 13, not verified                                                  | Secondary sources conflict or could not read the rule. Blocked until it has been checked.                                                                                                                                                                                      | [source](https://revexa.io/en/blog/cold-email-laws-by-country)                                                                                                                      |
| Iceland (IS)                                | EU     | `block`     | yes    | no             | National rules implementing ePrivacy Directive art. 13, not verified                                                  | Secondary sources conflict or could not read the rule. Blocked until it has been checked.                                                                                                                                                                                      | [source](https://revexa.io/en/blog/cold-email-laws-by-country)                                                                                                                      |
| Liechtenstein (LI)                          | EU     | `block`     | yes    | no             | National rules implementing ePrivacy Directive art. 13, not verified                                                  | Secondary sources conflict or could not read the rule. Blocked until it has been checked.                                                                                                                                                                                      | [source](https://revexa.io/en/blog/cold-email-laws-by-country)                                                                                                                      |
| United Arab Emirates (AE)                   | MENA   | `role_only` | yes    | no             | Federal Decree-Law 45/2021 (PDPL); TDRA unsolicited electronic communications rules                                   | Law firms list prior consent for email marketing to individuals. Published company addresses only, and a person approves each email.                                                                                                                                           | [source](https://resourcehub.bakermckenzie.com/en/resources/global-data-and-cyber-handbook/emea/uae/topics/cookies-online-tracking-and-direct-marketing)                            |
| Saudi Arabia (SA)                           | MENA   | `block`     | yes    | no             | Personal Data Protection Law art. 25 and Implementing Regulations; telecom regulator's spam rules (Decision 493/1444) | Prior opt-in consent for direct marketing; an address taken from the web is not consent.                                                                                                                                                                                       | [source](https://sdaia.gov.sa/en/SDAIA/about/Documents/Personal%20Data%20English%20V2-23April2023-%20Reviewed-.pdf)                                                                 |
| Qatar (QA)                                  | MENA   | `block`     | yes    | no             | Law 13/2016 (PDPPL) art. 22                                                                                           | Electronic marketing to an individual is prohibited without prior consent, and a first email that asks for consent is rejected too. Whether a company's general mailbox is covered is not stated.                                                                              | [source](https://assurance.ncsa.gov.qa/sites/default/files/library/2022-12/Electronic%20Communications%20for%20Direct%20Marketing%20-%20Guideline%20for%20Regulated%20Entities.pdf) |
| Oman (OM)                                   | MENA   | `block`     | yes    | no             | Royal Decree 68/2026                                                                                                  | Explicit consent is required before commercial material is sent to a data subject.                                                                                                                                                                                             | [source](https://decree.om/2026/rd20260068/)                                                                                                                                        |
| Kuwait (KW)                                 | MENA   | `block`     | yes    | no             | No marketing-consent rule confirmed                                                                                   | No rule could be confirmed either way. Blocked until it has been checked.                                                                                                                                                                                                      | [source](https://www.dlapiperdataprotection.com/index.html?t=electronic-marketing&c=KW)                                                                                             |
| Bahrain (BH)                                | MENA   | `role_only` | yes    | no             | Personal Data Protection Law (Law 30/2018)                                                                            | An objection regime: marketing must stop within 10 working days of a request. Published company addresses only, and a person approves each email.                                                                                                                              | [source](https://www.pdp.gov.bh/en/regulations.html)                                                                                                                                |
| Israel (IL)                                 | MENA   | `block`     | yes    | no             | Communications Law s. 30A                                                                                             | Advertising email needs prior written consent. The law allows one message to a business asking whether it agrees to receive offers; that is a person's decision, not an automated one.                                                                                         | [source](https://www.law.co.il/en/news/2016/08/19/israeli-anti-spam-law-amended-for-first-time/)                                                                                    |
| Canada (CA)                                 | OTHER  | `role_only` | yes    | no             | CASL                                                                                                                  | Opt-in, with implied consent only for addresses published without a no-solicitation notice and relevant to the role.                                                                                                                                                           | [source](https://crtc.gc.ca/eng/com500/faq500.htm)                                                                                                                                  |
| Georgia (GE)                                | OTHER  | `block`     | yes    | no             | Law of Georgia on Personal Data Protection art. 12                                                                    | Direct marketing to a natural person requires consent whatever the source of the data, public sources included. Supervision is reported to have moved to the State Audit Office in March 2026.                                                                                 | [source](https://pdps.ge/files/content/LAW%20OF%20GEORGIA%20ON%20PERSONAL%20DATA%20PROTECTION_en_1711020422.pdf)                                                                    |
| EU countries without a row                  | EU     | `role_only` | yes    | no             | ePrivacy Directive art. 13 as implemented nationally; GDPR                                                            | Secondary sources report that a company's general mailbox may be emailed. No national rule has been read in full, so a person approves each email.                                                                                                                             | [source](https://www.fieldfisher.com/en/insights/eu-e-marketing-requirements)                                                                                                       |
| Unknown country, or any other without a row | OTHER  | `block`     | yes    | no             | Local law not assessed                                                                                                | The country is unknown or has no rule on file. An address there could be in a country that requires consent, so nobody is emailed until it has been checked.                                                                                                                   | none                                                                                                                                                                                |

"EU countries without a row" are Croatia, Estonia, Hungary, Latvia, Lithuania, Luxembourg, Slovakia and Slovenia.

**Regions** are a second switch, in settings. `US` is the United States and `UK` is the United Kingdom. `EU` is the European Union with Iceland, Liechtenstein, Norway and Switzerland. `MENA` is Algeria, Bahrain, Egypt, Iraq, Israel, Jordan, Kuwait, Lebanon, Morocco, Oman, Qatar, Saudi Arabia, Tunisia, Turkey and the UAE. Everything else is `OTHER`. By default all are on except `OTHER`, so Canada is off. A region that is on still obeys the table: in `MENA` only the UAE and Bahrain can be written to at all.

**Two countries.** A contact has a country only when it differs from the company's. The stricter policy then applies, and either country can require review or a legal form. Both regions must be on.

### The checks, in order

`judgeRecipient` in [compliance.ts](../../src/lib/growth/compliance.ts) runs when an email is drafted, when it is approved, and again just before it is sent. It collects every reason instead of stopping at the first:

1. There is no address.
2. The address or its domain is on the suppression list.
3. The address is known to be invalid or bounced. A "risky" one gives a warning only.
4. **An answer to someone who wrote to us stops here.** It is blocked only by the points above, or if the person unsubscribed or is marked "do not contact". The country table, the regions and the limits do not apply.
5. The domain belongs to a mail provider for individuals.
6. The person's status ends the sequence: unsubscribed, bounced, do not contact, not interested, replied, interested, finished.
7. Outreach to the company was stopped, or to a record under a domain above or below its own (`shop.firm.example` and `firm.example`). Neighbours under one parent, and domains that many share (mail providers, hosting services, endings such as `co.uk`), do not count as related. An open to-do that asks what a message means for the company holds it in the same way: it is not chosen, and an approved email waits ([section 7](#reading-mail)).
8. The region is off, for the person's country or the company's.
9. The country is blocked. If it is not, and it is the UK, the legal form is missing, not a corporate one, or without its page.
10. The kind of mailbox does not fit (below).
11. The sequence has no such step. Three emails are the default.
12. For a first email: two other people at the company were already contacted (`maxContactsPerCompany`).
13. The fit score is missing or below 65 (`minFitScore`). This one is ignored at sending time, so that a later change of score does not cut a running sequence.
14. The company is marked won, lost, disqualified or meeting.

At drafting time `guards.ts` also counts drafts that wait for approval towards point 12, so that one run does not write to too many people at one company. At sending time only approved and sent emails count.

**Stopping a company.** Every opt-out stops the whole company (`outreach_stopped_at`), by whichever way it came, and so does "Stop outreach" on its page. The unsent emails to it are withdrawn. Answers to people there who write to us still go out. "Lift the stop" frees the related records too, but never an address on the suppression list. "Never contact" puts the whole domain on that list, which stops answers as well. Neither the panel nor a stop takes a domain that many share (`isSharedDomain`).

### General mailboxes and named people

`mailboxKind` looks only at the part before the @, and never at the label an agent gave it. There are three kinds:

- **General:** on a list of known words in English, German, French, Spanish, Italian and Dutch, such as `info`, `hello`, `sales`, `kontakt`, also with a country or team word (`sales.uk@`). May be written to where the policy is `allow` or `role_only`.
- **For another purpose:** `jobs`, `support`, `press`, `billing`, `privacy`, `admin`, `marketing` and the like. Never written to.
- **Named:** everything else. `jane@` looks like any other word, so an unknown word counts as a person.

**The switch `outreach.namedContacts` is off by default.** While it is off, no person is researched, stored or written to in any country, and no LinkedIn note is drafted. The reason is article 12 of Georgia's data protection law, which may require consent wherever the recipient lives. A Georgian lawyer has to answer that first ([decision 1](compliance.md#decision-1-georgias-own-law)). Switching it off again in the panel stops sequences to named people that are under way: their unsent emails move to `blocked` at once, and open LinkedIn notes are closed.

### What the sending mode does

| Mode      | What happens to an approved email                                                                                                                                                                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`     | It waits. This is the default                                                                                                                                                                                                                                                                      |
| `dry_run` | A rehearsal. Every check, window and limit applies, the email is marked as sent and the sequence moves on, but nothing leaves. No mailbox is needed; the sender's details and `GROWTH_SECRET` are                                                                                                  |
| `live`    | It goes out by SMTP. The first live tick undoes the rehearsal: rehearsed emails become "cancelled", people and companies go back to where they really were (a company stays "contacted" if a LinkedIn note to it was marked as sent), unsent follow-ups are withdrawn, and one event says how many |

Drafting does not depend on the mode. The outreach agent writes drafts, and spends money, while sending is off.

## 7. Sending and receiving mail

### Mailboxes

`OUTREACH_MAILBOXES` is a JSON list. Each entry has `address`, `pass` and `smtp` (`host`, `port`), and may have `name`, `user` (else the address) and `imap`. A mailbox without `imap` can send, but its replies are never read, so the health check asks for both, and no cold email leaves while any mailbox lacks it. If the variable is wrong, the problem names the fields and never the values.

Resend is used only for email to the team. Its terms forbid cold outreach, so nothing to a prospect goes through it.

### When an email leaves

`sendDue` in [sender.ts](../../src/lib/server/growth/mail/sender.ts) works through the approved emails that are due in this order: answers, then follow-ups, then first emails, and in each group the one written first. Emails that failed since their mailbox last sent anything come last. A tick sends up to 40, looks up to 1,000 down the list, and starts none later than 120 seconds after it began.

**Before any cold email, all mailboxes must have been read.** In live mode, first emails and follow-ups wait until every mailbox has IMAP and was read to its end within the last 15 minutes, because an opt-out may be lying in one of them. Answers do not wait for that.

A cold email must pass all of this:

| Rule                                 | Default                                                                                                                                                                                                                                                                                                                                                                   | Setting (`sending.`)                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Segment, campaign and open questions | The segment on, the campaign active, and no open to-do that asks what a message means for the company. Otherwise the email is held (`holds.ts`) until that is over                                                                                                                                                                                                        |                                                                                                                      |
| Daily cap                            | Per mailbox, over the last 24 hours. 5 in the first week, 5 more each week, 30 from the sixth week on                                                                                                                                                                                                                                                                     | `warmupStartCap`, `warmupWeeklyStep`, `dailyCapPerMailbox`                                                           |
| Warm-up start                        | For each mailbox its own first live email, so a mailbox added later starts at 5                                                                                                                                                                                                                                                                                           | `warmupStartedAt`, set by the system, is only a later start for all. Cleared (null), it is set to the next live send |
| Share of the day                     | When emails for two or more send windows are due within 24 hours, each mailbox's cap is divided between the windows in proportion to what waits, with at least one place for each while there are enough. A window is all countries on the same fixed offset. With one window it gets the whole cap                                                                       |                                                                                                                      |
| Window                               | 08:00 to 16:00 on the recipient's working days. Sunday to Thursday in Saudi Arabia, Qatar, Kuwait, Bahrain, Oman, Jordan, Egypt, Israel, Algeria and Iraq; Monday to Friday elsewhere. Outside it, the email moves to the start of the next window, at a minute within the first 40 that differs from day to day                                                          | `windowStartHour`, `windowEndHour`, `weekdaysOnly`                                                                   |
| Gap                                  | 240 seconds between two sends of one mailbox. With a tick every five minutes, that is one cold email per mailbox per tick                                                                                                                                                                                                                                                 | `minGapSeconds`                                                                                                      |
| Company                              | One email per company domain in 24 hours. A second one waits 12 hours                                                                                                                                                                                                                                                                                                     | `maxPerCompanyDomainPerDay`                                                                                          |
| Recipient                            | The checks of [section 6](#6-who-may-be-written-to) again. If they fail, the email is cancelled with the reason and shows under Rejected                                                                                                                                                                                                                                  |                                                                                                                      |
| Text                                 | The rules for the text again, with today's facts. If they fail, the email moves to `blocked`, where a person can correct it                                                                                                                                                                                                                                               |                                                                                                                      |
| Approval                             | An email approved in auto mode or in bulk goes back to approval if its country now asks for a person, and one approved in auto mode also if the agent is no longer on auto. The same happens when its text now needs a person, for example after an approved claim was removed and only the recipient's own record speaks for the certificate, partnership or award in it |                                                                                                                      |
| Step                                 | It must be the person's next step. A second draft of the same step is cancelled                                                                                                                                                                                                                                                                                           |                                                                                                                      |

**Stepping aside.** A follow-up has to leave from the mailbox of the first email. If that one is resting or has used up its day, the follow-up steps aside for 30 minutes, so that it does not hold up emails that another mailbox could send. Follow-ups count towards the share of a window only at their own mailbox.

The recipient's local time comes from a fixed offset per country. The whole US counts as New York winter time (UTC−5), so 08:00 is 05:00 in California, and everything shifts by an hour in summer.

**An answer to a reply** skips the window, the caps, the gap and the company limit, but it counts towards the day's cap. It obeys the kill switch, the mode and the suppression list, goes to the address the person wrote from, and leaves from the mailbox they wrote to. While a newer message of theirs has not been read, it waits, ten minutes at a time. If that message is a no, the answer is cancelled.

All emails to one person come from the same mailbox, in one thread. A follow-up takes the first subject with "Re:" in front.

### What the email looks like

The email is plain text: the approved body, then a footer that `compose.ts` adds.

1. The sender's name, title, company and postal address.
2. On first emails and follow-ups, the line that says it is commercial (`sender.commercialLine`): "This is a business enquiry from {company}; you can opt out below." An empty setting leaves it out.
3. How to stop: reply "unsubscribe", or a personal link.
4. For recipients in the EEA, Switzerland and the UK: the website where the address was found, and a link to `/privacy/prospects`. An answer to another address than the one on record says "You wrote to us from this address." instead.

An email that no person read before it was approved, in auto mode or in bulk, opens with a line saying that an AI assistant wrote it and that a person reads the replies. The setting `sender.aiDisclosure` can extend this to all emails (`always`) or remove it (`never`). The record says only whether a person or an agent approved an email, not which person.

Headers: the system's own Message-ID, by which replies are matched, `In-Reply-To` for threads, and `List-Unsubscribe` with one-click support. There is no HTML and no tracking of opens or clicks, so the system does not know whether an email was read.

### When sending fails

`refusals.ts` reads the server's code and words, and decides whether a refusal is about the recipient's address, about our own account, or about something else. Words about our address, our server's IP, a block list or a filter outweigh a code that says "no such address", and so does a failure notice that names our own mailbox: in doubt nobody is suppressed. The address that was refused (for example bulk@) and the IP address of the server that answered are not read as reasons. A failure notice in which the other server only ever answered with a 4xx code never puts an address on the suppression list. What a server says is stored in words, not as a raw system error.

| What went wrong                                                                                                           | What the system does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The recipient's address does not exist or takes no mail                                                                   | Counts as a bounce: the address is suppressed and the sequence ends. If it was an answer to another address than the one on record, only that address is suppressed                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Our account: the sign-in, the connection, our own address as the sender, a sending limit, a suspension, no right to relay | **The mailbox rests** for 15 minutes, then for as long as the trouble has lasted, up to 4 hours. Its emails wait and use up no tries. A sign-in is tested without an email, and a good one ends trouble with the sign-in. Any other trouble ends only when an email has really left                                                                                                                                                                                                                                                                                                                                        |
| The server refuses the text itself for good                                                                               | The email is "failed" at once, with an event                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A full mailbox, a policy, or words the system does not know                                                               | The email is tried again after 15 and 30 minutes, 1, 2, 4 and 8 hours, and then every 12 hours. It is given up after more than five tries spread over at least a day. Nobody is suppressed. With unknown words, the first refusal is put down to the email. From the second refusal in a row on, the mailbox rests. An email that keeps being refused that way is given up (`mayGiveUp`) after a day when it is the only one, after a week when there are several and the mailbox has sent nothing since the day before, and at most one a day for each mailbox. A 421 is passing trouble and says nothing about the email |
| The server took the text and never confirmed (60 seconds for each step, 240 for the confirmation)                         | "Failed" and never sent again, because it may have arrived. The event says to look in the sent folder                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The function died during a send                                                                                           | The same, after 20 minutes. The email counts towards the limits, and the sequence goes on to the next step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| More than 3% of the last seven days' emails bounced, and at least 20 were sent                                            | **The breaker:** the mode is set to "off", with the event `sending.paused` and an email to the owners. A person switches it on again. From then on only later emails count, so the old bounces do not pause it a second time                                                                                                                                                                                                                                                                                                                                                                                               |

In Outreach (`/admin/outreach`), view Failed, "Try again" puts an email back to approval, if it certainly never left, and "Set aside" closes it. After a failed first email that person is not written to again until someone acts. After a failed follow-up the outreach agent writes a new one. When an answer is withdrawn, or bounces, its task in Inbox opens again, except after a no.

### Reading mail

Each tick reads the `INBOX` folder of every mailbox over IMAP to its end, in batches, for up to 120 seconds. The first read stores nothing and only notes where the inbox ends. If the mail server renumbers its messages, everything since the day before the last read is read again, and what is known already is left out. Other folders are not read. New mail in the spam folder raises the event `mailbox.junk`, once a day at most.

**Whose message it is** is decided in this order: our own unsubscribe link or token in it; the thread it answers; the sender's address; for opt-outs and data requests only, an address or a company domain named in the text, the signature included; and last the sender's company domain, if we have written there. Domains that many share never count.

**A message that only names a company we wrote to** decides nothing by itself, unless it is a clear opt-out or a data request. `matchNamed` looks for an address, a domain, or a domain above or below one on record, whatever the words are. It also looks for a domain at which we wrote to somebody, and for the "To:" line of a copied email of ours (`copiedTo`); a company found only in these two ways, or by a related domain, is held and never stopped. Up to 200 addresses and 200 domains of a message are looked up. `holdNamed` then holds every company it finds: running sequences there end (`finished`, not `replied`), unsent first emails and follow-ups are cancelled, and the task "Does this ask us to stop writing to …?" opens. While it is open, `UNDECIDED` in `store/crm.ts` keeps everybody at the company and its related records out of first emails, follow-ups and LinkedIn notes, people added later included. Answers still leave. Closing the task ends the hold and restarts nothing: only people added later or at a related record are written to again, and those added later only if the company was not stopped and nobody there has replied before. The tasks "… wrote to us from an address we do not know" and "Read the automatic answer from …" hold in the same way when no person on record is behind them. Plain automatic answers hold nobody. Bulk mail holds somebody only when its first sentences ask to be taken off (`asksInPassing`) and it names the address of somebody we wrote to.

**When nobody can be found,** the message is not stored. Three things still happen:

- An opt-out puts the sender's address on the suppression list and raises the task "Someone we cannot place asked not to be contacted". If it is only a possible opt-out, the task says so.
- A request about personal data raises a task with a deadline of one month. It is recognised in six languages, in the terms of the law and in everyday words ("Who gave you my address?"). When such a message holds a company as well, both tasks open.
- Anything else is only counted. A person who writes from a private address without a reference to our email is therefore missed.

A message that cannot be filed twice is skipped with the event `mailbox.skipped` and a task to open it in the mailbox. One that cannot be read at all, or names no sender, becomes one review task.

Kinds told apart by rule, before any model:

- **Bounce.** It counts only when it refers to an email of ours. Permanent: the address is suppressed and the sequence ends. Otherwise the address is marked "risky" and the next email waits seven days. A notice that names only the address ends the sequence if we wrote there from that mailbox in the last seven days; otherwise it becomes a task.
- **Unsubscribe.** By word lists in English, German, French, Spanish, Italian and Dutch, or by our link. Both the address on record and the one it came from are suppressed, and the whole company is stopped. If there is more in the message, a task asks a person to read it. A doubtful one stops the sequence and goes to a person.
- **Automatic answer.** The sequence and any unsent email wait until the day after a clear return date, at most 180 days, or else five days. A doubtful one, such as "I have left the company", stops the sequence and goes to a person.
- **Reply.** Everything else. Unsent emails to the person are cancelled, the company becomes "engaged", and a triage job is queued.

A reply also ends the sequences of colleagues at the same company. A person decides whether to start again with one of them. A `Reply-To` address is never written to, but the panel shows it ("They asked for answers at").

### What each kind of reply causes

| The inbox agent reads it as | Effect                                                                                                                       | Answer                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Interested                  | Contact "interested", company "engaged". Handoff: "meeting" if they want a call, else "reply needed"                         | Draft, always waits for a person            |
| Question                    | Handoff "reply needed"                                                                                                       | Draft. In auto mode it may go out by itself |
| Referral                    | Handoff with the colleague's details. The colleague is not stored as a contact                                               | A thank-you, waits for a person             |
| Not now                     | The sequence stays stopped. A date is noted, 1 to 730 days ahead. On that day a handoff appears; nothing is sent             | Short draft. In auto mode it may go out     |
| Not interested              | Contact "not interested". Unsent emails are cancelled                                                                        | None                                        |
| Unsubscribe                 | Suppressed for good, and the whole company is stopped                                                                        | None                                        |
| Out of office               | The sequence resumes after the days named in the note, or 7, at most 180. It stays stopped if the person had answered before | None                                        |
| Bounce                      | As above                                                                                                                     | None                                        |
| Other                       | Handoff "review"                                                                                                             | None                                        |

### Unsubscribing

The link carries a token signed with `GROWTH_SECRET` for that contact and address. Opening the link changes nothing, because mail scanners open links; the button on `/unsubscribe` does it. A mail program's own unsubscribe button sends a POST to `/api/growth/unsubscribe` and takes effect at once. Both work while the kill switch is on, and after the person's details were erased. An opt-out through the link stops the whole company, like any other. An opt-out read from a message can be corrected with "This was no opt-out" when it rests on that message alone and says more than a plain no, and always when the sender is somebody unknown who only named the person.

**Do not change `GROWTH_SECRET` once emails have gone out.** Every link already sent would stop working.

## 8. Articles and LinkedIn posts

### How an article reaches the site

The blog shows the articles built into the site (`src/data/articles.ts`) together with the published ones in the database, newest first. If the database fails or takes longer than five seconds, the list shows the built-in ones only.

When an approved article is due, the publisher checks its text once more against today's fact sheet. If it no longer passes, it goes back to approval with the reason. Otherwise it is marked as published, and `/blog/<slug>`, `/blog` and `/`, which shows the two newest articles, are refreshed. The page of a database article is rendered on its first request and then cached. The pages are refreshed at once and once more by the next tick. As a safety net, a cached blog page older than an hour is made again when someone visits it. If the database fails while an article is being rendered, the page shows an error instead of a 404, so that a wrong 404 is not cached. The sitemap is made on each request.

An article without a slug, or with the slug of a built-in one, goes back to approval with the reason. In review mode an approved article without a date goes out with the next tick. In auto mode it is scheduled for 10:00 on the next free weekday, never the same day, so that the team can still pull it.

### LinkedIn

| Step                                        | Automatic?                                                                                                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writing posts                               | Yes                                                                                                                                                                                      |
| Approving posts                             | **Never.** LinkedIn's API terms (section 3.1) forbid automated posting. The code does not consult the autonomy setting here                                                              |
| Publishing an approved post                 | Yes, if both LinkedIn variables are set, at most five a tick. Without them the post stays approved, a person posts it by hand and marks it as posted                                     |
| Connection notes                            | Drafted only, as tasks. A person sends them                                                                                                                                              |
| Reading LinkedIn, comments, likes, messages | No code exists for any of it. The system never asks LinkedIn how a post did. A person can enter the figures on the post's page in Content ("Results"), and the marketing agent sees them |

If a publication fails, the post goes back to a person. If it may have gone through, the message says so. A marker prevents a post from being sent twice after a cut-off. The access token has to be replaced by a person when it expires; the code does not renew it.

### The claim check

**In articles and posts** the marketing agent must list, for each source, every figure it uses and the sentence that contains it. Code then checks that:

- each figure in digits appears under a source whose quote contains it, or on the fact sheet;
- no sentence about the company contains a figure that is not on the fact sheet, sourced or not;
- there is no certification, partnership, client name, superlative or client story that is not approved.

**Code compares the figure with the quote, not with the page.** Each article carries notes such as "Compare 40% with this page", and the person who approves it opens the source.

### Published pieces and withdrawn claims

A published piece is not changed by a change of the fact sheet, so `publish/claims.ts` looks for what no longer holds. Settings, Facts, lists the pieces under "Published, but not carried by the fact sheet", and the Overview counts them. Nothing is taken down by itself: a person unpublishes and corrects the piece, or presses "Accept". When a claim is removed, the search looks for its words, figures and names. Its limits:

- **A quite different wording can be missed.** After an important change, read the published pieces yourself.
- **The articles built into the code (`src/data/articles.ts`) and the site's own pages are not searched.** The built-in article "We're open: senior engineers, on your terms" states four of the shipped claims: no recruitment fee, CVs in two business days, a quote in two business days, and engineers within weeks. If one of them is withdrawn, a developer changes the code.
- A LinkedIn post that is already out can only be changed on LinkedIn.

## 9. Learning

### What the coach sees

Each night it receives:

- the edits people made to drafts, before and after, and the reasons for rejections;
- the replies, with the start of the email each one answered;
- totals for 7 and 28 days, and results by segment, by variant (first emails only) and by country;
- failed runs, all lessons, playbooks and experiments.

A "positive" reply is one read as interested, a question or a referral. While sending is not live, the coach is told that rehearsed emails reached nobody. Edits and rejection reasons are its strongest evidence, so **a reason typed at rejection is worth more than a silent one**.

### What it may change

| Change              | Limits in code                                                                                                     | Waits for a person?                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Add a lesson        | Five per agent per night, 300 characters, evidence required, no duplicate, no unapproved claim                     | In review mode, yes                             |
| Propose a playbook  | One per agent per night, 6,000 characters, the whole text, no unapproved claim                                     | In review mode, yes                             |
| Retire a lesson     | A reason is required                                                                                               | In review mode, yes. A person can bring it back |
| Start an experiment | One at a time, two or three variants that outreach's active playbook already names, at least 50 people per variant | In review mode, yes                             |
| End an experiment   | The counts per variant are added to the result                                                                     | In review mode, yes; it runs on until then      |

A lesson or a playbook may not state a price, carry an unapproved claim or loosen a rule. That check (`teaching.ts`) goes by the wording. It can miss a rule bent in unusual words, and it refuses some harmless lessons, such as "Post 3 per month". What a person declined is shown to the coach for 30 days, so that it does not propose the same again.

An experiment does not divide people by chance. The outreach agent chooses a variant and labels the draft with it, and results are counted by that label. Treat a difference as a hint. At the volumes in the [strategy](strategy.md#the-funnel-model-for-cold-email), 50 people per variant take weeks. The number of people is written into the experiment, but nothing stops it automatically when it is reached.

Earlier playbook versions are kept, so a person can go back to one.

## 10. Reports

**The morning report** covers the previous local day. The chief receives the numbers, what waits for a person and what each agent did, may look things up, and hands in the text. It is stored first and then emailed. It also lists experiments and conclusions to decide, qualified companies without an address, and the number of enquiries and unread messages from the website. If the chief has stored nothing an hour after the report's time, or at once when there is no key or no budget, code writes a plain report with the key numbers (`morning.ts`). No report comes while the chief is switched off, on the system's first day, or while the system is stopped.

**The email** goes through Resend to `report.recipients`, or, if that list is empty, to the people who receive the website's forms. `report.email` switches it off. Each report is emailed once. If the email fails, the event `report.email_failed` says why, and it is tried again after 15, 30 and 60 minutes and then every 120, up to 16 hours after the report's time. The report is in Reports (`/admin/reports`) in any case.

**A question to the chief** is stored as a report without a text, and a job is queued. The answer appears in that report. The chief can read everything in the tables except secrets, and cannot act on what it finds. A question that could not be answered gets a sentence saying so.

## 11. Personal data and its lifecycle

### What is stored, and who receives it

| Data                                                            | Where it is                                                      | Who else receives it                                                                               |
| --------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Name, title, work address and its source, profile link, country | `contacts`. While named contacts are off, only general mailboxes | Anthropic, in prompts. The mailbox provider, when an email is sent. Hunter, only if its key is set |
| Emails in both directions                                       | `emails`                                                         | Anthropic. The mailbox provider keeps its own copy                                                 |
| Prompts, tool calls and results of each run                     | `runs`, `steps`                                                  | None beyond the above                                                                              |
| Briefs and draft answers                                        | `handoffs`                                                       | None                                                                                               |
| Reports, which can name companies and people                    | `reports`                                                        | Resend, and the team's mailboxes                                                                   |
| Addresses that opted out or bounced                             | `suppressions`                                                   | None                                                                                               |

The database host and Vercel process all of it.

### The daily clean-up

The first tick of each local day clears what is due. It works for up to 60 seconds a tick and goes on with the next one.

**Who is erased, and when** (`retention.ts`)

| Who                         | When                                                   | Setting (`retention.`)                                                |
| --------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------- |
| Never written to            | 30 days after they were stored                         | `neverContactedDays`                                                  |
| Never answered, or objected | 365 days after the last message, note or finished task | `noResponseDays`, at least 60, so that unsubscribe links keep working |
| Answered                    | 730 days after the last message                        | `answeredDays`, at least 90                                           |

Kept longer: people at a company marked won; those with a "come back" date ahead or at most 30 days past; those with an open task, except that an unsent LinkedIn note does not keep somebody who was never written to; and anyone to whom an email is being sent at that moment. Shared mailboxes without a name and demo people are left alone.

**What is emptied by its own age**

| What                                                                          | When                                                                                                                                                                |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Steps of runs, finished jobs, and the title, summary, error and input of runs | After 90 days (`retention.traceDays`). A run keeps its figures and the domains of the companies it researched                                                       |
| Activity feed                                                                 | After 90 days, except changes of a company's stage, companies given up, automatic pauses and changes of settings                                                    |
| Incoming messages at a shared mailbox, or without a person on record          | The text after 730 days. **After 365 days when the message was an opt-out or its sender has objected.** Not while a task about it is open or the company is won     |
| Our answers to a shared mailbox, or to a personal address behind it           | The text: 730 days after sending, or 365 if somebody there objected. The shared address stays                                                                       |
| The address somebody asked to be answered at (`Reply-To`)                     | Goes with the message it came with                                                                                                                                  |
| Briefs and draft answers of closed tasks                                      | After 730 days, or with their message if that goes earlier                                                                                                          |
| Reports and answered questions                                                | The text and the question after 730 days. Date and figures stay. The title of an answered question, which is the start of the question, becomes "Answered question" |

**What an erasure removes** (`erase.ts`). The name, title, address, source, profile link and notes go, and so do the texts, subjects and addresses of all messages to and from the person. The name, the address and the profile link are also taken out of steps, runs, events, tasks, reports, company texts, lessons, playbooks and unpublished content, where "[erased]" stands instead. A name is also found without its special letters (Lukasz for Łukasz) and with its small words in capitals (Van Der). Erasures run one after another, and one that the database ends because of a deadlock is tried again up to three times. Unsent emails to others that name the person are blocked. The rows stay, so that the counts still add up. What stays is the entry on the suppression list.

**On request,** a person in the panel erases somebody at once: the company's page in Pipeline, "Contacts", typing "erase", with "Never write to them again" ticked or not ([how](runbook.md#removing-a-persons-data-on-request)).

**What it does not reach:** copies in the mailboxes and in the team's own mail, backups, and published pieces. The search for names misses rare spellings (initials, a surname before the first name) and is careful with names that are ordinary words.

A "come back" date that has passed creates a handoff on the same day. Neither job runs while the kill switch is on or demo data is loaded, so a kill switch left on for weeks also delays erasure.

### The notice for prospects

`/privacy/prospects` tells people what is held and why. Emails to the EEA, Switzerland and the UK link to it. Its text is in `src/app/(site)/privacy/prospects/notice.ts`, and it states the four periods above as 30 days, 12 months, 2 years and 90 days. It also says what lengthens them, what stays after an erasure, and that details can stay 30 days after a "come back" date, which is a fixed number in `retention.ts`. **Change the settings and the notice together.** The page does not follow the settings, but Settings, "Data, report and content", says so while they differ. A test compares the notice with the default periods. A lawyer has not read it, and it names no representative in the EU or the UK.

### Demo and starter data

- **Demo data** fills every screen with invented companies. It cannot be loaded while real companies exist. While it is there, no agent runs and nothing is sent or published. Removing it deletes only demo rows.
- **The starter list** has 66 companies with sources and no scores: 22 in the US, 10 in Saudi Arabia, 8 in the UAE, 5 in the UK and 21 in 13 other countries. Of the 66, 26 are in countries the table blocks. None of the five British ones has a legal form on record, so the scout has to find it. The button in Pipeline takes only companies whose country is open and whose segment is on at that moment: 40 with the settings as shipped, 22 with the US alone, 11 with the US and the first two segments. A closed country is counted first, so the number under a segment is what switching it on would bring. The regions listed on a segment only steer the scout, and paused campaigns are not considered. Once named contacts are on, blocked countries are taken too. The result is `{ added, updated, skipped, closed, segmentsOff }`. After the import the scout's next slots go to researching them, six at a time. A company that is in a closed country by then is left out.

## 12. Testing

Run the tests against a Postgres database that may be wiped. The suite never uses the `DATABASE_URL` that is set outside.

```bash
TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/growth_test npm test
npm run typecheck
npm run lint
```

On 24 December 2026 all 963 tests passed, in 202 seconds. The files run one after another, because they share the database. GitHub runs the same three checks on every push and pull request (`.github/workflows/checks.yml`).

**The fake model** (`tests/growth/fake-model.ts`) plays back a script: each entry is a reply, or a function that looks at the request and returns one. The tests therefore show what the harness and the tools do with a given answer. They say nothing about how good the answers of a real model are.

**Covered:** the country rules and the order of the checks; the text checks; the loop with its limits and errors; every agent's tools; the timetable, claiming, retries and recovery; caps, windows, threads and failed sends against a small local mail server; filing of replies, bounces and opt-outs; unsubscribing; publishing with a fake LinkedIn; what a server's refusal leads to; erasure; demo and starter data; the migrations from version 1 to 3; sign-in, the actions of every screen of the panel, and the hosting's settings. The model client runs against a stub of the API, and the reading of mail against a small IMAP server on the same machine.

**Not covered by any test:** the Hunter lookup against its real answers, and the pages in a browser.

**What has been run for real**

- The checks on GitHub: they passed on the pushed commits, the last one included.
- Vercel: the team is on the Pro plan, as read from the account. A preview was built of every pushed commit without an error. Nobody has opened one of them yet. The preview builds had `DATABASE_URL` and read the blog's articles from the database while building, so they most probably made the schema `growth` there; the runbook says what follows from that.
- A production build on a developer's machine.
- The panel in a browser, with demo data: 56 addresses at two widths, without an accessibility violation found by the checker (axe) and without an error in the console.
- Two weeks of operation in a simulation, with a scripted model and mail servers on the same machine.

**Never exercised against the real thing**

- A model: whether prompts and tool schemas are accepted, how good the drafts are, how many turns and dollars a run takes, whether the server tools and the fallback behave as described.
- A mailbox: signing in, sending limits, spam placement, the one-click button in real mail programs, refusals and bounces as real providers write them. No email has gone to a real person.
- LinkedIn: the request, the permissions, the version numbers.
- The deployed system: the schedule has never called a tick there. The 800-second limit, the work after the answer, overlapping ticks and page refreshes after publishing have not been seen on Vercel.
- Resend for the report and the warnings, and Hunter.
- A few parts of the panel that the demo data does not show, such as some warnings. Click through once after the first deployment.
- Volume: nothing was tried with thousands of companies.

## 13. Known limits and deliberate decisions

### Deliberate

| Decision                                                                  | Reason                                                                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Rules are in code, not in prompts                                         | A model can misread a rule or be talked out of it. A tool that refuses cannot                                                              |
| Everything starts in review, with sending off                             | Nothing has been tried on real people yet                                                                                                  |
| Named contacts are off                                                    | Georgian law may require consent. Only a lawyer can answer that                                                                            |
| An unknown country is blocked                                             | The address could be in a country that requires consent                                                                                    |
| An interrupted send is never repeated                                     | Two identical emails do more harm than one lost email                                                                                      |
| LinkedIn posts always wait for a person, and notes are sent by hand       | LinkedIn's terms. A closed account would cost the founder's network                                                                        |
| No tracking of opens or clicks                                            | The website's privacy policy promises none, and spam filters punish it                                                                     |
| A reply stops colleagues' sequences                                       | An automated email to a colleague shows that nobody read the answer                                                                        |
| The kill switch also stops reading mail                                   | One switch stops everything, without exceptions to remember. The price: opt-outs by reply wait. Set the mode to "off" to stop only sending |
| Unknown senders are not stored                                            | Their mail is no business of this system, and storing it would need its own legal basis                                                    |
| "Come back" dates create a task and no email                              | A "not now" is not agreement to a new sequence                                                                                             |
| Blocked countries can still get LinkedIn notes when named contacts are on | The table is about email. A person decides on each note. For Germany see D6 in [the open decisions](compliance.md#still-open)              |

### Known limits

The [runbook](runbook.md#known-limits) lists what an owner can meet and what to do about it. For the developer:

| Limit                                                                                      | What it means                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Erasure goes by the wording of a name                                                      | Rare spellings can stay in texts about others, and ordinary words in capitals that equal a name can go. The [runbook](runbook.md#removing-a-persons-data-on-request) has a search                                                                                                                                                                    |
| Autonomy is set per agent, not per country                                                 | "Auto" for outreach means the US and the UK. To exclude the UK, switch the region off or change its row                                                                                                                                                                                                                                              |
| The budget is checked before each turn                                                     | It can be passed by the cost of the turns under way                                                                                                                                                                                                                                                                                                  |
| The claim checks read English only and work with patterns                                  | A claim in unusual words, a company name in lower case, or a denial that implies a certificate passes. Some true sentences about the recipient are refused. In review the approver is the last check, in auto a second reading by a model                                                                                                            |
| The opt-out word lists cover six languages                                                 | An opt-out in another language or in unusual words depends on the inbox agent. The sequence stops in any case. An advertisement worded like an opt-out for a company it names stops that company                                                                                                                                                     |
| A refusal in unknown words is judged by its sequence                                       | One email a day for each mailbox can be used up in finding out that the trouble is the mailbox's                                                                                                                                                                                                                                                     |
| Dead addresses are known by their code or by the usual words in English, German and French | With other words the email fails after about a day, and nobody is suppressed                                                                                                                                                                                                                                                                         |
| Send times use fixed offsets                                                               | An hour off in summer, three hours off on the US west coast. Public holidays are not known                                                                                                                                                                                                                                                           |
| Closing a hold brings nobody back                                                          | Those on record are `finished` by then, so only people added later are written to. The [runbook](runbook.md#take-up-a-company-again-after-a-strangers-message) has a tested statement that puts them back. It knows the event and the withdrawn emails by their words, so whoever changes those texts in `mail/inbound.ts` changes the statement too |
| An absence note can restart a held person                                                  | `whyNotResume` in `agents/inbox.ts` looks only at stored replies and at a stop of the company. It does not see a hold after a stranger's message or an earlier doubtful automatic answer. An absence note without the marks of automatic mail, read by the inbox agent after the task is closed, puts the person back into the sequence              |
| The domain we wrote to is compared exactly, and for every address named                    | `MAILED` in `mail/inbound.ts` misses a domain one level above or below it. At a mail provider that is missing in `FREE_MAIL`, a message about one person holds up to five other companies with contacts there                                                                                                                                        |
| Once named contacts are on, the import takes companies in blocked countries                | Import by [command](runbook.md#step-9-import-the-starter-list) with a list of countries                                                                                                                                                                                                                                                              |
| Hunter's answers were never seen                                                           | The code takes an address only with the public page that Hunter names, a score of 70 or more, and no "risky" mark                                                                                                                                                                                                                                    |
| The notice names no representative and has not been read by a lawyer                       | See [the checklist](compliance.md#10-before-sending-is-switched-on)                                                                                                                                                                                                                                                                                  |
| The five-minute schedule and the 800 seconds need Vercel's Pro plan                        | The team is on it. On Hobby neither would work ([schedules](https://vercel.com/docs/cli/schedules))                                                                                                                                                                                                                                                  |
| One shared password for the panel                                                          | The system cannot say which person approved an email                                                                                                                                                                                                                                                                                                 |
