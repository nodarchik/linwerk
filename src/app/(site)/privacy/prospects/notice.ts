import type { LegalDoc } from "@/data/legal";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";

/** A period in the words people use for it: 30 days, 12 months, 2 years. */
function period(days: number): string {
  if (days >= 730 && days % 365 === 0) return `${days / 365} years`;
  if (days === 365) return "12 months";
  return `${days} days`;
}

/**
 * The periods the system starts with. The page is built without the database, so it cannot follow a change made in the
 * panel: Settings says there that this text has to be changed too.
 */
const { neverContactedDays, noResponseDays, answeredDays, traceDays } = DEFAULT_SETTINGS.retention;

/**
 * What we tell the business contacts we write to (Article 14 of the GDPR). It describes what the growth system does,
 * so it changes when that changes: what is held is the contacts table and the research notes (agents/brief.ts), and
 * what is erased when is in retention.ts. The 30 days after a date to come back are a fixed number there, not a setting.
 */
export const PROSPECT_NOTICE: LegalDoc = {
  title: "How we handle business contact details",
  crumb: "Business contacts",
  summary:
    "What Linwerk records about the business contacts it writes to, where the details come from, and how to stop it.",
  updated: "28 December 2026",
  body: [
    "This page is for people we contact, or may contact, because of their work. You did not give us your details yourself, so here is what we hold, why, and how to make us stop.",
    "What you send us through this website is covered by our privacy policy.",
    { h: "You can stop this at any time" },
    "You have the right to object to our use of your details to offer you our services. You do not need to give a reason and it costs nothing. Use the unsubscribe link in any of our emails, or write to info@linwerk.com. We then stop writing to you for good.",
    { h: "Who we are" },
    "Linwerk is a software engineering company based in Tbilisi, Georgia. We are the controller of the data described here, which means we decide how it is used and answer for it. You can reach us at info@linwerk.com.",
    { h: "What we hold" },
    {
      list: [
        "Your name, your role and your work email address.",
        "The company you work for, and the country you work in.",
        "A link to your public professional profile, if we found one.",
        "The public page where we found your email address.",
        "The messages between us, and short work notes about them.",
        "When we wrote to each other and how it stands, such as that you answered, that you objected or that your address does not work.",
        "Dates that matter for when we write, such as until when you are away or when you asked us to come back to you.",
        "The work records of our AI system, which can mention any of these.",
      ],
    },
    "Before we decide whether to write to you, we may look at your company’s website, recent public news and public registers, and, where we would write to you by name, at public pages about your work, such as your company’s team page, a conference programme or an article. We keep a short note of what we found and where, also when we then do not write.",
    "We do not look for private addresses, phone numbers or anything about your life outside work.",
    { h: "Where we found your details" },
    "On your company’s own website and in public professional sources. We may also use an address finder: a service that looks up the work email address for a name and a company, and tells us the public page it found it on. A colleague of yours may have given us your name or address when they answered us. We never buy contact lists. Our emails to people in the European Economic Area, Switzerland and the UK say where we found the address. If yours does not, ask us and we will tell you.",
    { h: "Why we use them, and our legal basis" },
    "We use your details to offer our engineering services to companies that are likely to need them, and to answer you if you reply.",
    "The legal basis is our legitimate interest in finding clients (Article 6(1)(f) of the GDPR and of the UK GDPR). We weighed it against your interests: we use only work details that were already public or that you or a colleague gave us, write only about your company’s work, send few messages and stop when you ask.",
    { h: "How long we keep them" },
    {
      list: [
        `If we never write to you: we erase your details ${period(neverContactedDays)} after we recorded them.`,
        `If we write and you do not answer: we erase them ${period(noResponseDays)} after our last message.`,
        `If you answer, even with “not interested”: we erase them ${period(answeredDays)} after the last message between us.`,
        `If you object: we stop writing to you, and we erase your details ${period(noResponseDays)} after the last message between us, or sooner if you ask. Your email address stays on a list of people we must not contact, also after we have erased your other details. We use that list only to keep to this, and to count the objections.`,
        "If an email comes back because your address does not work: we stop writing to it, and it can go on the same list. One of us can take it off again, for example if the address works after all.",
        `If we decide ourselves not to write to you any more: your address, or the web address of your company, goes on the same list, and we erase your other details ${period(noResponseDays)} after the last message between us. One of us can take it off again.`,
      ],
    },
    "Two things can make these periods longer. If a message may be an answer from you, such as an unusual automatic reply, we count it as one. And when one of us takes over the conversation with you, we count from the day we mark that as done, if it is later than the last message.",
    "Erasing covers your name, your role, your address, the link to your profile, the messages between us and our notes about you. What stays is an entry without them: your company, your country, the dates of our messages and what came of them. Our notes about your company stay too, but we take your name, your address and the link to your profile out of them.",
    "We keep your details longer in these cases:",
    {
      list: [
        "Something about you is still waiting for one of us, such as a question you asked.",
        "You answered and your company is our client.",
        "You asked us to come back to you later. We can then keep your details until 30 days after that date.",
      ],
    },
    `The work records of our AI system are deleted after ${period(traceDays)}. What stays are its figures, the web addresses of the companies it looked at, and entries about companies, pauses and settings that do not name you. If we erase your details before that, we take your name, your address and the link to your profile out of these records too.`,
    `The short note of what we found about your company and your work is kept apart from these records. We delete what it says about your work ${period(traceDays)} after we made it. The rest can include a sentence from a public page that names you, and we delete it ${period(noResponseDays)} after we made the note. Both can take longer while the message it was made for is still waiting with us. When we erase your details, we delete the notes made for messages to you, and take your name out of our other notes.`,
    `The reports our AI system writes for us can also mention people. We keep their text for ${period(answeredDays)}, and the date and figures for longer. When we erase your details, we take the same things out of the reports, the title included.`,
    `If a colleague gave us your name or address, it can stay in their message and in our note about it until we erase your colleague’s details. If the message came from a shared address of your company, or from an address we have no record of, we erase both ${period(answeredDays)} after the message, or ${period(noResponseDays)} after it if it asked us to stop or its sender objected. The cases above in which we keep details longer apply here too.`,
    `A shared address of a company, such as info@, is not erased unless we recorded it with a person’s name, because it does not belong to one person. What we write to it first stays with it. Our answers to messages that came from there can greet somebody by name, so we erase their text ${period(answeredDays)} after we sent them, or ${period(noResponseDays)} after that if somebody there asked us not to write to it any more.`,
    "The erasing runs by itself once a day. While we have paused our system it waits, and it catches up when the system runs again. It does not reach any backups of our database, or the copies of messages and reports in our own mailboxes. If you ask us to erase your details, tell us if you want those copies deleted as well.",
    { h: "Who receives them" },
    "Companies that work for us: the providers of our email, of our website and database hosting, and of the AI system described below. If we use an address finder, it receives your name and your company’s web address. These companies may use your details only to provide their service to us. We also give details to authorities where the law requires it. We do not sell them.",
    { h: "Outside your country" },
    "We are in Georgia, which is outside the European Economic Area and the UK, so your details are used there. Some of our providers may handle them in other countries as well. When we pass them on, we use the safeguards the law requires, such as standard contractual clauses. Write to us if you want to know more about them.",
    { h: "How we use AI" },
    "An AI system helps us research companies, choose whom to contact, draft messages and read the answers. People at Linwerk are responsible for what is sent.",
    { h: "Your rights" },
    {
      list: [
        "Access: ask what we hold about you and get a copy.",
        "Correction: ask us to put right what is wrong.",
        "Erasure: ask us to delete your details.",
        "Restriction: ask us to stop using them while a question is settled.",
        "Objection: tell us to stop, at any time and without giving a reason.",
        "Complaint: complain to the data protection authority in the country where you live or work.",
      ],
    },
    "To use any of these rights, write to info@linwerk.com. To stop our emails, the unsubscribe link in each of them is enough. We reply within 30 days.",
    { h: "Changes" },
    "If we change this notice, we publish the new version on this page and update the date above.",
  ],
};
