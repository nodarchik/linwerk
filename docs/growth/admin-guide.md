# Admin panel guide

For the people who run the company. It names screens, buttons and columns as the panel shows them. Setting the system up and repairing it is in the [runbook](runbook.md); the legal questions are in [compliance.md](compliance.md).

Read these five points first:

- Sending is **off** when the system is new. Nothing reaches a prospect until a person turns it on.
- An email you approve while sending is off **waits, and leaves when sending goes live**. Do not approve practice drafts you would not send.
- "Auto" on an agent means that something goes out, or takes effect, without a person reading it. The agents that send, publish or teach start on "Review". The scout starts on "Auto"; it sends nothing.
- "Stop everything" also stops the reading of incoming mail. To stop only the emails, set sending to "Off".
- While the panel shows "Demo data", the companies are fictional and nothing runs: no agent, no sending, no publishing, no reading of mail.

## 1. Signing in and the layout

### Signing in

Open `/admin` on the website. Enter the password in "Password" and press "Sign in". There is one password for everyone.

- You stay signed in for seven days. "Sign out", at the bottom of the left menu, signs out only the browser you are using.
- "Wrong password" means what it says. "The panel is closed" means no password has been set; a developer has to set it.
- The panel does not lock after wrong attempts, so the password must be long. Changing it signs everyone out.
- The panel records whether a person or the system approved something, not which person.

### The menu

| Menu entry       | What it is for                                               | The number beside it counts               |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------- |
| Overview         | What needs you, and the figures                              | -                                         |
| Outreach         | Emails: approve, watch, see what was sent                    | Emails that need approval                 |
| Inbox            | Replies, and tasks handed to a person                        | Open tasks under "To do"                  |
| Content          | Blog articles and LinkedIn posts                             | Pieces that need approval                 |
| Pipeline         | Companies, and who must never be contacted                   | -                                         |
| Agents           | What each agent did, and buttons to start one                | -                                         |
| Reports          | Morning reports, and your questions                          | -                                         |
| Learning         | How the agents change over time                              | Lessons and playbooks waiting for a "yes" |
| Website messages | What visitors sent through the website's forms               | Unread messages                           |
| Settings         | Stop, sending, agents, sender, targets, facts, health checks | -                                         |

The button at the top left folds the menu away. On a phone it opens the menu.

### The top of each screen

Two small labels at the top right open Settings when pressed:

- "Demo data" is shown while the fictional data is loaded.
- The other label is the sending state: "Sending off", "Dry run", "Sending live", or "All stopped" when the kill switch is on.

A coloured banner under it tells you when the kill switch is on, when demo data is loaded, or when the database has a problem.

### Things that work the same everywhere

- Colours: green is done or went well. Amber means a person should look. Red means failed or refused. Purple means under way or scheduled. Grey means nothing to do.
- Times are shown as "1 h ago" or a date. Point at one to see the exact time. Times are in the panel's time zone (Tbilisi, unless changed in Settings).
- Buttons that are hard to undo ask you to confirm. "Cancel" closes the question. The result appears in a small box at the bottom right.
- The screen reloads its figures when you come back to the tab after more than a minute.

## 2. The first morning

The morning report is written at 08:00 Tbilisi time. On a quiet day the routine below takes about five minutes. Reading email drafts properly takes longer: allow a few minutes for each.

Before the very first one, open Settings, "Health", and see that every part under "Required" is there. If not, give that page to whoever set the system up.

1. **Read the report.** Overview, box "Morning report", "Read all of it". It also arrives by email if that is set up. It covers yesterday and says what waits for you. If there is none by 09:00, something is wrong: go to step 4.
2. **Clear the approvals.** Outreach, tab "Needs approval": answers to people who wrote are listed first. Then Content, tab "Needs approval". Then Learning, if its number is not zero.
3. **Answer the handoffs.** Inbox, tab "To do". "Wants a meeting" and "Reply needed" are at the top. Do them before anything else that day. Approving an answer does **not** close its task: press "Mark done" as well.
4. **Look at health.** On Overview, look for red rows under "Needs you today" ("Emails blocked by a rule", "Emails that failed to send", "Failed agent runs") and, under "Agents", for "Standing still:" or a banner about the scheduler. If in doubt, open Settings, "Health".

