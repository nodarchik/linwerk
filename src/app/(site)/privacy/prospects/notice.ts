import type { LegalDoc } from "@/data/legal";

/**
 * What we tell the business contacts we write to (Article 14 of the GDPR). It describes what the growth system does,
 * so it changes when that changes: the periods are settings.retention, and what is held is the contacts table.
 */
export const PROSPECT_NOTICE: LegalDoc = {
  title: "How we handle business contact details",
  summary:
    "What Linwerk records about the business contacts it writes to, where the details come from, and how to stop it.",
  updated: "23 December 2026",
  body: [
    "This page is for people we contact, or may contact, because of their work. You did not give us your details yourself, so here is what we hold, why, and how to make us stop.",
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
      ],
    },
    "We do not look for private addresses, phone numbers or anything about your life outside work.",
    { h: "Where we found your details" },
    "On your company’s own website and in public professional sources. We never buy contact lists. Our emails to people in Europe and the UK say where we found the address. If yours does not, ask us and we will tell you.",
    { h: "Why we use them, and our legal basis" },
    "We use your details to offer our engineering services to companies that are likely to need them, and to answer you if you reply.",
    "The legal basis is our legitimate interest in finding clients (Article 6(1)(f) of the GDPR and of the UK GDPR). We weighed it against your interests: we use only work details that were already public, write only about your company’s work, send few messages and stop when you ask.",
    { h: "How long we keep them" },
    {
      list: [
        "If we never write to you: we erase your details 30 days after we recorded them.",
        "If we write and you do not answer: we erase them 12 months after our last message.",
        "If you answer: we keep them while we are in contact, or until you ask us to erase them.",
        "If you object: we keep your email address on a list of people we must not contact, for as long as we send emails like these. We use that list for nothing else.",
      ],
    },
    "After we erase your details, we keep the text of the emails we sent, without your address. The greeting may still show your first name.",
    { h: "Who receives them" },
    "Companies that work for us: the providers of our email, of our website and database hosting, and of the AI system described below. They may use your details only to provide their service to us. We also give details to authorities where the law requires it. We do not sell them.",
    { h: "Outside your country" },
    "We are in Georgia, which is outside the European Economic Area and the UK, so your details are used there. Some of our providers may handle them in other countries as well. When we pass them on, we use the safeguards the law requires, such as standard contractual clauses. Write to us if you want to know more about them.",
    { h: "How we use AI" },
    "An AI system helps us research companies, choose whom to contact and draft messages. People at Linwerk are responsible for what is sent.",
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
