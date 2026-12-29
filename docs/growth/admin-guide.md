# Admin panel guide

For the people who run the company. It names screens, buttons and columns as the panel shows them. Setting the system up and repairing it is in the [runbook](runbook.md); the legal questions are in [compliance.md](compliance.md). The menu entry "Guide" shows this same text in the panel. It does not hold the other documents named here: ask the developer for them.

Read these six points first:

- A new system is **stopped**: the kill switch is on until somebody presses "Start again" in Settings. Sending is **off** as well. Nothing reaches a prospect until a person turns it on.
- An email you approve while sending is off **waits, and leaves when sending goes live**. Do not approve practice drafts you would not send.
- **No message reaches a potential client before a person has read and approved it.** First emails, follow-ups and LinkedIn notes are researched first, and you see the research and the draft together. An answer to somebody who wrote to us can come without research. No setting changes this.
- "Auto" on an agent means that its work takes effect without a person reading it. Outreach and the inbox agent have no such setting. Marketing and the coach start on "Review". The scout starts on "Auto"; it sends nothing.
- "Stop everything" also stops the reading of incoming mail. To stop only the emails, set sending to "Off".
- While the panel shows "Demo data", the companies are fictional and nothing runs: no agent, no sending, no publishing, no reading of mail.

## 1. Signing in and the layout

### Signing in

Open `/admin` on the website. Enter the password and, if asked, the six-digit code from your authenticator app; a code works once. Then press "Sign in". There is one password for everyone.