## 3. The screens

### Overview

**What it shows**

- "Needs you today": one row for each kind of work waiting. Each row opens the right screen. "Nothing is waiting for you" means that.
- "Last 7 days" (switch with "7 days" and "30 days"): "Companies found", "Emails sent", "People who replied", "Positive replies", "Meetings", "Content published", "Model spend" and "Spent today". The line under a figure compares it with the period before. In a rehearsal, "Emails sent" says how many were only rehearsed.
- "Emails sent and replies, per day" (with "Show as a table") and "Companies by stage".
- "Agents": when each last ran and runs next. "(paused)" means it will not run until whatever holds everything is removed. The inbox agent runs when a reply arrives.
- "Morning report" and "Recent activity".

**Decisions made here**

- What to do first. Replies before emails, emails before content.
- Whether the machine is working. The system is meant to be woken every five minutes. "The scheduler has stopped calling" or "has never called" means nothing is happening at all: press "Check the setup" and tell the developer.
- Whether spend is in line. The bar under "Spent today" turns amber at 80% of the daily budget and red at the limit. The day restarts at 04:00 Tbilisi time.

### Outreach

**What it shows.** Under the title: whether sending is on, when the next email leaves, and "Limits, bounces and results", which jumps to the bottom of the page. Six tabs:

| Tab            | What is in it                                                              |
| -------------- | -------------------------------------------------------------------------- |
| Needs approval | Drafts waiting for you. Answers first, then follow-ups, then first emails  |
| Scheduled      | Approved, not yet gone. "Planned for" says when                            |
| Sent           | Gone (or rehearsed), with whether a person or the checks alone approved it |
| Blocked        | Drafts a rule stopped when they were written                               |
| Failed         | Could not be sent. "What happened:" says why                               |
| Rejected       | Refused by a person, or cancelled by the system, with the reason           |

You can search by name or subject, and filter by "Type". "Needs approval" also has "Checks"; "Sent" has "Result".

**A card under "Needs approval"** shows the person or mailbox, the company and country, what kind of email it is, the subject and the text, and the lines that are added below when it is sent (your sender details and the way to unsubscribe). On the right: "Why the agent wrote it", the signal it relies on with its source and date, and the checks:

- "Passed every check" (green).
- "Check this" (amber): read it with that in mind.
- "Stopped by a rule" (red): it cannot be approved as it stands.
- "Recipient rule" and "Always needs a person": information about the country.

**Buttons**

- "Approve", then confirm. A first email or follow-up goes out between 08:00 and 16:00 the recipient's time, on a working day, within the daily limits. An answer goes out at the next turn, at any hour. If sending is off, a dry run, or stopped, the confirm box says so.
- "Edit" (on a blocked draft, "Fix and approve"): change "Subject" and "Email", then "Approve this text". There is no saving without approving; "Stop editing" leaves the draft as it was. Do not add a signature. Your text is checked again. A follow-up keeps the subject of the first email.
- "Reject" (on a blocked draft, "Discard"): a "Reason" is required.
- If a card says "This may not be sent", the reason concerns the recipient, not the wording, and rejecting it is all you can do.
- "Approve N clean drafts" appears when some first emails or follow-ups have no warning at all and their country does not demand a person for each. It approves them in one go, so read them first.

**Scheduled, Failed and the bottom of the page**

- "Do not send" takes an approved email out of the queue. It cannot be scheduled again; the agent may write a new one. An email that has left cannot be called back.
- "Move to Needs approval" is offered for a failed email only if it certainly never left. Fix the mail problem first. An email whose sending was cut off may have arrived, so it is never sent again.
- "Sending" shows four figures: the state, the next email, how many went in the last 24 hours against the limit, and "Bounced in 7 days". Above 3% (once 20 emails have gone), sending switches itself off and a banner says so.
- "Mailboxes" lists what is missing before emails can go out. "Results by variant" compares two ways of writing; below about 100 people for each, the difference means nothing.

