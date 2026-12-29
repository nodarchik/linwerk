# How we reach clients

Written 23 December 2026. Brought in line with the software on 25 December, and again on 28 and 29 December, after the way we write to companies changed. This is the operating plan for outreach. The reasons behind it are in the [growth strategy](strategy.md). The full legal detail and the open decisions are in [the rules by country](compliance.md). How the developer sets the system up is in the [runbook](runbook.md).

## Summary

- **Nothing is sent until the checklist below is complete.** The first item is a written answer from a Georgian lawyer on whether the company may email business contacts abroad without consent.
- **Start with one mailbox and one region:** the US from 1 February 2027. Then add one region at a time, each once its paperwork is done: the UK on 1 March, the EU on 15 March, and the Gulf region on 22 March. The founder decides on each, and the sales lead switches it on in Settings, Targeting.
- **At first we write only to general mailboxes such as info@.** The switch for named contacts is off, so the system stores no person and greets nobody by name. If the lawyer's answer allows it, the founder switches it on, and from then on the system also finds and writes to people by name in the US, the UK, Ireland, France and Finland. [What changes then](#what-the-switch-for-named-contacts-changes) is set out below.
- **We no longer send in volume.** The first version of this plan was for cold email: many similar emails and a target for each day. The owner gave that up. Now each message is prepared for one company, after research on that company, and the owner sees it before anything is sent.
- **Research comes first, then one message.** The scout proposes a company or the owner picks one. The outreach agent researches it and prepares one message. The sales lead reads the research and the message together and decides. [How a message is prepared](#how-a-message-is-prepared) has the steps.
- **A few messages a day.** The timetable prepares three on each working day as shipped, five at most, and none if the setting is 0. The owner can ask for one at any time. When ten messages wait for a decision, the timetable prepares no more.
- **Nothing leaves without a person.** The sales lead approves every email, follow-up and answer, one at a time. No setting changes that.
- **Each address gets at most three emails.** A follow-up is written only when there is something new to say, so many people will get only one. A reply stops the follow-ups at once, and an opt-out stops the whole company.
- **In countries where email needs consent,** a person sends a short LinkedIn note by hand, or we go through an introduction.
- **Interested people hear from a person on the same working day.**
- **The system pauses itself when more than 3% of the last week's emails bounce,** but only once at least 20 have gone out in that week. At a few messages a day that number is rarely reached, so the sales lead looks at every bounce. The other stop rules in this plan depend on a person too.
- **There is no forecast of replies.** Nobody knows yet what these messages bring, how long they take to read or what they cost. The first weeks [measure it](#what-to-measure-in-the-first-weeks).

Roles: the **founder** and the **sales lead** may be the same person. The **developer** maintains the growth system. "Panel" means the admin panel at `/admin`. "Settings, Targeting" means the Targeting tab of its Settings page (`/admin/settings`).

**Evidence and its limits.** Most sources were read as search extracts, not in full. Advice on domains, mailboxes and warm-up is vendor convention, not tested fact. No benchmark was found for hand-sent LinkedIn notes or for software agencies as senders. "Assumption:" marks our own judgement. What this plan says about the software was read in its code on 25 December 2026, and the parts about outreach on 28 and 29 December. The software has not yet run against a real model, mailbox or LinkedIn account, and its schedule has not yet run on the hosting. No law was read in full by a lawyer for this plan, and it is not legal advice.

## How a message is prepared

1. **A company is chosen.** The scout finds companies and gives each a score, and the timetable takes the one with the highest score first. Or the owner picks one: open the company in Pipeline and use "Prepare a message". You choose who it should go to, and you can say what you want to say (up to 1,000 characters). The agent builds the message around that.
2. **The agent does the research.** It opens the company's website and other public pages. It writes down what they do, what happened lately, why we fit, which angle to take, and what it could not find out. It works on one company at a time.
3. **The code checks the research.** Each finding needs a quotation from a page. The agent must have opened that page in the same run, and the code looks for the quotation in it. A finding whose quotation is not on the page is refused. Where possible, the whole sentence of the page is kept with the finding, so that you can read it. Where the rest of the sentence may name a person, only the quotation is kept, and the card sends you to the page for the rest. This happens often. If the code could not read the page, or the page does not name the company, the finding is marked for you.
4. **The agent prepares one message,** from this research and the scout's record. Without research from the same run, no message can be stored. The code checks the wording. A second model then reads the email, if the code has not refused it.
5. **You see both together** in Outreach (`/admin/outreach`), view "Needs approval": first the research with its pages, then the message. You approve, edit, reject or ask again. [How to approve a draft](#how-to-approve-a-draft) has the steps.
6. **Only then can it leave,** at the next free moment in the recipient's working hours. The part of the software that sends refuses every email that no person has approved.
7. **A follow-up starts again at step 2.** It needs a new reason: something the research found that is new since the last email, or something in the conversation. Without one, none is written. It is a draft that waits for you, like the first.
8. **When somebody answers,** the inbox agent drafts an answer and it waits for you too. You see the latest research on the company next to it, when there is some. No new research is done for an answer. No second model reads an answer, so read it with more care.
9. **LinkedIn notes** are prepared in the same way, with research, and a person sends them by hand. No second model reads a note either: only the checks in code do, so read it with more care. There are none while named contacts are off.

**Research alone.** "Research this company", also on the company's page, does step 2 and writes nothing. It costs one run of the agent. It can take a few minutes, or longer while the agents are busy or the day's model budget is used up.

**What a request can and cannot do.** If you ask for a message, it is prepared even when the company is below the fit score and even when ten messages wait. Every other rule holds: the country, the switch for named contacts, the do-not-contact list, a stopped company, the limit of people per company. Nothing is prepared either when the region or the segment is switched off, when the company is marked "Meeting", "Won", "Lost" or "Not a fit", or while a to-do in Inbox still asks what a message means for the company. The company's page shows the reason. When the day's model budget is used up, your request waits and starts after 04:00 Tbilisi time (the panel says 00:00 UTC). While the kill switch is on or the agent is switched off, the buttons are still there, but the request is refused and you are told why. If no message can be prepared, a to-do in Inbox tells you why ("No message was prepared for …").

**What the checks cannot do.** The code proves that a quotation stands on a page. It does not prove that the quotation means what the agent says it means. For example, a company that is only working towards a certificate can be noted as certified. So the card shows under each fact what the page says: compare the two, and open the page where the sentence goes on. A page about another company with the same name can pass, above all when the name is an ordinary word. A date on a page may be the day's date and not the date of the news. The other way round, a date that is right can be missing, because the check leaves out a date it doubts. So open the page behind the main finding before you approve.

**The law has not changed.** An email that is researched and written for one company can still be unsolicited commercial email in law. The country rules, the switch for named contacts, the opt-out and the sender's details apply to it in full, and so does every item of the checklist below.

## Before the first email

The first item below comes before everything else, because without it nobody can approve a draft.

| Done | Item                                                                              | Owner     | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---- | --------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | The admin panel is deployed, and the founder and the sales lead can sign in       | Developer | Before 4 January. Automatic browser tests open the screens with demo data, and nobody has used them with real data. This plan uses Outreach (`/admin/outreach`), Inbox (`/admin/inbox`), Pipeline (`/admin/pipeline`), Content (`/admin/content`), Learning (`/admin/learning`), Reports (`/admin/reports`) and Settings (`/admin/settings`). There is one shared password, plus an authenticator code when that is switched on. The Activity log ties an action to a sign-in, not to a person, so the system does not record who approved an email. If the panel is late, the plan moves with it |
| [ ]  | Starting settings: only the two live segments and the US region on, the scout off | Developer | In week 1. As shipped the kill switch is on, and all five segments, four regions and every agent are on behind it. In Settings the developer first closes the segments and regions that wait (Targeting) and switches the scout off (Agents). Only then is the kill switch released                                                                                                                                                                                                                                                                                                               |

### Legal

Who writes, checks and publishes each document is set out once, in [the rules by country](compliance.md#who-owns-the-paperwork). This table follows it.

| Done | Item                                                                        | Owner                                             | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---- | --------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | Written answer from a Georgian lawyer                                       | Founder                                           | Article 12 of the [data protection law](https://pdps.ge/files/content/LAW%20OF%20GEORGIA%20ON%20PERSONAL%20DATA%20PROTECTION_en_1711020422.pdf) requires consent for direct marketing to a person, even at a public address. Ask four things: does it cover business contacts abroad; are general mailboxes such as info@ outside it; would sending from a foreign entity change the answer; does it cover LinkedIn notes and messages to past clients                                                                                                                  |
| [ ]  | The switch for named contacts (`namedContacts`) matches the lawyer's answer | Founder                                           | It is off by default. Turn it on only if the lawyer says that people abroad may be written to by name: Settings, Targeting, "Contacting named people". The panel asks you to type "a lawyer has confirmed this". Once the switch is on, the scout goes back to researched companies by itself, in turns with its search for new ones. For one that should not wait, press ["Research again"](runbook.md#research-a-company-again). The switch does not open LinkedIn to the agents: the code lets none of them open a page there ([LinkedIn](compliance.md#8-linkedin)) |
| [ ]  | Country table matches the legal advice                                      | Developer                                         | See [the channel for each country](#the-channel-for-each-country). Settings, Targeting shows the rules, but only the developer can change them, in the code                                                                                                                                                                                                                                                                                                                                                                                                             |
| [ ]  | Privacy notice for prospects                                                | Founder checks, lawyer reads, developer publishes | By 22 January, and in any case before the scout records anyone in the UK. Emails to the EEA, Switzerland and the UK link to the page `/privacy/prospects`, which was drafted on 23 December and corrected on 24, 25 and 28 December. The founder checks that every sentence is true, and the lawyer reads it. See [the points to check](compliance.md#7-the-privacy-notice-for-prospects)                                                                                                                                                                               |
| [ ]  | Balancing test for named contacts in the UK and the EU                      | Founder writes, lawyer reviews                    | By 22 January. [The ICO asks for one in all cases, business contacts included](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/sending-direct-marketing-choosing-your-lawful-basis/)                                                                                                                                                                                                                                                                                                                                    |
| [ ]  | Decision on EU and UK representatives                                       | Founder, on the lawyer's advice                   | [A regular programme is hard to call occasional](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_3_2018_territorial_scope_after_public_consultation_en_1.pdf), so expect to need them. This holds up the UK (1 March) and the EU (15 March), not the US                                                                                                                                                                                                                                                                                   |
| [ ]  | A route for UK data complaints and privacy requests                         | Founder                                           | Before 1 March. Since June 2026, [complaints must be acknowledged within 30 days](https://www.lexology.com/library/detail.aspx?g=ed4d8c5a-913d-4c4e-9f3d-090155164aa9)                                                                                                                                                                                                                                                                                                                                                                                                  |
| [ ]  | Opinion on AI disclosure                                                    | Lawyer                                            | Is an AI draft that a named person reads, can edit and approves outside the [EU duty to disclose AI](https://eur-lex.europa.eu/eli/C/2026/6005/oj)? No official example covers this case                                                                                                                                                                                                                                                                                                                                                                                |

### Domain and mailboxes

| Done | Item                                    | Owner                                                                         | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | --------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | Outreach domain                         | Developer                                                                     | A separate domain that openly carries the company's name and redirects to the website. Vendors [recommend a separate domain](https://help.instantly.ai/en/articles/16034903-deliverability-guide) to protect the main one (low confidence that it helps). Do not choose a name meant to be mistaken for something else                                                                                                                                                                 |
| [ ]  | Mailbox provider                        | Founder reads the terms and accepts the risk in writing, developer sets it up | By 15 January, by the [rule below](#choosing-the-mailbox-provider). The system signs in with a password over SMTP and IMAP, which rules out [Microsoft 365](runbook.md#which-mailbox-providers-work). [Google Workspace](https://workspace.google.com/terms/use_policy/) works with an app password but bans unsolicited mass email. The research did not find a provider that clearly allows unsolicited business email. Never use the account that holds the company's everyday mail |
| [ ]  | One mailbox in the sender's real name   | Developer                                                                     | The address, the password and the SMTP and IMAP servers go in the `OUTREACH_MAILBOXES` environment variable. The panel refuses to go live with a mailbox that has no IMAP, because replies could not be read. Set `GROWTH_SECRET` and `CRON_SECRET` too, each with at least 16 characters: unsubscribe links cannot be signed without the first, and the scheduler cannot call without the second ([runbook](runbook.md#step-4-the-mailbox))                                           |
| [ ]  | SPF, DKIM and DMARC                     | Developer                                                                     | Publish all three, with DMARC at `p=none` to begin with and the From domain aligned. The [Gmail](https://support.google.com/mail/answer/81126?hl=en) and [Yahoo](https://senders.yahooinc.com/best-practices/) rules are for personal mailboxes and mostly for bulk senders, but meeting them costs little                                                                                                                                                                             |
| [ ]  | MX records                              | Developer                                                                     | Replies and bounces must reach the mailbox, or the system cannot stop the follow-ups to somebody who has answered                                                                                                                                                                                                                                                                                                                                                                      |
| [ ]  | Unsubscribe page on the outreach domain | Developer                                                                     | Add the domain to the Vercel project, [check it](runbook.md#step-3-the-outreach-domain-and-its-dns-records), and enter it in Settings, Operations, "Address the unsubscribe links point to" (`publicBaseUrl`). Until then the links point to the main website                                                                                                                                                                                                                          |
| [ ]  | Two weeks of ordinary use               | Sales lead                                                                    | Write to colleagues and partners from the new mailbox and get answers. One vendor advises [at least two weeks before campaigns](https://instantly.ai/blog/cold-email/) (low confidence). That advice is for senders of volume. We send few emails, but a new mailbox still benefits from some ordinary mail first. Do not buy an automated warm-up service                                                                                                                             |

#### Choosing the mailbox provider

The research did not find a provider that clearly allows unsolicited business email, so this is a decision about risk. We send few emails, and each is written for one company. They are still unsolicited, so read the terms as if they were written for us.

1. **Check three.** Google Workspace, and two ordinary business mailbox hosts that the developer proposes and that allow sign-in with a password over SMTP and IMAP. Microsoft 365 is out: the system signs in with a password only, and Microsoft has reportedly switched that off for reading mail ([runbook](runbook.md#which-mailbox-providers-work)). An older [Microsoft policy](https://www.microsoft.com/en-us/microsoft-365/legal/docid12) also bans unsolicited commercial email (low confidence that it is current). Rule out the transactional services as well: all five that were checked [forbid it](research.md#what-the-providers-contracts-allow).
2. **Find the clause.** Open the acceptable use policy on the live page and search for "unsolicited". Note whether the ban covers only bulk or mass email, or any unsolicited commercial email.
3. **Decide.**
   - If the ban covers any unsolicited commercial email, whatever the volume, do not use that provider.
   - If it covers only bulk or mass email, or says nothing, the provider can be used. Prefer the one with the narrowest ban.
4. **Accept the risk in writing.** The founder saves a copy of the clause with the date and one sentence: "We send a few individual business emails a day from this account to companies that have not asked for them, and we accept that the provider may close it without notice."
5. **If none of the three is acceptable, send no first emails.** Work through referrals and partners only. Do not hide the use from a provider.

### Identity and proof

| Done | Item                               | Owner                                                          | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---- | ---------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | Sender's name and title            | Founder                                                        | Settings, Sender. A real person who appears on the website, approves the emails and answers the replies. The system refuses to send while the name is empty                                                                                                                                                                                                                                                                                   |
| [ ]  | Postal address                     | Founder                                                        | Settings, Sender. A street address or a registered PO box. [US law requires it in every email](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business). The system refuses to send without it                                                                                                                                                                                                                 |
| [ ]  | Calendar link                      | Sales lead                                                     | Settings, Facts, "Booking link". It is empty by default. It is for people who have already answered, and is never in a first email or a follow-up                                                                                                                                                                                                                                                                                             |
| [ ]  | Approved claims checked            | Founder                                                        | Settings, Facts. Can we send matched CVs in two business days, start in two weeks, quote in two business days and deliver an audit report in two weeks? Remove what we cannot do. The agents may use every claim on that list. When a claim is changed or removed, the panel names the places that still say it, but it does not search the articles built into the website or the site's own pages ([known limits](runbook.md#known-limits)) |
| [x]  | Unconfirmed claims off the website | Done by the developer; the founder reads the list by 8 January | Headcount, client names, certifications, awards and the rest of the list "Unconfirmed claims" in Settings, Facts were taken off the website in December 2026. Press "Confirm" only with proof. Other statements that nobody has approved are [still there](marketing.md#statements-still-on-the-website) and are part of the gate                                                                                                             |
| [ ]  | Written trial terms                | Founder, with the lawyer                                       | By 22 January. See [the trial](#3-the-trial)                                                                                                                                                                                                                                                                                                                                                                                                  |
| [ ]  | Two references                     | Founder                                                        | Agreed by 29 January. An interested buyer will ask for one early. If fewer than five past clients would take a call, use the [fallback](strategy.md#proof-to-assemble-in-order)                                                                                                                                                                                                                                                               |
| [ ]  | One case study                     | Founder                                                        | By 5 March. It does not hold up the first email. Until it exists, say so when a buyer asks                                                                                                                                                                                                                                                                                                                                                    |
| [ ]  | Do-not-contact list                | Sales lead                                                     | Pipeline, view "Do not contact". Filled before the live test on 28 January. Add the domains of clients, past clients and partners, and of anyone who has asked not to be contacted, one entry at a time. A domain covers every address at it. The founder writes to those people personally                                                                                                                                                   |
| [ ]  | Report recipients                  | Sales lead                                                     | Settings, "Data, report and content": the owners' addresses, so that the morning report arrives by email. While the field is empty, it goes to the people who receive the website's messages                                                                                                                                                                                                                                                  |

### Rehearsal

1. **Leave sending "Off"** (Settings, Operations). Outreach prepares practice messages from the time the scout has scored the first companies in week 3. Week 4 (25 to 29 January) is for reading them.
2. **Expect practice messages to general mailboxes** while the lawyer has not answered, because the system then records nobody by name. The sales lead reads each one with its research in Outreach, view "Needs approval", times it and writes the time down. The average replaces the open figure under [How to approve a draft](#how-to-approve-a-draft).
3. **Do not expect many.** The timetable prepares three on a working day, and it stops when ten wait for a decision. Ten is enough for this practice. If you want to see a certain company, use "Prepare a message" on its page. That works at ten too.
4. **Try the other ways to decide.** Reject a message that is wrong, with the real reason: the coach learns from it, and the agent treats the reason as a correction and may prepare a new message for the same company. Use "Ask again" on one, once with new research and once with the same research. Do not use "Edit" in the practice: its button "Approve this text" also approves the email.
5. **On 29 January, after 08:00, reject all that still wait.** By then the day's messages are ready, and the next ones come on Monday. In Outreach use "Select all on this page", then "Reject selected", with the reason "Practice only. Nothing wrong with this draft." Do not approve them: an approved email waits while sending is off, and goes out as soon as sending is switched on. One approved by mistake can be cancelled in Outreach, view "Scheduled". If the coach draws a lesson from these rejections, reject the lesson in Learning, tab "Lessons".
6. **You do not need the "Dry run" mode for this.** It takes approved emails through every step except the delivery. When sending goes live, the system cancels the rehearsed emails and puts people back where they were. That reset has never run for real, so it is tried with a [test company](runbook.md#stage-2-rehearsal), not with real prospects.
7. **By 28 January, when the mailbox is ready, send a real test to our own mailboxes.** The sales lead adds the test companies in Pipeline ("Add a company", then "Add a mailbox" on its page) and asks for a message on each page with "Prepare a message" ([runbook](runbook.md#stage-3-live-to-yourselves)). The test emails leave between 17:00 and 01:00 Tbilisi time on a working day, because the test companies count as American. They must be general mailboxes on domains of our own, such as info@, because free-mail addresses are always refused and personal ones while the switch is off. Before that, the sales lead checks that Outreach, view "Scheduled", is empty. The founder sets sending to "Live" for the test, and back to "Off" afterwards. The sales lead checks the footer and the unsubscribe link, and answers one of them: the answer must appear in Inbox within about ten minutes. The test starts the clock of the mailbox's daily limit, so the developer resets the clock afterwards.
8. **The sales lead makes two edits to the playbooks before 1 February,** in Learning, tab "Playbooks", with "Edit by hand" and "Save and activate". In the outreach playbook, keep the opening variants `fact-first` and `problem-first` and remove `question-first`. In the scout playbook, add "Prefer US companies in the Eastern time zone." Each agent gets its first playbook on the first scheduled run, so there is nothing to edit before that.
9. **After the gate, on 1 February, the founder sets sending to "Live"** in Settings, Operations. The box says that the panel cannot check the law, and asks you to type "send live". It refuses while the sender's name or postal address, a mailbox with IMAP, `GROWTH_SECRET` or `CRON_SECRET` is missing, while demo data is loaded, and while the kill switch is on. The first live email of a mailbox starts the clock of its [daily limit](#limits-in-the-code).

## Who we contact

### The signals the scout looks for

| Segment                                    | Company                                                                                                                                                                           | Signals                                                                                                                                                                                         | Order                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Funded scale-ups hiring engineers          | Venture-backed product companies, about 30 to 500 staff                                                                                                                           | Funding in the last 6 months; three or more engineering roles open, or one open for over 30 days; a new CTO or VP Engineering in the last 90 days; a launch date, migration or new product line | Now                                                       |
| Agencies short of capacity                 | Digital agencies, studios and IT consultancies, 20 to 300 staff                                                                                                                   | A new client or framework win; open roles for contractors; case studies in our stack                                                                                                            | Now                                                       |
| Teams shipping AI features                 | Software companies and enterprises that have promised an AI feature                                                                                                               | An AI feature announced or in beta; open ML, LLM or AI roles; a leader writing about evaluation, cost or reliability                                                                            | Week 8, if we have an AI proof                            |
| Gulf companies in digital programmes       | Companies in the United Arab Emirates and Bahrain, at their general mailbox. In Saudi Arabia and Qatar no first email is allowed, only a LinkedIn note once named contacts are on | A new platform, app or licence; funding or expansion in the Gulf; engineering roles open for weeks                                                                                              | Introductions from week 10; the segment opens on 22 March |
| Mid-market companies replacing old systems | Established companies, 200 to 2,000 staff                                                                                                                                         | A public transformation, ERP, e-commerce or cloud programme; a new CIO or Head of Digital; job posts that mention legacy systems or migration                                                   | After two references are confirmed                        |

The segments are switched on and off, and their texts edited, in Settings, Targeting. The Gulf segment's text says that only the UAE and Bahrain may be emailed, and the scout is told in each run which countries are open.

Every signal the scout saves has the address of the page that reports it. The starter list was made by hand: five of its 84 signals have no address, so the scout has to find the page or another signal. The outreach agent may use only what is in that record and what its own research found on the pages it opened.

The scout leaves out recruiters, competing outsourcing firms, public bodies that buy only by tender, gambling, adult content, weapons and token speculation.

### The fit score

| Score     | Meaning                                                                                                                                                                                                        | What happens                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 80 to 100 | A dated signal from the last three months, the right size, a stack or problem we work in, and a need whose owner we can name by role. With named contacts on, the scout looks for a decision-maker it can name | First in line for a message                                                       |
| 65 to 79  | The profile fits, but the signal is older, indirect or the only one                                                                                                                                            | In line after the first group                                                     |
| Below 65  | Not worth contacting                                                                                                                                                                                           | Kept on record. No message is prepared by itself. The owner can still ask for one |

The limit of 65 is "Lowest fit score" in Settings, Targeting. The score is the scout's own judgement, by this scale. It decides who comes first. It is not a rule about who may be written to, so a person can ask for a message to a company below it.

Each Monday the sales lead opens ten new records in Pipeline and checks three things: is the signal real, is it about this company, and does the company's own website show the general mailbox. The company page links each signal to its source, and it shows the latest research with its pages once the outreach agent has done some. Where the address was found is shown with each draft in Outreach ("Where the address was found"), not on the company page. With named contacts on, the third question is whether the person is still in the job. If more than two of the ten are wrong, stop approving first emails until the cause is known.

### The people

**While named contacts are off, nobody in this table is written to by name.** The email goes to the company's general mailbox and asks the reader to pass it on to whoever holds the role. The scout records no name, title or profile. With named contacts on, these are the people the scout looks for.

| Segment          | Write to                                                                   |
| ---------------- | -------------------------------------------------------------------------- |
| Funded scale-ups | CTO, VP Engineering, Head of Engineering, Engineering Director, Co-founder |
| Agencies         | Managing Director, CEO, Delivery Director, Head of Delivery, CTO, COO      |
| AI features      | CTO, CPO, Head of AI, Head of Data, VP Engineering                         |
| Gulf             | CTO, Chief Digital Officer, Head of IT, Head of Engineering, Founder       |
| Mid-market       | CIO, CTO, IT Director, Head of Digital, Chief Digital Officer, COO         |

- **At most two addresses per company** ("People per company" in Settings, Targeting). A LinkedIn note and a message that still waits for your decision count too. While named contacts are off, there is usually only one address, the general mailbox. When two people are written to, the second message must build on a different fact, because colleagues talk to each other. The software refuses it when most of what it says about them was in the first; the offer and the closing question may be the same.
- **Relevance to the job is a legal condition in several countries,** as well as good manners. An engineering offer to a CTO fits. The same offer to a finance or HR manager does not.
- **Addresses come from public pages.** The scout may not guess one from a pattern. A company that publishes only a form is saved without an address, and nothing can be sent to it.
- **The optional Hunter lookup** runs only if named contacts are on and `HUNTER_API_KEY` is set. Some Hunter addresses are [generated from a domain's pattern](https://hunter.io/transparency/our-data), and [France allows deduced addresses only with safeguards](https://www.cnil.fr/fr/reconstitution-adresses-professionnelles-quel-cadre) that we have not built. So the software uses an address only if Hunter names the public page where it was seen. Leave the key unset until the founder has decided on it ([D19](compliance.md#still-open)).

## The channel for each country

These tables were read from `src/lib/growth/compliance-rules.ts` on 23 December 2026 and compared with it again on 24 December. A person approves every email in every country, and no setting changes that. "Special care" means that the country's own rule asks for a person's judgement on each email, so read the last column before you approve one.

The last column says what the approver has to do. Settings, Targeting shows the same rules, and nobody can change them there. The table was corrected on 23 December after a legal re-check, and the reasons are in [the rules by country](compliance.md#2-the-table-the-software-enforces).

### What the switch for named contacts changes

The switch is "Contacting named people" in Settings, Targeting. It is off by default.

|                                                      | Off, as now                                              | On, after the lawyer's written yes                                                                                                                             |
| ---------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What the scout stores                                | The company's general mailbox. No name, title or profile | Also people by name, with title, published address and LinkedIn link                                                                                           |
| Email in the five countries of the first table below | General mailbox only                                     | General mailbox, or a named person                                                                                                                             |
| Email in the countries of the second table           | General mailbox only                                     | The same                                                                                                                                                       |
| Email in the countries of the third table            | None                                                     | None                                                                                                                                                           |
| How the email opens                                  | "Hello,", names nobody, and asks to have it passed on    | By first name, when it goes to a person                                                                                                                        |
| LinkedIn notes                                       | The system drafts none                                   | It prepares some, about one in three first messages at most. A person sends them by hand                                                                       |
| Companies already researched                         | Nothing to do                                            | The scout goes back to them by itself, each once in 30 days at most. ["Research again"](runbook.md#research-a-company-again) on a company's page puts it first |

If the switch is turned off again, unsent emails to named people move to the view "Blocked" at once, and waiting LinkedIn notes are closed. The people already stored stay until their period is over.

### Email to a named person

**Only once named contacts are on. Until then, general mailboxes only, in these countries too.**

| Country        | Special care | What to do now                                                                                                                                                                                                                                                                                  |
| -------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| United States  | No           | Go first. [No prior consent needed](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business). Never use a misleading subject                                                                                                                                     |
| United Kingdom | No           | [Companies, LLPs and public bodies only](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/). The code refuses the email unless the company's legal form is on record with the page that states it. Open that page |
| Ireland        | Yes          | The message must [relate only to the person's work](https://www.dataprotection.ie/sites/default/files/uploads/2018-11/SI336of2011.pdf)                                                                                                                                                          |
| France         | Yes          | It must [relate to the job, name the source and offer an easy way to object](https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel)                                                                                                            |
| Finland        | Yes          | Check that the offer is [linked to what the person does](https://www.tietosuoja.fi/en/information-and-instructions/direct-marketing/)                                                                                                                                                           |

### Email to a published general mailbox only

All of these need special care, whether named contacts are on or off. Named people in these countries can only get a [LinkedIn note sent by hand](#linkedin-notes-and-the-shared-quota).

| Country                                                                      | What to know                                                                                                                                                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sweden                                                                       | Whether a named work address counts as a person's is [unsettled](https://lawgent.se/a-mailing-list-you-bought-is-not-consent/), so the code uses the stricter reading      |
| Belgium                                                                      | [Impersonal addresses of companies are exempt from consent](https://economie.fgov.be/fr/themes/line/commerce-electronique/spam/questions-frequemment-posees)               |
| Norway                                                                       | [Consent is needed for people](https://www.forbrukertilsynet.no/lov-og-rett/veiledninger-og-retningslinjer/forbrukertilsynets-veiledning-markedsforing-via-e-post-sms-o-l) |
| United Arab Emirates                                                         | Send in small numbers. The [rules are unsettled](https://www.dlapiperdataprotection.com/index.html?t=electronic-marketing&c=AE) (low confidence)                           |
| Bahrain                                                                      | The law gives a [right to object](https://www.pdp.gov.bh/en/regulations.html)                                                                                              |
| Croatia, Estonia, Hungary, Latvia, Lithuania, Luxembourg, Slovakia, Slovenia | The code uses its EU default. Acceptable for now, on weaker evidence                                                                                                       |
| Canada                                                                       | The region is off by default, so nothing is sent                                                                                                                           |

### No email: a LinkedIn note or an introduction

| Country                                                                     | Note                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Germany                                                                     | No LinkedIn notes either, until the lawyer agrees. A German appeal court treated [LinkedIn messages as email that needs consent](https://medien-internet-und-recht.de/volltext.php?mir_dok_id=3302). If the system drafts one, dismiss it                                                                                                                                    |
| Austria, Switzerland, Poland, Spain, Denmark                                | [Consent](https://www.wko.at/information-consulting/werbung-marktkommunikation/werbung-per-telefon-fax-e-mail-sms-was-ist-erlaubt) is [needed](https://sejm.gov.pl/INT10.nsf/klucz/ATTDMGHNG/%24FILE/i12182-o1.pdf) for companies too. The German ruling rests on an EU judgment, so other countries may follow it. Send a note with no offer, or go through an introduction |
| Netherlands                                                                 | An ordinary info@ is not enough. The company must have [published the address for such offers](https://www.acm.nl/nl/verkoop-aan-consumenten/reclame-en-verleiden/spam-voorkomen-uw-reclame), and the code cannot establish that                                                                                                                                             |
| Italy, Czechia, Greece, Romania, Malta                                      | Consent covers companies too, for example in [Italy](https://www.garanteprivacy.it/home/docweb/-/docweb-display/docweb/2542348) and [Czechia](https://uoou.gov.cz/cinnost/obchodni-sdeleni/casto-kladene-otazky-k-zakonu-c-4802004-sb)                                                                                                                                       |
| Portugal, Bulgaria                                                          | Somebody would have to check a national list first ([Portugal](https://www.assoft.org/pt/legislacao/11/lei-no-412004-de-18-de-agosto), [Bulgaria](https://www.dlapiperdataprotection.com/guide.pdf?c=BG)), and the system does not                                                                                                                                           |
| Cyprus, Iceland, Liechtenstein, Kuwait                                      | Blocked until the law has been checked                                                                                                                                                                                                                                                                                                                                       |
| Oman                                                                        | [Explicit consent is needed](https://decree.om/2026/rd20260068/)                                                                                                                                                                                                                                                                                                             |
| Saudi Arabia, Qatar                                                         | Consent is needed ([Saudi law](https://sdaia.gov.sa/en/SDAIA/about/Documents/Personal%20Data%20English%20V2-23April2023-%20Reviewed-.pdf), [Qatari guideline](https://assurance.ncsa.gov.qa/sites/default/files/library/2022-12/Electronic%20Communications%20for%20Direct%20Marketing%20-%20Guideline%20for%20Regulated%20Entities.pdf)). Prefer introductions              |
| Israel                                                                      | Consent is needed. One message that only [asks for permission](https://www.gov.il/en/departments/faq/17052018_7) is allowed, and a person decides whether to send it                                                                                                                                                                                                         |
| Georgia                                                                     | Blocked, and the region is off                                                                                                                                                                                                                                                                                                                                               |
| Egypt, Jordan, Turkey, every country not named here, and an unknown country | Blocked. The law was not researched                                                                                                                                                                                                                                                                                                                                          |

**What the code also refuses**

- An address for another purpose, such as jobs@, hr@, press@, support@ or admin@.
- An address that is not on its list of general mailbox names, such as jane@. While named contacts are off, this holds in every country. When they are on, it holds in the countries of the second table.
- A free-mail address, such as one at gmail.com, in every country.
- A British company whose legal form is not on record with its source page.
- An email to someone who works in a different country from their company, if either country forbids it. The stricter rule applies.
- A company below the fit score, unless a person asked for the message.
- A company in a region that is switched off, on the do-not-contact list, or marked "meeting", "won", "lost" or "Not a fit".
- A company to which outreach was stopped, and any other record of the same company under a domain above or below.
- A first email or a follow-up to a company while an open to-do asks what a message means for it.

These checks run when the draft is written, when it is approved, and again just before the email leaves.

## The first message and the follow-ups

| Email        | When                                    | Job                                                                                        | Length                                        |
| ------------ | --------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| First email  | When the research is done               | One fact about them, why it suggests a need, one offer, one small ask                      | 50 to 120 words. Refused under 25 or over 150 |
| Second email | 4 days after the first at the earliest  | Only with a new reason: something new at the company, or something from the conversation   | Up to 80 words. Refused over 110              |
| Third email  | 6 days after the second at the earliest | Only with another new reason. It says that this is the last email and leaves the door open | Up to 80 words. Refused over 110              |

- **There is no fixed plan of emails.** When the days are over, the agent looks at the company again. If it finds nothing new, it writes nothing, and it looks again a week later. After three looks without a result it leaves the person alone and opens a to-do in Inbox. The last email needs a reason like every other.
- **The code refuses a repeat.** A follow-up that says again what an earlier email said is not stored.
- **The days are the shortest gap between two emails to one person.** They are set in Settings, Targeting, "Days to wait before each follow-up" (4 and 6). Leave them. They are counted from the moment the previous email left, not from its approval. You can ask for a follow-up earlier, and approve it, but it does not leave before the days are over.
- **A follow-up to somebody who is away is held until the wait is over,** also when you have approved it already. The card shows the date under "Not sent before". Once you have approved it, its planned time stands in the view "Scheduled" ("Planned for …"). Only an email that the mail server already has cannot be stopped. If you know that they are back earlier, press "They are back" beside the person on the company's page. The button is there only while a follow-up may still go to them. The days between two emails still count. A follow-up that you have approved already then goes out without asking you again, unless something else holds it. The message after the click says what does, for example that sending is off. If no follow-up is written yet, its planned day stays, and "Prepare a message" writes one sooner.
- Follow-ups go in the same thread and from the same mailbox, with "Re:" before the first subject. Outreach runs from Monday to Friday, so one that is due on a weekend is looked at on Monday.
- Three emails is a deliberate limit. Hunter calls [three in total the best balance](https://hunter.io/the-state-of-cold-email). That finding is about volume email that others send. We keep three as a limit. It promises no result.
- Short emails do better in most recent data. Gong puts the ideal at [100 words or fewer](https://www.gong.io/blog/does-cold-email-even-work-any-more-heres-what-the-data-says). This too describes what others send.
- Open tracking is off for good. Three vendors report more replies without it, for example [7.4% against 4.4%](https://hunter.io/the-state-of-cold-email). This is a correlation in volume email.

### What an email must never contain

"Code" means that the software refuses the draft. "You" means that nothing but the approver will catch it for certain. The second model may notice some of these, but do not count on it. The code knows a list of wordings and not every way to say a thing, so your reading is the last check for every row. The code also refuses some honest sentences. For example, a road or a product whose name looks like an amount of money ("You use SR 520 in total") is taken for a price. Then say it in other words.

| Not allowed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Who catches it                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Certificates such as ISO 27001 or SOC 2, awards and review sites, partnerships with large technology companies, client names in the usual phrases ("we built the booking platform for", "we help companies like"), headcounts in digits or words, percentages, years in business, and prices or rates, unless they are on the approved list. A certificate, partnership or award of the recipient's own may be mentioned when the scout's record or the research has it; you then check that they really hold it, and that the sentence speaks of them and not of us. A figure of theirs that the research has, such as their head count, may be mentioned too. The card then names the sentence under "Check this", and you check the figure on the page. In your own edit, a head count, a year or a percentage from the research is only a warning, unless the text says it of us or takes it for us as well ("You have 40 engineers. So do we."). If the figure stands in the scout's record, that example passes without a warning, so look for such sentences yourself | Code                                                       |
| The same claims in unusual words: a client's name in lower case or with a number in it, a certificate implied by a denial ("we have no ISO 27001 findings open"), a promise the list does not hold, a small amount in riyals, or with its currency code directly at the number, when the sentence has no word for a price ("It is SR 500.", "It is EUR5.")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | **You**                                                    |
| A fact about the recipient that is neither in the research shown with the message nor in the scout's record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | **You**, after the second model                            |
| "Re:" or "Fwd:" in a first subject; words such as "free", "guarantee" or "urgent" in a subject, unless they belong to the recipient's own business in the scout's record or the research                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Code                                                       |
| False urgency in any other words                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | **You**                                                    |
| More than one link, a shortened link, tracking parameters, HTML                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Code                                                       |
| An attachment, or a mention of one. The code only warns, and the system never sends one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | **You**                                                    |
| A meeting request or booking link in a first email or a follow-up                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **You**                                                    |
| A claim to know them, or that someone referred us                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | **You**                                                    |
| Praise, or criticism of their product, their team or how long a role has been open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | **You**                                                    |
| A signature or unsubscribe text. The system adds both                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Code, in the agent's draft. In your own edit it only warns |

### How to approve a draft

**How long one message takes is not known yet.** This is the one place where the figure is set. The first version of this plan allowed five minutes for a draft. That was an assumption, and it did not include reading the research. The sales lead times the practice messages in week 4 and writes the average here. Set the number of messages a day by that time, and not the other way round.

The messages are in Outreach (`/admin/outreach`), view "Needs approval". The page says: "First emails and follow-ups are researched first. Every message waits here for your decision." The card of a first email or a follow-up shows:

- **the research:** "What they do", "What happened lately", "Why it fits", "The angle", "What could not be found out" and "Pages it opened", with a link to each page, and "Why write again" for a follow-up;
- **under each fact, what the page says:** "The page says:" with the sentence or the quotation, or "Quote given by the agent, not checked:" when the check could not read the page. If there is more of the sentence than the card shows, it says "The sentence goes on on the page. Read it there before you approve." Beside a message that may not be sent, an answer or a LinkedIn note, this ends with "before you rely on this." Below it stands the date, or "No date confirmed";
- **the message,** with the footer that will be added, the company and the address;
- "Why the agent wrote it", where the address was found, the variant and the notes of the checks;
- your own words, if you asked for the message;
- the earlier emails, for a follow-up.

You have four choices:

| Button      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Approve"   | The email leaves as it stands, at the next free moment in the recipient's working hours                                                                                                                                                                                                                                                                                                                                                                          |
| "Edit"      | You change the text and press "Approve this text". It is checked again first. If there is something left for you to check, the message after it says so, and the email shows it under "Check this" in the view "Scheduled"                                                                                                                                                                                                                                       |
| "Ask again" | The agent writes a new message in place of this one. You choose "Research again and write a new message" or "Keep this research and write the message again", and you can say what should be different. Where a rule or another message stands in the way of a new one, the card gives the reason in place of the button. While the kill switch is on or the agent is switched off, the button stays. If you press it then, nothing changes and you are told why |
| "Reject"    | Nothing is sent. It asks for a reason, and the coach learns from it                                                                                                                                                                                                                                                                                                                                                                                              |

There is no button that approves several messages together. "Select all on this page" serves only to reject. The review has to be real, for the reasons given in the [strategy](strategy.md#what-the-agents-do-and-what-people-do).

**Read the research first, then the message.**

1. Open the page behind the finding that the message builds on. Is it true, recent and about this company? Compare the fact with the words under "The page says": the fact must not say more than the page does. If the card says that the sentence goes on, read the whole sentence on the page. With "No date confirmed", look for the date on the page yourself.
2. Look at the warnings in the research. "This page could not be read by the check. Open it before you rely on this." and "This page does not name the company. Make sure that it is about them before you rely on this." mean what they say. Then read "Check this" on the card. If it says that only the research has a figure, check the figure on the page, and make sure that the sentence speaks of them and not of us. If the card says that the research is some days old, ask again when something may have changed.
3. Would the reader know whom to pass it to, and is the offer relevant to that role? With named contacts on: is this person in this job?
4. Does the country rule above allow it?
5. For a UK company, follow the company's name to its page in Pipeline and open the source next to "Legal form". Approve only a limited company, an LLP or a public body.
6. Does the opening make the commercial purpose plain (D17)? The footer says it too, but the reader sees the opening first. "I work at Linwerk, which offers senior engineers, and I am writing because your careers page lists three backend roles" does. "I noticed your careers page" alone does not.
7. Is every sentence about us on the approved list, and could we keep the promise this month? Go through the "You" rows in the table above.
8. For a follow-up, read "Why write again". Is it a real reason, or only a wish to write? Then read the last message in the thread. If it says that they are still away, look at "Not sent before" on the card. If the date is there and is right, the follow-up waits by itself. If there is no date, or it is too early, reject the draft with that reason.
9. Would you put your name to it and answer the reply?
10. If not, edit it, ask again, or reject it with a reason that would help next time.

**The view "Blocked"** holds drafts that the checks refused three times. The sales lead looks there once a day and corrects the text ("Fix and approve"), asks again, or discards the draft ("Discard"). On the card, "Stopped by a rule" lists what is refused now. "What stopped it before" lists older reasons that the checks do not refuse now. They may still hold, because the panel does not check everything again, so correct those too if they do. A draft that was stopped only for a head count, a year or a percentage of theirs from the research can be approved there without a change, unless the text says it of us: check the figure on the page, press "Fix and approve" and then "Approve this text". The second model has not read such a draft, so read it with more care. A message without research cannot be approved. For such a message the card offers "Research and write it again", as long as a new message may be written. An email that may not go to this address at all cannot be approved there either.

## Sample emails

All companies and people here are invented. **The samples below are addressed to a general mailbox and name nobody,** because that is the only kind the system may send while named contacts are off. The same emails to a named person are [at the end](#the-same-emails-to-a-named-person). On 29 December every sample was run again through the checks on the wording that a draft goes through, and none was refused. The second model did not read them.

**The samples show the form, not the research.** A real message rests on what the research found about that company, and it comes with the research. The second and third emails below show tone and length only. They carry a useful thought but no news, so the agent would write none of them today: a follow-up now needs a new reason, such as a new role, a launch or a question in the conversation.

Follow-ups are shown with the first subject. They go out with "Re:" in front of it. The system adds a footer to each email:

```text
[Sender's name]
[Title], Linwerk
[Postal address]

This is a business enquiry from Linwerk; you can opt out below.
Not relevant? Reply "unsubscribe" or use [link] and I will not write again.
I found this address on [website]. How we handle data: [website]/privacy/prospects
```

The last line is added for recipients in the EEA, Switzerland and the UK. If no page is on record for the address, it says "I found this address in public business sources." An answer to another address than the one on record says "You wrote to us from this address." The line about the business enquiry can be reworded in Settings, Sender, and is not added to answers. The system can also open an email with "This email was written by an AI assistant working for Linwerk. A person is responsible for what it sends." As shipped, it does so only for emails that no person approved. A person now approves every email, so the line appears on none. The founder can have it on every email: Settings, Sender, "Say that an AI wrote the email", "On every email". Spelling is American for the US and British everywhere else.

### Funded scale-ups hiring engineers

Quillfeather Payments (invented), United States. Signal: three backend roles in Go on the careers page.

**First email**

```email
Subject: Backend hiring at Quillfeather

Hello,

This is for whoever leads engineering at Quillfeather Payments. Could you pass it on to them?

I work at Linwerk, which offers senior engineers, and I am writing because your careers page lists three backend roles in Go. I imagine the roadmap will not wait until all three are filled.

We place senior engineers inside your team, under your management. You get matched CVs within two business days, and engineers can be working in two weeks. Each one starts with a trial, on the terms set out in the contract, and there is no recruitment fee.

A one-line reply from the right person is enough.
```

**Second email**

```email
Subject: Backend hiring at Quillfeather

Hello,

One more thought on the Go roles, for the person who leads engineering at Quillfeather.

New backend hires usually need the payment flows explained before they can change them safely, and that tends to fall on the busiest people. We can also start smaller: a code audit, with a written report in two weeks after the repository is shared. New joiners could use it as a map of the system.

Could you pass this on to them?
```

**Third email**

```email
Subject: Backend hiring at Quillfeather

Hello,

This is my last email about it, for the person who leads engineering.

One idea that costs nothing: decide before day one what a new backend engineer should have shipped by the end of week two. It shows a weak match early, whether the person is hired or comes from a partner.

If extra senior engineers become relevant later, a reply here is enough.
```

### Agencies short of capacity

Harebell & Finch Digital (invented), United Kingdom, a limited company. Signal: a public announcement of a new client project.

**First email**

```email
Subject: Capacity for the Marrowby project

Hello,

This is for whoever plans delivery at Harebell & Finch. Could you pass it on to them?

I work at Linwerk, which offers senior engineers to agencies, and I am writing because I read that you will rebuild the Marrowby Museums ticketing site in Next.js. A new client win often lands before the team to deliver it is free.

Our engineers work in your team, under your management. You get matched CVs within two business days, and each engineer starts with a trial on the terms set out in the contract.

A one-line reply from the right person is enough.
```

**Second email**

```email
Subject: Capacity for the Marrowby project

Hello,

Another way to look at the ticketing rebuild, for the person who plans delivery at Harebell & Finch.

If the gap is a whole piece of work and not a pair of hands, we can take it on as a separate build: one to two weeks of discovery, then a fixed price or time and materials. Delivered work carries a 90-day warranty after launch.

Could you pass this on to them?
```

**Third email**

```email
Subject: Capacity for the Marrowby project

Hello,

This is my last email about it, for the person who plans delivery.

One thought for the ticketing rebuild, whoever does the work: agree with the client in writing who answers their technical questions, before an outside engineer joins. It avoids the awkward call where nobody is sure who speaks for the project.

If capacity gets short on this project or the next one, a reply here is enough.
```

### Teams shipping AI features

Larchfield Legal (invented), United States. Signal: a contract assistant announced in beta. Use these samples only if the founder opens this segment in week 8.

**First email**

```email
Subject: The contract assistant beta

Hello,

This is for whoever leads product engineering at Larchfield Legal. Could you pass it on to them?

I work at Linwerk, a software engineering company that offers senior engineers, and I am writing because you announced the beta of your contract assistant on January 20. From the outside, I would guess the demo was the quick part, and the work now is making the answers reliable enough for every customer.

LLMs and agents are part of our stack, next to the usual product work. Senior engineers can join your team within weeks, or we can build a feature end to end.

A one-line reply from the right person is enough.
```

**Second email**

```email
Subject: The contract assistant beta

Hello,

One thing that helps before a beta opens wider, for the person who leads product engineering at Larchfield.

Collect a few dozen real questions the assistant got wrong, and run every change against them. It shows whether a new prompt or model is better or only different. If that set does not exist yet, a senior engineer in your team for a few weeks could help to build it.

Could you pass this on to them?
```

### Gulf companies in digital programmes

Dhowline Payments (invented), United Arab Emirates. In this country only the general mailbox may be written to, whether named contacts are on or off. Signal: a licence and a merchant app announced.

**First email**

```email
Subject: Team for the merchant app

Hello,

This is for whoever leads technology at Dhowline Payments. Could you pass it on to them?

I am writing to offer our services, because you announced on 18 January that Dhowline has its payment licence and will launch a merchant app this year. I suppose the team for that launch is still being put together.

Linwerk is a software engineering company in Tbilisi, Georgia, at UTC+4, the same time as Dubai. Senior engineers can be working in your team in two weeks, or we can plan and build the app end to end.

A one-line reply from the right person is enough.
```

**Second email**

```email
Subject: Team for the merchant app

Hello,

A second note for the person who leads technology at Dhowline.

With a launch planned for this year, it may help to know early what the app would cost. We give a quote for a project within two business days, and start with one to two weeks of discovery before any building.

Could you pass this on to them?
```

### Mid-market companies replacing old systems

Thornbury Vale Logistics (invented), United Kingdom, a limited company. Signal: a job advert that mentions moving the order system.

**First email**

```email
Subject: Moving the order system

Hello,

This is for whoever is responsible for IT systems at Thornbury Vale Logistics. Could you pass it on to them?

I work at Linwerk, which offers code audits and architecture reviews, and I am writing because your advert for an integration developer mentions moving the order system to a new platform this year. The hard part of that kind of move is usually finding out what the old system does that nobody wrote down.

You would have a written report in two weeks after the repository is shared. If you later want the replacement built, we do that too, at a fixed price or on time and materials.

A one-line reply from the right person is enough.
```

**First email, when the offer is to build the replacement** (Veldkamp & Moreau, invented, Belgium. Signal: a public announcement that the web shop will be replaced)

```email
Subject: Replacing the web shop

Hello,

This is for the person responsible for IT systems at Veldkamp & Moreau. Could you pass it on to them?

I am writing to offer our services, because your announcement says that the web shop will be replaced before the autumn season. That leaves little time for planning, building and testing.

Linwerk builds software for companies, starting with one to two weeks of discovery. Delivered projects carry a 90-day warranty after launch, and we give a quote within two business days.

If this is of interest, a short reply from the right person is enough.
```

**Third emails for the other segments.** The samples above have a third email only for the two segments that are live from the start. The sales lead and the outreach agent write the others when a segment opens. They follow the same pattern: give the new reason, say that it is the last email, and leave the door open.

### The same emails to a named person

For use only once named contacts are on, and only in the US, the UK, Ireland, France and Finland. While the switch is off, the system refuses to send any email to a named person, whatever it says. These differ from the samples above in the greeting, and they ask a question, not to be passed on.

#### Funded scale-ups, to a named person

Dana Whitlock (invented), CTO at Quillfeather Payments.

**First email**

```email
Subject: Backend hiring at Quillfeather

Hi Dana,

I work at Linwerk, which offers senior engineers, and I am writing because Quillfeather's careers page lists three backend roles in Go. I imagine the roadmap will not wait until all three are filled.

We place senior engineers inside your team, under your management. You get matched CVs within two business days, and engineers can be working in two weeks. Each one starts with a trial, on the terms set out in the contract, and there is no recruitment fee.

Would extra senior engineers help while those roles are being filled?
```

**Second email**

```email
Subject: Backend hiring at Quillfeather

Hi Dana,

One more thought on the Go roles. New backend hires usually need the payment flows explained before they can change them safely, and that tends to fall on the people who are already busiest.

We can also start smaller: a code audit, with a written report in two weeks after the repository is shared. New joiners could use it as a map of the system.

Is that closer to what you need than extra hands?
```

**Third email**

```email
Subject: Backend hiring at Quillfeather

Hi Dana,

This is my last email about it.

One idea that costs nothing: decide before day one what a new backend engineer should have shipped by the end of week two. It shows a weak match early, whether the person is hired or comes from a partner.

If extra senior engineers become relevant later, reply here and I will pick it up.
```

#### Agencies, to a named person

Oliver Prentice (invented), Managing Director at Harebell & Finch Digital.

**First email**

```email
Subject: Capacity for the Marrowby project

Hi Oliver,

I work at Linwerk, which offers senior engineers to agencies, and I am writing because I read that Harebell & Finch will rebuild the Marrowby Museums ticketing site in Next.js. A new client win often lands before the team to deliver it is free.

Our engineers work in your team, under your management. You get matched CVs within two business days, and each engineer starts with a trial on the terms set out in the contract.

Do you ever bring in outside engineers when a project is larger than the bench?
```

**Second email**

```email
Subject: Capacity for the Marrowby project

Hi Oliver,

Another way to look at the ticketing rebuild. If the gap is a whole piece of work and not a pair of hands, we can take it on as a separate build: one to two weeks of discovery, then a fixed price or time and materials. Delivered work carries a 90-day warranty after launch.

Would that be easier to plan around than extra engineers?
```

**Third email**

```email
Subject: Capacity for the Marrowby project

Hi Oliver,

This is my last email about it.

One thought for the ticketing rebuild, whoever does the work: agree with the client in writing who answers their technical questions, before an outside engineer joins. It avoids the awkward call where nobody is sure who speaks for the project.

If capacity gets short on this project or the next one, reply here and I will pick it up.
```

#### AI features, to a named person

Marcus Oyelaran (invented), CTO at Larchfield Legal.

**First email**

```email
Subject: The contract assistant beta

Hi Marcus,

I work at Linwerk, a software engineering company that offers senior engineers, and I am writing because Larchfield announced the beta of its contract assistant on January 20. From the outside, I would guess the demo was the quick part, and the work now is making the answers reliable enough for every customer.

LLMs and agents are part of our stack, next to the usual product work. Senior engineers can join your team within weeks, or we can build a feature end to end.

Is the hard part right now building the feature, or getting it reliable enough to ship?
```

**Second email**

```email
Subject: The contract assistant beta

Hi Marcus,

One thing that helps before a beta opens wider: collect a few dozen real questions the assistant got wrong, and run every change against them. It shows whether a new prompt or model is better or only different.

If that set does not exist yet, would a senior engineer in your team for a few weeks help to build it?
```

#### Mid-market, to a named person

Priya Raman (invented), IT Director at Thornbury Vale Logistics.

**First email**

```email
Subject: Moving the order system

Hi Priya,

I work at Linwerk, which offers code audits and architecture reviews, and I am writing because your advert for an integration developer mentions moving the order system to a new platform this year. The hard part of that kind of move is usually finding out what the old system does that nobody wrote down.

You would have a written report in two weeks after the repository is shared. If you later want the replacement built, we do that too, at a fixed price or on time and materials.

Would an outside view of the old system be useful before you decide the next step?
```

### LinkedIn note

For people who may not be emailed, and for people in any open region whose address is not published. **The system drafts none while named contacts are off.** At most 300 characters. A person sends it from their own profile, as the text of a request to connect. It carries no offer.

```linkedin
Hi Marta, I read that Bursztyn Freight is moving its booking platform to Kubernetes this year. I work at an engineering company in Tbilisi that uses Kubernetes, so I would be glad to connect and follow how it goes.
```

A note that the system prepared is a to-do in Inbox (`/admin/inbox`). It comes with its research, like an email. No second model has read it, so read it with more care, and look at "Check this" when it is there. You can use "Copy note", "Open their LinkedIn profile", "Edit note", "Ask again", "Mark as sent", "Reject" and "Dismiss". Nothing is sent to LinkedIn by the system. Before you send a note, look at the profile. If the person has changed jobs, dismiss the to-do. If they accept, wait for them to say something or answer something they posted. Do not send an offer as the next message.

#### LinkedIn notes and the shared quota

With named contacts on, notes and emails share the same few places ("Messages prepared a day" in Settings, Targeting). A follow-up that is due goes first. After that, a note comes next when neither of the last two first messages was one. So about one first message in three is a note at most, unless there is nobody left to email. Each person gets one note and no second. A note is researched before it is written, and it counts towards the ten messages that may wait for a decision.

You can also ask for a note: "Prepare a message" on the company's page offers it for a person who has no email address on record but a LinkedIn profile. The code refuses a note that contains an offer, a link or a price.

The founder also writes notes by hand, without the system:

- **How many:** five a week from 15 March, on Tuesday and Thursday at 10:30. Before that, none.
- **To whom:** named people in the UAE, Saudi Arabia and Qatar first, then in the Netherlands, Belgium, Portugal, Norway and Sweden. Nobody in Germany until the lawyer agrees. Do not start until the lawyer has said whether notes count as direct marketing under Georgian law.
- **Record:** the company, the date and any answer in a list of your own. The panel can take a company by hand ("Add a company" in Pipeline), but not a note that the system did not prepare, so the morning report does not count these conversations.

If notes turn out to matter, ask the developer for a separate number for them. It does not exist today.

## Limits and timetable

### How many messages are prepared

| What                                     | Value                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Messages prepared a day by the timetable | 3 as shipped. 0 to 5 can be set, in Settings, Targeting, "Messages prepared a day" (`outreach.preparedPerDay`). At 0 a message is prepared only when a person asks                                |
| Days                                     | Monday to Friday                                                                                                                                                                                  |
| Times                                    | One message in each run. The last run is at 07:30 Tbilisi time, and the others are an hour apart before it: 05:30, 06:30 and 07:30 at three a day. So the day's messages are ready by about 08:00 |
| What comes first                         | A follow-up that is due. Then a first email or, with named contacts on, a LinkedIn note. They all use the same few places                                                                         |
| Pause                                    | When 10 messages wait for a decision, the timetable prepares no more. First emails, follow-ups and LinkedIn notes count, answers do not. It goes on by itself once you have decided about some    |
| A message you ask for                    | Comes on top of the number above, at any time, and is not held back by the pause                                                                                                                  |
| A run that finds nothing worth writing   | Prepares no message. The place is not made up later. The reason is in "Recent activity" on the Overview                                                                                           |

**These numbers are limits, not targets.** Three a day is at most 15 messages a week, follow-ups and notes included. On many days there will be fewer. Do not raise the number to reach more people. Raise it only when every message is read with its research on the same day, and when the measures below say that the messages are worth it.

### Limits in the code

| Limit                                   | Value                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per mailbox per day                     | 5 in the first week, then 5 more each week, up to 30. This protects the mailbox. It is not a goal, and we stay far below it. Counted over the last 24 hours. Answers to replies count too, but no limit and no window holds them back. When emails wait for two or more groups of countries whose working days begin at different hours, the day's number is divided between them by how many wait in each |
| Per company per day                     | 1                                                                                                                                                                                                                                                                                                                                                                                                          |
| Order                                   | Answers first, then follow-ups, then first emails. In each group, the one written first leaves first                                                                                                                                                                                                                                                                                                       |
| Gap between two emails from one mailbox | At least 4 minutes. The system looks every five minutes, so in practice one email per mailbox every five minutes                                                                                                                                                                                                                                                                                           |
| Sending window                          | Weekdays, 08:00 to 16:00 in the recipient's country. Sunday to Thursday in Bahrain, Saudi Arabia, Qatar and some neighbours. The system does not know public holidays                                                                                                                                                                                                                                      |
| Automatic pause for bounces             | More than 3% bounced in 7 days, once at least 20 emails have gone out in those 7 days. Sending goes to "Off", and a person has to switch it on again                                                                                                                                                                                                                                                       |

These limits can be changed in Settings, Operations, "Sending limits". The plan does not need it, so leave them. Outreach shows how many emails each mailbox has sent and how many bounced.

**Each mailbox has its own clock for the daily limit.** It starts with the first live email of any kind from that mailbox, so a mailbox that is added later begins at 5 a day too. Settings, Operations, "Mailboxes", shows when each began. One mailbox is enough for this plan ([when to add one](runbook.md#when-to-add-a-mailbox)).

The 30 a day matches [what one vendor of email tools advises](https://help.instantly.ai/en/articles/7187587-understanding-and-fixing-campaign-email-bounces) as a maximum for volume email (a convention, not a tested result).

The window uses one fixed time offset for each country. These are the hours in Tbilisi time, all year. They match the recipient's clock in winter. In summer, the window arrives an hour later on the recipient's clock.

| Recipient                   | Emails leave between                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| United Arab Emirates        | 08:00 and 16:00                                                                                                |
| Bahrain, Sunday to Thursday | 09:00 and 17:00                                                                                                |
| Central Europe              | 11:00 and 19:00                                                                                                |
| United Kingdom, Ireland     | 12:00 and 20:00                                                                                                |
| United States               | 17:00 and 01:00. The code uses Eastern time for the whole country, so an email can reach California from 05:00 |

### What to measure in the first weeks

The first version of this plan calculated people, replies and meetings from a number of emails a day. Those tables are gone, because we no longer send that way. Published reply rates come from volume email and say little about a few researched messages. So count, and decide on your own numbers.

Keep one sheet. The sales lead fills it in every Friday, from the first practice messages on.

| Measure                               | How to get it                                                                                                                                                                                                                                                                                   | What it is for                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Answers per message sent              | Count first emails, follow-ups and notes that were sent, and the people who answered. Read each answer. The Overview has "Emails sent" and "People who replied", but its share is per person, and "Emails sent" includes our own answers                                                        | Whether people want to hear from us in this way                                       |
| Minutes per message                   | The sales lead times the reading of research and message, with all changes, for each message in the first weeks                                                                                                                                                                                 | How many messages a day one person can really read                                    |
| Cost of one message with its research | Agents (`/admin/agents`), outreach agent, list "Runs": the column "Cost" of each run with the task "Prepare the next message". Add the runs that gave no message. Compare a day of it with the daily model budget, 25 US dollars as shipped, which all agents share                             | The cost has not been measured. Whether the budget is enough for three a day          |
| How often the research is refused     | In the same list, compare the number of runs with the number of messages. "Recent activity" on the Overview names the companies that were skipped, with the reason. The view "Blocked" has the messages that the checks refused. The page of a run shows which findings the code did not accept | Whether the scout proposes the right companies, and whether the checks are too strict |
| What you changed                      | How many messages were approved as they stood, edited, asked for again or rejected, with the main reason                                                                                                                                                                                        | What to teach the agent                                                               |
| Follow-ups with a real reason         | How many follow-ups were prepared, and how many you approved                                                                                                                                                                                                                                    | Whether a second look at a company is worth its cost                                  |

The owners look at the sheet in the midpoint review in week 8 and in the review in week 13. Do not set a target before that.

### How many companies that takes

At three messages a day, at most 15 new companies a week are needed, and fewer when follow-ups take some of the places. The scout can record up to 168 a week, at 4 runs a day and 6 companies a run. Which share of them has a good enough score and a published address we may use is not known. Many companies publish only a form. Measure the share in February.

Leave the scout at four runs a day until 14 February, so that there is something to choose from. From 15 February the sales lead sets "Scout runs per day" (`scout.runsPerDay`) to 2 in Settings, Targeting, which gives up to 84 companies a week and lowers the model bill. Go back to four runs only if the outreach agent has nobody good to write to.

**Budget.** The daily model budget is 25 US dollars (Settings, Operations). All agents share it, and research for a message is paid from it. When it is used up, the agents wait until it starts again at 04:00 Tbilisi time. It is checked before each step of a run. The timetable has at most two runs under way at once, and with those that you start in the panel there can be four. So a day can end slightly above it. On 1 March the developer lowers it to just above the highest day of February ([why](strategy.md#how-to-read-it)).

## Handling replies

Bounces, out-of-office notes and "unsubscribe" are recognised by fixed rules. The inbox agent reads everything else. Any reply stops the follow-ups to this person and to colleagues at the same company. An opt-out stops the whole company, by whichever way it came. The times below are our own targets, not benchmarks.

**Where to act.** A reply that needs a person appears in Inbox (`/admin/inbox`), tab "To do", with a brief and, where there is one, the drafted answer. The answer itself is approved, edited or rejected in Outreach, view "Needs approval", and leaves within minutes of approval, at any hour. Approving the answer closes its to-do. It stays open if part of their message is still yours to answer, a call is still to be arranged, or you have to decide whether to write to a colleague they named; the message after approving says which. Then close it in Inbox with "Mark done" and choose an outcome. If the agent read a reply wrongly, use "Correct the reading" on the page of the reply. If the agent could not read a reply within an hour, it becomes a to-do all the same.

Every answer is a draft that a person reads and approves. No setting changes that. The card shows "Latest research on this company" when there is some, but no new research is done for an answer. If newer research came in after the answer was written, the card says "The answer was written with older research.", and the older one is folded below, under "Research this answer was written with". No second model reads an answer, and the checks in code [miss some things](runbook.md#known-limits), so read it with even more care than a first message. "Ask again" works here too. When you have rejected an answer, the to-do in Inbox offers it as well. Where no other answer can be asked for, the reason stands in place of the button, also while the kill switch is on or the inbox agent is switched off.

| Class                                                      | What the system does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Who acts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | How fast                                        |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Interested                                                 | Creates a to-do and drafts an answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Sales lead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Within 2 working hours, and always the same day |
| Question                                                   | Creates a to-do and drafts an answer from approved facts. Lists what it could not answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Sales lead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Same working day                                |
| Referral to a colleague                                    | Creates a to-do with the colleague's details and may draft a thank-you                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Sales lead. This is a new contact who has not asked for anything, so the country rule and the lawyer's answer apply. While named contacts are off, do not write to the colleague: ask the person who replied to pass the message on or to introduce you. With the switch on, the sales lead adds the colleague on the company's page ("Add a person or a mailbox"), which asks for a page where the address stands, or writes by hand                                                                  | Within 1 working day                            |
| Not now                                                    | Stops the follow-ups, notes a date to return (Inbox, tab "Come back later") and may draft a short acknowledgement                                                                                                                                                                                                                                                                                                                                                                                                                                              | On that date the system creates a to-do. The sales lead writes by hand                                                                                                                                                                                                                                                                                                                                                                                                                                 | On the date                                     |
| Not interested                                             | Marks the person and cancels anything waiting. Sends nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Nobody                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | At once                                         |
| Unsubscribe                                                | Adds the address to the do-not-contact list for good and stops the whole company, whether it came by the link, the button of the mail program or a reply. Nobody there is written to until a person lifts the stop on the company's page ([D16](compliance.md#settled-in-the-code-on-23-and-24-december))                                                                                                                                                                                                                                                      | Nobody, as a rule. If they added a remark, a to-do asks the sales lead to read it. If the company should never be written to again, not even in answer, press "Never contact" on its page in Pipeline. If somebody also asks for their data to be deleted, the sales lead erases their details on the company's page, and in Website messages anything they sent through the website, the same day. The founder answers them within 30 days ([runbook](runbook.md#removing-a-persons-data-on-request)) | At once                                         |
| Out of office                                              | Pauses until the day after a clear return date, or for five days when the note gives none. If the inbox agent had to read the note, it pauses until the return date, or for seven days without one. The sales lead can end the wait earlier with "They are back" on the company's page. If no follow-up is written yet, its planned day stays, and "Prepare a message" writes one sooner. The follow-ups do not resume if the person had answered before. A note that leaves doubt, such as "I have left the company", ends the follow-ups and becomes a to-do | Sales lead closes the to-do                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Automatic                                       |
| Bounce                                                     | A notice that the address does not exist puts it on the do-not-contact list. Any other failure only marks it as risky, and it may be used again after a week                                                                                                                                                                                                                                                                                                                                                                                                   | Sales lead looks for the address on the company's website. If the entry was a mistake, it can be removed in Pipeline, view "Do not contact"                                                                                                                                                                                                                                                                                                                                                            | Same day                                        |
| Other                                                      | Creates a to-do, with no draft                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Sales lead                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Within 1 working day                            |
| From somebody we do not know, naming a company we wrote to | Withdraws the unsent emails there and creates the to-do "Does this ask us to stop writing to ...?". Until it is closed, nobody at the company gets a first email or a follow-up. The text is not stored                                                                                                                                                                                                                                                                                                                                                        | Sales lead reads the message in the mailbox. If it asks us to stop, stop the company on its page first, then "Mark done"                                                                                                                                                                                                                                                                                                                                                                               | Same day                                        |
| Complaint, legal threat or data request                    | A data request that is recognised by its wording, in the law's terms or in everyday words, becomes a to-do with a deadline of one month. For the rest, the inbox agent is told to create a separate to-do                                                                                                                                                                                                                                                                                                                                                      | Founder, and the lawyer if needed                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Same day. Switch the segment off first          |

- **US replies arrive in the Tbilisi evening.** Agree a rota: one person checks the inbox at 19:00 and at 22:00 on US sending days.
- **Never confirm** a price, a start date, a named engineer or a reference by email unless a person has checked it. The inbox agent is told to leave these to you.
- **If someone asks whether a machine wrote the email,** a person answers, and tells the truth: "An AI tool researched your company from public pages and drafted it. I read and approved it."
- **If someone writes in another language,** the agent drafts nothing. A person answers.

## From interest to a signed client

### 1. The first call

30 minutes, offered within three working days. The sales lead runs it and an engineer joins.

| Minutes  | Topic                                                                                               |
| -------- | --------------------------------------------------------------------------------------------------- |
| 0 to 5   | What they saw in the email and why they answered                                                    |
| 5 to 15  | Their situation: what has to ship, by when, who is on the team, what is in the way                  |
| 15 to 20 | How they decide: who else is involved, the budget range, the other options, including doing nothing |
| 20 to 25 | Which of our offers fits. If none does, say so                                                      |
| 25 to 30 | One next step with a date                                                                           |

**When the call is booked,** the sales lead closes the to-do in Inbox with "Mark done" and the outcome "Meeting booked". This moves the company to "Meeting", stops the emails to it and counts the meeting in the report. It is the only way to do so in the panel, so keep the to-do open until the call is booked or declined. A meeting that comes from an introduction or from a note you wrote yourself has no to-do. Keep it in your own list.

### 2. After the call

| If they need          | Send                                                                                     | When                                                  |
| --------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Any of the three      | A one-page summary: their problem in their words, the next step, the date                | Same or next working day                              |
| Engineers in the team | Matched CVs                                                                              | Within two business days. This is an approved promise |
| A product built       | A quote with scope, assumptions and what is left out. A fixed price only after discovery | Within two business days. This is an approved promise |
| An audit              | Scope, access needed, a sample table of contents                                         | Within two business days                              |
| Proof                 | One reference to call and, once it exists, one relevant case study, both confirmed       | With the CVs or the quote                             |

If they go quiet, a person writes once after a week and once after three weeks. Do not have the agents write to them again.

### 3. The trial

The trial is the strongest approved claim, so it needs terms that can be explained in one minute. The founder settles these points with the lawyer by 22 January:

- how long it lasts;
- what the client pays if they stop, and what the engineer is paid;
- the test: what the engineer should have delivered by the end, agreed in writing on day one;
- who decides, and by which date;
- what happens after: the monthly rate, the notice period, how a replacement works;
- who owns the code written during the trial.

The sales lead calls the client in the middle of the trial and two days before it ends. An audit is the smallest first step for someone who is not ready for a trial.

### 4. After signing

On the company's page in Pipeline, the sales lead presses "Mark won" and gives a reason. A client who never was in Pipeline can be added there first ("Add a company"). After 60 days, ask for a review and for one introduction. Write down where the client came from, because after a year that list is worth more than any survey.

## The daily and weekly rhythm

### Every working day

| Time (Tbilisi)              | Who        | What                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 08:00                       | Chief      | The morning report arrives by email and in Reports (`/admin/reports`): what needs a decision, yesterday's numbers, what was learned, problems, what is due today                                                                                                                                                                |
| 09:00                       | Sales lead | Inbox (`/admin/inbox`), tab "To do", first: people waiting for an answer                                                                                                                                                                                                                                                        |
| 09:30                       | Sales lead | Outreach (`/admin/outreach`), view "Needs approval": read the messages of the day with their research, which are ready by about 08:00, and decide on each: approve, edit, ask again or reject. Then a look at "Blocked" and "Failed"                                                                                            |
| 10:30, Tuesday and Thursday | Founder    | Write and send the [LinkedIn notes](#linkedin-notes-and-the-shared-quota) by hand                                                                                                                                                                                                                                               |
| 08:00 to 01:00              | System     | Sends approved emails to the UAE from 08:00 to 16:00, to Central Europe from 11:00 to 19:00, to the UK from 12:00 to 20:00, and to the US from 17:00 to 01:00. Until 1 March only the US is open. A message to the UAE that is approved at 09:30 can leave the same day. One approved at 16:00 waits until the next working day |
| 16:00                       | Sales lead | A second look at Inbox and Outreach: answers drafted during the day, and messages you asked for. The timetable prepares nothing after 07:30                                                                                                                                                                                     |
| 19:00 and 22:00             | On rota    | Inbox: check for US replies                                                                                                                                                                                                                                                                                                     |
| 02:00                       | Coach      | Studies the replies, the rejections and the day's edits                                                                                                                                                                                                                                                                         |

The Overview (`/admin`) lists everything that waits under "Needs you today". Messages are there as "Messages to read". When nothing is waiting after the look at 16:00, the day's work is done, except for the evening check.

### Every week

| Day                                         | Who                              | What                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monday                                      | Sales lead                       | Check ten new company records in Pipeline (see [the fit score](#the-fit-score))                                                                                                                                                                                                                       |
| Wednesday                                   | Technical reviewer, then founder | In Content (`/admin/content`), view "Needs approval": check the facts in the week's article, which is drafted on Tuesday, and approve it ([who reviews](marketing.md#who-reviews))                                                                                                                    |
| Wednesday, Thursday and Friday, after 10:00 | Founder                          | In Content: approve the LinkedIn post that the agent has written that morning. Each comes with a proposed day and hour. The technical reviewer stands in. A person must approve every post, whatever the settings                                                                                     |
| The proposed day, at noon                   | Founder                          | Publish the approved post by hand, with a picture, and press "Mark as posted" on its page in Content                                                                                                                                                                                                  |
| Thursday                                    | Sales lead                       | Look through the outreach mailboxes themselves, spam folder included, for messages from people the system does not know. It acts on an opt-out in such a message, and raises a to-do when the message names a company we wrote to, but it does not store the text, and it reads only the inbox folder |
| Friday                                      | Technical reviewer               | Put the next two weeks' article and post titles from the [calendar](marketing.md#twelve-week-calendar) into the marketing agent's playbook (Learning, tab "Playbooks", "Edit by hand")                                                                                                                |
| Friday, 45 minutes                          | Owners                           | The weekly review                                                                                                                                                                                                                                                                                     |

**The weekly review**

1. Fill in [the sheet](#what-to-measure-in-the-first-weeks) and read the measures below against their limits. The numbers are on the Overview, in Outreach and in Reports, where you can also ask the chief a question.
2. Read every reply of the week aloud. There will be few.
3. Go through the coach's proposals in Learning (`/admin/learning`). Accept a lesson only if you agree with it and its evidence. Reject one that rests on a handful of emails.
4. Decide what else the coach proposes. While it is in review, an experiment waits for "Start it", its conclusion for "Accept and conclude", and a lesson it wants to retire stays in force until you agree. If the coach is switched to "auto", none of these waits, so leave it in review. The sales lead can bring a retired lesson back ("Bring back", tab "Lessons") and can end a test that should not run ("Conclude", tab "Experiments").
5. Check any proposed playbook change (tab "Playbooks") against your own experience of approving drafts. It takes effect only when you press "Activate".
6. Decide one change for next week, and only one.

**Do not expect experiments to settle anything.** The coach may not start a test with fewer than 50 people per variant, and is told not to conclude anything from fewer than about 100 a side. At 15 messages a week at most, even 50 people for each of two variants take seven weeks or more. Your edits, your rejections and the words people write back teach the system more than rates do. Two opening variants are the most this number can carry, which is why the sales lead removes the third [before 1 February](#rehearsal).

## Measures and stop rules

| Measure                                    | Limit                                                                                                                                                              | Who stops it                                                       | What to do                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bounce rate, 7 days                        | Over 3%, once 20 emails have gone out in 7 days. We will rarely send that many                                                                                     | The system switches sending off, and a person switches it on again | Find the cause. See the note on small numbers                                                                                                                                                                                                                                                                                       |
| Bounces, one by one                        | Each one                                                                                                                                                           | Sales lead, the same day                                           | Look for the address on the company's own website and find out why it was wrong. Check the addresses of the waiting messages in the same way before you approve them. Hunter advises senders of volume to stay [below 2%](https://hunter.io/the-state-of-cold-email), and at our numbers one bounce in a week is already above that |
| Complaint, in a reply or from the provider | One                                                                                                                                                                | Sales lead, the same day                                           | Switch the segment off, block the company, read the email and answer the person. At two in one week, use the kill switch                                                                                                                                                                                                            |
| Opt-outs                                   | Each one. A limit as a share has to be measured first (for comparison, Mailgun acts at [1.4% of emails](https://www.mailgun.com/legal/aup/) on lists with consent) | Sales lead                                                         | Read the message again with its research, and write down what put them off. The entries are in Pipeline, view "Do not contact", reason "Unsubscribed". If a segment brings several, switch it off and change its angle (Settings, Targeting)                                                                                        |
| Replies                                    | No limit yet. How many answers a researched message brings has to be measured                                                                                      | Owners, in weeks 8 and 13                                          | Read every message sent and every answer. Decide whether to go on, change the angle or stop the first messages                                                                                                                                                                                                                      |
| Wrong facts about a prospect in a message  | Two in a week                                                                                                                                                      | Sales lead                                                         | Approve no more first emails until the scout's records and the pages behind the research are checked                                                                                                                                                                                                                                |
| Mailbox suspended or refused               | Once                                                                                                                                                               | Sales lead                                                         | Switch sending off. Do not open a new mailbox to get round it                                                                                                                                                                                                                                                                       |
| Approval backlog                           | Over two days. At ten waiting messages the timetable stops by itself                                                                                               | Sales lead                                                         | Lower "Messages prepared a day" (Settings, Targeting)                                                                                                                                                                                                                                                                               |

**Bounces and small numbers.** The automatic pause needs 20 emails in seven days, answers to replies included. The timetable alone does not reach that. So do not rely on the pause: look at each bounce yourself. If you do send 20 to 33 emails in seven days, a single bounce is over 3% and stops everything. Find the cause and remove similar addresses before you switch sending back on. The dialog "Go live" names the bounces, and from that moment only later emails count, so nothing stops you from going on too early. Do not raise the limit ("Bounce limit, per cent" in Settings, Operations): it protects the domain.

**We cannot see spam reports.** The system does not measure complaints, and mailbox providers do not report them for a sender of our size. Google's advice is to stay [below 0.1% and never reach 0.3%](https://support.google.com/mail/answer/14229414?hl=en), which means that one report in a thousand emails already matters. We send far fewer than a thousand, so a single report weighs more. Once a week, send an ordinary email from the outreach mailbox to test accounts at Gmail, Outlook.com and a company on Microsoft 365, and see where it lands.

### How to pause

| To stop                       | Do this                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Everything, now               | The kill switch: Settings, Operations, "Stop everything". No agent runs, nothing is sent or published, **and no mail is read.** Opt-outs sent as a reply are not recorded until it is off again, so the sales lead reads the mailbox by hand every day until then. The unsubscribe link keeps working                        |
| Sending only                  | Settings, Operations, sending "Off". Approved emails wait, and so do approved answers to people who wrote to us, so the sales lead answers those by hand from the mailbox. Replies and opt-outs are still read, and the agents go on preparing drafts. This is the right choice when only email has to stop                  |
| One approved email            | Outreach, view "Scheduled": "Do not send"                                                                                                                                                                                                                                                                                    |
| New messages by the timetable | Settings, Targeting, "Messages prepared a day": 0. You can still ask for a message, and what is approved still leaves                                                                                                                                                                                                        |
| A segment                     | Settings, Targeting: switch the segment off. The scout looks for no new companies in it, and outreach writes no first emails and no follow-ups. Approved emails are held ("On hold" in Outreach, view "Scheduled") and go out when the segment is switched on again. If that is not wanted, take them out with "Do not send" |
| A region                      | Settings, Targeting: switch the region off. New emails are then refused, and approved ones are withdrawn when their time comes                                                                                                                                                                                               |
| All writing to named people   | Settings, Targeting, "Contacting named people": switch it off. Unsent emails to named people move to "Blocked" at once                                                                                                                                                                                                       |
| One address or domain         | Pipeline, view "Do not contact": add it                                                                                                                                                                                                                                                                                      |
| One company                   | The company's page in Pipeline: "Stop outreach", which can be lifted again and still lets answers go out, or "Never contact", which blocks its whole domain and answers too                                                                                                                                                  |

## The starter prospect list

`src/data/growth/starter-prospects.json` holds 66 real companies, researched by hand in December 2026 and checked before they were added. It contains company facts only: no people, no email addresses and no fit scores. Nobody is contacted on the strength of the file.

**The list is a start, not a supply.** Of the 66 companies, 35 can be written to as the rules stand: 22 in the US, 8 in the UAE and 5 in the EU. The 5 British ones need their legal form first, and 26 are in countries closed to email. It has none in Finland, Belgium, Norway or Bahrain, which are open. For the EU and the Gulf the scout has to find most companies itself, or the owners have more researched by hand before those regions open in March.

| Segment          | Companies | Named person may be emailed | General mailbox only | No email |
| ---------------- | --------- | --------------------------- | -------------------- | -------- |
| Funded scale-ups | 17        | 9                           | 0                    | 8        |
| Agencies         | 11        | 7                           | 2                    | 2        |
| AI features      | 16        | 5                           | 4                    | 7        |
| Gulf             | 12        | 0                           | 4                    | 8        |
| Mid-market       | 10        | 9                           | 0                    | 1        |
| **Total**        | **66**    | **30**                      | **10**               | **26**   |

The channels in this table follow the code as it is today. The first of the three applies only once named contacts are on. Until then, those companies too can be reached only at a general mailbox. By country, the largest groups are the US (22), Saudi Arabia (10), the UAE (8) and the UK (5).

**How it is used**

1. **Import in groups, as in the table below.** On the day a region or a segment opens, the sales lead switches it on and presses "Import starter list" in Pipeline. The companies enter the pipeline as "new", without a score. Importing twice does no harm: companies already researched are left alone. The button leaves out every country that is closed at that moment, by its rule or because its region is off, and every segment that is switched off, and its box names them. So it brings in exactly the group that has just opened. **Once named contacts are on, it also takes companies in blocked countries** whose region and segment are on, 8 of them with the EU and 10 more with the Gulf. In that case the developer imports the group with a [command](runbook.md#step-9-import-the-starter-list) instead.
2. **Research.** While imported companies wait, the scout researches them before it looks for new ones, six at a time. It opens each company's website, checks whether the signal still holds, looks for a newer one, gives a score, and finds the general mailbox and, once named contacts are on, the people. For UK companies it also looks for the legal form. None of the five British companies in the file has one on record, and without it the system refuses to email them. If the scout gives a British company a score but finds no legal form, it goes back once in 30 days at most. The sales lead can also enter the form and the page that states it on the company's page, under "Correct the country or the legal form". A company that has closed or does not fit gets a score below 65.
3. **Check by hand.** The sales lead reads all of these records in Pipeline, not ten a week, because they are the first companies we write to.
4. **Prepare messages.** Outreach takes the highest scores first, one company in each run, and researches each again before it writes. If you want to start with a certain company, ask for a message on its page.

| When                                                          | Group                                                                                                                                                                              | Companies |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Week 3                                                        | US scale-ups (7) and agencies (4)                                                                                                                                                  | 11        |
| Week 8 (22 February)                                          | US companies shipping AI features, if the segment opens                                                                                                                            | 5         |
| Week 9 (1 March)                                              | UK agencies, when the UK region is switched on                                                                                                                                     | 2         |
| Week 11 (15 March)                                            | EU companies that may be written to, when the EU region is switched on: France 2, Ireland 1, Sweden 1, Lithuania 1. The Swedish and Lithuanian ones only if the AI segment is open | 5         |
| Week 12 (22 March)                                            | UAE, when the MENA region and the Gulf segment are switched on. The two agencies too; the two AI companies only if the AI segment is open                                          | 8         |
| After the lawyer has answered (see below)                     | Saudi Arabia, only to prepare introductions                                                                                                                                        | 10        |
| Not yet                                                       | Egypt and Jordan. Their law was not researched, and the code blocks them                                                                                                           | 4         |
| Not yet                                                       | Germany 3, Denmark 2, Netherlands 2, Italy, Poland, Spain and Switzerland 1 each. Email is not an option there                                                                     | 11        |
| After two references are confirmed, and the segment is opened | Mid-market, each when its region is open                                                                                                                                           | 10        |

**The eleven that are held back.** While named contacts are off, their countries are closed: the import button leaves them out and the scout does not research them. Once named contacts are on, the button takes them when their region and segment are on, and the scout may record people there who never receive an email, and so never get the notice that the [law requires](compliance.md#telling-people-article-14). Do not import these companies until the lawyer says how to inform such people. Until then the founder may approach them only through an introduction. For the same reason, once both named contacts and the EU region are on, the sales lead adds one line to the scout's playbook (Learning, tab "Playbooks"): "Do not record people in countries where email is blocked."

**The Gulf companies.** Of the 18 in the UAE and Saudi Arabia, ten are in the Gulf segment, two are agencies and six are in the AI segment, so those six wait if that segment is closed. Email is blocked in Saudi Arabia, so importing its ten companies would only help to prepare introductions. While named contacts are off, the scout does not research them. Whether Saudi or Georgian law would require us to tell people recorded there was not researched. Ask the lawyer, and work from the file alone until there is an answer.

**Why not all at once.** The scout researches imported companies in open countries before it looks for new ones, and every company costs money. It can also save a company only under a segment that is switched on. Once named contacts are on, there is a second reason: the scout records people as it researches. People in the EU and the UK must be told within a month, and the system erases any person who has not been written to after 30 days. A general mailbox without a name is not erased. So do not import companies before we can write to them.

**Signals age.** The file holds 84 signals, and 15 have no date. By 1 February, only 28 of the 66 companies will have a dated signal from the last 90 days, or 29 if we count one that is dated only "November 2026", unless the scout finds newer ones. It is better to drop a company than to quote old news.

**How the scout extends it.** At 06:00, 09:30, 13:00 and 16:30 every day, weekends included, or at 06:00 and 13:00 once it is set to two runs a day, it searches for the signals of one segment, such as funding news, job posts, changes in leadership and launches. It takes the segments that are switched on in turn. Every second of these runs goes to companies on record that are worth a second look, when there are any: no address found the first time, a British company without a legal form, nobody on record after named contacts were switched on. It checks that the company is not already known or on the do-not-contact list, confirms the facts on the company's own website, and saves the company, with its general mailbox, the people once named contacts are on, and the source pages. It cannot open pages on LinkedIn, because the code closes that site to every agent. A search may still show the address of a profile, and the scout stores it only while named contacts are on. It is also told to look for signals and not for lists of companies. That is an instruction, and the code does not prevent it.