- You stay signed in for 12 hours. "Sign out", at the bottom of the left menu, ends that sign-in for good. Other browsers stay signed in.
- After five tries from one place within 15 minutes the panel says "Too many tries. Wait 15 minutes."
- "The panel is off" means that no password has been set. A developer has to set it.
- "The database cannot be reached" means that nobody can sign in until it is back. Tell the developer if it lasts.
- Changing the password signs everyone out.
- The [Activity log](#activity-log) shows what was done in which sign-in, not by which person.
- The panel needs JavaScript. Only the sign-in works without it.

### The menu

| Menu entry       | What it is for                                                | The number beside it counts                                  |
| ---------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| Overview         | What needs you, and the figures                               | -                                                            |
| Outreach         | Messages with their research: read, decide, see what was sent | Emails that need approval                                    |
| Inbox            | Replies, and tasks handed to a person                         | Open tasks under "To do"                                     |
| Content          | Blog articles and LinkedIn posts                              | Pieces that need approval                                    |
| Pipeline         | Companies, and who must never be contacted                    | -                                                            |
| Agents           | What each agent did, and buttons to start one                 | -                                                            |
| Reports          | Morning reports, and your questions                           | -                                                            |
| Learning         | How the agents change over time                               | Lessons, playbooks and experiments that wait for your answer |
| Website messages | What visitors sent through the website's forms                | Unread messages                                              |
| Activity log     | What was done in the panel, and in which sign-in              | -                                                            |
| Settings         | Stop, sending, agents, sender, targets, facts, health checks  | -                                                            |
| Guide            | This text                                                     | -                                                            |

The button at the top left folds the menu away. On a phone it opens the menu.

### The top of each screen

Labels at the top right open Settings when pressed:

- "Demo data" ("Demo" on a phone) is shown while the fictional data is loaded.
- The other label is the sending state: "Sending off", "Dry run", "Sending live", or "All stopped" when the kill switch is on.

A coloured banner under it tells you when the kill switch is on, when demo data is loaded, or when the database has a problem. "The growth system's data cannot be read" means that only that part is in trouble: Website messages and the Activity log still work, the other pages may fail. Tell the developer.

### Things that work the same everywhere

- Colours: green is done or went well. Amber means a person should look. Red means failed or refused. Purple means under way or scheduled. Grey means nothing to do.
- Times are shown as "1 h ago" or a date. Point at one to see the exact time. Times are in the panel's time zone (Tbilisi, unless changed in Settings).
- Buttons that are hard to undo ask you to confirm. "Cancel" closes the question. The result appears in a small box at the bottom right.
- The screen reloads its figures when you come back to the tab after more than a minute.
- If somebody else changed a thing after you opened the page, the panel usually refuses your change and asks you to look again. See [the answer below](#why-was-my-correction-refused-as-out-of-date).

## 2. The first morning

### Once, before the system does real work

Do these in this order.

1. **Check the setup.** Settings, "Health". Every part under "Required" must be there. Most are set by a developer (see [below](#the-panel-names-something-like-cron_secret-who-does-that)). "Mailboxes" and the sender's details come in the next steps.
2. **Settings, "Sender".** Name, title, postal address. A dry run and live sending are refused without the name and the postal address.
3. **Settings, "Facts".** Read the approved claims and the offers. Confirm only claims you can prove.
4. **Settings, "Targeting".** The panel comes with four regions and all five segments on. Under the plan only the United States and the first two segments, "Funded scale-ups hiring engineers" and "Agencies and consultancies short of capacity", are on until 1 March 2027. Check that the others are off, and switch off what is not. Leave "Contacting named people" off.
5. **Settings, "Agents" and "Operations".** Switch the scout off until the starter list is in. Then press "Start again" beside "Kill switch". From then on the agents start by themselves at their set times and spend model budget. On working days the outreach agent prepares up to three messages for you to read. If you want none until you ask, set "Messages prepared a day" to 0 under "Targeting". Sending stays off.
6. **Pipeline.** If demo data is loaded, press "Clear demo data". Press "Import starter list". With the settings of step 4 the box offers 11 of the 66 companies. The others are left out because nobody in their country may be emailed under the present settings, or because their segment is switched off; the box names both. That is intended: press the button again each time a region or a segment is switched on. Then add the domains of clients, past clients, partners, competitors and anyone else who must not get a sales email under "Do not contact".
7. **Settings, "Operations", "Start a dry run".** Only with a test company of your own. See [starting to send](#starting-to-send).
8. **Have the mailboxes set up** by the developer, each for sending and for reading.
9. **Go live**, when the lawyer has answered in writing and the checklist in [compliance.md](compliance.md#10-before-sending-is-switched-on) is done.

The buttons for a dry run and for going live stay greyed out while something is missing, and the list of what is missing stands beside them, with links to "Sender" and "Health".

### Every morning

The morning report is written at 08:00 Tbilisi time (another hour if you set one). On a quiet day the routine takes about five minutes. Reading messages and their research properly takes longer: allow a few minutes for each.

1. **Read the report.** Overview, box "Morning report", "Read all of it". It also arrives by email if that is set up. It covers yesterday and says what waits for you. If the chief of staff cannot write it, you get one with the key numbers only. If there is none by 09:30, go to step 4.
2. **Clear the approvals.** Outreach, tab "Needs approval": answers to people who wrote are listed first. On working days the new messages are ready by about 08:00. LinkedIn notes, if you use them, wait in the Inbox. Then Content, tab "Needs approval". Then Learning, if its number is not zero. If Pipeline shows "Waiting for your decision", decide those companies.
3. **Answer the handoffs.** Inbox, tab "To do". "Wants a meeting" and "Reply needed" are at the top. Do them before anything else that day. Then "Website messages", if its number is not zero. Approving an answer closes its task. The task stays open if part of their message is still yours to answer, a call is still to be arranged, or you have to decide whether to write to a colleague they named; the message after approving says which.
4. **Look at health.** On Overview, look at the rows under "Needs you today" about sending, mailboxes, the scheduler and failures, and under "Agents" for "Standing still:" or a banner about the scheduler. If in doubt, open Settings, "Health".

## 3. The screens

### Overview

**What it shows**

- "Needs you today": one row for each kind of thing waiting. Each row opens the right screen. "Nothing is waiting for you" means that.
  - Trouble with the machine: "Sending switched itself off", "Mailboxes with trouble", "First emails and follow-ups are on hold", "The scheduler has never called" or "has stopped calling", "Agent jobs that gave up", "Emails blocked by a rule", "Emails that failed to send", "Failed agent runs".
  - Your work: "Replies and leads to pick up", "Messages to read", "Articles and posts to approve", "Published pieces to look at again", "Unread website messages", "Lessons, playbooks and experiments to decide".
- "Last 7 days" (switch with "7 days" and "30 days"): "Companies found", "Emails sent", "People who replied", "Positive replies", "Website enquiries" (without job applications), "Meetings", "Content published" and "Model spend", with today's spend against the budget under it. The line under a figure compares it with the period before. In a rehearsal, "Emails sent" says how many were only rehearsed.
- "Emails sent and replies, per day" (with "Show as a table") and "Companies by stage".
- "Agents": when each last ran and runs next. "(paused)" means it will not run until whatever holds everything is removed. The inbox agent runs when a reply arrives.
- "Morning report" and "Recent activity".

**Decisions made here**

- What to do first. Replies before new messages, new messages before content.
- Whether the machine is working. The system is meant to be woken every five minutes. "The scheduler has stopped calling" or "has never called" means that nothing runs and no mail is read or sent: press "Check the setup" and tell the developer. "Mailboxes with trouble" says what is wrong with the first mailbox, sending, reading or both, and opens Outreach, where the banners name every one.
- Whether spend is in line. The bar under "Model spend" shows today and turns amber at 80% of the daily budget and red at the limit. The budget day runs from midnight UTC, which is 04:00 in Tbilisi.

### Outreach

**How it works.** The agent prepares a few messages, each to one company. It researches the company first, then writes. Both wait here for you. On working days it prepares three messages unless you change the number in Settings, and they are ready by about 08:00. You can also ask for one yourself: see [Prepare a message](#prepare-a-message). Fewer can come, because the agent writes nothing when it finds no good reason to write.

A message like this can still count as unsolicited commercial email in law, however well it is researched. The country rules, the way to unsubscribe and the lawyer's answer matter as before.

**What it shows.** Under the title: "First emails and follow-ups are researched first. Every message waits here for your decision." Then "Sending:" Off, Dry run or Live; "Next email:" a time, "Within minutes", "On hold" or "None", with the reason; and "Limits, bounces and results", which jumps to the bottom of the page.

A banner appears when something holds email back:

- "Sending switched itself off because too many emails bounced". See [the answer below](#sending-switched-itself-off-what-now).
- "Sending is on, but nothing can go out", with the list of what is missing.
- "The mailbox ... does not work", with "Cannot send:" or "Cannot be read:" and the reason. "Check the setup" opens Health. Approved emails are not lost.

Six tabs:

| Tab            | What is in it                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------- |
| Needs approval | Drafts waiting for you. Answers first, then follow-ups, then first emails, the oldest first         |
| Scheduled      | Approved, not yet gone, by planned time                                                             |
| Sent           | Gone (or rehearsed), with who approved it. Older emails may say that nobody read them               |
| Blocked        | Drafts a rule stopped when they were written                                                        |
| Failed         | Could not be sent. "What happened:" says why                                                        |
| Rejected       | Refused by a person, cancelled by a person or withdrawn by the system, with the reason where stored |

You can search by name or subject, and filter by "Type" (first email, follow-up, answer to a reply). "Needs approval" also has "Checks"; "Sent" has "Result".

If "Needs approval" is empty, the page says how messages come here. There are three texts:

- As the system is delivered: "The outreach agent researches and prepares a few messages on weekdays. You can also ask for one on a company's page."
- When the number of messages a day is 0: "Messages are prepared only when you ask. Open a company in Pipeline and choose Prepare a message."
- When the agent is off: "The outreach agent is switched off, so no message is prepared. Switch it on in Settings, under Agents." The link "Open Settings, Agents" stands below it. While the agent is off you cannot ask for a message either.

**When 10 or more wait.** A notice says: "10 or more messages wait for you, so no new one is prepared by itself until you have decided about some." First emails, follow-ups and LinkedIn notes count, answers do not. If a note is among them, the link "LinkedIn notes are in the Inbox" stands beside it. You can still ask for a message yourself. The notice is not shown when the agent is off or the number of messages a day is 0.

**A card under "Needs approval"** shows the person or mailbox, the company, country and address, what kind of email it is, the subject and the text, and the lines that are added below when it is sent (your sender details and the way to unsubscribe). The research stands beside the message on a wide screen, and above it on a phone. See [how to read the research](#how-to-read-the-research). The card also has "Why the agent wrote it", where the address was found, and the checks:

- "Passed every check" (green).
- "Check this" (amber): read the message with these points in mind. See below.
- "Stopped by a rule" (red): what stops the message now. If the reason is about the text, the text has to change first. A reason that begins with "Reviewer:" comes from the second reading by a model. It stays until the text is changed. The second reading is not done again for your own words.
- "What stopped it before", on a blocked draft: older reasons that may still hold. See below.
- "Recipient rule": what the rules say about this recipient, for example about their country. It is information.

**The points under "Check this".** When a point is about a figure, a certificate, a partnership or an award of theirs, it quotes the whole sentence. Only a figure that repeats one from their own message is quoted alone: look for it in the answer. On an older draft the same point can stand there twice, in old words and in new ones.

- For a certificate, a partnership or an award, check on their record that they really hold it. Make sure that the sentence speaks of them and not of us.
- "only the research has ..." names every figure in that sentence that only the research has. Find each figure in the research, read the words of the page beside it, and open the page if in doubt. Then make sure that the message says it of them and not of us. If you cannot confirm it, take the figure out with "Edit", or ask again.
- "it repeats a figure from their message, check that it is not a claim about us" stands on some answers. They wrote the figure first. Make sure that the answer does not say that we have it too.
- If newer research stands beside an answer and a point speaks of "the research", the card says: "Here “the research” means the older research, under “Research this answer was written with”." Look for the figures there.

**What to do when "What stopped it before" is there.** The agent was refused for these reasons and could not word the message in another way, or the email was stopped for them later. The checks do not refuse the text for them now. The card says that they may still hold, because the checks "do not look again at everything the agent is held to". For example, they do not look again for a text that a colleague at the same company has had. They also do not look again for things that the system adds itself: a signature, the postal address, the unsubscribe line, the line about the AI assistant and the line that says the email is commercial.

1. Look at the points under "Check this" first, if there are any.
2. Read each old reason and decide whether it still holds.
3. Press "Fix and approve". Correct what still holds, and what stands under "Stopped by a rule". If nothing has to change, leave the text as it is and approve it.

A draft that was stopped only for a head count, a year or a percentage that the research has is such a case. Check the figure, and approve only if it is true and said of them. While the card says "This may not be sent", the old reasons are not shown. The message after you approve does not repeat them.

"Not sent before", with a date, stands on some follow-ups. The days between two emails are not over yet, the person is away, or an email to them came back. You can approve it now; it leaves after that date. If you know that they are back, you can [end the wait](#a-person-who-is-away) on the company's page.

**Buttons**

- "Approve", then confirm. You approve this text to this address, with this research. If one of them changed after you opened the page, the panel refuses and asks you to read it again. A first email or follow-up goes out between 08:00 and 16:00 the recipient's time, on a working day, within the daily limits. An answer goes out at the next turn, at any hour. The message that follows says when it goes out, or why it waits (sending off, a dry run, a segment that is off or paused, mail that has not been read, or how many emails are ahead of it).
- "Edit" (on a blocked or outdated draft, "Fix and approve"): change "Subject" and "Email", then "Approve this text". There is no saving without approving; "Stop editing" leaves the draft as it was. Do not add a signature. Your text is checked again. A head count, a year or a percentage that the research has is allowed in your own words, unless the sentence says it of us. Check it before you approve, because the email can leave within minutes. A price, or another amount of money that is not plainly said of them, is refused, also in your own words. A follow-up keeps the subject of the first email.
- If your edited text still has something to check, the message after "Approve this text" says so: "Approved.", when it goes out, then "Check this:" with the points, and "Until it is sent it is under Scheduled, where "Do not send" stops it." You can read the points again there: open the row of the email.
- "Ask again": the message is rejected and a new one is prepared. You choose "Research again and write a new message" or "Keep this research and write the message again". Under "What should be different? (optional)" say what you want. The agent follows it as far as the approved facts allow. The new message waits here like every other. The panel then says: "Rejected. A new one was asked for. The new one appears under Outreach when it is ready." If it has to wait, the reason stands in the middle. If none can be written, a to-do in the Inbox says why. For an answer there is no such choice: it is written again from the conversation, without new research.
- Where a rule allows no new message, "Ask again" is not offered. The reason stands in its place, for example "No new message can be written: The segment "..." is switched off." If the checks on the card give the reason already, it is not said twice. You can still decide about the draft you have, if it may be sent.
- **While everything is stopped or the agent cannot run,** the button stays on a first email and a follow-up. The question behind it ends: "If no agent can run now, nothing changes and you are told why." The reason comes after you press, and the draft stays as it was. On an answer the reason stands in place of the button, for example "No other answer can be written: The kill switch is on." The same is so when they have written again and nobody has read that message yet, or when another answer is on its way.
- "Research and write it again" stands in place of "Ask again" when a message has no research, if a new one can be written. Such a message cannot be approved or edited. This is so for drafts from before research was required. Some of these had been approved already: they came back here and wait for you again.
- "Reject" (on a blocked draft, "Discard"): it is not sent. A "Reason" is required. "And from now on" chooses between "Turn down only this email", not contacting this person again, and not contacting this company again. The words of the reason stop nobody; the choice does.
- "Send it to ... instead", on an answer, when they wrote from another address than the one on record: you choose which of the two it goes to.
- If a card says "This may not be sent", other words do not help: the reason concerns the recipient, or the message has no research. You cannot approve it. The card says whether you can have it written again. If not, it says "All you can do is reject it." (on a blocked draft, "discard it").
- "Select all on this page", then "Reject selected": one reason for all of them. Approving works for one message at a time only.

**Scheduled and Failed**

- "Planned for" is the earliest time. "On hold" with "Why it waits:" means that the segment is switched off, messages for the segment are paused, or a task in the Inbox asks what a message means for this company; the email goes out when that is over.
- Open a row to read the text. If something in it is still to be checked, "Check this" stands there too, also what the checks found only after the message was written. If a point speaks of the research, a line under it leads to the company's page: "The page of ... shows the newest research on the company, under “Latest research”." That research can be newer than the email. If a point is not true, press "Do not send".
- "Do not send" takes an approved email out of the queue. It cannot be scheduled again; the agent may write a new one. An email that has left cannot be called back.
- "Try again" is offered for a failed email only if it certainly never left. It returns to "Needs approval", and you decide again. If the person is away, the message that follows names the date from which it can go out. If the email may not be sent, that message says so and why. A message without research cannot be approved there: you can reject it, or have it researched and written again where that is offered. Fix the mail problem first. "Set aside" closes the matter. An email that may have arrived is never sent again: look in the "Sent" folder of the mailbox named. An email that is refused each time is given up after about a day, or after a week when several are refused, and then stands here.
- If you turn down or set aside an approved answer that never left, its task in the Inbox opens again, unless you also stopped them.

**The bottom of the page**

- "Sending" shows four figures: the state, the next email, how many went in the last 24 hours against the limit, and "Bounced in 7 days".
- "Mailboxes" shows each mailbox's use against its limit and what is missing before emails can go out.
- "Results by variant" compares ways of writing first emails over the last 90 days; below about 100 people for each, the difference means nothing.

**What to check before you approve**

1. **The reason for writing is true.** For each fact that the message uses, compare three things: what the message says, what the fact says, and the sentence of the page under it. Then open the page. Is it about this company, and is it recent? The panel cannot check this for you: see [how to read the research](#how-to-read-the-research).
2. **The recipient is right.** Right company, right country, and a mailbox where this message makes sense.
3. **Every statement about us is true** and something you would repeat on a call. No price, no promise, no number you cannot prove. The checks know many forms of such claims, but not every way to say them. For example, a small price can pass when the sentence has no word such as "price" or "cost". Your reading is the last check. Now and then the checks refuse an honest sentence, for example one about a road or a product with a name like "SR 520" or "USD3", which looks like an amount of money. Then say it in another way.
4. **It reads like a person.** Right greeting, plain words, one clear question.
5. **In an answer or follow-up**, read "They wrote" or "Earlier in this thread" and check that it replies to what was actually said.

The email is signed with the sender's name. Approve only what that person would sign.

**What your edits and rejections teach.** The panel keeps the agent's original next to your version. Each night the coach compares them and can turn a repeated change into a lesson. A reason you give when you reject or ask again is read by the coach, and by the agent. Write it as a rule: "Do not mention their funding round if it is older than six months", not "weak".

**Follow-ups.** One person gets at most three emails: the first, a second after 4 days and a third 6 days after that, unless you change the days in Settings. These days are the earliest, not a promise. A follow-up is written only when there is a new reason: something new from fresh research, or something they wrote to us. The research shows it under "Why write again". Without a new reason nothing is written, and the agent looks again a week later. Every follow-up waits for you, like the first email.

A follow-up is held while the days between two emails are not over, while the person is away, and for a week after an email to them came back. If an absence note names no date, the wait is five days, or a week when the inbox agent had to read the note. You may ask for it earlier: it is then written, but it does not leave before the date on the card. The wait also holds a follow-up that you have approved already: it stays under "Scheduled" with the later date. A person can [end the wait](#a-person-who-is-away). When somebody answers, their follow-ups stop.

### How to read the research

The heading is "Research" beside a message or a LinkedIn note, and "Latest research on this company" beside an answer. Under it stands when it was done.

**Beside an answer** you see the newest research. If the answer was written with an older one, the card says: "The answer was written with older research." Where you can ask again, it adds: "Ask again to have one written with this." The older research is folded under "Research this answer was written with". Open it when you check the facts in that answer.

| Part                          | What it tells you                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "You asked for this"          | You asked for this message. What you wanted to say stands with it                                                                                                                          |
| "What they do"                | The company in a few words. This is the agent's own summary                                                                                                                                |
| "What happened lately"        | The facts found, in the agent's words. Under each one stand the words of the page, the date and a link to the page. "No recent news was found." means that the agent looked and found none |
| "About ..."                   | The same about the person. Only when contacting named people is on                                                                                                                         |
| "Why it fits" and "The angle" | Why the agent thinks they may need us, and what the message is built on. These are the agent's opinion, not facts                                                                          |
| "Why write again"             | On a follow-up: the new reason, "From your conversation with them" or "From new research"                                                                                                  |
| "What could not be found out" | What the agent looked for and did not find. Do not let the message sound as if we knew it                                                                                                  |
| "Pages it opened"             | Every page the agent read for this                                                                                                                                                         |

**Compare each fact with the words of the page.** The fact is what the agent says. The line under it is what the page says:

- "The page says:" and then the sentence of the page that the fact rests on. The system found it there. Read both. Does the sentence say everything that the fact says? It stands in the language of the page. A very long one is cut around the words that the agent quoted, and "..." shows where. The quoted words are never shortened.
- "The sentence goes on on the page. Read it there before you approve." Only a part of the sentence is shown. Open the page and read the whole sentence before you use the fact: the part that is missing can change the meaning. Beside a LinkedIn note, an answer, older research, a message that may not be sent, and on the company's page, the line ends "before you rely on this."
- This line about the rest of a sentence appears often. For a fact about the company, the system does not store a sentence that may bring in the name of a person. It goes by capital letters, so a place or a product can be the reason too, and German sentences are seldom shown whole. A sentence that names Linwerk, or a very long one with no good place for a cut, is not stored either.
- Older research can have only the quoted part, without that line. If the words do not read like a whole sentence, open the page.
- "Quote given by the agent, not checked:" and then a quote. The system could not read the page, so nobody has confirmed the quote. Do not rely on it before you have found it on the page.
- "No date confirmed" stands where the date would be. The page did not show the date, so the news may be old. Find out how old it is before you use it.

**Warnings**

- "This page could not be read by the check. Open it before you rely on this." Neither the fact nor its date is confirmed. Open the link yourself.
- "This page does not name the company. Make sure that it is about them before you rely on this." It may be about another company.
- "This research is ... days old." It appears after 14 days. Where you can get newer research, a second sentence says how: "Ask again if something may have changed." beside a first email, a follow-up or a LinkedIn note, and "Have the company researched again if something may have changed." beside an answer and on the company's page. Without the second sentence, newer research cannot be asked for there now, or it is on its way already. Then check the page yourself, or do not use the fact.
- "No research was done for this message. It cannot be approved." Use "Research and write it again", if the button is there. If not, reject it.

**What the system checks.** For each fact without the first warning, it checks that:

- the quoted words stand on that page, and the agent opened the page for this research;
- the figures in the fact are in the quoted words. Common ways to write a sum in other languages are known: "20 Mio. Euro" on the page can be "€20 million" in the fact;
- a year in the fact is the one that the page gives for that sentence;
- the page bears out the date. If it bears out only the month or the year, only that is shown;
- a fact that says certified, partner, award or client rests on words that say so too. ISO, SOC, HIPAA, GDPR, PCI and Cyber Essentials are compared by name.

The agent opens no page on LinkedIn, and this research uses none from Facebook, Instagram, X and similar sites.

**What it cannot check, so you must**

- **The meaning.** A sentence can stand on the page and still be used wrongly. "They will open an office only if sales grow" is not "they will open an office". Compare the fact with the sentence of the page. If in doubt, open the link and read the lines around it.
- **Certificates and partners.** The system does not notice that a company is only working towards a certificate, or has lost it. "Is working towards ISO 27001" can become "is ISO 27001 certified". For a certificate not named above, it does not compare which one it is.
- **What they do.** Only the figures and certificates in this text are looked up on the pages. The rest is not checked. Compare it with their website before a message relies on it.
- **The right company.** If the company's name is an ordinary word, a page about something else can seem to name it.
- **The date.** Where a page gives little, an old story can still get a wrong, newer date. For example, the only date is today's date at the top, and the text says only "7 years ago". It also happens the other way round: "No date confirmed" can stand beside news with a right date, because an older year or an old "last updated" line stands near it. The page shows which it is.
- **People.** While contacting named people is off, research that gives the full name of a person on record at the company is refused. A name that is not on record, or a surname alone, can get through. Take it out.
- **Figures from the scout.** A figure that the scout noted earlier, under "On record", is checked less strictly than one from this research.
- **Older research.** Research saved before the check for the company's name existed does not carry that warning.

If you cannot confirm a fact, do not approve a message that uses it. Take it out with "Edit", or ask again.

### Inbox

**Banners.** "... mailbox cannot be read" means that replies arriving there are missing from this screen. "... not been read yet" means that the inbox agent has not sorted a reply, so it is not in "To do": press "Read now". "... due to be written to again" leads to "Come back later".

Four tabs.

**To do** is your work list, in two groups: "Waiting for you" and "LinkedIn notes to send". Each card says why it is there ("Wants a meeting", "Reply needed", "Needs a look", "Other", "LinkedIn note"), what they wrote, the agent's "Our answer", "Suggested answer" or "Blocked draft", background about the person, and "Whole conversation". A card also warns you when they have asked not to be contacted, when outreach to the company is stopped, when a colleague of theirs has already written back, or when they have written again since.

- "Review it in Outreach" (or "See what stopped it in Outreach") takes you to the answer. **An answer waits for you like every message.** You approve it in Outreach, not here. The latest research on the company stands beside it. An answer can be approved without research.
- "Ask again", under an answer that waits or is blocked, rejects it and has another one written. You can say what should be different. The task stays here until you have dealt with it.
- "Ask again" also stands under an answer that was rejected. After you press it, the panel says: "Another answer was asked for. It appears here when it is ready."
- Where no other answer can be asked for, the reason stands in place of the button, for example "No other answer can be written: The inbox agent is switched off in Settings." This is also so while the kill switch is on.
- While another answer is on its way, the task says how far it is: it has not started yet, an earlier try did not work and it is tried again, or it is being written.
- If no other answer was written, the open task says "You asked for another answer. None was written." and then the reason. For example, a later message of theirs came first: "They had written again by then, and nobody had read that message yet. Look at it in the Inbox first." Or: "They have written again since and do not want to go on." The text goes away when you ask again.
- "Latest research on this company" and "Research this company" help you to prepare for a call or an answer of your own. Nothing is written or sent. Where the company may not be researched, a sentence stands in place of the button, for example "... cannot be researched: outreach to it is stopped." It gives the reason: a stop on the company or on one that shares its website address, the do-not-contact list, a closed country or region, or demo data.
- "It is not queued to send": the suggestion will not go by itself. "Copy answer" and send it from your own mail program.
- "Mark done" asks "How did it end?": "Meeting booked", "Answered", "Not a fit" or "Other", with a note. "Meeting booked" moves the company to "Meeting" and ends follow-ups. "Not a fit" sets the company aside (unless it is won or lost): follow-ups to everyone there end, unsent emails are cancelled and dates to come back are cleared; it is not an opt-out. "Answered" and "Other" only record the result.
- "Dismiss" moves the task to "Done" without a result. You can open it again there.
- "Open the reply" shows the message with its history.
- "Erase details" appears where the task is about their data.

**Tasks about incoming mail.** The system writes these itself. Act on them the same day: some of them hold back every first email and follow-up to a company until you close them.

| The task says                                                                                                       | What happened, and what to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "...: request about their data or a complaint, answer by ..."                                                       | They ask what we hold about them or where we got their address, want it corrected or erased, or complain. Read the message and answer by the date. Nothing has been erased. See [deleting data](#someone-asks-us-to-delete-their-data-what-do-we-do)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| "... opted out and wrote more than that"                                                                            | The stop is done. Read the rest: it may be a no with a limit, such as "not before summer" or "not about this". If they did not mean to opt out, see [the answer below](#a-reply-was-read-as-an-opt-out-by-mistake-what-now)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| "Does this ask us to stop writing to ...?"                                                                          | A message from an unknown address names one of them, their address, their website or the domain we wrote to, or holds a copy of our email to them, whatever else it says. Read it in the mailbox: it may ask us to stop, say that somebody has left, or be an answer. Now and then it is only an advertisement or a former employee. If it asks us to stop, stop writing to them on their company's page first. Then "Mark done". Until then nobody there gets a first email or a follow-up. Closing it does not start again what was stopped: nobody who was on record there gets a first email or a follow-up any more. People added to the company later can be written to, unless you stopped it or somebody there has replied before. If the message was no opt-out, a developer can take the company up again; there is no button for it |
| "Someone we cannot place asked not to be contacted" or "Someone we cannot place may have asked not to be contacted" | Read the message in the mailbox. Find who it is, and stop whoever we wrote to for them. If nothing was stopped yet and they ask us to stop, add the address under "Do not contact"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| "... wrote to us from an address we do not know"                                                                    | It may be an answer. Answer from your own mail program, then "Mark done". Until then nobody there gets a first email or a follow-up. Closing it does not start again what was stopped, and nobody else there gets a first email from the system either                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| "An opt-out from ... also names ..."                                                                                | It is applied to the sender only. If they meant the other company too, stop it on its page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| "... asked us not to write any more"                                                                                | They wrote from an address we never wrote to. The company is already stopped. Read the message in the mailbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| "Read the automatic answer from ..."                                                                                | It is marked automatic but may be a no, an opt-out or news that someone left. Read it in the mailbox, act on their company's page, then "Mark done". That does not start the stopped emails again. If the sender is not on record, nobody at the company gets a first email or a follow-up until then, and afterwards only people added later can, unless somebody there has replied before                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| "Read the reply from ..."                                                                                           | The inbox agent did not finish reading this reply, or it is switched off. The task says why. Their follow-ups are stopped and nothing has been sent. Read the reply yourself and decide what follows. After an error the task may say that the agent "may try once more by itself": if that works, the task goes away. The second try may also never come, so do not wait for it. If this happens with other replies too, tell the developer                                                                                                                                                                                                                                                                                                                                                                                                   |
| "Delivery failure notice about ... that matches no email"                                                           | It may be forged, so nothing changed. If you know the address is wrong, stop writing to it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| "Read a message" or "Read ... messages in ... that the system could not read"                                       | Open the mailbox and read them: one may be an answer or an opt-out                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

**Tasks about something you asked for.** When you ask for a message, for research or for another answer and nothing comes of it, the system tells you here, under "Needs a look". If a task about the same message from them is open already, a missing answer is reported in that task.

The task gives the reason in plain words and, where something can be done, the next step. For example: "The model service could not be reached. This usually passes. Wait a while, then ask for the message again on the company's page. If it happens again, tell whoever looks after the system." Some reasons need the developer first, such as "The model service did not accept the API key." If the account at the model service has no credit left, or has reached its spending limit, add credit or raise the limit there first. The error itself is not in the task: it is kept in the system's records. If a run failed, the page of that run, under Agents, shows it too.

| The task says                        | What happened, and what to do                                                                                                                                                                                                                                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "No message was prepared for ..."    | You asked for a message and none was written. The task says why and what to do next, and keeps what you wanted to say. Ask again on the company's page once the reason is gone                                                                                                                                    |
| "The research on ... did not finish" | You asked for research. The task says why it stopped and what to do next. Ask again on the company's page if you still need it                                                                                                                                                                                    |
| "No new answer was written to ..."   | You asked for another answer, none was written, and no task about their message was open. The person still waits: answer yourself, or press "Ask again" in the task. If you ask again, the task becomes "... waits for an answer". If the company has more than one general mailbox, both titles give the address |
| "Nothing to write to ..."            | You did not ask for this one. The agent looked three times and found no good reason to write. It leaves this person alone until something on the record changes. You can still ask for a message                                                                                                                  |
| "A message to ... was withdrawn"     | The time we may keep this person's details was over, so the details and the message were erased. Nothing was sent. If you still want to write there, have the company researched again or add a contact there                                                                                                     |

One case comes without a task: when the daily clean-up erases a person, a blocked draft or a waiting request for them goes too.

**LinkedIn notes** are for people without an email address on record, and only when contacting named people is on. Nothing on LinkedIn is automated: you send each note yourself. Each card shows the research and "Note to send". "Check this" stands on some notes, as on an email. It quotes the sentences to compare with the research: a figure, a certificate, a partnership or an award. Do that before you copy the note.

1. Read the research and the note, as you would with an email.
2. Press "Copy note", then "Open their LinkedIn profile", and send it there.
3. Come back and press "Mark as sent". The panel records the text on your screen. If somebody changed the note after you opened the page, it is not recorded, and you see what the note says now.

The other buttons:

- "Edit note", then "Save note". A note has at most 300 characters. The text is checked when you save. As in an email, a head count, a year or a percentage from the research is allowed, unless the sentence says it of us. After you save, "Check this" on the note quotes the sentence with such a figure, so that you can compare it with the research. A link, a price, or another amount of money that is not plainly said of them is refused.
- "Ask again" works as in Outreach: this note is rejected and a new one is prepared, which appears here. Where a rule allows no new one, the reason stands in place of the button. While everything is stopped or the outreach agent cannot run, the button stays. If you press it then, nothing changes and you are told why.
- "Reject" needs a reason, which the agent and the coach read. A rejected note stays closed. You can ask for another one on the company's page.
- "Dismiss" puts the note away under "Done" without a reason.
- "I sent it before" is for a note without research that you sent already. It records that, so that they are not written to twice.

**When "Copy note" is missing.** Then the note must not go out as it is, and the card says why:

- No research was done for this note. It cannot be edited or sent. Ask again if the button is there. If not, reject or dismiss it.
- "Do not send this note as it is." A rule has changed since it was written. Edit the note, or ask again where that is offered. The card says what has to change first.
- "Do not send this note: ..." The person or the company may not be written to. The note itself is not shown. Dismiss it.

**Nobody gets a second note.** Once one is marked as sent, the company's page says when. A dismissed note cannot always be opened again. The panel refuses it while another note to them waits, after one was sent, when the limit of people per company is reached, or when they may no longer be written to. A note that the system closed stays closed. The agent does not write by itself to somebody whose note you dismissed.

**Replies** lists every message received from a prospect: "From", "What they said", "Read as" and "Received". "Read as" is how the message was understood: Interested, Question, Referral, Not now, Not interested, Unsubscribe, Out of office, Bounce, Other or "Not read yet". Open one to see the conversation and "About this message". Under "Correct the reading" you are offered what can still change:

- "Mark as interested". The message goes to "To do" for a person to answer. Nothing is sent.
- "Come back later", under "Not now", with a number of days (90 unless you change it). No follow-ups are prepared for them. A follow-up that was not sent is withdrawn, and open follow-up to-dos are dismissed.
- "Mark as not interested". Withdraws unsent emails to them.
- "Stop contacting them". You say whose decision it is (see [stopping a company](#how-do-i-stop-writing-to-a-company)).
- "This was no opt-out", on some messages read as an opt-out. See [the answer below](#a-reply-was-read-as-an-opt-out-by-mistake-what-now).

**Come back later** holds people who said "not now". On the day they named, they appear under "To do". If the date has come and they are not there yet, press "Add to To do". Before the date there is no such button. Nothing is sent to them by itself. People at stopped companies are left out.

**Done** lists closed tasks with "Result" and "Note". "Open again" is offered for tasks a person closed. It is refused when the person has since objected or been erased. For LinkedIn notes there are more reasons, given above.

**Decisions made here**

- **How fast to answer.** A person who shows interest should hear from you the same day.
- **Whether the reading is right.** "Not now" read as "Not interested", or the reverse, changes what happens to that person. Correct it.
- **What to record.** If you answered from your own mail program or by phone, the panel does not know. Press "Mark done" and write what happened in the note.

The system reads the inbox of the outreach mailboxes, not the spam folder, and stores only mail it can match to a prospect. A message from an unknown sender becomes a task when it asks us to stop, asks about their data, names a company we wrote to or holds a copy of our email to one; the rest is only counted. Look into the mailbox itself every week.

### Content

**What it shows.** Tabs "Needs approval", "Drafts", "Ideas", "Approved", "Published", "Rejected" and "Archived", with a "Channel" filter (Blog or LinkedIn). The columns are "Title", "Channel", "Pillar" (the subject area), "Written", "Checks" (while a piece waits) and, depending on the tab, when it publishes, was published, rejected or archived. Press a title to open a piece.

**Ideas.** The writer takes the first idea for a channel, and passes it over only for a reason, which it gives in the summary of its run. "Move to top" puts an idea first. "Discard" moves it to "Archived", from where it can be brought back.

**One piece.** You see it as a reader would (for a post, "What readers see first" and "The whole post"), then the checks, the sources, and the decision.

- "Approve". For an article you may set "Publish at"; left empty, it goes out within about five minutes. By approving you confirm that you compared the listed figures with their sources. It is greyed out while a rule stops the text.
- "Change time" moves an approved article.
- "Edit" opens the text ("Save"; "Back to preview"). In an article, leave a blank line between paragraphs and start a heading with `## `, a list line with `- ` and a quotation with `> `. What you save is what gets published.
- "Reject" needs a reason, which the coach reads. "Archive" puts the piece away. Both can be undone from their tabs ("Bring it back to approval" or "Bring it back to the ideas").
- "Unpublish" (on a published article) takes it off the website and returns it to "Needs approval". Do this before editing it.
- On a published piece you can type in how it did (views, or for a post impressions, reactions, comments and clicks) and press "Save results". The coach compares pieces by them. LinkedIn shows the figures of a post. The website does not count its visitors, so leave "Views" empty unless the developer can read the requests for that page from the host.

**LinkedIn posts always wait for a person.** Unless LinkedIn has been connected, you post by hand: approve, "Copy the text", post it on LinkedIn, then "Mark as posted" (the link is optional). If the panel says "This is not published" after trying to post, **look at the LinkedIn page first**, so that it is not posted twice.

**Decisions made here**

- **Is every figure and fact right?** Open each source under "Compare each figure with its source". The code has checked that the quoted sentence stands on the page the agent opened, unless a note says that the page could not be read. It has not checked that the text uses the figure rightly. That is your job.
- **Would you put your name to it?** Check for claims about us, about clients and about competitors. A piece that says nothing useful should be rejected with a reason, not polished.
- **When to publish** an article.

### Pipeline

**Companies.** "Waiting for your decision", at the top when there is something to decide, lists companies that reach the lowest fit score and are still "New": "Qualify" makes a company ready for outreach, "Not a fit" sets it aside. Nobody there is written to before you qualify the company or ask for a message. The strip of stages filters the list: "New", "Qualified", "Contacted", "Engaged", "Meeting", "Won", "Lost", "Not a fit". Search by name or domain; filter by "Stage", "Segment", "Country" and "Demo rows". Columns: "Company", "Country", "Segment", "Stage", "Fit" (0 to 100, how well it matches what we look for), "Contacts", "Latest signal", "Last activity". "Results since the start" compares segments and countries.

**Buttons above the list**

- "Add a company": for one you found yourself. It asks for what the emails are written from: what the company does, a piece of news with the page that reports it, a segment and a fit score. From the lowest fit score it is ready for outreach at once. A closed country, a stopped company or one on the do-not-contact list is refused, and so is a company that shares its website address with a stopped one.
- "Import starter list": real companies researched by hand, without people, for the scout to work on. It takes those whose country is open and whose segment is switched on, and says which it leaves out. Press it again after you switch a region or a segment on: what is on record already is not added twice. Once named people are on, it also takes companies in countries closed to email, for LinkedIn notes.
- "Load demo data" (on an empty system) and "Clear demo data". While demo data is loaded you can neither add nor import companies. Clearing removes the fictional companies, people, emails, articles and reports, the demo's own lessons, playbook versions and experiments, and what you did to them. What you wrote or set yourself while trying things out stays, and the real agents follow it: a playbook written by hand (Learning, Playbooks), changed settings (Settings) and your entries on the do-not-contact list. Look at these three after clearing. To undo a hand-written playbook, activate the earlier version there.

**A company's page** has "Prepare a message", "Latest research", "On record" (what the scout found, with sources), "Contacts", "Conversation", "For a person" and "History", and beside them "Contact rules" for its country, "Record" and "Leave them alone". Banners at the top say when the company is stopped or on the do-not-contact list.

- "Qualify" and "Not a fit", while nobody has written to it.
- "Mark won" and "Mark lost" need a "Reason". They cancel unsent first emails and follow-ups and stop new outreach. An answer to someone who wrote to us is kept. "Mark lost" also clears the dates to come back to people there.
- "Put back" (on a closed company) returns it to the stage it had reached. Follow-ups that were ended do not start again.
- "Stop outreach": a pause. Nobody there is written to first until a person presses "Lift the stop"; people who wrote to us still get their answer. If the company's domain is on the do-not-contact list, nothing is sent there, with or without the stop.
- "Never contact": the whole domain goes on the do-not-contact list, and not even an answer leaves.
- "Stop contacting", beside a person or mailbox. You say whose decision it is: your own stops that one address; "They asked us to stop" also stops the rest of the company. The button "They asked us to stop" turns an earlier decision of your own into theirs.
- "They are back", beside somebody who is away: see [below](#a-person-who-is-away).
- "Erase details": see [deleting data](#someone-asks-us-to-delete-their-data-what-do-we-do).
- "Add a mailbox" (with named people on, "Add a person or a mailbox"): the address exactly as published, and the page where you found it.
- "Research again" (under "On record"): the scout looks for news and contacts and scores the company afresh. It costs one scout run of the model budget. The panel then says: "Research on ... was asked for. What the scout finds appears here when it is ready." It can take a few minutes, or longer while the agents are busy or today's model budget is used up. "Research this company" is something else: see [Prepare a message](#prepare-a-message). Neither button is shown for demo data, for a company that is stopped or on the do-not-contact list, for one that shares its website address with such a company, or in a closed country or region.
- "Correct the country or the legal form" (under "Record"), then "Save correction". The country is two letters, such as GB, US or AE. It decides who there may be emailed, and a United Kingdom company needs its legal form, with the page that states it.

**Do not contact.** Enter an "Email address or domain", choose "Whose decision is it?", add a note if you like, and press "Add to the list". A domain covers every address at it and at its subdomains. One that many people or companies share, such as gmail.com or co.uk, is refused: enter one address, or the company's own domain. "They asked us to stop" is permanent and also stops the rest of their company. "Our own decision" can be taken back with "Remove". So can a bounce, if you believe the mail server was wrong: the address is tried again with the next email. Entries marked "Cannot be removed" stay.

**Decisions made here**

- **Which companies to take out.** Existing clients, competitors, friends, anyone who should not get a sales email: do it before sending starts.
- **Whether a company is worth writing to**, when it waits for your decision.
- **Where a deal stands.** Mark "Won" and "Lost" when you know, so the figures are true and no one keeps writing.

### A person who is away

When an automatic note says that somebody is away, or an email to them came back, their follow-ups wait. Under "Contacts" the page then says: "No follow-up goes to them before ... They are away, or an email to them came back." The line and the button "They are back" stand there only while a follow-up may still go to that person. They are not shown for somebody who has answered, is interested, must not be written to, or for whom nothing more is planned.

If you know that they are back, press "They are back". The panel asks "Is ... back?" and tells you what happens:

- The wait ends. The days between two emails still count.
- A follow-up that you have approved already goes out without asking you again, once nothing else holds it. If you do not want that, first press "Do not send" under Outreach, "Scheduled".
- A follow-up that still waits for you stays there for your decision.
- If no follow-up is written yet, the planned day of the next one stays as it is. To write sooner, use "Prepare a message".

**What the message after the click says.** It begins "The wait for ... is over." Then it says what comes next.

- **You have approved a follow-up:** "The follow-up you approved is no longer held back for them." After it stands what still holds it: the kill switch, sending that is off, a dry run, a segment that is off or paused, or mail to us that lies unread. If a rule is against it now, you read "It will not be sent:" and why. If nothing holds it, you read "It goes out from ..." or "It may go out now." The last one does not count the daily limit or the emails ahead of it.
- **A follow-up waits for you:** "A follow-up to them waits for your decision", with the date before which it is not sent, if there is one.
- **None is written yet:** "The next follow-up is planned for ..." or "The next follow-up is due." If nothing can be written now, the reason stands there too, for example "but nothing is written now: The kill switch is on." The planned day is the earliest one. It can pass, for example while 10 or more messages wait for you.
- **None is written by itself:** "No follow-up is written to them unless you ask for it:" and why. The fit score is below the bar and nobody chose the company, or "Messages prepared a day" is 0. Or the outreach agent "has found nothing to write to them three times": then a follow-up is written only if what is on record about the company has changed since. In these cases the message ends "To have one written, use Prepare a message.", or says why nothing is written now.
- **None can be written:** "No follow-up is written to them:" and the rule against it. If an earlier email failed, the message says: "Choose Try again under Outreach, Failed".

**When the click is refused.** Nothing is changed, and the panel says one of these:

- "Something about this person has changed since this page was loaded, so the wait was not ended. Look again." A newer note may have come in. Reload the page and read what it says now.
- "No follow-up to them is held back now. Look again." The wait is over already, or no follow-up may go to them any more.

**In the conversation** on the same page, an approved email says "Goes out no earlier than ..." Once that time is over it says "The earliest time for it has passed.", with the link "See in Outreach whether anything holds it back". If the line under "Contacts" names a later day, that line counts.

After an email that came back, press "They are back" only if you know that the mailbox works again.

The update of the software that brought these waits also set some for people who were on record already. Such a wait can be up to 30 days too long. "They are back" ends it too.

### Prepare a message

You can ask for a message to a company at any time. Open the company in Pipeline and find the panel "Prepare a message".

1. "Who should it go to?" Choose the mailbox or person. The list says what it would be, for example "General mailbox, email 1 of 3". Somebody with an email address gets an email. A LinkedIn note is offered only for a person without one, when contacting named people is on.
2. "What do you want to say? (optional)" The agent builds the message around it. Leave it empty to let the research decide. This is a wish, not a source: a fact or figure that stands only there is left out of the message.
3. Press "Prepare a message". The agent researches the company first, then writes. The panel then says: "A message to ... was asked for. The message appears under Outreach when it is ready." (or "in the Inbox" for a LinkedIn note). It can take a few minutes, or longer while the agents are busy or the budget is used up, and it costs model budget. What one message with its research costs has not been measured yet: the run on the outreach agent's page shows it.

The message then waits under Outreach, or in the Inbox if it is a LinkedIn note. The panel shows "Read it" when it is ready. **Nothing is sent by asking.** While everything is stopped or the outreach agent cannot run, the buttons on this page stay, but a request is refused after you press: nothing changes, and you are told why.

**How far it is.** Until the message is there, the company's page says one of these:

- "You asked for a message to ... It has not started yet." It waits for its turn. The agent may be busy, everything may be stopped, or today's model budget is used up.
- "You asked for a message to ... An earlier try did not work, and it is tried again." You need not do anything.
- "A message to ... is being prepared." The agent is at work on it. This is also shown when the timetable, and not you, chose the person.

If the company has more than one general mailbox, the address stands in these lines, for example "A message to the general mailbox (info@...) is being prepared."

**The fit score.** The panel may say "The fit score is below your bar of 65. If you ask, a message is prepared anyway. All other rules still apply.", with your own bar in place of 65. Your choice counts for more than the score, also for a company that is still "New" or has no score yet. It lifts nothing else: country rules, stops, the do-not-contact list and the limits hold as before. The choice stays with the company, so its score holds up no follow-up either. But the agent does not write a first message by itself to anybody at a company below the bar: ask for each one here.

**When something stands in the way**, the panel says what. Often there is an "Open it" link.

- A message to them is being prepared, or one waits for your decision.
- An earlier message was blocked, or failed and never left. Deal with that one first.
- The last email may have arrived, so it is not written a second time.
- A LinkedIn note was sent to them, so no second one is written.
- "The next email to ... is not sent before ..." You can have it prepared now. It leaves after that date.

**"Who cannot be written to now (...)"** stands under the form when a message can go to some people there and not to others. The number says how many. Open it to see each person or mailbox with the reasons. If two would be called the same, the address stands beside the name.

**"Nobody here can be written to at present."** The reasons stand below it. Examples: there is no contact or address on record, they replied and you are in conversation with them, the company is closed or stopped, the country or region does not allow it, or the segment is off. Where it can help, the panel suggests adding a contact or having the company researched again.

**"Latest research"** shows the newest research by the outreach agent, laid out as described in [how to read the research](#how-to-read-the-research). "Research this company" has it done again without writing a message. It costs one run of the model budget. The panel then says: "Research on ... was asked for. What the agent finds appears here when it is ready." While you wait, the page says that it has not started yet, that an earlier try did not work and it is tried again, or that the agent is researching the company now. **"On record"** is something else: what the scout noted about the company.

If nothing comes of your request, see [the answer below](#i-asked-for-a-message-and-none-came-why).

### Agents

**What it shows.** One card for each agent, and the "Scheduler" panel with what its last call did. Banners say when the scheduler is not calling, the model's key is missing or today's budget is used up.

| Agent          | What it does                                                  | When it runs (panel time)                                                         | Button                                                      |
| -------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Scout          | Finds and researches companies                                | Four times between 06:00 and 20:00                                                | "Find companies", "Research imported companies"             |
| Outreach       | Researches a company, then prepares a message for you to read | 05:30, 06:30, 07:30, Monday to Friday                                             | "Prepare the next message"                                  |
| Inbox          | Reads replies, drafts answers, hands you leads                | When a reply arrives                                                              | none                                                        |
| Marketing      | Plans and writes the blog and LinkedIn                        | Plan Monday 08:30; article Tuesday 09:00; posts Wednesday, Thursday, Friday 10:00 | "Plan the week", "Write an article", "Write LinkedIn posts" |
| Coach          | Studies results and proposes improvements                     | 02:00 every night                                                                 | "Review results"                                            |
| Chief of staff | Writes the report and answers your questions                  | 08:00 every day                                                                   | "Write the morning report"                                  |

The number of scout runs, the number of messages a day, the report hour and the number of articles and posts can be changed in Settings. Outreach prepares one message in each run. The last run is at 07:30 and the others are one hour apart before it; the times above are those for three messages a day. With 0 there are none. The marketing days are those for one article and three posts a week. A piece that is still missing is tried again on later working days.

Each card shows its autonomy (for outreach "Every message waits for you", for the inbox agent "Every answer waits for you"), when it runs next, the last seven days (runs, cost, failures), its last run and "Open the trace". A run button that cannot be used says why. "Write the morning report" asks first, because the report is then emailed to the team if that is set up. "Write an article" asks first when marketing is on "Auto", because the article can go out without your approval. "Prepare the next message" does not ask: the message waits for you. The agent chooses the person itself, and a follow-up that is due comes before a first email.

**An agent's page** shows its setup ("Change in Settings"), charts of runs and spend, a table of "Runs", its playbook and its active lessons. **A run's page** shows why it ended, what it cost, its closing summary, what it produced and every step it took. A run "Stopped at a limit" reached a limit on turns, time or money; "Stopped by the kill switch" means that somebody pressed "Stop everything" while it ran; "Refused by the model" means the model declined; "Failed" means an error.

**Decisions made here**

- **Whether to start a run yourself.** Rarely needed: the timetable does the work. A run costs money.
- **What went wrong.** For a failed run, open it, read the red banner, and send it to the developer if it repeats. "The account at the model service has no credit left, or has reached its spending limit." is for whoever pays that account: add credit or raise the limit there.

### Reports

"Latest morning report" ("Open"), "Ask the chief of staff", and "Earlier reports and questions", which can be searched and filtered by "Kind" (morning reports or questions).

- To ask something, type under "Your question" (or pick a suggestion) and press "Ask". The chief of staff knows how many messages came through the website, by day and topic, but not who wrote or what. The answer usually takes about a minute, and longer while the agents are busy. It appears in the list. While today's model budget is used up, you may get no answer before 00:00 UTC.
- If today's report is missing, "Write today's report now" writes it, and emails it to the team if that is set up. While today's model budget is used up, you may get a report with the key numbers only.
- A report's page shows the text, the day's numbers and "Email it to the team".

**Decisions made here:** what in the report to act on today, and what to ask next. The figures beside the report come from the database; use them if the wording seems to differ.

### Learning

Three tabs. This is how the agents improve. With the coach on "Review", as it starts, nothing here changes until you answer.

**Lessons** are short rules added to an agent's instructions. Each shows its agent, status, "Confidence", the rule and its "Evidence". "Accept", "Edit and accept" or "Reject" a proposed one; "Edit" or "Retire" an active one; "Bring back" a retired one. When the coach proposes to retire a lesson, it stays in force until you press "Retire it" or "Keep it". A lesson may not state anything about us that is not among the approved facts. An agent uses at most its 20 most confident lessons.

**Playbooks** are an agent's whole method, in text. Pick the agent. A proposed version is shown line by line against the one in force (plus is added, minus is removed): "Activate" or "Reject". A rejected version cannot be activated later. "Edit by hand" writes your own version ("Save and activate"). Earlier versions can be compared and activated again.

**After an update of the software.** An update can bring a new starting text for a playbook.

- If the version in force was still the old starting text, word for word, the new text takes its place by itself, as a new version. Its author is "Starting version". Its note says: "The software was updated, and with it the starting text. The version that was in force until then was still the old starting text, word for word, so the new one took its place." To go back, activate the earlier version. It then stays.
- If the version in force had other words, because you or the coach had changed it, it stays in force as it is. The panel does not tell you about the new text. Read the outreach agent's playbook after an update, and change what still describes the old way of working.
- A proposed version that was written before the update still waits, but it was written against the old text. Where a new text has taken its place, the panel says "Proposed before version ... came into force. Activating it drops what changed since." Read every line before you press "Activate". When in doubt, reject it.

**Experiments** compare ways of doing something. A proposed one runs only after "Start it", and only one runs at a time: conclude the running one before you start the next. When the coach proposes to conclude, choose "Accept and conclude" or "Let it go on"; "Conclude" ends one yourself and asks "What did it show?". The coach plans at least 50 people for each variant, because fewer cannot show a difference. Below about 100 a difference still means little. At a few messages a day this takes months, so expect few answers from experiments on messages.

**Decisions made here**

- **Accept a lesson?** Only if the evidence is more than one odd case, you can see why it would help, and it would still be right next month. When in doubt, reject.
- **Activate a playbook?** Read every added and removed line. Check that nothing you rely on has been dropped.
- **Start an experiment?** Only if you would be content to send either variant.

### Website messages

What visitors sent through the contact, request and job application forms on the website. Tabs "All" and "Unread", a "Topic" filter and a search.

Each message has its topic, the sender's email link, the answers they gave in the form, the text and any "CV:" file to download. "Kept until" names the day after which it is due to be deleted; where there is no such day, delete it by hand when it is no longer needed. "Mark read" and "Mark unread" do what they say. "Delete" asks first, and then removes the message and its CV for good.

Answer from your own mail program; the panel does not record the answer. "The notification email was not sent" means you may be seeing the message here for the first time; the line also says if it will be tried again.

**Searching.** Enter a name, an email address or a part of one under "Name or email" and press "Search". The text of the messages is not searched. "Show all" ends the search. The search never appears in the address of the page, so nobody finds an email address in the browser's history.

**When a person asks for their data.** Search their whole email address. Two buttons appear: "Export everything from this address" and "Erase everything from this address". Both cover the messages from the website and nothing else; CVs are downloaded one by one. See [the answer below](#someone-asks-us-to-delete-their-data-what-do-we-do).

### Activity log

What was done in the panel: every sign-in, refused ones too, and every action on a button. The tab "All" shows everything, "Sign-ins and personal data" only who came in and whose data was searched for, opened, exported, marked or erased. A page has 100 entries, newest first. Entries are kept for one year.

- "Session" stands for one sign-in. Entries with the same session were made in the same sign-in. The log does not know which person that was.
- An entry is written before the action is done. So it says what was asked for, not that it worked: starting an agent while everything is stopped leaves an entry too, and no agent runs.
- No name and no email address stands in the log. "No." leads to the website message, if it is still there.

### Settings

Seven tabs. Each part has its own save button. If the same part was changed meanwhile, the save is refused and the form shows the values in force now: enter your change again.

**Operations**

- "Kill switch": "Stop everything" and "Start again". It is on in a new installation. See [section 4](#stopping-everything).
- "Sending": "Off", "Dry run" or "Live". See [section 4](#starting-to-send).
- "Model budget and time zone": the most the agents may spend on the model in a day (25 US dollars unless changed), and the time zone.
- "Mailboxes": how many emails each mailbox may send a day at present, and when its warm-up began.
- "Sending limits": "Save sending limits" asks first. As delivered: 30 emails per mailbox a day once warmed up, 5 in the first week, 5 more each week; arrival between 08:00 and 16:00 the recipient's time, on working days; at least 4 minutes between emails from one mailbox; one email a day to any company; sending stops above 3% bounces. Also here: the address the unsubscribe links point to. Do not raise the limits or change that address without the developer.

**Agents.** "Model for all agents", "Second reading of outreach drafts" (a second model checks every draft; leave it on, or drafts are checked only by the fixed rules and by you), and for each agent: "Enabled" (off means it never runs), "Autonomy", "Model" (shown with its price), "Effort". Model and effort change quality and cost; leave them unless you have a reason.

**Outreach and the inbox agent have no "Autonomy".** In its place stands "Every message waits for you. No setting changes this." For the other agents, this is what "Auto" means. Switching marketing to "Auto" asks you to confirm.

| Agent     | On "Auto"                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Scout     | Good matches are qualified at once, and outreach may prepare messages to them. Each of those waits for you. This is how it starts |
| Marketing | Articles are published unread. LinkedIn posts still wait                                                                          |
| Coach     | Lessons, playbooks and experiments take effect from the next run, unread, except a text a check holds for you                     |

With the scout on "Review", every company it finds waits in Pipeline until a person qualifies it. You can also ask for a message there without qualifying the company.

**Sender.** Who the emails are from: "Name" (a real person who signs every email), "Title", "Company", "Website", "Postal address", "Line that says the email is commercial" (under first emails and follow-ups; {company} stands for the company's name) and "Say that an AI wrote the email". The choices for that line are "On emails no person approved", "On every email" and "Never". The system starts with the first. Because you approve every email now, the first choice adds the line to none. "How an email looks" previews the result. Choosing "Never" for the AI line, or emptying the commercial line, is a legal question; ask the lawyer first.

**Targeting.** "Contacting named people" (see [section 4](#contacting-named-people)), "Regions" we write to, "Limits" (lowest fit score, people per company, messages prepared a day, scout runs per day, companies per scout run, days before each follow-up), "Segments" (who we look for and what we offer them; switch on, off or "Edit"; each needs a name of its own), and a read-only table, "Who may be emailed in which country", which begins with "A person approves every message in every country." "Messages prepared a day" goes from 0 to 5 and starts at 3; 0 means that messages are prepared only when you ask. "Lowest fit score" starts at 65. Companies below it are kept and not written to, unless you ask for a message. The table of countries is deliberately cautious and is not legal advice. Open a group to read the note and the law for each country. A note also says what is not certain, for example that a rule was only reported by others and has not been read in full, or that a condition is judged by a model. Show these notes to your lawyer. Switching a segment off also holds its approved first emails and follow-ups until it is switched on again.

**Facts.** What the agents may say about the company.

- "Approved claims": add, edit or remove. "Unconfirmed claims" are statements that were taken off the website, or that nobody has confirmed. The agents must not make them until a person presses "Confirm" and answers "Yes, approve it". Confirm only what you can prove to a client who asks.
- Also: "The company in short", "Words and stack" (including words the agents never use), "Booking link" and "Offers". The agents state the offers as fact, as they do the claims. They are told to offer the booking link when they answer someone who showed interest, not in a first email or a follow-up.
- A word that the agents never use cannot stand in a text they work from, and the other way round. Otherwise they would be told to use a word that blocks their drafts. The word is recognised with any kind of hyphen or a short dash (–) inside it, with two spaces or a line break between its parts, and with invisible characters, as text copied from a web page or a word processor can have. Write a word of two parts with a space: "risk free" also finds "risk-free". Written with a hyphen it finds only the hyphen, which is why "lock-in" does not stop "you can lock in the date". The panel refuses the change, names the word and the place, and says what to change first. This holds for all texts on this tab, for the unconfirmed claim you want to confirm, for every text of a segment, for the content pillars and who LinkedIn posts speak for, and for the sender's name, title and website. It does not hold for the texts that the system itself puts under an email (company, postal address, commercial line), because no agent writes from them. A lesson or playbook with such a word is refused too when you save or accept it. One that is already in use is not checked again when you add a word: read those in Learning.
- After a change, emails that wait or are approved are checked again, and those that no longer pass are blocked. The checks recognise figures about the company, prices, client names, certificates and awards, not every promise: read what waits.
- "Published, but not carried by the fact sheet" and "Removed, but still said elsewhere" appear when there is something to clean up. See [the answer below](#a-published-article-states-something-we-no-longer-claim-what-now).

**Data, report and content.** How many days people's details are kept: 30 for those never written to, 365 for those who never answered or objected, 730 for those who answered; the agents' work records are emptied after 90. The public privacy notice states all four, so tell the developer if you change one; the panel warns while the two differ. Erased details cannot be recovered. "Morning report": hour, email on or off, recipients (empty means those who receive website messages). "Content plan": articles and posts per week, and who LinkedIn posts speak for. "Content pillars": the subject areas, each with a name of its own.

**Health.** Whether each required and optional part is in place, with the scheduler and what runs next. "Required": database, Claude, scheduler, unsubscribe links, mailboxes, sender's details. "Optional": LinkedIn, email to the team, email finder. A developer adds what is missing; a change takes effect when the site is next deployed. A part marked as configured has been filled in, which is not proof that the password or key works.

## 4. What only a person does

### Approving while an agent is on "Review"

Every article, lesson, playbook version and experiment of an agent on "Review" waits until a person approves it. **Messages to potential clients and answers to their replies always wait**, and the sender refuses an email that no person approved. Nothing times out into sending. Agents keep drafting while sending is off, and drafting costs money.

### Every LinkedIn post

No setting publishes a post without a person. Where the company's LinkedIn page is connected, the system posts what you approved. Nothing is ever automated on a person's own LinkedIn account. Notes to individuals are sent by you, by hand.

### Starting to send

Settings, "Operations", "Sending". Go in three stages:

1. **Off.** Agents research and write. Approved emails wait. Replies are still read once mailboxes are set up. Use this time to fill in "Sender", check "Facts", and see that "Health" is complete. Reject practice drafts; do not approve them.
2. **Dry run** ("Start a dry run"). Approved emails pass every check, are marked as sent, and reach nobody. It needs the sender's name and postal address and two secrets the developer sets (GROWTH_SECRET and CRON_SECRET), demo data cleared and the kill switch off; no mailbox. Rehearse with a test company of your own, not with prospects (the [runbook](runbook.md#stage-2-rehearsal) shows how). Anything you "answered" in a rehearsal was never received.
3. **Live** ("Go live"). The button also needs every mailbox set up for sending **and** reading, demo data cleared and the kill switch off. The box that opens lists the mailboxes with today's limits, how many approved emails and answers wait and how many can leave within 24 hours, their countries, whether named people are written to, that every email waits until a person has read and approved it, which agents are on "Auto" for their own work, and anything else to check. It also says that the panel cannot check the law. Go on only if a lawyer has answered in writing whether general mailboxes may be written to from Georgia. Read it, type "send live" and press "Send live". Any other words are refused and nothing changes.

**Emails approved and waiting start to leave**, so look at "Scheduled" first. Rehearsed emails stop counting as sent, and those people go back to where they were before the rehearsal.

Send the first live emails to mailboxes of your own; this test does not need the lawyer's answer. Before the first email to a prospect, work through the [list in compliance.md](compliance.md#10-before-sending-is-switched-on).

To stop sending, press "Switch off".

### Contacting named people

Off by default. While it is off, the system stores no names of prospects, writes only to general mailboxes such as info@, and drafts no LinkedIn notes. Someone who writes to us can still be answered.

Georgia's data protection law (article 12) may require a person's consent before direct marketing, wherever they live. Before switching it on, get your lawyer's written answer to these:

- Does article 12 apply to business contacts abroad?
- Are general company mailboxes outside it?
- Would sending from a foreign company change the answer?
- Do LinkedIn notes count?
- Has the law changed since the amendments of December 2025?

Then: Settings, "Targeting", "Contacting named people", "Switch on", type "a lawyer has confirmed this", press "Contact named people". The country table still applies. "Switch off" closes the waiting LinkedIn notes and blocks unsent emails to named people; switching on again does not bring them back.

### Stopping everything

Settings, "Operations", "Stop everything", and confirm. No agent runs, and nothing is sent or published. What is under way ends first: an answer a model is already writing, whose work is kept, the one email or post being handed over, and one round of reading mail. An article, lesson, playbook or experiment that an agent on "Auto" finishes in that moment waits for a person. Companies the scout saves in that moment are kept as usual. No morning report or alert is emailed, and the daily clean-up of old details waits. Drafts and data stay. Check that the label at the top right says "All stopped".

Incoming mail is **not read** while everything is stopped, so a "please stop" sent as a reply is not recorded until you press "Start again". The website and the unsubscribe link in our emails keep working.

If only the emails are the problem, set "Sending" to "Off" instead: replies keep arriving. If the panel cannot be reached, call the developer; the [runbook](runbook.md#to-stop-everything) has other ways.

### Also only a person

Lifting a stop on a company, saying that a message was no opt-out, erasing someone's data, answering a request about their data, and accepting a published piece that the fact sheet does not carry.

## 5. Questions and answers

### Why did nothing go out today?

Go down this list. The line under the Outreach title, its banners and Settings, "Health", answer most of it.

1. The top right says "All stopped", "Sending off" or "Dry run". If sending switched itself off, a banner says so.
2. Demo data is loaded.
3. Nothing was approved: look at "Needs approval".
4. It was not yet 08:00 to 16:00 on a working day where the recipient is. The system uses winter time for each country and one time for the whole United States, so the window can be some hours early or late by the recipient's own clock. It does not know public holidays.
5. A limit was reached: the mailbox's daily number, one email a day per company, or the gap between emails.
6. A mailbox cannot be read, so first emails and follow-ups are on hold (next question).
7. The segment is switched off, messages for the segment are paused, or an open task asks what a message means for the company: "Scheduled" shows "On hold", and the card says which.
8. The email was stopped at the last check (they unsubscribed, someone there replied, a setting changed): see "Rejected", "Blocked" or "Needs approval".
9. The mail server failed: see the banner and "Failed".
10. Something needed is missing, or the scheduler is not running.

If no new messages appear at all: the outreach agent prepares them early on working days only. It needs companies at "Qualified" or "Contacted" that reach the lowest fit score and have a mailbox it may write to. It does not write first to a company below that score: open the company and use "Prepare a message". It prepares none by itself when 10 or more wait for you, when "Messages prepared a day" is 0, when the agent is switched off, or when the daily budget is used up. It also writes nothing when the research gives no good reason to write.

### I asked for a message and none came. Why?

Look at the company's page first: it says whether the message has not started yet, is tried again after a failed try, is being prepared, waits for you, or cannot be written. Then look at Inbox, "To do". If the request ended without a message, a task there says why and what you can do.

- **Today's model budget is used up.** Your request is kept: "A message to ... was asked for. Today's model budget is used up, so it starts after 00:00 UTC. The message appears under Outreach when it is ready." That is 04:00 in Tbilisi. The messages of the timetable are not prepared until then either. You can raise the budget in Settings, "Operations".
- **The agent is busy.** Your request starts after its present work. The message then says: "The outreach agent is at work on an earlier task and starts on this after it." A request can also wait because other agents are at work. The message does not say that, but the company's page shows whether it has started.
- **The kill switch is on.** A new request is refused and nothing changes. One that was waiting already stays in the queue until somebody presses "Start again".
- **The outreach agent is switched off.** A new request is refused: "Outreach is switched off." One that was waiting already is cancelled, and a task in the Inbox tells you. Messages already written stay, and you can still approve or reject them. "Ask again" on an answer needs the inbox agent instead. While that one is off, you read "No other answer can be written: The inbox agent is switched off in Settings." in place of the button.
- **The agent found nothing true and useful to say**, or its text broke a rule. The task gives the reason. A text that a rule stopped is under Outreach, "Blocked".

### Why do first emails wait although the mailbox works?

An opt-out can arrive in any of our mailboxes. While sending is live, no first email or follow-up leaves from any mailbox while one of them cannot be read: it has no reading set up, or it was last read to the end more than 15 minutes ago. The mailbox you are looking at may be fine and another one not. A mailbox that sends but cannot be read holds them too. "Next email: On hold" and the banner name the mailbox; "Check the setup" opens Health. Nothing is lost: the emails go once every mailbox has been read. Answers to people who wrote to us still go out.

### An approved email has not gone out: where is it in the queue?

Outreach, "Scheduled". The list is in order of planned time, and "Planned for" is the earliest moment, not a promise. A follow-up to somebody who is away has a later date; see [a person who is away](#a-person-who-is-away). When several are due, answers go first, then follow-ups, then first emails, the oldest first, each only within its recipient's working hours. Each mailbox's daily limit is shared between the time zones that have emails waiting, and answers count towards it, so in a mailbox's first week a few answers can use much of the day. The message shown after approving says how many are ahead when the email cannot go the same day. "On hold" and "Why it waits:" mean a segment that is off or paused, or an open task about the company. If the row is gone, look under "Sent", "Failed", "Rejected", "Blocked" or "Needs approval": an email is checked once more just before it leaves.

### Why is this draft blocked?

"Stopped by a rule" on the card says what stops it now. "What stopped it before" gives the other reasons for which the agent was refused: see [the checks on a card](#outreach). Usual reasons:

- The address is a named person's, and contacting named people is off.
- The country allows only a general mailbox, or no unsolicited email at all.
- For the United Kingdom, the company's legal form is not on record.
- The region is switched off, the company is closed (for example won, lost or at "Meeting"), or its fit score is too low or missing and nobody asked for a message to it.
- The address or domain is on the do-not-contact list, outreach to the company or to one sharing its website address is stopped, or the address is a private free-mail one.
- The text says something about us that is not among the approved facts, names a price, is too long or too short, greets the wrong name, or has a gap left in it.

Wording problems can be repaired with "Fix and approve". Two cases need care:

- **A statement about us that is not an approved fact.** The card then says: "If this is true of Linwerk, approve it in Settings, under facts. Then come back and approve the draft." Do this only if it is true of Linwerk and you can prove it. The advice appears only when neither the research nor their record has the claim. Never add a figure of theirs to our facts.
- **A figure of theirs that reads as ours.** The reason then says that the research has it, or that it is on their record. Say it plainly of them, or leave it out. If the reason says that "the words behind it take the figure for us as well", change the words after the figure, such as "and so do we".

"Ask again" has the message written anew where that is allowed. Without research there is only "Research and write it again". Problems with the recipient cannot be repaired by changing the text: press "Discard".

### How do I stop writing to a company?

Pipeline, open the company. "Stop outreach" and "Never contact" are under "Leave them alone".

- "Stop outreach" if it should pause. You can "Lift the stop" later. An answer to someone who wrote to us still goes out.
- "Never contact" if nothing may be sent again. You are asked "Whose decision is it?". "They asked us to stop" is permanent and also stops every other record of the same company, such as its parent.
- "Stop contacting", beside one person or mailbox, for that address alone. If you say they asked, the whole company is stopped.
- If the deal is simply over, "Mark lost".

For an address or domain that is not in the list: Pipeline, "Do not contact", "Add to the list". If someone asks by phone or in your own mailbox, do this yourself and choose "They asked us to stop". An email already gone cannot be called back.

If someone asks by reply or through the unsubscribe link, the system does it itself. An opt-out stops the whole company, not only the address, until a person lifts that stop on the company's page. Think before lifting it: their colleagues may see the next email as ignoring a no.

### A reply was read as an opt-out by mistake: what now?

Inbox, "Replies", open the message. Under "Correct the reading" press "This was no opt-out", type "this was no opt-out" and press "Take them off the list". Do this only if the message cannot be understood as "do not write to me" in any words.

The address comes off the do-not-contact list, the person counts as interested, and the message goes to "To do" for a person to answer. Nothing is sent, and no follow-ups start again. The stop on the company is lifted if it came from this message alone; otherwise the message says that it stays.

If the message came from somebody we do not know who only named them, the button is offered whatever the words. Otherwise it is not offered when the message only says to stop, is about their data or a complaint, or when there is more on record than this message (for example a click on the unsubscribe link, a second message, or somebody here was told). The panel then says "The opt-out stands:" and why. Leave it so.

### Why does this company say a related company asked us to stop?

Two records can share a website address: the same domain, or one above or below it (a subsidiary's address under the parent's, for instance). A stop on one holds for the others, so the banner on the page reads "Outreach to ... is stopped" or "... is on the do-not-contact list", with the other record's domain, and why it was stopped. Nobody at this company is written to, and it cannot be qualified or researched.

Press "Open ..." to see the other company. If the stop there is one that may be lifted, "Lift the stop" on that page ends it for both. A request on the do-not-contact list cannot be taken back. The banner shows the note that was made with the entry.

### Why was my correction refused as out of date?

Somebody else, or an agent, changed the same thing after you opened the page, so your change was built on old values. Nothing was saved. The messages are of this kind: "This company has changed in the meantime. Look again.", "These settings were changed after you opened this page", "The text or the address has changed since this page was loaded", "Something about this person has changed since this page was loaded, so the wait was not ended. Look again.", or "Version ... came into force while you were writing". Reload or read the values now shown, decide again, and save.

"Add a company" can refuse for a related reason: the website is on record already with a stricter country or legal form. The refusal names both. If the record is wrong, correct it on the company's page under "Correct the country or the legal form".

### A published article states something we no longer claim: what now?

Taking a claim off the fact sheet takes nothing down. Published articles and posts that say it are listed under Settings, "Facts", "Published, but not carried by the fact sheet", counted on Overview as "Published pieces to look at again", and marked on the piece itself.

- An article: open it, "Unpublish", "Edit", then approve it again.
- A LinkedIn post: change or delete it on LinkedIn, then press "Accept" in the panel.
- "Accept" leaves the text as it is. Use it only when what it says is true and you can prove it. You are asked again if the text or the claim changes.

The search covers pieces published through the panel, and it can miss a very different wording. Articles that are part of the website's code and the pages of the website are not searched: ask the developer. "Removed, but still said elsewhere" lists places in your own settings, such as an offer, that still say it.

### Sending switched itself off. What now?

Too many of the last seven days' emails bounced: more than the bounce limit (3%), once at least 20 had gone. With 20 to 33 emails in a week, a single bounce is enough. First find out why the addresses were bad: Outreach, "Sent", filter "Result". Then go live again. The box says that doing so means you accept the bounces so far; the limit then counts only emails sent afterwards. Approved emails have waited.

### A mailbox does not work. What do we do?

Read the reason in the banner on Outreach and give it to the developer. The system tries the mailbox again after 15 minutes, then less often, at most every four hours. The banner goes when an email has really left the mailbox again. While a mailbox cannot be read, read it yourself: an opt-out may be in it. Add any such address under "Do not contact".

### We got an email about trouble. What is it?

If the morning report is sent by email and email to the team is set up, the same people are told, at most once a day for each kind, when: no round of work was completed for over an hour; sending switched itself off; a mailbox has not worked for half an hour, or first emails are held because mail is unread; or the last three jobs of the agents failed. A scheduler that never calls cannot send this: the panel shows it on Overview.

### How do I ask what happened last week?

Reports, "Ask the chief of staff": write, for example, "What happened last week: emails sent, replies, meetings and cost?" and press "Ask". For figures alone, use "7 days" or "30 days" on Overview. Each morning's report is kept in the list below the question box.

### Where do I see what it cost?

- Overview: "Model spend" for the period, and under it what was spent today against the budget.
- Agents: each card's last seven days; on an agent's page, "Model spend per day" for 30 days and the cost of every run.
- Each morning report: "Model spend" for the day before.

These figures are the model's cost as the system calculates it from its price list. The provider's invoice is what you pay. Hosting, mailboxes and other services are not in them. The budget is set in Settings, "Operations".

### Something was approved or published by mistake. Can I undo it?

- Approved email, not gone: "Scheduled", "Do not send".
- Rejected message: it stays rejected. Ask for a new one on the company's page.
- Sent email: no. Write to the person yourself.
- Published article: open it, "Unpublish".
- LinkedIn post: delete it on LinkedIn.
- Accepted lesson or playbook: retire the lesson, or activate the earlier playbook version.
- Kill switch or sending: press the other button.
- Rejected or archived content: open it and bring it back.
- A closed task: "Done", "Open again".
- Won, lost or not a fit: "Put back".
- A stop on a company: "Lift the stop".
- Do-not-contact entry: "Remove", for our own decisions and bounces only.
- Erased personal details: no.

### Someone asks us to delete their data. What do we do?

Look in two places. The erasure in one leaves the other's records alone, so do both:

1. **Pipeline,** if we may have written to them. The steps are below.
2. **Website messages,** if they may have used a form on the website. Search their whole email address and press "Erase everything from this address". If they asked for a copy too, export it first.

In Pipeline, open the company, and press "Erase details" beside the person or mailbox (the same button is on a task about their data). Type "erase" and press "Erase for good". Leave "Never write to them again" on: it keeps the address on the do-not-contact list and nothing else, and stops writing to their company until a person lifts that stop. Switch it off only when they want none of this.

This removes their name, address, profile and messages from the growth system, also from the agents' notes. The search for the name can miss some last names with small words in front, such as "Jan in 't Veld" or "Berg, van der, Jan". The panel does not tell you. If the last name has such small words, ask the developer to search the stored texts for it as well. Neither erasure reaches your mail accounts or database backups: delete their mail yourself and tell the developer. If the person is not on record, the research on a company can still name them, for example when a news page quoted them. The panel cannot remove that, so ask the developer to search for the name. The founder decides and answers, within the date on the task; the website promises an answer within 30 days.

### The panel names something like CRON_SECRET. Who does that?

Words in capitals (GROWTH_SECRET, CRON_SECRET, OUTREACH_MAILBOXES, ANTHROPIC_API_KEY and the like) are settings of the server. Owners cannot set them in the panel. Whoever set up the system sets them in the hosting project (Vercel) and deploys the site again. Send that person the line as the panel shows it.