**What to check before you approve**

1. **The reason for writing is true.** Open the source of the signal. Is it this company, recent, and does it say what the email says?
2. **The recipient is right.** Right company, right country, and a mailbox where this message makes sense.
3. **Every statement about us is true** and something you would repeat on a call. No price, no promise, no number you cannot prove.
4. **It reads like a person.** Right greeting, plain words, one clear question.
5. **In an answer or follow-up**, read "They wrote" or "Earlier in this thread" and check that it replies to what was actually said.

The email is signed with the sender's name. Approve only what that person would sign.

**What your edits and rejections teach.** The panel keeps the agent's original next to your version. Each night the coach compares them; the same change made to two drafts can become a lesson. A rejection reason is read by the coach, and by the outreach agent if it writes to that person again. One clear reason that states a rule is enough for a lesson, so write it as a rule: "Do not mention their funding round if it is older than six months", not "weak". A reason is not a way to stop writing to someone: for that see [the answers below](#how-do-i-stop-writing-to-a-company).

### Inbox

Four tabs.

**To do** is your work list, in two groups: "Waiting for you" and "LinkedIn notes to send". Each card says why it is there ("Wants a meeting", "Reply needed", "Needs a look", "Other", "LinkedIn note"), what they wrote, the agent's "Our answer", "Suggested answer" or "Blocked draft", background about the person, and "Whole conversation".

- "Review it in Outreach" (or "See what stopped it") takes you to approve the answer.
- "It is not queued to send": the suggestion will not go by itself. "Copy answer" and send it from your own mail program.
- "Mark done" asks "How did it end?": "Meeting booked", "Answered", "Not a fit" or "Other", with a short note. "Meeting booked" moves the company to "Meeting" and ends follow-ups. The other three only record the result: "Not a fit" stops nothing by itself.
- "Dismiss" moves the task to "Done" and changes nothing else. A closed task cannot be reopened.
- "Open the reply" shows the message with its history.

**LinkedIn notes** are for people who may not be emailed. Nothing on LinkedIn is automated: "Copy note", "Open their LinkedIn profile", send it yourself, then "Mark as sent".

**Replies** lists every message received from a prospect: "From", "What they said", "Read as" and "Received". "Read as" is the agent's reading: Interested, Question, Referral, Not now, Not interested, Unsubscribe, Out of office, Bounce or Other. Open one to see the conversation. Under "Correct the reading":

- "Come back later", with a number of days (90 unless you change it). Automated emails stay stopped.
- "Mark as not interested". Withdraws unsent emails to them.
- "Stop contacting them". Permanent.

**Come back later** holds people who said "not now". On the day they named, they appear under "To do"; "Add to To do" does it earlier. Nothing is sent to them by itself.

**Done** lists closed tasks with "Result" and "Note".

**Decisions made here**

- **How fast to answer.** A person who shows interest should hear from you the same day.
- **Whether the reading is right.** "Not now" read as "Not interested", or the reverse, changes what happens to that person. Correct it.
- **What to record.** If you answered from your own mail program or by phone, the panel does not know. Press "Mark done" and write what happened in the note.

The system reads the inbox of the outreach mailboxes, not the spam folder, and keeps only mail it can match to a prospect. Look into the mailbox itself now and then.

### Content

**What it shows.** Tabs "Needs approval", "Ideas", "Approved", "Published" and "Rejected", with a "Channel" filter (Blog or LinkedIn). The columns are "Title", "Channel", "Pillar" (the subject area), "Written", "Checks" and, depending on the tab, when it publishes, was published or was rejected. Press a title to open a piece.

**Ideas.** "Discard" removes an idea for good. "Move to top" only reorders the list; the writer still chooses the idea it judges strongest.

**One piece.** You see it as a reader would (for a post, "What readers see first" and "The whole post"), then the checks, the sources, and the decision.

