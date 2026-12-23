# How we reach clients

Written 23 December 2026. This is the operating plan for outreach. The reasons behind it are in the [growth strategy](strategy.md). The full legal detail and the open decisions are in [the rules by country](compliance.md).

## Summary

- **Nothing is sent until the checklist below is complete.** The first item is a written answer from a Georgian lawyer on whether the company may email business contacts abroad without consent.
- **Start with one mailbox and one region:** the US from 1 February 2027. Then add one region at a time, each once its paperwork is done: the UK on 1 March, the EU on 15 March, and the Gulf region on 22 March.
- **Each person gets at most three emails,** on days 0, 4 and 10, and then nothing. A reply stops the sequence at once.
- **The sales lead reads and approves every email.** We plan on five minutes a draft and one hour a day, which is 12 emails a day. The software could send 30, but that needs two and a half hours of reading.
- **In countries where email needs consent,** a person sends a short LinkedIn note by hand, or we go through an introduction.
- **Interested people hear from a person on the same working day.**
- **The system pauses itself when more than 3% of the last week's emails bounce.** The other stop rules in this plan depend on a person.

Roles: the **founder** and the **sales lead** may be the same person. The **developer** maintains the growth system. "Panel" means the admin panel.

**Evidence and its limits.** Most sources were read as search extracts, not in full. Advice on domains, mailboxes and warm-up is vendor convention, not tested fact. No benchmark was found for hand-sent LinkedIn notes or for software agencies as senders. "Assumption:" marks our own judgement. This is not legal advice.

## Before the first email

The first item below comes before everything else, because without it nobody can approve a draft.

| Done | Item                                                                                                                                                  | Owner     | Detail                                                                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | Growth screens in the admin panel: drafts, tasks, settings, suppression list, kill switch, content, and learning (playbooks, lessons and experiments) | Developer | Before 4 January. They were being built on 23 December. If they are late, the plan moves with them                                                 |
| [ ]  | Starting settings: only the two live segments and the US region on, the scout off                                                                     | Developer | In week 1, before the schedule is switched on. By default all five segments and four regions are on, so keep the kill switch on until this is done |

### Legal

