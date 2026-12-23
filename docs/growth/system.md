# The growth system: technical reference

Written 23 December 2026 from the code, for the developer who maintains it. It says how each part behaves and why. To set the system up and run it, read the [runbook](runbook.md). To use the panel, read the [admin guide](admin-guide.md). The reasons behind the outreach rules are in [the rules by country](compliance.md).

**How far this has been tried.** Everything below is what the code does, and the automated tests cover most of it. Nothing has yet run against a real model, a real mailbox, LinkedIn or Vercel. No legal page was read in full, and nothing here is legal advice. [Section 12](#12-testing) lists what has never been exercised.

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

| Agent     | What it is for                                                                               | When it runs (default, Tbilisi time)                              |
| --------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Scout     | Finds companies that may need engineers, scores them, records how to reach them              | Every day at 06:00, 09:30, 13:00 and 16:30                        |
| Outreach  | Writes first emails, follow-ups and, if named contacts are on, LinkedIn notes                | Monday to Friday at 07:00, 11:00 and 15:00                        |
| Inbox     | Reads each reply, decides what it means, drafts the answer                                   | When a reply arrives                                              |
| Marketing | Plans the week's content, writes the article and the LinkedIn posts                          | Plan Monday 08:30, article Tuesday 09:00, posts from Monday 10:00 |
| Coach     | Learns from corrections, rejections and replies; writes lessons and playbooks for the others | Every night at 02:00                                              |
| Chief     | Writes the morning report and answers the owners' questions                                  | Every day at 08:00, and when asked                                |

Vercel calls `/api/growth/tick` every five minutes. One call, a **tick**, reads the mail, sends and publishes what is due, queues the jobs whose time has come and runs them.

**What waits for a person with the default settings**

- Every outgoing email, answers included.
- Every article, and every LinkedIn post whatever the settings are.
- Every lesson and every playbook version the coach writes.
- Every reply that is interested, asks a question, names a colleague or cannot be read with confidence. These become handoffs.
- Anything the kill switch, the sending mode or a missing setting holds back. **Sending is off by default.**

**What happens without a person:** the scout stores and qualifies companies; mail is read; an opt-out, a bounce or a reply stops a sequence; personal details are erased when their time is up; the report is written and emailed; the coach starts and ends experiments and retires lessons.

**One prospect, from research to a meeting**

1. The scout saves a company with its signals, sources and a fit score. At 65 or more it becomes "qualified". The scout then saves the company's general mailbox.
2. The outreach agent picks the best-scoring people it may write to, and drafts the first email. Code checks the recipient and the text, and a second model call reads the draft.
3. The draft waits for approval in Outreach (`/admin/outreach`).
4. A tick sends it when the recipient's working hours, the daily cap and the other limits allow. The company becomes "contacted".
5. Follow-ups are due 4 and 10 days after the first email. Each one is drafted, checked and approved in the same way.
6. A reply stops the sequence, and those of colleagues at the same company. The inbox agent classifies it. If the person wants a call, a "meeting" handoff appears in Inbox (`/admin/inbox`) with a brief and a draft answer.
7. A person answers and closes the handoff as a booked meeting, which moves the company to "meeting". Later a person marks it won or lost in Pipeline (`/admin/pipeline`). No agent does either.

**One article, from idea to publication**

1. On Monday the marketing agent saves ideas for the week.
2. On Tuesday it writes the article from one of them, with a source for every figure.
3. The article waits in Content (`/admin/content`).
4. After approval the next tick publishes it and refreshes the blog. No deployment is needed.
5. A later run may build a LinkedIn post on it. A person approves that too.

## 2. Code and data

### Where things are

| Folder or file                                                                                      | What it holds                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/growth/`                                                                                   | Rules without a database: `settings.ts`, `compliance-rules.ts` (country table), `compliance.ts` (the recipient check), `quality.ts` (the text checks), `inbound.ts` (what kind of mail arrived), `types.ts` |
| `src/lib/server/growth/schema.ts`, `db.ts`                                                          | Migrations, queries, transactions, the key-value store                                                                                                                                                      |
| `src/lib/server/growth/store/`                                                                      | All SQL, by subject: `crm`, `emails`, `content`, `learning`, `reports`, `runs`, `metrics`, `settings`                                                                                                       |
| `src/lib/server/growth/llm/`                                                                        | The harness: `loop.ts` (one run), `model.ts` (the API call and its cost), `tools.ts` (tool definitions and schemas)                                                                                         |
| `src/lib/server/growth/agents/`                                                                     | One file per agent, plus `registry.ts` (which job runs what), `shared.ts` (prompt parts), `review.ts` (the second reading)                                                                                  |
| `src/lib/server/growth/guards.ts`                                                                   | Looks up what the rules need, then calls them. Agents and screens use this                                                                                                                                  |
| `src/lib/server/growth/orchestrator/`                                                               | `tick.ts`, `planner.ts` (timetable), `runner.ts` (one job), `api.ts` (what the panel calls), `health.ts`                                                                                                    |
| `src/lib/server/growth/mail/`                                                                       | Sending, reading, composing, unsubscribing, mailbox configuration                                                                                                                                           |
| `src/lib/server/growth/publish/`, `blog.ts`                                                         | The publish queue, the LinkedIn client, and what the public blog lists                                                                                                                                      |
| `src/lib/server/growth/retention.ts`                                                                | The daily erasure and the "come back" tasks                                                                                                                                                                 |
| `src/lib/server/growth/demo.ts`, `seed.ts`                                                          | Demo data, and the import of the starter list in `src/data/growth/starter-prospects.json`                                                                                                                   |
| `src/lib/server/growth/enrich.ts`                                                                   | The mail-domain check and the optional Hunter lookup                                                                                                                                                        |
| `src/app/api/growth/`                                                                               | The `tick` and `unsubscribe` routes                                                                                                                                                                         |
| `src/app/(admin)/admin/`, `src/lib/admin/`, `src/lib/server/growth/admin/`, `src/components/admin/` | The panel: pages, shared helpers, server actions, components                                                                                                                                                |
| `src/app/(site)/`                                                                                   | The public pages: `blog`, `unsubscribe`, `privacy/prospects`                                                                                                                                                |
| `tests/growth/`                                                                                     | The tests                                                                                                                                                                                                   |
| `vercel.json`                                                                                       | The five-minute schedule                                                                                                                                                                                    |

### The panel

The panel was still being built on 23 December 2026. This section covers only what matters to the rest of the system.

Every server action of the panel is made with `adminAction` (`src/lib/server/growth/admin/action.ts`). It checks sign-in, validates the input and turns errors into words. The panel has one shared password, `ADMIN_PASSWORD`, and no user accounts, so the system does not record which person did something.

- **Approving** an email repeats the recipient check of [section 6](#6-who-may-be-written-to). An edited text goes through the text rules as well. An approval is refused if the text has changed since the page was loaded.
- **Approving together** covers only outreach drafts without a warning, in countries that do not ask for review. It takes up to 100 at a time, unread.
- **Going live** requires typing "send live". It is refused while the sender, a mailbox with SMTP and IMAP, or `GROWTH_SECRET` is missing, while demo data is loaded, or while the kill switch is on.
- **Named contacts** require typing "a lawyer has confirmed this".
- **Starting an agent** from the panel queues a job and runs it at once, after the page has answered, if there is room. It obeys the kill switch, the agent's switch and the budget.
- **A mistake of the inbox agent** can be corrected from the reply: not interested, come back later, or never write again.

### The database

All tables are in the Postgres schema `growth`. The website's own table, `contact_messages`, stays in `public`. Migrations are in `schema.ts` and run by themselves on first use, under a lock. **To change the schema, add a new entry. Never edit an old one**, because databases that have run it will not run it again.

| Table           | One row is                                                                          | Status, and who moves it                                                                                                                                                                                                                                                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings`      | The saved settings (one row, key `main`)                                            | None. Changed in the panel. The system itself changes two: `warmupStartedAt`, and the sending mode when it pauses                                                                                                                                                                                                                                                           |
| `kv`            | A small piece of state: mailbox cursors, leases, the last tick, daily marks         | None                                                                                                                                                                                                                                                                                                                                                                        |
| `companies`     | A company, unique by domain                                                         | `new` → `qualified` (scout) → `contacted` (first real or rehearsed send) → `engaged` (reply). A person sets `meeting` (by closing a handoff as a booked meeting), `won` and `lost`, and can put a closed company back. Nothing sets `disqualified` yet, apart from SQL                                                                                                      |
| `contacts`      | A person or a shared mailbox at a company, unique by address                        | `new`, `in_sequence`, `finished` (sender); `replied` (mail reader); `interested`, `not_interested` (inbox agent); `unsubscribed`, `bounced` (mail reader, unsubscribe link or inbox agent); `do_not_contact` (person)                                                                                                                                                       |
| `suppressions`  | An address or a domain that must not be written to                                  | None. Written by opt-outs, bounces and people. Only an entry that a person added can be removed in the panel. A domain covers its subdomains, not its parent. Nothing expires                                                                                                                                                                                               |
| `campaigns`     | One segment with one offer; made on the first draft                                 | `active` or `paused`. No screen changes it, so pausing takes SQL. To stop a segment, switch it off in Settings                                                                                                                                                                                                                                                              |
| `emails`        | One message, in either direction                                                    | Out: `pending_approval`, `approved` or `blocked` (agent) → `approved` or `rejected` (person) → `sending` → `sent`, `failed` or `bounced` (sender). A person can edit and approve a `blocked` one, and put a `failed` one back to approval if it certainly never left. `cancelled` when a reply, an opt-out or a check withdraws it. In: `received`, with a `classification` |
| `handoffs`      | A task for a person: `reply_needed`, `meeting`, `linkedin_touch`, `review`, `other` | `open` → `done` or `dismissed` (person). The inbox agent closes one only when its own answer goes out and covers everything                                                                                                                                                                                                                                                 |
| `content`       | An idea, an article or a LinkedIn post                                              | `idea` → `archived` once used. A piece is `pending_approval` or `approved` (agent) → `approved` or `rejected` (person) → `published` (publisher, or a person who posted by hand). A failed publication, or an article taken off the website, goes back to `pending_approval` with the reason                                                                                |
| `lessons`       | One short rule for one agent, or for all                                            | `proposed` or `active` (coach) → `active` (person) → `retired` (coach or person)                                                                                                                                                                                                                                                                                            |
| `playbooks`     | One version of one agent's working method                                           | `proposed`, `active`, `retired`. One version per agent is active                                                                                                                                                                                                                                                                                                            |
| `experiments`   | A comparison of ways to write the first email                                       | `running` → `concluded` (coach or person)                                                                                                                                                                                                                                                                                                                                   |
| `reports`       | A morning report or an answered question                                            | None; `emailed_at` is set once the report has been emailed                                                                                                                                                                                                                                                                                                                  |
| `jobs`          | Work that is waiting, running or over                                               | `queued` → `running` → `done`, `failed` or `cancelled` (orchestrator)                                                                                                                                                                                                                                                                                                       |
| `runs`, `steps` | One agent run, and each model turn and tool call in it                              | `running` → `ok`, `stopped` (a limit), `error` or `refused`                                                                                                                                                                                                                                                                                                                 |
| `events`        | One line of the activity feed                                                       | None                                                                                                                                                                                                                                                                                                                                                                        |

`next_step_at` on a contact has three meanings, depending on the status: when the follow-up is due (`in_sequence`), until when a skipped person is left alone (`new`), or when to come back to them (`replied`).

### Settings and secrets

`src/lib/growth/settings.ts` holds the type, the explanation of each field and the defaults. The database stores only what was changed. The two are merged on every read, so a new field needs no migration. Objects merge field by field. **Lists are replaced whole**: once someone has saved the segments or the approved claims, a later change to the defaults in code no longer reaches that installation.

**Settings (`/admin/settings`) has no form for some fields.** They are the general model and effort, the caps, the window, the gap, the bounce limit, the public address, the second reading, the number of companies per scout run, the prices, and all facts except the approved and unconfirmed claims. Change those with the command in the [runbook](runbook.md#the-two-tools-you-need-at-hand).

Secrets are never in settings. They are environment variables:

| Variable                                       | For                                                                                                   | Without it                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                 | Postgres                                                                                              | Nothing works; the public site shows only its built-in articles                        |
| `ANTHROPIC_API_KEY`                            | The model                                                                                             | No agent runs. Mail is still read, approved mail still goes out                        |
| `CRON_SECRET`                                  | Proves that a call to the tick comes from Vercel. Use at least 16 characters; the code does not check | The tick answers 503                                                                   |
| `GROWTH_SECRET`                                | Signs the unsubscribe links. At least 16 characters                                                   | No email leaves                                                                        |
| `OUTREACH_MAILBOXES`                           | A JSON list of mailboxes ([section 7](#7-sending-and-receiving-mail))                                 | Nothing is sent live, no replies are read                                              |
| `ADMIN_PASSWORD`                               | The panel                                                                                             | Nobody can sign in                                                                     |
| `RESEND_API_KEY`                               | Email to the team                                                                                     | Reports are in the panel only                                                          |
| `LINKEDIN_ACCESS_TOKEN`, `LINKEDIN_AUTHOR_URN` | Publishing approved posts                                                                             | A person posts by hand                                                                 |
| `LINKEDIN_API_VERSION`                         | Fixes the API version                                                                                 | A version three months old is used, then four, then five                               |
| `HUNTER_API_KEY`                               | Address lookup, only when named contacts are on                                                       | No lookup. Leave it unset: see [section 13](#13-known-limits-and-deliberate-decisions) |
| `CONTACT_TO`, `CONTACT_FROM`                   | Recipients and sender of email to the team                                                            | The values in `src/lib/server/mail.ts`                                                 |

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

| Limit         | Value                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------ |
| Kill switch   | Read from the database each time                                                                 |
| Time          | The run ends 12 seconds before its deadline                                                      |
| Turns         | 24 unless the agent sets another number ([section 5](#5-the-six-agents))                         |
| Web searches  | At the agent's allowance the model is told to finish. At twice the allowance the run stops       |
| Daily budget  | What was spent today (UTC) when the run began, plus the run's own cost. 25 US dollars by default |
| Output length | 16,000 tokens a turn, 32,000 for an article. After the third cut-off the run stops               |
| Paused turns  | A long web search can pause a turn. After the ninth pause the run stops                          |

A failed connection is tried again twice, on top of the SDK's own two retries. Output that breaks its schema is asked for once more, and a second failure ends the run as "error". If the model declines the request, the run ends as "refused".

### The trace

Each run has a row in `runs` with its tokens, cost and counters. Every model turn, tool call, second reading and error is a row in `steps`, with long values cut at 12,000 characters. Totals are saved after each turn, so a run that dies still shows what it spent. The page `/admin/runs/[id]` shows the trace.

Cost is worked out from the token counts and the prices in settings (`prices`, `webSearchUsdPer1000`). **When you use a model that is not in the price list, its tokens count as free**, and the budget no longer holds. The panel refuses such a model. A change made by command or SQL does not, so add the price first.

### Which model, and where it is set

| What                 | Default                                                                                                                                                    | Where                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Model                | `claude-opus-5-6` for every agent                                                                                                                          | `agents.<agent>.model` in the panel, for one agent. The general `model` has no form |
| Effort               | `medium`                                                                                                                                                   | `agents.<agent>.effort` in the panel. The general `effort` has no form              |
| Second reading       | The writer's model, effort `low`, 4,000 tokens                                                                                                             | `review.ts`; switched on and off with `outreach.llmReview`                          |
| Thinking             | The code sends no thinking parameter, so the model's own default applies                                                                                   | `model.ts`                                                                          |
| Fallback             | When the model declines a request, Anthropic tries again with a fallback model it chooses (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`) | `model.ts`. The trace shows which model answered                                    |
| Prompt caching       | On (`cache_control: ephemeral`)                                                                                                                            | `model.ts`                                                                          |
| Web allowance, turns | Per agent                                                                                                                                                  | The agent's file                                                                    |

### "Review" and "auto"

Each agent has an autonomy setting. It changes only the following:

| Agent     | Default | In review                                                                                                                               | In auto                                                                                                                                                            |
| --------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scout     | auto    | A scored company stays "new", and nobody can be written to there. **The panel has no button to qualify it**, so leave the scout on auto | A company at or above the minimum score qualifies itself                                                                                                           |
| Outreach  | review  | Every draft waits                                                                                                                       | A draft is approved at once if the country does not ask for review and the second reading, when it is on, ran and passed. In practice that means the US and the UK |
| Inbox     | review  | Every answer waits                                                                                                                      | Only answers to a question or a "not now" go out, and only if nothing asks for review                                                                              |
| Marketing | review  | Everything waits                                                                                                                        | Articles are approved and scheduled. **LinkedIn posts still wait**                                                                                                 |
| Coach     | review  | Lessons and playbooks wait                                                                                                              | They take effect at once                                                                                                                                           |
| Chief     | auto    | No effect                                                                                                                               | No effect                                                                                                                                                          |

### The second reading

After an outreach email has passed the checks in code, a separate model call reads it. That call sees the fact sheet, the research record and the draft, but not the writer's reasoning, so it cannot be talked round by it. It answers "pass", "revise" or "reject". The last two go back to the writer with the issues.

If the call fails, the draft is saved with a warning and waits for a person, in auto mode too. Answers to replies, LinkedIn notes, articles and posts have no second reading. The checks in code and a person cover them.

## 4. The orchestrator

### The tick

`GET /api/growth/tick` requires `Authorization: Bearer <CRON_SECRET>`. It answers 503 when the secret is not set and 401 when it is wrong. A tick may take 755 of the function's 800 seconds. The steps, in order:

1. **Setup.** Run migrations, store missing first playbooks, read the settings. With the kill switch on, or with demo data loaded, the tick ends here.
2. **Recover.** Jobs and runs that have been "running" for more than 20 minutes belong to a function that died. The job is queued again if it has a try left, else it fails. Scheduled jobs that waited more than four hours are cancelled.
3. **Inbox.** Read the mailboxes. This comes before sending, so that an opt-out which has just arrived stops the next email.
4. **Send** what is approved and due.
5. **Publish** what is approved and due.
6. **Retention and come-backs**, once a day each.
7. **Plan.** Queue the jobs whose time has come.
8. **Run** queued jobs, one after another, while time and money last.
9. **Leftovers.** A reply that no agent has read after 60 minutes becomes a handoff. A question whose job is gone gets a closing sentence.

A step that fails is recorded and the next one still runs. Ticks may overlap, because one can last longer than five minutes. Leases keep two of them from sending, reading mail or publishing at the same time. The report of the last tick is in `kv` under `tick:last`. The overview warns when the last tick ended more than 15 minutes ago.

### Timetable

All times are local to `timezone`. The planner works from the clock alone. If the system was down, it takes up only the latest missed slot of each kind, and only within four hours. A slot is never queued twice, nor on top of a job of the same kind that is still waiting.

| Job                       | When                                                                                                                                        | Priority | Minutes needed |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------- |
| `inbox/triage`            | As each reply is filed                                                                                                                      | 10       | 1.5            |
| Any job a person asks for | When asked                                                                                                                                  | 9        | As its kind    |
| `chief/ask`               | When asked                                                                                                                                  | 9        | 1.5            |
| `chief/daily`             | Every day at `report.hour` (08:00)                                                                                                          | 6        | 4              |
| `outreach/draft`          | Monday to Friday at 07:00, 11:00 and 15:00                                                                                                  | 4        | 4              |
| `coach/nightly`           | Every day at 02:00                                                                                                                          | 3        | 4              |
| `marketing/plan`          | Monday at 08:30                                                                                                                             | 2        | 4              |
| `marketing/blog`          | 09:00 on Tuesday. With 2 a week: Tuesday and Thursday. With 3: Monday, Wednesday and Friday                                                 | 2        | 8              |
| `marketing/linkedin`      | 10:00 on Monday, Wednesday and Friday at 3 a week. The first run writes all the week's posts; the later ones only replace what was rejected | 2        | 4              |
| `scout/prospect`          | `runsPerDay` slots between 06:00 and 20:00, every day. By default 06:00, 09:30, 13:00 and 16:30. Each takes the next segment in turn        | 1        | 4              |
| `scout/enrich`            | Takes the scout's slots while imported companies wait for research                                                                          | 1        | 4              |

### Claiming, parallel runs and retries

- The job with the highest priority goes first, then the oldest. A job whose kind needs more minutes than the tick has left is not started. Nothing starts with less than 90 seconds left.
- **At most two runs are under way**, over all ticks. A run that a person starts from the panel at once may go beside them, up to four.
- One run per agent at a time. Only `triage` and `ask` may run next to another run of the same agent.
- A run that ends in an error is tried once more, after five minutes. The second failure is final and appears in the activity feed as `job.failed`. A refusal is not tried again, because it would be refused again.
- When an agent is switched off, its waiting jobs are cancelled. Replies then go to a person.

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

- **Reads:** the segment it is given, the fact sheet, and the web. An `enrich` run also gets up to six imported companies that have no score.
- **Allowance:** 6 searches and 4 pages a turn, 36 searches a run, 40 turns, six companies a run.
- **Tools:** `known_companies`, `save_company`, `save_contact`. With named contacts and a Hunter key, also `find_email`.
- **Writes:** companies and contacts.
- **Refused:** a company without at least one signal, or with a signal that has no web address; a segment that is off, or whose regions are all off; a mail provider's domain; a suppressed domain; a legal form without the page that states it.
- **Refused for an address:** one that is not on the company's own domain, that has no public page as its source, that is a mailbox for another purpose such as `jobs@`, or that is in a blocked country. While named contacts are off, everything except a general mailbox is refused, and the tool has no field for a name.
- **Also:** at most six contacts per company. An address whose domain has no mail server is stored as invalid and never used.
- **Not enforced:** the scout is not told to avoid blocked countries. It may spend a run on a company that nobody can write to. It does not research a company again once that has a score, and gives up on an imported one after three tries.

### Outreach (`outreach.ts`)

- **Chooses, in code, up to six people a run** (`draftsPerRun`): follow-ups that are due, then first emails to the best scores, then LinkedIn notes for at most a third of the places. It leaves out segments that are off, paused campaigns and demo companies.
- **Reads:** each company's research record, the thread so far, and up to two drafts of that person's which the team rejected, with the reasons.
- **Allowance:** 2 page reads a turn and no searches. Four turns per person, plus four.
- **Tools:** `save_draft`, `skip` (a new person is left alone for 30 days, someone in a sequence for 7), `save_linkedin_note`.
- **Writes:** emails, campaigns, LinkedIn handoffs.
- **Refused:** anyone who is not on the list; a second email for the same step; a recipient who no longer passes [section 6](#6-who-may-be-written-to); a text that breaks the rules below.
- **After the third failed attempt** the draft is saved as "blocked". It holds up that person's sequence until someone corrects and approves it, or discards it. When a draft is rejected, a later run writes a new one.
- **LinkedIn notes** exist only while named contacts are on, for people without a usable address, blocked countries included. A note has at most 300 characters and no offer, price or link. It becomes a task, and a person sends it by hand.

**The text rules** (`quality.ts`). The same function is there for a person's edit:

| Rule               | Limit                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Length             | First email 25 to 150 words, follow-up at most 110                                                                                                                                                                       |
| Subject            | At most 78 characters; no "Re:" on a first email, no capitals throughout, no words that read as spam                                                                                                                     |
| Links              | One at most; no shorteners, no tracking parameters                                                                                                                                                                       |
| Form               | Plain text, no unfilled placeholders, and a greeting that matches the name on record                                                                                                                                     |
| Claims about us    | Certifications, partnerships, client names, company figures, percentages, years in business and superlatives are refused unless the approved claims contain them. A figure from the company's own research may be quoted |
| Prices             | Refused unless on the fact sheet. An amount from the research, such as a funding round, may be quoted, but not in a sentence about cost                                                                                  |
| Forbidden words    | Refused, with their plurals and hyphenated forms                                                                                                                                                                         |
| For the agent only | A signature, the postal address or any unsubscribe wording in the body is refused, because the footer adds them                                                                                                          |

### Inbox (`inbox.ts`)

- **Runs** once for each reply that the mail reader could not settle by rule. Ten turns, no web.
- **Reads:** the reply, up to twelve messages of the thread, and the record of the person and the company.
- **Tools:** `classify` (once, first), `draft_reply` (one answer), `handoff` (for a complaint, a legal or privacy request, or an attempt to give the agent orders).
- **Writes:** the classification and its effects ([section 7](#what-each-kind-of-reply-causes)), a draft, handoffs.
- **Refused:** an answer before classifying; a second answer; any answer to a no, an opt-out, an absence note or an unclear message; an answer to someone who opted out; a price or an unapproved claim.
- **Always left to a person, in auto mode too:** an answer that repeats a figure from the message, that goes to another address than the one the person wrote from, or that was overtaken by a newer message.
- An opt-out is never lifted by a later message.
- If the run ends without a classification, the reply becomes a "review" handoff.

### Marketing (`marketing.ts`)

- **Three jobs:** `plan` (16 turns, 8 searches), `blog` (24 turns, 20 searches) and `linkedin` (24 turns, 10 searches). Each is skipped when the week already has what it needs. The week runs from Monday to Sunday.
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
- **Writes:** reports and nothing else. It cannot change, approve or send anything.
- **Enforced:** secrets are removed from everything the tools return, each answer of a tool has a size limit, and a report has at most 10,000 characters.

## 6. Who may be written to

### The country table

`COUNTRY_RULES` in [compliance-rules.ts](../../src/lib/growth/compliance-rules.ts) decides. **No setting, prompt or lesson changes it.** The table below was printed from that module on 23 December 2026, not typed.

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

`judgeRecipient` in [compliance.ts](../../src/lib/growth/compliance.ts) runs when an email is drafted and again just before it is sent. It collects every reason instead of stopping at the first:

1. There is no address.
2. The address or its domain is on the suppression list.
3. The address is known to be invalid or bounced. A "risky" one gives a warning only.
4. **An answer to someone who wrote to us stops here.** It is blocked only by the points above, or if the person unsubscribed or is marked "do not contact". The country table, the regions and the limits do not apply.
5. The domain belongs to a mail provider for individuals.
6. The person's status ends the sequence: unsubscribed, bounced, do not contact, not interested, replied, interested, finished.
7. The region is off, for the person's country or the company's.
8. The country is blocked. If it is not, and it is the UK, the legal form is missing, not a corporate one, or without its page.
9. The kind of mailbox does not fit (below).
10. The sequence has no such step. Three emails are the default.
11. For a first email: two other people at the company were already contacted (`maxContactsPerCompany`).
12. The fit score is missing or below 65 (`minFitScore`). This one is ignored at sending time, so that a later change of score does not cut a running sequence.
13. The company is marked won, lost, disqualified or meeting.

At drafting time `guards.ts` also counts drafts that wait for approval towards point 11, so that one run does not write to too many people at one company. At sending time only approved and sent emails count.

### General mailboxes and named people

`mailboxKind` looks only at the part before the @, and never at the label an agent gave it. There are three kinds:

- **General:** on a list of known words in English, German, French, Spanish, Italian and Dutch, such as `info`, `hello`, `sales`, `kontakt`, also with a country or team word (`sales.uk@`). May be written to where the policy is `allow` or `role_only`.
- **For another purpose:** `jobs`, `support`, `press`, `billing`, `privacy`, `admin`, `marketing` and the like. Never written to.
- **Named:** everything else. `jane@` looks like any other word, so an unknown word counts as a person.

**The switch `outreach.namedContacts` is off by default.** While it is off, no person is researched, stored or written to in any country, and no LinkedIn note is drafted. The reason is article 12 of Georgia's data protection law, which may require consent wherever the recipient lives. A Georgian lawyer has to answer that first ([decision 1](compliance.md#decision-1-georgias-own-law)). Switching it off again stops sequences to named people that are under way.

### What the sending mode does

| Mode      | What happens to an approved email                                                                                                                                                                          |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`     | It waits. This is the default                                                                                                                                                                              |
| `dry_run` | A rehearsal. Every check, window and limit applies, the email is marked as sent and the sequence moves on, but nothing leaves. No mailbox is needed; the sender's details and `GROWTH_SECRET` are          |
| `live`    | It goes out by SMTP. The first live tick undoes the rehearsal: rehearsed emails become "cancelled", people go back to where they really were, unsent follow-ups are withdrawn, and one event says how many |

Drafting does not depend on the mode. The outreach agent writes drafts, and spends money, while sending is off.

## 7. Sending and receiving mail

### Mailboxes

`OUTREACH_MAILBOXES` is a JSON list. Each entry has `address`, `pass` and `smtp` (`host`, `port`), and may have `name`, `user` (else the address) and `imap`. A mailbox without `imap` can send, but its replies are never read, so the health check asks for both. If the variable is wrong, the problem names the fields and never the values.

Resend is used only for email to the team. Its terms forbid cold outreach, so nothing to a prospect goes through it.

### When an email leaves

`sendDue` in [sender.ts](../../src/lib/server/growth/mail/sender.ts) looks at up to 40 approved emails a tick, answers first. A cold email must pass all of this:

| Rule          | Default                                                                                                                                                                               | Setting (`sending.`)                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Daily cap     | Per mailbox, over the last 24 hours. 5 in the first week, 5 more each week, 30 from the sixth week on                                                                                 | `warmupStartCap`, `warmupWeeklyStep`, `dailyCapPerMailbox` |
| Warm-up start | The first live send. One date for all mailboxes, so **a mailbox added later starts at the current cap**                                                                               | `warmupStartedAt`, set by the system                       |
| Window        | 08:00 to 16:00 on the recipient's working days. Sunday to Thursday in Saudi Arabia, Qatar, Kuwait, Bahrain, Oman, Jordan, Egypt, Israel, Algeria and Iraq; Monday to Friday elsewhere | `windowStartHour`, `windowEndHour`, `weekdaysOnly`         |
| Gap           | 240 seconds between two sends of one mailbox. With a tick every five minutes, that is one cold email per mailbox per tick                                                             | `minGapSeconds`                                            |
| Company       | One email per company domain in 24 hours. A second one waits 12 hours                                                                                                                 | `maxPerCompanyDomainPerDay`                                |
| Recipient     | The checks of [section 6](#6-who-may-be-written-to) again. If they fail, the email is cancelled with the reason                                                                       |                                                            |
| Step          | It must be the person's next step. A second draft of the same step is cancelled                                                                                                       |                                                            |

The recipient's local time comes from a fixed offset per country. The whole US counts as New York winter time (UTC−5), so 08:00 is 05:00 in California, and everything shifts by an hour in summer.

**An answer to a reply** skips the window, the caps, the gap and the company limit. It obeys the kill switch, the mode and the suppression list, and leaves from the mailbox the person wrote to.

All emails to one person come from the same mailbox, in one thread. A follow-up takes the first subject with "Re:" in front.

### What the email looks like

The email is plain text: the approved body, then a footer that `compose.ts` adds.

1. The sender's name, title, company and postal address.
2. How to stop: reply "unsubscribe", or a personal link.
3. For recipients in the EU and the UK: the website where the address was found, and a link to `/privacy/prospects`.

An email that no person approved opens with a line saying that an AI assistant wrote it and that a person reads the replies. The setting `sender.aiDisclosure` can extend this to all emails (`always`) or remove it (`never`). The record says only whether a person or an agent approved an email, not which person.

Headers: the system's own Message-ID, by which replies are matched, `In-Reply-To` for threads, and `List-Unsubscribe` with one-click support. There is no HTML and no tracking of opens or clicks, so the system does not know whether an email was read.

### When sending fails

| What went wrong                                                                | What the system does                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The recipient's server refuses the address for good                            | Counts as a bounce: the address is suppressed and the sequence ends                                                                                       |
| The server refuses the message itself for good                                 | The email is "failed" at once, with an event                                                                                                              |
| The mailbox or the network fails                                               | Tried again after 15 minutes. The mailbox is left alone for the rest of the tick. After the sixth failed attempt, about 75 minutes, the email is "failed" |
| The function died during a send                                                | After 20 minutes the email is "failed" and never sent again, because it may have arrived. The sequence goes on to the next step                           |
| More than 3% of the last seven days' emails bounced, and at least 20 were sent | **The mode is set to "off"**, with the event `sending.paused`. A person switches it on again. If the rate is still above 3%, it pauses again              |

A person can put a failed email back to approval in Outreach (`/admin/outreach`), if it certainly never left. An interrupted one cannot be put back. Nothing does it automatically: after a failed first email that person is not written to again until someone acts, and after a failed follow-up the outreach agent writes a new one.

### Reading mail

Each tick reads the `INBOX` folder of every mailbox over IMAP, up to 40 messages each. The first read stores nothing and only notes where the inbox ends. If the mail server renumbers its messages, reading starts again from that moment, and anything that came in between is missed.

A message is matched to a person by the thread it answers, then by the sender's address. **Mail that belongs to nobody is counted and not stored.** Other folders, spam included, are never read. A message that cannot be filed is read three times, then skipped with the event `mailbox.skipped`, and a person has to open it in the mailbox.

Four kinds are told apart by rule, before any model:

- **Bounce.** Permanent: the address is suppressed and the sequence ends. Temporary: the address is marked "risky".
- **Unsubscribe.** The subject is "unsubscribe", or the message opens with words such as "stop", "remove me" or "unsubscribe". The word list is English. Both the address on record and the one it came from are suppressed.
- **Automatic answer.** The sequence and any unsent email wait five days. The date in the note is not read.
- **Reply.** Everything else. Unsent emails to the person are cancelled, the company becomes "engaged", and a triage job is queued.

An unsubscribe or a reply also ends the sequences of colleagues at the same company. A person decides whether to start again with one of them.

### What each kind of reply causes

| The inbox agent reads it as | Effect                                                                                                                       | Answer                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Interested                  | Contact "interested", company "engaged". Handoff: "meeting" if they want a call, else "reply needed"                         | Draft, always waits for a person            |
| Question                    | Handoff "reply needed"                                                                                                       | Draft. In auto mode it may go out by itself |
| Referral                    | Handoff with the colleague's details. The colleague is not stored as a contact                                               | A thank-you, waits for a person             |
| Not now                     | The sequence stays stopped. A date is noted, 1 to 730 days ahead. On that day a handoff appears; nothing is sent             | Short draft. In auto mode it may go out     |
| Not interested              | Contact "not interested". Unsent emails are cancelled                                                                        | None                                        |
| Unsubscribe                 | Suppressed for good                                                                                                          | None                                        |
| Out of office               | The sequence resumes after the days named in the note, or 7, at most 180. It stays stopped if the person had answered before | None                                        |
| Bounce                      | As above                                                                                                                     | None                                        |
| Other                       | Handoff "review"                                                                                                             | None                                        |

### Unsubscribing

The link carries a token signed with `GROWTH_SECRET` for that contact and address. Opening the link changes nothing, because mail scanners open links; the button on `/unsubscribe` does it. A mail program's own unsubscribe button sends a POST to `/api/growth/unsubscribe` and takes effect at once. Both work while the kill switch is on. An opt-out through the link stops that person only, not colleagues.

**Do not change `GROWTH_SECRET` once emails have gone out.** Every link already sent would stop working.

## 8. Articles and LinkedIn posts

### How an article reaches the site

The blog shows the articles built into the site (`src/data/articles.ts`) together with the published ones in the database, newest first. If the database fails or takes longer than five seconds, the list shows the built-in ones only.

When an approved article is due, the publisher marks it as published and refreshes `/blog/<slug>`, `/blog` and `/`. The page of a database article is rendered on its first request and then cached. As a safety net, a cached blog page older than an hour is made again when someone visits it. If the database fails while an article is being rendered, the page shows an error instead of a 404, so that a wrong 404 is not cached. The sitemap is made on each request.

An article without a slug, or with the slug of a built-in one, goes back to approval with the reason. In review mode an approved article without a date goes out with the next tick. In auto mode it is scheduled for 10:00 on the next free weekday, never the same day, so that the team can still pull it.

### LinkedIn

| Step                                        | Automatic?                                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writing posts                               | Yes                                                                                                                                                  |
| Approving posts                             | **Never.** LinkedIn's API terms (section 3.1) forbid automated posting. The code does not consult the autonomy setting here                          |
| Publishing an approved post                 | Yes, if both LinkedIn variables are set, at most five a tick. Without them the post stays approved, a person posts it by hand and marks it as posted |
| Connection notes                            | Drafted only, as tasks. A person sends them                                                                                                          |
| Reading LinkedIn, comments, likes, messages | No code exists for any of it. The system learns nothing about how a post did, because it never asks LinkedIn                                         |

If a publication fails, the post goes back to a person. If it may have gone through, the message says so. A marker prevents a post from being sent twice after a cut-off. The access token has to be replaced by a person when it expires; the code does not renew it.

### The claim check

**In articles and posts** the marketing agent must list, for each source, every figure it uses and the sentence that contains it. Code then checks that:

- each figure in digits appears under a source whose quote contains it, or on the fact sheet;
- no sentence about the company contains a figure that is not on the fact sheet, sourced or not;
- there is no certification, partnership, client name, superlative or client story that is not approved.

**Code compares the figure with the quote, not with the page.** Each article carries notes such as "Compare 40% with this page", and the person who approves it opens the source.

## 9. Learning

### What the coach sees

Each night it receives:

- the edits people made to drafts, before and after, and the reasons for rejections;
- the replies, with the start of the email each one answered;
- totals for 7 and 28 days, and results by segment, by variant (first emails only) and by country;
- failed runs, all lessons, playbooks and experiments.

A "positive" reply is one read as interested, a question or a referral. While sending is not live, the coach is told that rehearsed emails reached nobody. Edits and rejection reasons are its strongest evidence, so **a reason typed at rejection is worth more than a silent one**.

### What it may change

| Change              | Limits in code                                                                                                     | Waits for a person?                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| Add a lesson        | Five per agent per night, 300 characters, evidence required, no duplicate, no unapproved claim                     | In review mode, yes                |
| Propose a playbook  | One per agent per night, 6,000 characters, the whole text, no unapproved claim                                     | In review mode, yes                |
| Retire a lesson     | A reason is required                                                                                               | **No.** A person can bring it back |
| Start an experiment | One at a time, two or three variants that outreach's active playbook already names, at least 50 people per variant | **No**                             |
| End an experiment   | The counts per variant are added to the result                                                                     | **No**                             |

An experiment does not divide people by chance. The outreach agent chooses a variant and labels the draft with it, and results are counted by that label. Treat a difference as a hint. At the volumes in the [strategy](strategy.md#the-funnel-model-for-cold-email), 50 people per variant take weeks. The number of people is written into the experiment, but nothing stops it automatically when it is reached.

Earlier playbook versions are kept, so a person can go back to one.

## 10. Reports

**The morning report** covers the previous local day. The chief receives the numbers, what waits for a person and what each agent did, may look things up, and hands in the text. It is stored first and then emailed. If the model fails, code writes a plain report with the key numbers, and a second try may still deliver the written one.

**The email** goes through Resend to `report.recipients`, or, if that list is empty, to the people who receive the website's forms. `report.email` switches it off. Each report is emailed once. If the email fails, the event `report.email_failed` says why, and the report is in Reports (`/admin/reports`).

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

The first tick of each local day erases the details of:

- people who were **never written to**, 30 days after they were stored (`retention.neverContactedDays`);
- people who **never answered**, 365 days after the last message (`retention.noResponseDays`, never less than 60, so that unsubscribe links keep working).

Erased are the name, title, address, source, profile link and notes. The names also go from the activity feed and closed handoffs. The row stays, so that the counts still add up. The text of sent emails stays, without the address, and may still greet the person by name.

Not erased: anyone who ever answered, anyone with an open handoff, general mailboxes without a name, demo people, and the suppression list. **The clean-up does not reach `steps`, `runs` and `reports`.** A request for full erasure therefore needs a developer.

A "come back" date that has passed creates a handoff on the same day. Neither job runs while the kill switch is on or demo data is loaded, so a kill switch left on for weeks also delays erasure.

### The notice for prospects

`/privacy/prospects` tells people what is held and why. Emails to the EU and the UK link to it. Its text is in `src/app/(site)/privacy/prospects/notice.ts`, and it states the two periods above. **Change the settings and the notice together.** A test compares the notice with the default periods. A lawyer has not read it, and it names no representative in the EU or the UK.

### Demo and starter data

- **Demo data** fills every screen with invented companies. It cannot be loaded while real companies exist. While it is there, no agent runs and nothing is sent or published. Removing it deletes only demo rows.
- **The starter list** has 66 companies with sources and no scores: 22 in the US, 10 in Saudi Arabia, 8 in the UAE, 5 in the UK and 21 in 13 other countries. Of the 66, 26 are in countries the table blocks. None of the five British ones has a legal form on record, so the scout has to find it. After the import the scout's next slots go to researching them, six at a time.

## 12. Testing

Run the tests against a Postgres database that may be wiped. The suite never uses the `DATABASE_URL` that is set outside.

```bash
TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/growth_test npm test
npm run typecheck
npm run lint
```

On 23 December 2026 all 322 tests that existed then passed, in about a minute. The files run one after another, because they share the database.

**The fake model** (`tests/growth/fake-model.ts`) plays back a script: each entry is a reply, or a function that looks at the request and returns one. The tests therefore show what the harness and the tools do with a given answer. They say nothing about how good the answers of a real model are.

**Covered:** the country rules and the order of the checks; the text checks; the loop with its limits and errors; every agent's tools; the timetable, claiming, retries and recovery; caps, windows, threads and failed sends against a small local mail server; filing of replies, bounces and opt-outs; unsubscribing; publishing with a fake LinkedIn; erasure; demo and starter data; migration from version 1 to 2; sign-in and the shared parts of the panel. Tests for single screens were being added on the same day.

**Not covered by any test:** the call to the Anthropic API itself (`anthropicModel`), the IMAP connection (`fetchNew`), the Hunter lookup, and the pages in a browser.

**Never exercised against the real thing**

- A model: whether prompts and tool schemas are accepted, how good the drafts are, how many turns and dollars a run takes, whether the server tools and the fallback behave as described.
- A mailbox: signing in, sending limits, spam placement, the one-click button in real mail programs, bounces as real providers write them.
- LinkedIn: the request, the permissions, the version numbers.
- Vercel: the schedule, the 800-second limit, overlapping ticks, page refreshes after publishing.
- Resend for the report, and Hunter.
- The hourly refresh of the blog in a production build.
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

| Limit                                                                                        | What it means                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Erasure does not reach traces and reports                                                    | Names can remain in `steps`, `runs` and `reports`. A developer deletes them on request ([how](runbook.md#removing-a-persons-data-on-request))                                                                                         |
| A late reply from a person whose details were erased is not filed                            | An opt-out sent then can be lost. Someone has to look through the mailboxes                                                                                                                                                           |
| People who answered are never erased automatically                                           | A person decides when that contact is over                                                                                                                                                                                            |
| Turning on named contacts does not research companies again                                  | Companies that already have a score keep only their general mailbox, unless a developer [has them researched again](runbook.md#research-a-company-again)                                                                              |
| A British company with a score but no legal form is not researched again                     | It cannot be written to until a developer has it researched again or adds the form and its page. The panel shows both and cannot change them                                                                                          |
| Autonomy is set per agent, not per country                                                   | "Auto" for outreach means the US and the UK. To exclude the UK, switch the region off or change its row                                                                                                                               |
| The budget is checked before each turn, and parallel runs do not see each other's spending   | It can be passed by the cost of the turns under way                                                                                                                                                                                   |
| Approved emails still go out after their campaign is paused or their segment is switched off | Cancel them in Outreach, or set the sending mode to "off"                                                                                                                                                                             |
| The claim checks read English only and work with patterns                                    | A claim in unusual words passes. The approver is the last check                                                                                                                                                                       |
| The opt-out word list is English                                                             | An opt-out in another language depends on the inbox agent                                                                                                                                                                             |
| An outage of a mailbox counts as failed attempts                                             | After about 75 minutes the emails that were due are "failed", and a person has to put each one back to approval                                                                                                                       |
| Send times use fixed offsets                                                                 | An hour off in summer, three hours off on the US west coast                                                                                                                                                                           |
| An automatic absence note adds five days, whatever return date it gives                      | A follow-up can arrive while the person is still away                                                                                                                                                                                 |
| Hunter would make the prospect notice untrue                                                 | It can return an address with "hunter.io" as its only source, while the notice says that addresses come from public pages. Leave the key unset                                                                                        |
| The notice names no representative and has not been read by a lawyer                         | See [the checklist](compliance.md#10-before-sending-is-switched-on)                                                                                                                                                                   |
| Queries have no time limit                                                                   | Connecting to the database gives up after five seconds, but a slow query can hold up a tick                                                                                                                                           |
| The five-minute schedule needs Vercel's Pro plan                                             | Vercel's documentation, read as an extract, allows a Hobby project one run every 15 minutes at most ([schedules](https://vercel.com/docs/cli/schedules)). The 800 seconds are also a Pro limit, according to the comment in the route |
| One shared password for the panel                                                            | The system cannot say which person approved an email                                                                                                                                                                                  |