- "Approve". For an article you may set "Publish at"; left empty, it goes out within about five minutes. By approving you confirm that you compared the listed figures with their sources.
- "Change time" moves an approved article.
- "Edit" opens the text ("Save"; "Back to preview"). In an article, leave a blank line between paragraphs and start a heading with `## `, a list line with `- ` and a quotation with `> `. What you save is what gets published.
- "Reject" needs a reason, which the coach reads. "Archive" puts the piece away for good. Neither can be undone.
- "Unpublish" (on a published article) takes it off the website and returns it to "Needs approval". Do this before editing it.

**LinkedIn posts always wait for a person.** Unless LinkedIn has been connected, you post by hand: approve, "Copy the text", post it on LinkedIn, then "Mark as posted" (the link is optional). If the panel says "This is not published" after trying to post, **look at the LinkedIn page first**, so that it is not posted twice.

**Decisions made here**

- **Is every figure and fact right?** Open each source under "Compare each figure with its source". Nothing has checked that the page says what the text says. That is your job.
- **Would you put your name to it?** Check for claims about us, about clients and about competitors. A piece that says nothing useful should be rejected with a reason, not polished.
- **When to publish** an article.

### Pipeline

**Companies.** The strip of stages filters the list when pressed: "New", "Qualified", "Contacted", "Engaged", "Meeting", "Won", "Lost", "Disqualified". Search by name or domain; filter by "Stage", "Segment", "Country" and "Demo rows". Columns: "Company", "Country", "Segment", "Stage", "Fit" (0 to 100, how well it matches what we look for), "Contacts", "Latest signal", "Last activity". "Results since the start" compares segments and countries.

**A company's page** has "Research" (with sources), "Contact rules" for its country, "Record", "Contacts", "Conversation", "For a person" and "History".

- "Mark won" and "Mark lost" need a "Reason". They cancel unsent first emails and follow-ups and stop new outreach. An answer to someone who wrote to us is kept.
- "Put back" (on a closed company) returns it to its earlier stage. Ended sequences do not start again.
- "Never contact" puts the whole domain on the do-not-contact list, cancels unsent emails and marks the people there "Do not contact". Treat it as permanent.
- "Stop contacting", beside a person, stops writing to that one person.

There is no button to qualify a company. The scout does it itself while its autonomy is "Auto". Leave it so: on "Review", new companies stay "New" and nobody is ever written to there.

**Do not contact.** Add an "Email address or domain", with a note, and press "Add to the list". A domain covers every address at it. "Remove" is offered only for entries a person added; entries from an unsubscribe, a bounce or a complaint cannot be removed. Never remove an entry that someone asked for.

"Import starter list" adds a prepared list of real companies, without people, for the scout to research. It is refused while demo data is loaded. "Load demo data" (on an empty system) and "Clear demo data" handle the fictional set.

**Decisions made here**

- **Which companies to take out.** Existing clients, competitors, friends, anyone who should not get a sales email: before sending starts, add their domains under "Do not contact", or press "Never contact" on a company already listed.
- **Where a deal stands.** Mark "Won" and "Lost" when you know, so the figures are true and no one keeps writing.

### Agents

**What it shows.** One card for each agent, and the "Scheduler" panel.

| Agent          | What it does                                   | When it runs (Tbilisi time)                                   | Button                                                      |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------- |
| Scout          | Finds and researches companies                 | Four times between 06:00 and 20:00                            | "Find companies", "Research imported companies"             |
| Outreach       | Writes first emails and follow-ups             | 07:00, 11:00, 15:00, Monday to Friday                         | "Write drafts"                                              |
| Inbox          | Reads replies, drafts answers, hands you leads | When a reply arrives                                          | none                                                        |
| Marketing      | Plans and writes the blog and LinkedIn         | Plan Monday; article Tuesday; posts Monday, Wednesday, Friday | "Plan the week", "Write an article", "Write LinkedIn posts" |
| Coach          | Studies results and proposes improvements      | 02:00 every night                                             | "Review results"                                            |
| Chief of staff | Writes the report and answers your questions   | 08:00 every day                                               | "Write the morning report"                                  |