Who writes, checks and publishes each document is set out once, in [the rules by country](compliance.md#who-owns-the-paperwork). This table follows it.

| Done | Item                                                    | Owner                                             | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ ]  | Written answer from a Georgian lawyer                   | Founder                                           | Article 12 of the [data protection law](https://pdps.ge/files/content/LAW%20OF%20GEORGIA%20ON%20PERSONAL%20DATA%20PROTECTION_en_1711020422.pdf) requires consent for direct marketing to a person, even at a public address. Ask four things: does it cover business contacts abroad; are general mailboxes such as info@ outside it; would sending from a foreign entity change the answer; does it cover LinkedIn notes and messages to past clients |
| [ ]  | The setting `namedContacts` matches the lawyer's answer | Developer                                         | It is off by default. While it is off, the scout records no person and only a company's general mailbox can be written to. Turn it on only if the lawyer says that people abroad may be written to by name. The scout does not go back to companies it has already researched, so the developer has to clear their score and set them to "new" for the people to be found                                                                              |
| [ ]  | Country table matches the legal advice                  | Developer                                         | See [the channel for each country](#the-channel-for-each-country)                                                                                                                                                                                                                                                                                                                                                                                      |
| [ ]  | Privacy notice for prospects                            | Founder checks, lawyer reads, developer publishes | By 22 January, and in any case before the scout records anyone in the UK. EU and UK emails link to the page `/privacy/prospects`, which was drafted on 23 December. The founder checks that every sentence is true, and the lawyer reads it. See [the points to check](compliance.md#7-the-privacy-notice-for-prospects)                                                                                                                               |
| [ ]  | Balancing test for named contacts in the UK and the EU  | Founder writes, lawyer reviews                    | By 22 January. [The ICO asks for one in all cases, business contacts included](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/sending-direct-marketing-choosing-your-lawful-basis/)                                                                                                                                                                                                                   |
| [ ]  | Decision on EU and UK representatives                   | Founder, on the lawyer's advice                   | [A regular programme is hard to call occasional](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_3_2018_territorial_scope_after_public_consultation_en_1.pdf), so expect to need them. This holds up the UK (1 March) and the EU (15 March), not the US                                                                                                                                                                  |
| [ ]  | A route for UK data complaints and privacy requests     | Founder                                           | Before 1 March. Since June 2026, [complaints must be acknowledged within 30 days](https://www.lexology.com/library/detail.aspx?g=ed4d8c5a-913d-4c4e-9f3d-090155164aa9)                                                                                                                                                                                                                                                                                 |
| [ ]  | Opinion on AI disclosure                                | Lawyer                                            | Is an AI draft that a named person reads, can edit and approves outside the [EU duty to disclose AI](https://eur-lex.europa.eu/eli/C/2026/6005/oj)? No official example covers this case                                                                                                                                                                                                                                                               |

### Domain and mailboxes

| Done | Item                                    | Owner                                                                         | Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---- | --------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | Outreach domain                         | Developer                                                                     | A separate domain that openly carries the company's name and redirects to the website. Vendors [recommend a separate domain](https://help.instantly.ai/en/articles/16034903-deliverability-guide) to protect the main one (low confidence that it helps). Do not choose a name meant to be mistaken for something else                                                                                                                                                    |
| [ ]  | Mailbox provider                        | Founder reads the terms and accepts the risk in writing, developer sets it up | By 15 January, by the [rule below](#choosing-the-mailbox-provider). [Google Workspace](https://workspace.google.com/terms/use_policy/) bans unsolicited mass email, and an older [Microsoft policy](https://www.microsoft.com/en-us/microsoft-365/legal/docid12) bans unsolicited commercial email (low confidence that it is current). The research did not find a provider that clearly allows cold email. Never use the account that holds the company's everyday mail |
| [ ]  | One mailbox in the sender's real name   | Developer                                                                     | The address, the password and the SMTP and IMAP servers go in the `OUTREACH_MAILBOXES` environment variable. Set `GROWTH_SECRET` too, because unsubscribe links cannot be signed without it                                                                                                                                                                                                                                                                               |
| [ ]  | SPF, DKIM and DMARC                     | Developer                                                                     | Publish all three, with DMARC at `p=none` to begin with and the From domain aligned. The [Gmail](https://support.google.com/mail/answer/81126?hl=en) and [Yahoo](https://senders.yahooinc.com/best-practices/) rules are for personal mailboxes and mostly for bulk senders, but meeting them costs little                                                                                                                                                                |
| [ ]  | MX records                              | Developer                                                                     | Replies and bounces must reach the mailbox, or the system cannot stop a sequence                                                                                                                                                                                                                                                                                                                                                                                          |
| [ ]  | Unsubscribe page on the outreach domain | Developer                                                                     | Add the domain to the Vercel project and set `publicBaseUrl` to it. Until then the links point to the main website                                                                                                                                                                                                                                                                                                                                                        |
| [ ]  | Two weeks of ordinary use               | Sales lead                                                                    | Write to colleagues and partners from the new mailbox and get answers. One vendor advises [at least two weeks before campaigns](https://instantly.ai/blog/cold-email/) (low confidence). Do not buy an automated warm-up service                                                                                                                                                                                                                                          |

#### Choosing the mailbox provider

The research did not find a provider that clearly allows cold email, so this is a decision about risk.

1. **Check three.** Google Workspace, Microsoft 365, and one ordinary business mailbox host that the developer proposes. Rule out the transactional services: all five that were checked [forbid it](research.md#what-the-providers-contracts-allow).
2. **Find the clause.** Open the acceptable use policy on the live page and search for "unsolicited". Note whether the ban covers only bulk or mass email, or any unsolicited commercial email.
3. **Decide.**
   - If the ban covers any unsolicited commercial email, whatever the volume, do not use that provider.
   - If it covers only bulk or mass email, or says nothing, the provider can be used. Prefer the one with the narrowest ban.
4. **Accept the risk in writing.** The founder saves a copy of the clause with the date and one sentence: "We send up to 12 individual emails a day from this account, and we accept that the provider may close it without notice."
5. **If none of the three is acceptable, do not send cold email.** Work through referrals and partners only. Do not hide the use from a provider.

### Identity and proof

| Done | Item                        | Owner                                       | Detail                                                                                                                                                                                                      |
| ---- | --------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ ]  | Sender's name and title     | Founder                                     | A real person who appears on the website, approves the emails and answers the replies. The system refuses to send while the name is empty                                                                   |
| [ ]  | Postal address              | Founder                                     | A street address or a registered PO box. [US law requires it in every email](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business). The system refuses to send without it |
| [ ]  | Calendar link               | Sales lead                                  | Goes in the `calendarUrl` setting. It is for people who have already answered, and is never in a cold email                                                                                                 |
| [ ]  | Approved claims checked     | Founder                                     | Can we send matched CVs in two business days, start in two weeks, quote in two business days and deliver an audit report in two weeks? Remove what we cannot do                                             |
| [ ]  | Unconfirmed claims resolved | Founder decides, developer changes the site | Decided by 8 January, changed by 15 January. Headcount, client names, certifications, awards and the rest of the `unverifiedClaims` list: prove each one, or take it off the website                        |
| [ ]  | Written trial terms         | Founder, with the lawyer                    | By 22 January. See [the trial](#3-the-trial)                                                                                                                                                                |
| [ ]  | Two references              | Founder                                     | Agreed by 29 January. An interested buyer will ask for one early. If fewer than five past clients would take a call, use the [fallback](strategy.md#proof-to-assemble-in-order)                             |
| [ ]  | One case study              | Founder                                     | By 5 March. It does not hold up the first email. Until it exists, say so when a buyer asks                                                                                                                  |
| [ ]  | Do-not-contact list         | Sales lead                                  | Add the domains of clients, past clients and partners, and of anyone who has asked not to be contacted. The founder writes to those people personally                                                       |
| [ ]  | Report recipients           | Sales lead                                  | The owners' addresses in settings, so that the morning report arrives                                                                                                                                       |

### Rehearsal

1. **Leave `sending.mode` at `off`** and let outreach write drafts in week 4 (25 to 29 January).
2. **Expect practice drafts to general mailboxes** while the lawyer has not answered, because the system then records nobody by name. Read the first 20 and time each one. Write down the average. If it is not five minutes, change the figure under [How to approve a draft](#how-to-approve-a-draft) and the daily volume that follows from it. The 11 starter companies may give fewer than 20, so use what there is.
3. **Reject a draft that is wrong,** with the real reason. The coach learns from it, and the agent treats the reason as a correction and may write a new draft at the next run. Edits teach the coach only once an email has been approved, so they teach nothing yet.
4. **Leave the good drafts waiting.** On 29 January reject them all together, with the reason "Practice only. Nothing wrong with this draft." Do not approve them: an approved email waits while sending is off, and goes out as soon as sending is switched on. If the coach draws a lesson from these rejections, reject the lesson.
5. **You do not need `dry_run` for this.** It takes approved emails through every step except the delivery. When sending goes live, the system cancels the rehearsed emails and puts people back where they were. That reset is new, so try it with a test company, not with real prospects.
6. **When the mailbox is ready, send one real email to an address of your own.** Check the footer, the unsubscribe link, the reply and the bounce handling.
7. **The sales lead makes two edits to the playbooks before 1 February.** In the outreach playbook, keep the opening variants `fact-first` and `problem-first` and remove `question-first`. In the scout playbook, add "Prefer US companies in the Eastern time zone."
8. **After the gate, set `sending.mode` to `live`.** The first live email starts the clock of the ramp.

## Who we contact

### The signals the scout looks for

| Segment                                    | Company                                                             | Signals                                                                                                                                                                                         | Order                                                     |
| ------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Funded scale-ups hiring engineers          | Venture-backed product companies, about 30 to 500 staff             | Funding in the last 6 months; three or more engineering roles open, or one open for over 30 days; a new CTO or VP Engineering in the last 90 days; a launch date, migration or new product line | Now                                                       |
| Agencies short of capacity                 | Digital agencies, studios and IT consultancies, 20 to 300 staff     | A new client or framework win; open roles for contractors; case studies in our stack                                                                                                            | Now                                                       |
| Teams shipping AI features                 | Software companies and enterprises that have promised an AI feature | An AI feature announced or in beta; open ML, LLM or AI roles; a leader writing about evaluation, cost or reliability                                                                            | Week 8, if we have an AI proof                            |
| Gulf companies in digital programmes       | Companies in the UAE, Saudi Arabia and Qatar                        | A new platform, app or licence; funding or expansion in the Gulf; engineering roles open for weeks                                                                                              | Introductions from week 10; the segment opens on 22 March |
| Mid-market companies replacing old systems | Established companies, 200 to 2,000 staff                           | A public transformation, ERP, e-commerce or cloud programme; a new CIO or Head of Digital; job posts that mention legacy systems or migration                                                   | After two references are confirmed                        |

Every signal is stored with the address of the page that reports it. The outreach agent may quote only what is in that record.

The scout leaves out recruiters, competing outsourcing firms, public bodies that buy only by tender, gambling, adult content, weapons and token speculation.

### The fit score

| Score     | Meaning                                                                                                                    | What happens                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 80 to 100 | A dated signal from the last three months, the right size, a stack or problem we work in, and a decision-maker we can name | Written to first                                 |
| 65 to 79  | The profile fits, but the signal is older, indirect or the only one                                                        | Written to after the first group                 |
| Below 65  | Not worth contacting                                                                                                       | Kept on record. The system refuses to email them |

Each Monday the sales lead opens ten new records and checks three things: is the signal real, is it about this company, and is the person still in the job. If more than two of the ten are wrong, stop approving first emails until the cause is known.

### The people

| Segment          | Write to                                                                   |
| ---------------- | -------------------------------------------------------------------------- |
| Funded scale-ups | CTO, VP Engineering, Head of Engineering, Engineering Director, Co-founder |
| Agencies         | Managing Director, CEO, Delivery Director, Head of Delivery, CTO, COO      |
| AI features      | CTO, CPO, Head of AI, Head of Data, VP Engineering                         |
| Gulf             | CTO, Chief Digital Officer, Head of IT, Head of Engineering, Founder       |
| Mid-market       | CIO, CTO, IT Director, Head of Digital, Chief Digital Officer, COO         |

- **At most two people per company.** The second email must build on a different fact, because colleagues talk to each other.
- **Relevance to the job is a legal condition in several countries,** as well as good manners. An engineering offer to a CTO fits. The same offer to a finance or HR manager does not.
- **Addresses come from public pages.** The scout may not guess one from a pattern.
- **The optional Hunter lookup** runs only if `HUNTER_API_KEY` is set. Leave it unset: some Hunter addresses are [generated from a domain's pattern](https://hunter.io/transparency/our-data), and [France allows deduced addresses only with safeguards](https://www.cnil.fr/fr/reconstitution-adresses-professionnelles-quel-cadre) that we have not built.

## The channel for each country

This table was read from `src/lib/growth/compliance-rules.ts` on 23 December 2026. "Always approved" means that a person must approve the email even if outreach is switched to "auto". In review mode, a person approves everything anyway.

The last column adds what the approver has to do. The table was corrected that evening after a legal re-check, and the reasons are in [the rules by country](compliance.md#2-the-table-the-software-enforces).

### Email to a named person

Only once the setting `namedContacts` is on. Until then, only general mailboxes in these countries.

| Country        | Always approved | What to do now                                                                                                                                                                                                                                                                                  |
| -------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| United States  | No              | Go first. [No prior consent needed](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business). Never use a misleading subject                                                                                                                                     |
| United Kingdom | No              | [Companies, LLPs and public bodies only](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/). The code refuses the email unless the company's legal form is on record with the page that states it. Open that page |
| Ireland        | Yes             | The message must [relate only to the person's work](https://www.dataprotection.ie/sites/default/files/uploads/2018-11/SI336of2011.pdf)                                                                                                                                                          |
| France         | Yes             | It must [relate to the job, name the source and offer an easy way to object](https://www.cnil.fr/fr/la-prospection-commerciale-par-courrier-electronique-sms-mms-et-automate-dappel)                                                                                                            |
| Finland        | Yes             | Check that the offer is [linked to what the person does](https://www.tietosuoja.fi/en/information-and-instructions/direct-marketing/)                                                                                                                                                           |

### Email to a published general mailbox only

A person must approve every one of these. Named people in these countries can only get a [LinkedIn note sent by hand](#linkedin-notes-and-the-shared-quota).

| Country                                                                      | What to know                                                                                                                                                               |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sweden                                                                       | Whether a named work address counts as a person's is [unsettled](https://lawgent.se/a-mailing-list-you-bought-is-not-consent/), so the code uses the stricter reading      |
| Belgium                                                                      | [Impersonal addresses of companies are exempt from consent](https://economie.fgov.be/fr/themes/line/commerce-electronique/spam/questions-frequemment-posees)               |
| Norway                                                                       | [Consent is needed for people](https://www.forbrukertilsynet.no/lov-og-rett/veiledninger-og-retningslinjer/forbrukertilsynets-veiledning-markedsforing-via-e-post-sms-o-l) |
| United Arab Emirates                                                         | Send in small numbers. The [rules are unsettled](https://www.dlapiperdataprotection.com/index.html?t=electronic-marketing&c=AE) (low confidence)                           |
| Bahrain                                                                      | The law gives a [right to object](https://www.pdp.gov.bh/en/regulations.html)                                                                                              |
| Croatia, Estonia, Hungary, Latvia, Lithuania, Luxembourg, Slovakia, Slovenia | The code uses its EU default. Acceptable for now, on weaker evidence                                                                                                       |
| Canada                                                                       | The region is off by default, so nothing is sent                                                                                                                           |

### No cold email: a LinkedIn note or an introduction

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
- An address that is not on its list of general mailbox names, such as jane@, wherever only general mailboxes are allowed.
- An email to someone who works in a different country from their company, if either country forbids it. The stricter rule applies.

## The sequence

| Touch           | Day                     | Job                                                                               | Length                                        |
| --------------- | ----------------------- | --------------------------------------------------------------------------------- | --------------------------------------------- |
| 1. First email  | 0                       | One fact about them, why it suggests a need, one offer, one small ask             | 50 to 120 words. Refused under 25 or over 150 |
| 2. Second email | 4 days after the first  | One new thing: another consequence, another fact, or another way to work together | Up to 80 words. Refused over 110              |
| 3. Third email  | 6 days after the second | One useful thought, a line that says this is the last email, and an open door     | Shorter than the others                       |

- Follow-ups go in the same thread and from the same mailbox. They are written when they fall due, so each needs its own approval. One that falls on a weekend goes out on the next working day.
- Three emails is a deliberate limit. Hunter calls [three in total the best balance](https://hunter.io/the-state-of-cold-email).
- Short emails do better in most recent data. Gong puts the ideal at [100 words or fewer](https://www.gong.io/blog/does-cold-email-even-work-any-more-heres-what-the-data-says).
- Open tracking is off for good. Three vendors report more replies without it, for example [7.4% against 4.4%](https://hunter.io/the-state-of-cold-email). This is a correlation.

### What an email must never contain

"Code" means that the software refuses the draft. "You" means that nothing but the approver will catch it for certain. The second model may notice some of these, but do not count on it.

| Not allowed                                                                                                                                                                                                | Who catches it                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Certificates such as ISO 27001 or SOC 2, two review sites, one group of luxury brands, common headcount phrases, percentages, years in business, and prices or rates, unless they are on the approved list | Code                                                       |
| Any other client name, award, certificate, partnership or figure of ours. "We built the booking platform for" a named airline passes the code                                                              | **You**                                                    |
| A fact about the recipient that is not in the research record                                                                                                                                              | **You**, after the second model                            |
| "Re:" or "Fwd:" in a first subject; words such as "free", "guarantee" or "urgent" in a subject                                                                                                             | Code                                                       |
| False urgency in any other words                                                                                                                                                                           | **You**                                                    |
| More than one link, a shortened link, tracking parameters, HTML                                                                                                                                            | Code                                                       |
| An attachment, or a mention of one. The code only warns, and the system never sends one                                                                                                                    | **You**                                                    |
| A meeting request or booking link in a cold email                                                                                                                                                          | **You**                                                    |
| A claim to know them, or that someone referred us                                                                                                                                                          | **You**                                                    |
| Praise, or criticism of their product, their team or how long a role has been open                                                                                                                         | **You**                                                    |
| A signature or unsubscribe text. The system adds both                                                                                                                                                      | Code, in the agent's draft. In your own edit it only warns |

### How to approve a draft

**Allow five minutes for each draft** (assumption). This is the one place where the figure is set, and the daily volume, the ramp and the [funnel model](strategy.md#the-funnel-model-for-cold-email) follow from it. At one hour a day it gives 12 drafts. Replace it in week 4 with the average from the first 20 practice drafts.

Do not approve in bulk: the review has to be real for the reasons given in the [strategy](strategy.md#what-the-agents-do-and-what-people-do).

1. Open the source of the signal. Is it true, recent and about this company?
2. Is this person in this job, and is the offer relevant to it?
3. Does the country rule above allow it?
4. For a UK company, open the page recorded for its legal form. Approve only a limited company, an LLP or a public body.
5. Does the opening make the commercial purpose plain (D17)? Nothing in the footer says it yet. "I work at Linwerk, which offers senior engineers, and I am writing because your careers page lists three backend roles" does. "I noticed your careers page" alone does not.
6. Is every sentence about us on the approved list, and could we keep the promise this month? Go through the "You" rows in the table above.
7. For a follow-up, read the last message from the person. If it says that they are still away, reject the draft with that reason.
8. Would you put your name to it and answer the reply?
9. If not, edit it, or reject it with a reason that would help next time.

## Sample emails

All companies and people here are invented. The bodies follow the limits in `src/lib/growth/quality.ts`. The system adds a footer to each email:

```text
[Sender's name]
[Title], Linwerk
[Postal address]

Not relevant? Reply "unsubscribe" or use [link] and I will not write again.
I found this address on [website]. How we handle data: [website]/privacy/prospects
```

The last line is added for recipients in the EU and the UK. An email that nobody approved also opens with "This email was written by an AI assistant working for Linwerk. A person reads the replies." In review mode there is no such line. Spelling is American for the US and British everywhere else.

### Funded scale-ups hiring engineers

Quillfeather Payments (invented), United States. Dana Whitlock, CTO. Signal: three backend roles in Go on the careers page.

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

### Agencies short of capacity

Harebell & Finch Digital (invented), United Kingdom, a limited company. Oliver Prentice, Managing Director. Signal: a public announcement of a new client project.

**First email**

```email
Subject: Capacity for the Marrowby project

Hi Oliver,

I work at Linwerk, which offers senior engineers to agencies, and I am writing because I read that Harebell & Finch will rebuild the Marrowby Museums ticketing site in Next.js. A new client win often lands before the team to deliver it is free.

Our engineers join you for as long as you need more hands, under your management. You get matched CVs within two business days, and each engineer starts with a trial on the terms set out in the contract.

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

### Teams shipping AI features

Larchfield Legal (invented), United States. Marcus Oyelaran, CTO. Signal: a contract assistant announced in beta. Use these samples only if the founder opens this segment in week 8.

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

### Gulf companies in digital programmes

Dhowline Payments (invented), United Arab Emirates. Only the published general mailbox may be written to. Signal: a licence and a merchant app announced.

**First email, to a general mailbox**

```email
Subject: Team for the merchant app

Hello,

This is for whoever leads technology at Dhowline Payments. Could you pass it on to them?

I am writing to offer our services, because you announced on 18 January that Dhowline has its payment licence and will launch a merchant app this year. I suppose the team for that launch is still being put together.

Linwerk is a software engineering company in Tbilisi, Georgia, at UTC+4, the same time as Dubai. Senior engineers can be working in your team in two weeks, or we can plan and build the app end to end.

A one-line reply from the right person is enough.
```

**Second email, to a general mailbox**

```email
Subject: Team for the merchant app

Hello,

A second note for the person who leads technology at Dhowline.

With a launch planned for this year, it may help to know early what the app would cost. We give a quote for a project within two business days, and start with one to two weeks of discovery before any building.

Could you pass this to them, or tell me who looks after it?
```

### Mid-market companies replacing old systems

Thornbury Vale Logistics (invented), United Kingdom, a limited company. Priya Raman, IT Director. Signal: a job advert that mentions moving the order system.

**First email**

```email
Subject: Moving the order system

Hi Priya,

I work at Linwerk, which offers code audits and architecture reviews, and I am writing because your advert for an integration developer mentions moving the order system to a new platform this year. The hard part of that kind of move is usually finding out what the old system does that nobody wrote down.

You would have a written report in two weeks after the repository is shared. If you later want the replacement built, we do that too, at a fixed price or on time and materials.

Would an outside view of the old system be useful before you decide the next step?
```

**First email, to a general mailbox** (Veldkamp & Moreau, invented, Belgium. Signal: a public announcement that the web shop will be replaced)

```email
Subject: Replacing the web shop

Hello,

This is for the person responsible for IT systems at Veldkamp & Moreau. Could you pass it on to them?

I am writing to offer our services, because your announcement says that the web shop will be replaced before the autumn season. That leaves little time for planning, building and testing.

Linwerk builds software for companies, starting with one to two weeks of discovery. Delivered projects carry a 90-day warranty after launch, and we give a quote within two business days.

If this is of interest, a short reply from the right person is enough.
```

**Third emails for the other segments.** The samples above have a third email only for the two segments that are live from the start. The sales lead and the outreach agent write the others when a segment opens. They follow the same pattern: say that it is the last email, give one useful thought, and leave the door open.

### LinkedIn note

For people who may not be emailed, and for people in any open region whose address is not published. The system drafts none while `namedContacts` is off. At most 300 characters. A person sends it from their own profile. It carries no offer.

```linkedin
Hi Marta, I read that Bursztyn Freight is moving its booking platform to Kubernetes this year. I work at an engineering company in Tbilisi that uses Kubernetes, so I would be glad to connect and follow how it goes.
```

Before you send it, look at the profile. If the person has changed jobs, dismiss the task. If they accept, wait for them to say something or answer something they posted. Do not send an offer as the next message.

#### LinkedIn notes and the shared quota

The outreach agent drafts notes from the same quota as emails (`draftsPerRun`). In each run it first writes the follow-ups that are due, then first emails, and gives a note only the room that is left, up to a third of the quota.

- **At a setting of 2 it drafts none,** because a third of 2 rounds down to nothing.
- **At 4 it drafts one at most,** and usually none, because there are enough people to email. Raising the setting does not change this. It only produces more emails than anyone can read.

When it does draft one, the code refuses a note that contains an offer, a link or a price.

So the founder writes the notes that matter, by hand, without the system:

- **How many:** five a week from 15 March, on Tuesday and Thursday at 10:30. Before that, none.
- **To whom:** named people in the UAE, Saudi Arabia and Qatar first, then in the Netherlands, Belgium, Portugal, Norway and Sweden. Nobody in Germany until the lawyer agrees. Do not start until the lawyer has said whether notes count as direct marketing under Georgian law.
- **Record:** the company and the date in a list of your own. Once someone answers, the sales lead adds them to the panel.

If notes turn out to matter, ask the developer for a separate quota for them. It does not exist today.

## Volumes and the ramp

### Limits in the code

| Limit                                   | Value                                                                                                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per mailbox per day                     | 5 in the first week, then 5 more each week, up to 30. Counted over the last 24 hours. Answers to replies count too, but no limit and no window holds them back |
| Per company per day                     | 1                                                                                                                                                              |
| Gap between two emails from one mailbox | At least 4 minutes                                                                                                                                             |
| Sending window                          | Weekdays, 08:00 to 16:00 in the recipient's country. Sunday to Thursday in Saudi Arabia, Qatar and some neighbours                                             |
| Automatic pause                         | More than 3% bounced in 7 days, once at least 20 emails have gone out                                                                                          |

The 30 a day matches [what one cold-email vendor advises](https://help.instantly.ai/en/articles/7187587-understanding-and-fixing-campaign-email-bounces) as a maximum (a convention, not a tested result).

The window uses one fixed time offset for each country. These are the winter hours in Tbilisi time. In summer, the window arrives an hour later on the recipient's clock.

| Recipient                         | Emails leave between                                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| United Arab Emirates              | 08:00 and 16:00                                                                                                |
| Central Europe                    | 11:00 and 19:00                                                                                                |
| United Kingdom, Ireland, Portugal | 12:00 and 20:00                                                                                                |
| United States                     | 17:00 and 01:00. The code uses Eastern time for the whole country, so an email can reach California from 05:00 |

### Week by week, one mailbox

This table is calculated from the limits and from [one hour of reading a day](#how-to-approve-a-draft), which gives 12 emails. It assumes that sending starts on Monday 1 February 2027, that follow-ups go first, that everything is approved on the day it is written, and that nobody drops out.

| Week from | Per day | Emails in the week | New people | Follow-ups | People reached so far | Set `draftsPerRun` to |
| --------- | ------- | ------------------ | ---------- | ---------- | --------------------- | --------------------- |
| 1 Feb     | 5       | 25                 | 20         | 5          | 20                    | 2                     |
| 8 Feb     | 10      | 50                 | 30         | 20         | 50                    | 4                     |
| 15 Feb    | 12      | 60                 | 15         | 45         | 65                    | 4                     |
| 22 Feb    | 12      | 60                 | 15         | 45         | 80                    | 4                     |
| 1 Mar     | 12      | 60                 | 24         | 36         | 104                   | 4                     |
| 8 Mar     | 12      | 60                 | 21         | 39         | 125                   | 4                     |
| 15 Mar    | 12      | 60                 | 21         | 39         | 146                   | 4                     |
| 22 Mar    | 12      | 60                 | 18         | 42         | 164                   | 4                     |
| 29 Mar    | 12      | 60                 | 21         | 39         | 185                   | 4                     |

**The last column needs a person.** Outreach runs three times each weekday, at 07:00, 11:00 and 15:00 Tbilisi time, and drafts up to `draftsPerRun` messages each time. It does not look at the sending limit or at your time. The default of 6 gives 18 drafts a day, which is an hour and a half of reading, so the sales lead sets it to 2 on 1 February and to 4 on 8 February. After that it stays at 4 unless the reading time changes. The same setting covers [LinkedIn notes](#linkedin-notes-and-the-shared-quota).

After the ramp, this reaches about 20 new people a week, because each person takes three emails.

**What more reading time would bring.** The change would come after the review in week 13, from 5 April.

| Reading time a day | Emails a day                 | `draftsPerRun` | New people a week | People reached by 17 December |
| ------------------ | ---------------------------- | -------------- | ----------------- | ----------------------------- |
| 1 hour (the plan)  | 12                           | 4              | 20                | 926                           |
| 1 hour 40 minutes  | 20                           | 7              | 33                | 1,430                         |
| 2 hours 30 minutes | 30, the limit of one mailbox | 10             | 50                | 2,060                         |

A second approver, or an average well below five minutes, has the same effect. A second mailbox makes sense only when 30 a day are being read. Runs of 7 or more drafts have not been tried yet, so check that they finish.

### How many companies that takes

| Input                                                                                                  | 12 emails a day (the plan) | 30 emails a day (a full mailbox) |
| ------------------------------------------------------------------------------------------------------ | -------------------------- | -------------------------------- |
| New people a week                                                                                      | 20                         | 50                               |
| People per company (assumption)                                                                        | 1.3                        | 1.3                              |
| Companies written to each week                                                                         | 15                         | 38                               |
| Share of researched companies with a good enough score and a published address we may use (assumption) | 50%                        | 50%                              |
| Companies to research each week                                                                        | 31                         | 77                               |
| What the scout can record each week, at 4 runs a day and 6 companies a run                             | 168                        | 168                              |

The plan needs less than a fifth of what the scout can do. The first two weeks reach 50 people, so leave the scout at four runs a day until 14 February. From 15 February the sales lead sets `scout.runsPerDay` to 2, which gives up to 84 companies a week and lowers the model bill. Measure the real share in February. If it is far below 50%, go back to four runs.

**Budget.** The daily model budget is 25 US dollars. When it is used up, the agents wait until the next day. On 1 March the developer lowers it to just above the highest day of February ([why](strategy.md#how-to-read-it)).

What this volume is likely to bring is in the [funnel model](strategy.md#the-funnel-model-for-cold-email): in the expected case, about 2 replies and 0.3 of a meeting by 2 April, and 11 replies and 1.5 meetings by 17 December.

## Handling replies

Bounces, out-of-office notes and "unsubscribe" are recognised by fixed rules. The inbox agent reads everything else. Any reply stops the person's sequence, and those of colleagues at the same company. The times below are our own targets, not benchmarks.

| Class                                   | What the system does                                                                                                                                                      | Who acts                                                                                                                                                                                                                      | How fast                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Interested                              | Creates a task and drafts an answer. Never answers by itself                                                                                                              | Sales lead                                                                                                                                                                                                                    | Within 2 working hours, and always the same day |
| Question                                | Creates a task and drafts an answer from approved facts. Lists what it could not answer                                                                                   | Sales lead                                                                                                                                                                                                                    | Same working day                                |
| Referral to a colleague                 | Creates a task with the colleague's details and may draft a thank-you                                                                                                     | Sales lead decides whether to write to the colleague. This is a new cold contact, so the country rule applies                                                                                                                 | Within 1 working day                            |
| Not now                                 | Stops the sequence, notes a date to return and may draft a short acknowledgement                                                                                          | On that date the system creates a task. The sales lead writes by hand                                                                                                                                                         | On the date                                     |
| Not interested                          | Marks the person and cancels anything waiting. Sends nothing                                                                                                              | Nobody                                                                                                                                                                                                                        | At once                                         |
| Unsubscribe                             | Adds the address to the suppression list for good. An opt-out by reply also stops running sequences at the company, but someone found there later can still be written to | Sales lead adds the company's domain too if the reply speaks for the company or came from its general mailbox. If the person also asks for their data to be deleted, the founder does it and keeps only the suppression entry | At once                                         |
| Out of office                           | Pauses for five days by rule, or until the return date if the inbox agent had to read the note. It does not resume if the person had answered before                      | Sales lead, when approving the next follow-up: reject it if the person's last message says that they are still away                                                                                                           | Automatic                                       |
| Bounce                                  | Marks the address and never uses it again                                                                                                                                 | Sales lead looks at how the address was found                                                                                                                                                                                 | Same day                                        |
| Other                                   | Creates a task, with no draft                                                                                                                                             | Sales lead                                                                                                                                                                                                                    | Within 1 working day                            |
| Complaint, legal threat or data request | Creates a separate task                                                                                                                                                   | Founder, and the lawyer if needed                                                                                                                                                                                             | Same day. Stop the segment first                |

- **US replies arrive in the Tbilisi evening.** Agree a rota: one person checks the inbox at 19:00 and at 22:00 on US sending days.
- **Never confirm** a price, a start date, a named engineer or a reference by email unless a person has checked it. The inbox agent is told to leave these to you.
- **If someone asks whether a machine wrote the email,** a person answers, and tells the truth: "An AI tool drafted it from public information. I read and approved it."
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

Set the company to "meeting" in the panel. This stops any other sequence at that company and counts the meeting in the report.

### 2. After the call

| If they need          | Send                                                                                     | When                                                  |
| --------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Any of the three      | A one-page summary: their problem in their words, the next step, the date                | Same or next working day                              |
| Engineers in the team | Matched CVs                                                                              | Within two business days. This is an approved promise |
| A product built       | A quote with scope, assumptions and what is left out. A fixed price only after discovery | Within two business days. This is an approved promise |
| An audit              | Scope, access needed, a sample table of contents                                         | Within two business days                              |
| Proof                 | One reference to call and, once it exists, one relevant case study, both confirmed       | With the CVs or the quote                             |

If they go quiet, a person writes once after a week and once after three weeks. Do not put them back into a sequence.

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

Set the company to "won". After 60 days, ask for a review and for one introduction. Write down where the client came from, because after a year that list is worth more than any survey.

## The daily and weekly rhythm

### Every working day

| Time (Tbilisi)              | Who        | What                                                                                                                                                                                                                                                                                   |
| --------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 08:00                       | Chief      | The morning report arrives by email and in the panel: what needs a decision, yesterday's numbers, what was learned, problems, what is due today                                                                                                                                        |
| 09:00                       | Sales lead | Open tasks first: people waiting for an answer                                                                                                                                                                                                                                         |
| 09:30                       | Sales lead | Approve or reject the drafts written at 07:00                                                                                                                                                                                                                                          |
| 10:30, Tuesday and Thursday | Founder    | Write and send the [LinkedIn notes](#linkedin-notes-and-the-shared-quota) by hand                                                                                                                                                                                                      |
| 08:00 to 01:00              | System     | Sends to the UAE from 08:00 to 16:00, to Central Europe from 11:00 to 19:00, to the UK from 12:00 to 20:00, and to the US from 17:00 to 01:00. Drafts for the UAE that were written at 07:00 and approved at 09:30 leave the same day. Those approved at 16:00 wait until the next day |
| 16:00                       | Sales lead | Approve or reject the drafts written at 11:00 and 15:00. Both rounds together take about half an hour in the first week and one hour from the second or third                                                                                                                          |
| 19:00 and 22:00             | On rota    | Check for US replies                                                                                                                                                                                                                                                                   |
| 02:00                       | Coach      | Studies the replies and the day's edits                                                                                                                                                                                                                                                |

If the report says that nothing is waiting, the day's work is done.

### Every week

| Day                          | Who                              | What                                                                                                                                              |
| ---------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monday                       | Sales lead                       | Check ten new company records (see [the fit score](#the-fit-score))                                                                               |
| Wednesday                    | Technical reviewer, then founder | Check the facts in the week's article, which is drafted on Tuesday, and approve it ([who reviews](marketing.md#who-reviews))                      |
| Monday, after 10:00          | Founder                          | Approve the week's three LinkedIn posts, one at a time. The technical reviewer stands in. A person must approve every post, whatever the settings |
| Tuesday, Wednesday, Thursday | Founder                          | Publish one approved post by hand, with a picture                                                                                                 |
| Wednesday and Friday         | Founder                          | Only replacements for posts that were rejected. The agent writes them at 10:00                                                                    |
| Thursday                     | Sales lead                       | Look through the outreach mailboxes for messages from people the system does not know. It counts such messages but does not store them            |
| Friday                       | Technical reviewer               | Put the next two weeks' article and post titles from the [calendar](marketing.md#twelve-week-calendar) into the marketing agent's playbook        |
| Friday, 45 minutes           | Owners                           | The weekly review                                                                                                                                 |

**The weekly review**

1. Read the measures below against their limits.
2. Read every reply of the week aloud. There will be few.
3. Go through the coach's proposals. Accept a lesson only if you agree with it and its evidence. Reject one that rests on a handful of emails.
4. Look at experiments the coach has started and lessons it has retired. Neither waited for you. The sales lead can bring a lesson back. If a test should not run, ask the developer to end it.
5. Check any playbook change against your own experience of approving drafts.
6. Decide one change for next week, and only one.

**Do not expect experiments to settle anything soon.** The coach may not start a test with fewer than 50 people per variant, and is told not to conclude anything from fewer than about 100 a side. At the reply rate of a [median sender, 0.74%](https://www.smartlead.ai/benchmarks/state-of-cold-email), 50 people bring less than one reply. In the first 90 days, your edits and rejections teach the system more than the reply rates do. Two opening variants are the most this volume can carry, which is why the sales lead removes the third [before 1 February](#rehearsal).

## Measures and stop rules

| Measure                                    | Limit                                                                                                                             | Who stops it                    | What to do                                                                                       |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------ |
| Bounce rate, 7 days                        | Over 3%, from 20 emails on                                                                                                        | The system switches sending off | Find the cause. See the note on small numbers                                                    |
| Bounce rate, last 200 emails               | Over 2%. [Hunter's advice](https://hunter.io/the-state-of-cold-email) is to stay below it                                         | Sales lead                      | Stop first emails and check the last ten addresses at their source                               |
| Complaint, in a reply or from the provider | One                                                                                                                               | Sales lead, the same day        | Pause the segment, read the email and answer the person. At two in one week, use the kill switch |
| Opt-outs, per person contacted             | Over 2%, after 100 people (our limit; Mailgun acts at [1.4% of emails](https://www.mailgun.com/legal/aup/) on lists with consent) | Sales lead                      | Pause the segment and change the angle                                                           |
| Replies                                    | None after 400 people, all segments together                                                                                      | Sales lead                      | Stop cold email and decide with the owners what replaces it                                      |
| Wrong facts about a prospect               | Two in a week                                                                                                                     | Sales lead                      | Stop first emails until the scout's records are checked                                          |
| Mailbox suspended or refused               | Once                                                                                                                              | Sales lead                      | Switch sending off. Do not open a new mailbox to get round it                                    |
| Approval backlog                           | Over two days                                                                                                                     | Sales lead                      | Lower `draftsPerRun`                                                                             |

**Bounces and small numbers.** With 20 to 33 emails sent in the last seven days, a single bounce is over 3% and stops everything. Expect this in the first two weeks. If you switch sending back on, it stops again until the bounced email is more than seven days old. So find the cause, remove similar addresses, and wait the seven days. Do not raise `pauseAtBounceRate`: the limit protects the domain, and a week's delay costs little.

**We cannot see spam reports.** The system does not measure complaints, and mailbox providers do not report them for a sender of our size. Google's advice is to stay [below 0.1% and never reach 0.3%](https://support.google.com/mail/answer/14229414?hl=en), which means that one report in a thousand emails already matters. Once a week, send an ordinary email from the outreach mailbox to test accounts at Gmail, Outlook.com and a company on Microsoft 365, and see where it lands.

### How to pause

| To stop               | Do this                                                                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Everything, now       | The kill switch in settings: no agent runs and nothing is sent                                                                                                                                                           |
| Sending only          | Set `sending.mode` to `off`. Approved emails wait                                                                                                                                                                        |
| A segment             | Switch the segment off. The scout looks for no new companies in it, and outreach writes no first emails and no follow-ups. Drafts that are already waiting have to be rejected by hand, and approved emails still go out |
| A region              | Switch the region off. New emails and approved ones are then refused                                                                                                                                                     |
| One person or company | Add the address or the domain to the do-not-contact list                                                                                                                                                                 |

## The starter prospect list

`src/data/growth/starter-prospects.json` holds 66 real companies, researched by hand in December 2026 and checked before they were added. It contains company facts only: no people, no email addresses and no fit scores. Nobody is contacted on the strength of the file.

| Segment          | Companies | Named person may be emailed | General mailbox only | No email |
| ---------------- | --------- | --------------------------- | -------------------- | -------- |
| Funded scale-ups | 17        | 9                           | 0                    | 8        |
| Agencies         | 11        | 7                           | 2                    | 2        |
| AI features      | 16        | 5                           | 4                    | 7        |
| Gulf             | 12        | 0                           | 4                    | 8        |
| Mid-market       | 10        | 9                           | 0                    | 1        |
| **Total**        | **66**    | **30**                      | **10**               | **26**   |

The channels in this table follow the code as it is today. The first column applies only once `namedContacts` is on; until then, those companies too can be reached only at a general mailbox. By country, the largest groups are the US (22), Saudi Arabia (10), the UAE (8) and the UK (5).

**How it is used**

1. **Import in groups, as in the table below.** The developer adds each group on the day its region or segment opens. The companies enter the pipeline as "new", without a score. Importing twice does no harm: companies already researched are left alone. The developer runs the import, because the function takes any part of the list and by default takes all of it.
2. **Research.** While imported companies wait, the scout researches them before it looks for new ones, six at a time. It opens each company's website, checks whether the signal still holds, looks for a newer one, gives a score, and finds the general mailbox or, once `namedContacts` is on, the people. For UK companies it also records the legal form. A company that has closed or does not fit gets a score below 65.
3. **Check by hand.** The sales lead reads all of these records, not ten a week, because they are the first people we write to.
4. **Write.** Outreach takes the highest scores first.

| When                                                          | Group                                                                                                                                                                              | Companies |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Week 3                                                        | US scale-ups (7) and agencies (4)                                                                                                                                                  | 11        |
| Week 8 (22 February)                                          | US companies shipping AI features, if the segment opens                                                                                                                            | 5         |
| Week 9 (1 March)                                              | UK agencies, when the UK region is switched on                                                                                                                                     | 2         |
| Week 11 (15 March)                                            | EU companies that may be written to, when the EU region is switched on: France 2, Ireland 1, Sweden 1, Lithuania 1. The Swedish and Lithuanian ones only if the AI segment is open | 5         |
| Week 12 (22 March)                                            | UAE and Saudi Arabia, when the MENA region and the Gulf segment are switched on                                                                                                    | 18        |
| Not yet                                                       | Egypt and Jordan. Their law was not researched, and the code blocks them                                                                                                           | 4         |
| Not yet                                                       | Germany 3, Denmark 2, Netherlands 2, Italy, Poland, Spain and Switzerland 1 each. Email is not an option there                                                                     | 11        |
| After two references are confirmed, and the segment is opened | Mid-market, each when its region is open                                                                                                                                           | 10        |

**The eleven that are held back.** Once `namedContacts` is on, the scout may record people there who never receive an email, and so never get the notice that the [law requires](compliance.md#telling-people-article-14). Do not import these companies until the lawyer says how to inform such people. Until then the founder may approach them only through an introduction. For the same reason, once the EU region is on, the sales lead adds one line to the scout's playbook: "Do not record people in countries where email is blocked."

**The Gulf companies.** Ten of the 18 are in the Gulf segment, two are agencies and six are in the AI segment, so those six wait if that segment is closed. Email is blocked in Saudi Arabia, so importing its ten companies only helps to prepare introductions. Whether Saudi or Georgian law requires us to tell the people recorded there was not researched. Ask the lawyer, and work from the file alone until there is an answer.

**Why not all at once.** Once `namedContacts` is on, the scout records people as it researches. People in the EU and the UK must be told within a month, and the system erases anyone who has not been written to after 30 days. So do not import companies before we can write to them. The scout can also save a company only under a segment that is switched on.

**Signals age.** The file holds 84 signals, and 15 have no date. By 1 February, only 29 of the 66 companies will have a dated signal from the last 90 days, unless the scout finds newer ones. It is better to drop a company than to quote old news.

**How the scout extends it.** At 06:00, 09:30, 13:00 and 16:30 every day, weekends included, it searches for the signals of one segment, such as funding news, job posts, changes in leadership and launches. It takes the segments that are switched on in turn. It checks that the company is not already known or on the do-not-contact list, confirms the facts on the company's own website, and saves the company, with its general mailbox or its people, and the source pages. It does not open LinkedIn, and it does not copy lists.
