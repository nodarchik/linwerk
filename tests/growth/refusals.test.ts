import assert from "node:assert/strict";
import { test } from "node:test";
import { causeOfRefusal } from "@/lib/growth/refusals";

/** What a mail server's words are about: the recipient's address, our own account, or neither for certain. */

const CASES = {
  address: [
    "550 5.1.1 <x@company.example> No such user",
    "550-5.1.1 The email account that you tried to reach does not exist. Please try\n550 5.1.1 double-checking",
    "550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup",
    "550 5.1.0 Address rejected",
    "550 5.1.6 Recipient has moved",
    "550 5.2.1 The email account that you tried to reach is disabled",
    "550 No such user here",
    "550 <x@company.example>: Recipient address rejected: User unknown in virtual mailbox table",
    "553 Invalid recipient x@company.example",
    "550 Requested action not taken: mailbox unavailable",
    "554 delivery error: dd This user doesn't exist",
    "Status: 5.0.0\nDiagnostic-Code: smtp; 550 No such user here",
    "550 #5.1.0 Address rejected.",
    "host mx.company.example[192.0.2.7] said: 550 5.1.0 Address rejected",
    // Microsoft 365, and servers whose code says less than their words.
    "550 5.4.1 Recipient address rejected: Access denied. AS(201806281)",
    "550 5.5.0 Requested action not taken: mailbox unavailable (S2017062302)",
    "550 5.7.1 No such user!",
    "550 5.7.1 <x@company.example>: user unknown",
    "550 5.1.1 The sender's email was not delivered: the address does not exist",
  ],
  account: [
    "550 5.1.7 Invalid address",
    "550 5.1.8 Access denied, bad outbound sender",
    "550 5.1.90 Your message can't be sent because you've reached your daily limit for message recipients",
    "550-5.4.5 Daily user sending limit exceeded",
    "452 4.4.5 Try again tomorrow",
    "550 5.4.6 Unusual sending activity detected. Please try after sometime",
    "550 5.7.501 Access denied, spam abuse detected",
    "550 5.7.705 Access denied, tenant has exceeded threshold",
    "450 4.7.1 Rate limit exceeded, too much mail from a@outreach.example",
    "550 Domain outreach.example has exceeded the max emails per hour (30/30) allowed. Message discarded.",
    "554 5.7.1 Outgoing mail from this account is suspended",
    "554 5.7.1 Relay access denied",
    "550 relay not permitted",
    "550 Please turn on SMTP Authentication in your mail client",
    "550 Daily message quota exceeded",
    "550 You have reached a limit for sending mail",
    "550 Your account has been blocked",
    "550 5.1.0 <a@outreach.example>: Sender address rejected: User unknown in virtual mailbox table",
    "550 <a@outreach.example>: Sender address rejected: User unknown in local recipient table",
    "550 Unknown sender address",
    "550 Sender address does not exist",
    // The reason is given in the words, and with the codes, that are used for a recipient.
    "550-Requested action not taken: mailbox unavailable\n550 Sender address is not allowed.",
    "550 5.1.1 <a@outreach.example>: Sender address rejected: User unknown",
    "550 5.1.1 Sender address <a@outreach.example> does not exist",
    "550 5.1.0 Sending address not accepted due to spam filter",
    "550 From address is invalid",
    "550 5.1.0 MAIL FROM address rejected by policy",
    "550 Return path address does not exist",
    "550 Envelope sender address could not be verified: user unknown",
  ],
  other: [
    "552 5.2.2 Mailbox full, try later",
    "552 5.2.2 The email account that you tried to reach is over quota",
    "450 4.2.1 The user you are trying to contact is receiving mail at a rate that prevents additional messages",
    "550 5.2.1 The user you are trying to contact is receiving mail at a rate that prevents additional messages",
    "550 5.7.1 Rejected by policy",
    "554 5.7.1 Service unavailable; client host [5.1.1.10] blocked using a list",
    "552 5.3.4 Message size exceeds fixed limit",
    "550 mail-relay.company.example said: refused as spam",
    "451 4.7.1 Greylisted, try again later",
    "450 4.1.1 Address could not be verified, user unknown",
    "554 5.6.0 Message rejected",
    "550 5.1.0 192.0.2.7 is refused, see our list",
    "550 5.1.0 Message rejected by the spam filter",
    "550 5.4.1 No answer from the next host",
    "550 5.4.1 Recipient address rejected: 192.0.2.7 is on a blocklist",
    "550 5.7.1 Mailbox unavailable: blocked by policy",
    "552 5.2.2 Mailbox unavailable, over quota",
    "550 Refused",
    "",
  ],
} as const;

test("a refusal is put down to the address or to our account only when it says so", () => {
  for (const [cause, texts] of Object.entries(CASES))
    for (const text of texts) assert.equal(causeOfRefusal(text), cause, text);
});