The marketing days are those for the standard plan of one article and three posts a week. The report hour can be changed in Settings.

Each card shows its autonomy, when it runs next, the last seven days (runs, cost, failures), its last run and "Open the trace". A run button that cannot be used says why.

**An agent's page** shows its setup ("Change in Settings"), charts of runs and spend, a table of "Runs", its playbook and its active lessons. **A run's page** shows why it ended, what it cost, its closing summary and every step it took. A run "Stopped at a limit" reached a limit on turns, time or money; "Refused by the model" means the model declined; "Failed" means an error.

**Decisions made here**

- **Whether to start a run yourself.** Rarely needed: the timetable does the work. A run costs money.
- **What went wrong.** For a failed run, open it, read the red banner, and send it to the developer if it repeats.

### Reports

"Latest morning report" ("Open"), "Ask the chief of staff", and "Earlier reports and questions", which can be searched and filtered by "Kind" (morning reports or questions).

- To ask something, type under "Your question" (or pick a suggestion) and press "Ask". The answer takes about a minute and appears in the list.
- If today's report is missing, "Write today's report now" writes it, and emails it to the team if that is set up.
- A report's page shows the text, the day's numbers and "Email it to the team".

**Decisions made here:** what in the report to act on today, and what to ask next. The figures beside the report come from the database; use them if the wording seems to differ.

### Learning

Three tabs. This is how the agents improve.

**Lessons** are short rules added to an agent's instructions. Each shows its agent, status, "Confidence", the rule and its "Evidence". "Accept", "Edit and accept" or "Reject" a proposed one; "Edit" or "Retire" an active one; "Bring back" a retired one. A lesson may not state anything about us that is not among the approved facts. An agent uses at most its 20 most confident lessons.

**Playbooks** are an agent's whole method, in text. Pick the agent. A proposed version is shown line by line against the one in force (plus is added, minus is removed): "Activate" or "Reject". "Edit by hand" writes your own version ("Save and activate"). Earlier versions can be compared and activated again.

**Experiments** compare two ways of doing something. "Conclude" asks "What did it show?". With fewer than 50 people for each variant, it cannot show a difference.

With the coach on "Review", new lessons and new playbook versions wait for you. **It starts and ends experiments and retires lessons without asking**, so look at this screen once a week.

**Decisions made here**

- **Accept a lesson?** Only if the evidence is more than one odd case, you can see why it would help, and it would still be right next month. When in doubt, reject.
- **Activate a playbook?** Read every added and removed line. Check that nothing you rely on has been dropped.

### Website messages

What visitors sent through the forms on the website. Tabs "All" and "Unread", a search box and a "Topic" filter. Each message has its topic, the sender's email link, the text and any "CV:" file to download. "Mark read" and "Mark unread" do what they say. "Delete" removes the message and its CV for good.

Answer from your own mail program; the panel does not record the answer. "The notification email for this message was not sent" means you may be seeing it here for the first time.

### Settings

Seven tabs. Each part has its own save button. If someone else changed the same part meanwhile, the save is refused.

**Operations**

