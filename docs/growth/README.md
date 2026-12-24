# Growth documents

Eight documents on how the company finds clients and on the system that helps with it, written on 23 December 2026 and brought in line with the software on 24 December. This page says what each one is for, in which order to read them, and what the owners must do before anything is sent.

| Order | Document                                              | What it is for                                                                                                                 |
| ----- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1     | [Growth strategy](strategy.md)                        | What we do in the first 90 days, for whom, in which order, what it should bring, and when to stop                              |
| 2     | [Rules for outreach, by country](compliance.md)       | What the law and the software allow in each country, the decisions still open, and the checklist before sending is switched on |
| 3     | [How we reach clients](outreach-plan.md)              | The daily and weekly work: the checklist, whom we contact, sample emails, volumes, replies and stop rules                      |
| 4     | [Marketing strategy: blog and LinkedIn](marketing.md) | The message, the articles and posts for weeks 2 to 13, reviews and case studies, and how to tell whether they work             |
| 5     | [What the research found](research.md)                | The evidence behind the first four, with sources and how far to trust each one                                                 |
| 6     | [Admin guide](admin-guide.md)                         | How to use the admin panel, screen by screen                                                                                   |
| 7     | [Runbook](runbook.md)                                 | For the developer: setting the system up, going live, daily operation and faults                                               |
| 8     | [Technical reference](system.md)                      | For the developer: how each part of the system behaves, and why                                                                |

**If you have half an hour,** read the summary at the top of the first five documents, then the [90-day plan](strategy.md#the-90-day-plan) and the [table of who owns the paperwork](compliance.md#who-owns-the-paperwork).

## Five things the owners must do before anything is sent

Sending is off until the founder switches it on. The first emails are planned for 1 February 2027, to the US only. These five come first. The full list is the [checklist before sending](compliance.md#10-before-sending-is-switched-on).

1. **Get the lawyer's answer on Georgian law.** The founder sends the question by 30 December 2026 and needs a written answer before 29 January 2027: does [article 12](compliance.md#decision-1-georgias-own-law) forbid emails to business contacts abroad without consent? Until then the "named contacts" switch stays off, and nothing is sent to general mailboxes either. The switch goes on only if the answer allows it.
2. **Check the line that says an email is commercial, and open only the US.** Every first email and follow-up now carries such a line, and an opt-out now stops the whole company ([D16 and D17](compliance.md#settled-in-the-code-on-23-and-24-december)). By 29 January 2027 the founder reads the line in Settings, Sender, and asks the lawyer whether it is enough. **The software starts with the UK, the EU and MENA switched on.** The developer switches them off in the first week, before the schedule is turned on. Each is opened later, on the dates in the [plan](strategy.md#the-90-day-plan).
3. **Confirm what the agents may say.** By 22 January 2027 the founder reads every approved claim in the settings, removes any that is not true today, and settles the trial terms with the lawyer. Unconfirmed claims stay on their own list, and the software refuses the ones it recognises. The same claims stand on the website: the founder decides on each by 8 January, and the developer changes the site by 15 January.
4. **Enter who is writing.** By 22 January 2027 the founder enters the sender's real name, title and postal address in Settings (`/admin/settings`). Without the name and the address the system sends nothing.
5. **Accept the mailbox provider's terms, and name who approves.** By 15 January 2027 the founder accepts in writing the risk in the [provider's terms](outreach-plan.md#choosing-the-mailbox-provider). The developer then sets up one mailbox on a separate domain, and the secrets the system needs ([runbook](runbook.md#3-setup-in-order)). By 29 January the founder names one person who reads and approves drafts each working day, and a stand-in, and has two past clients who agree to take a call from a prospect.

After that come a rehearsal and a live test, both with our own addresses only. Then the founder switches sending on. Before any agent is switched from "review" to "auto", read the [known limits](runbook.md#known-limits).

## Where shared figures and dates are set

Change them there first, then in the documents that repeat them:

| Item                                                                   | Set in                                                                           |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Dates and week numbers                                                 | [Strategy, the 90-day plan](strategy.md#the-90-day-plan)                         |
| Minutes needed to approve one draft, and the daily volume              | [Outreach plan, how to approve a draft](outreach-plan.md#how-to-approve-a-draft) |
| Expected replies, meetings and clients                                 | [Strategy, the funnel model](strategy.md#the-funnel-model-for-cold-email)        |
| Owners and dates of the legal tasks, and the dates for opening regions | [Rules by country, section 10](compliance.md#10-before-sending-is-switched-on)   |
| Defaults, limits and timetable of the software                         | The code, described in the [technical reference](system.md)                      |

None of these documents is legal advice, and most sources were read only as search extracts. The system has not yet run against a real model, mailbox or LinkedIn account. The company's Vercel team is on the Pro plan, which the schedule needs, and Vercel builds a preview of every pushed commit, but the schedule itself has never run there.