- "Kill switch": "Stop everything" and "Start again". See [section 4](#stopping-everything).
- "Sending": "Off", "Dry run" or "Live". See [section 4](#starting-to-send).
- "Model budget and time zone": the most the agents may spend on the model in a day (25 US dollars unless changed), and the time zone.
- "Sending limits", for reading only: 5 emails per mailbox a day in the first week, 5 more each week, up to 30; recipient's working hours; at least 4 minutes between emails; one a day to any company.

**Agents.** For each: "Enabled" (off means it never runs), "Autonomy", "Model" (shown with its price), "Effort" and a save button. Model and effort change quality and cost; leave them unless you have a reason. What "Auto" means:

| Agent     | On "Auto"                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------- |
| Scout     | Good matches are qualified at once. This is how it starts, and it should stay                           |
| Outreach  | Emails that pass the checks are sent unread, except to countries that require a person (most of Europe) |
| Inbox     | Answers to questions and to "not now" are sent unread, in any country. Interest still comes to you      |
| Marketing | Articles are published unread. LinkedIn posts still wait                                                |
| Coach     | Lessons and playbooks apply from the next run, unread                                                   |

**Sender.** Who the emails are from: "Name" (a real person who signs every email), "Title", "Company", "Website", "Postal address", and "Say that an AI wrote the email". "How an email looks" previews the result. Live sending is refused while the name or address is empty. Choosing "Never" for the AI line is a legal question; ask the lawyer first.

**Targeting.** "Contacting named people" (see [section 4](#contacting-named-people)), "Regions" we write to, "Limits" (lowest fit score, people per company, drafts per run, scout runs per day, days before each follow-up), "Segments" (who we look for and what we offer them; switch on, off or "Edit"), and a read-only table of which countries allow what. The table is deliberately cautious and is not legal advice. Switching a segment off does not stop emails already approved.

**Facts.** "Approved claims" are the only things the agents may say about the company. "Unconfirmed claims" are statements on the website that they must not repeat until a person presses "Confirm" and answers "Yes, approve it". Confirm only what you can prove to a client who asks.

**Data, report and content.** How many days people's details are kept (30 for those never written to, 365 for those who never answered). The public privacy notice states these periods, so tell the developer if you change them. Erased details cannot be recovered. "Morning report": hour, email on or off, recipients (empty means those who receive website messages). "Content plan": articles and posts per week, and who LinkedIn posts speak for. "Content pillars": the subject areas.

**Health.** Whether each required and optional part is in place, with the scheduler and what runs next. The developer adds what is missing; a change takes effect when the site is next deployed. A part marked as present has been filled in, which is not proof that the password or key works.

## 4. What only a person does

### Approving while an agent is on "Review"

Every email, answer, article, lesson and playbook version waits until a person approves it. Nothing times out into sending. Agents keep drafting while sending is off, and drafting costs money.

### Every LinkedIn post

No setting publishes a post without a person, and nothing is ever automated on a LinkedIn account. Notes to individuals are sent by you, by hand.

### Starting to send

Settings, "Operations", "Sending". Go in three stages:

1. **Off.** Agents research and write. Approved emails wait. Replies are still read. Use this time to fill in "Sender", check "Facts", and see that "Health" is complete. Reject practice drafts; do not approve them.
2. **Dry run** ("Start a dry run"; it needs the sender's details and the unsubscribe secret). Approved emails pass every check, are marked as sent, and reach nobody. Rehearse with a test company of your own, not with prospects (the [runbook](runbook.md#stage-2-rehearsal) shows how). Anything you "answered" in a rehearsal was never received.
3. **Live** ("Go live"). Type "send live", then press "Send live". The button stays disabled until the sender's details, a mailbox that can send and receive, and the unsubscribe secret are in place, demo data is cleared and the kill switch is off. **Emails approved and waiting start to leave**, so look at "Scheduled" first. Rehearsed emails stop counting as sent.

Send the first live emails to mailboxes of your own. The panel checks that the setup is filled in, not that the law allows it: work through the [list in compliance.md](compliance.md#10-before-sending-is-switched-on) first.

To stop sending, press "Switch off".

### Contacting named people

Off by default. While it is off, the system stores no names of prospects, writes only to general mailboxes such as info@, and drafts no LinkedIn notes. Someone who writes to us can still be answered.

Georgia's data protection law (article 12) may require a person's consent before direct marketing, wherever they live. Before switching it on, get your lawyer's written answer to these:

- Does article 12 apply to business contacts abroad?
- Are general company mailboxes outside it?
- Would sending from a foreign company change the answer?
- Do LinkedIn notes count?
- Has the law changed since the amendments of December 2025?

Then: Settings, "Targeting", "Contacting named people", "Switch on", type "a lawyer has confirmed this", press "Contact named people". The country table still applies. Companies already researched are not searched again for people; ask the developer. "Switch off" stops approved emails to named people from being sent.

### Stopping everything

Settings, "Operations", "Stop everything", and confirm. Agents stop at their next step, and nothing is sent or published. Drafts and data stay. Check that the label at the top right says "All stopped".

Incoming mail is **not read** while everything is stopped, so a "please stop" sent as a reply is not recorded until you press "Start again". The unsubscribe link in our emails keeps working.

If only the emails are the problem, set "Sending" to "Off" instead: replies keep arriving. If the panel cannot be reached, call the developer; the [runbook](runbook.md#to-stop-everything) has other ways.

## 5. Questions and answers

### Why did nothing go out today?

Go down this list. The line under the Outreach title and Settings, "Health", answer most of it.

1. The top right says "All stopped", "Sending off" or "Dry run". If sending switched itself off, a banner says that too many emails bounced.
2. Demo data is loaded.
3. Nothing was approved: look at "Needs approval".
4. It was not yet 08:00 to 16:00 on a working day where the recipient is. The system uses winter time for each country and one time for the whole United States, so the window can be some hours early or late by the recipient's own clock. It does not know public holidays.
5. A limit was reached: the mailbox's daily number, one email a day per company, or the gap between emails.
6. The email was cancelled at the last check (they unsubscribed, someone there replied, a setting changed): see "Rejected".
7. The mail server failed: see "Failed".
8. Something needed is missing ("Missing before emails can go out"), or the scheduler is not running.

If no drafts appear at all: outreach writes on weekdays only, needs companies at "Qualified" or "Contacted" with a mailbox it may write to, and stops when the daily budget is used up.

### Why is this draft blocked?

The red box on the card says. Usual reasons:

- The address is a named person's, and contacting named people is off.
- The country allows only a general mailbox, or no unsolicited email at all.
- For the United Kingdom, the company's legal form is not on record.
- The region is switched off, the company is closed (won, lost, meeting), or its fit score is too low.
- The address is on the do-not-contact list, or is a private free-mail address.
- The text says something about us that is not among the approved facts, names a price, is too long or too short, greets the wrong name, or has a gap left in it.

Wording problems can be repaired with "Fix and approve". If a true statement was stopped only because it is not an approved fact, the card links to "Settings, under facts": add it there, then come back. Problems with the recipient cannot be repaired: press "Discard".

### How do I stop writing to a company?

Pipeline, open the company, "Never contact". For a single address or a domain that is not in the list: Pipeline, "Do not contact", "Add to the list". If it is only that the deal is over, "Mark lost" stops follow-ups without blocking the company for ever. An email already gone cannot be called back.

If someone asks by reply or through the link, the system records it itself. An unsubscribe through the link stops that address only, so look at the new entries in "Do not contact" and press "Never contact" if the person spoke for the whole company. If someone asks by phone or to your own mailbox, add them yourself.

### How do I ask what happened last week?

Reports, "Ask the chief of staff": write, for example, "What happened last week: emails sent, replies, meetings and cost?" and press "Ask". For figures alone, use "7 days" or "30 days" on Overview. Each morning's report is kept in the list below the question box.

### Where do I see what it cost?

- Overview: "Model spend" for the period and "Spent today" against the budget.
- Agents: each card's last seven days; on an agent's page, "Model spend per day" for 30 days and the cost of every run.
- Each morning report: "Model spend" for the day before.

These figures are the model's cost as the system calculates it from its price list. The provider's invoice is what you pay. Hosting, mailboxes and other services are not in them. The budget is set in Settings, "Operations".

### Something was approved or published by mistake. Can I undo it?

- Approved email, not gone: "Scheduled", "Do not send".
- Sent email: no. Write to the person yourself.
- Published article: open it, "Unpublish".
- LinkedIn post: delete it on LinkedIn.
- Accepted lesson or playbook: retire the lesson, or activate the earlier playbook version.
- Kill switch or sending: press the other button.
- Rejected or archived content, a closed task, erased personal details: no.

### Someone asks us to delete their data. What do we do?

There is no button. First add their address under Pipeline, "Do not contact". Then give the request to the developer, who follows the [runbook](runbook.md#removing-a-persons-data-on-request). The website promises an answer within 30 days.
