import assert from "node:assert/strict";
import { test } from "node:test";
import { bounceDetails, rawKind, stripQuoted, type RawMail } from "@/lib/growth/inbound";

const mail = (over: Partial<RawMail> = {}): RawMail => ({
  messageId: "<m1@acme.example>",
  inReplyTo: null,
  references: [],
  from: "test.person@acme.example",
  fromName: "Test Person",
  to: "nika@outreach.example",
  subject: "Re: your open roles",
  text: "Thanks, tell me more.",
  headers: {},
  date: new Date("2026-12-23T10:00:00Z"),
  ...over,
});

const OUR_FOOTER = `Not relevant? Reply "unsubscribe" or use https://linwerk.example/unsubscribe?t=1.abc and I will not write again.`;

test("delivery failures are recognised as bounces", () => {
  const dsn = mail({
    from: "postmaster@acme.example",
    headers: { "content-type": "multipart/report; report-type=delivery-status; boundary=b" },
  });
  assert.equal(rawKind(dsn), "bounce");
  assert.equal(
    rawKind(mail({ headers: dsn.headers })),
    "bounce",
    "the content type alone is enough",
  );
  assert.equal(
    rawKind(mail({ from: "mailer-daemon@googlemail.example", subject: "Hello" })),
    "bounce",
  );
  assert.equal(rawKind(mail({ headers: { "x-failed-recipients": "a@acme.example" } })), "bounce");
  assert.equal(
    rawKind(
      mail({
        from: "x@acme.example",
        fromName: "Mail Delivery System",
        subject: "Undeliverable: Hi",
      }),
    ),
    "bounce",
  );
});

test("vacation replies in English, German and French are automatic", () => {
  for (const subject of [
    "Automatic reply: your open roles",
    "Out of Office: your roles",
    "OOO until Monday",
    "Abwesenheitsnotiz",
    "Automatische Antwort: Ihre Nachricht",
    "Abwesend bis 4. Januar",
    "Réponse automatique : votre message",
    "Absence du bureau",
    "Message d’absence",
  ]) {
    assert.equal(rawKind(mail({ subject, text: "I am away." })), "auto", subject);
  }
  assert.equal(rawKind(mail({ headers: { "auto-submitted": "auto-replied" } })), "auto");
  assert.equal(rawKind(mail({ headers: { precedence: "auto_reply" } })), "auto");
  assert.equal(rawKind(mail({ headers: { "auto-submitted": "no" } })), "reply");
  // Exchange puts this on people's own mail too; reading it as automatic would leave the sequence running.
  assert.equal(rawKind(mail({ headers: { "x-auto-response-suppress": "All" } })), "reply");
});

test("an opt-out in the first words is recognised", () => {
  for (const text of [
    "unsubscribe",
    "UNSUBSCRIBE please",
    "Please remove me",
    "please remove me from your list",
    "Hi Nika,\n\nPlease remove me.",
    "Stop",
    "STOP.",
    "Please stop emailing me",
    "Stop sending these",
    "Don’t contact me again",
    "Do not email me",
    "Take me off your list",
    "Opt out",
    "Kindly remove my email",
  ]) {
    assert.equal(rawKind(mail({ text })), "unsubscribe", text);
  }
  assert.equal(rawKind(mail({ subject: "unsubscribe", text: "" })), "unsubscribe");
  assert.equal(
    rawKind(
      mail({ subject: "unsubscribe", text: "", headers: { "auto-submitted": "auto-generated" } }),
    ),
    "unsubscribe",
  );
});

test("a normal reply stays a reply", () => {
  for (const text of [
    "Thanks, tell me more.",
    "We had to stop hiring last year, but things changed. Can you send details?",
    "Stop by our office on Tuesday, happy to talk.",
    "Hi Nika, we could remove one of the roles if your people can cover it.",
    `Sounds interesting, send two CVs.\n\nOn Wed, 23 Dec 2026 at 10:00, Nika <nika@outreach.example> wrote:\n> Hello\n> ${OUR_FOOTER}`,
    `Yes please.\n\n${"_".repeat(32)}\nFrom: Nika <nika@outreach.example>\nSent: 23 December 2026\n\n${OUR_FOOTER}`,
  ]) {
    assert.equal(rawKind(mail({ text })), "reply", text);
  }
});

test("quoted text is cut in Gmail, Outlook and Apple Mail styles", () => {
  const quoted = [
    "On Wed, 23 Dec 2026 at 10:00, Nika <nika@outreach.example> wrote:\n> earlier",
    "On Wed, 23 Dec 2026 at 10:00, Nika at Linwerk <nika@outreach.example>\nwrote:\n> earlier",
    "> On 23 Dec 2026, at 10:00, Nika <nika@outreach.example> wrote:\n> earlier",
    "Am 23.12.2026 um 10:00 schrieb Nika <nika@outreach.example>:\n> earlier",
    "Le 23 déc. 2026 à 10:00, Nika <nika@outreach.example> a écrit :\n> earlier",
    "-----Original Message-----\nFrom: Nika\nearlier",
    "-----Ursprüngliche Nachricht-----\nVon: Nika\nearlier",
    `${"_".repeat(32)}\nFrom: Nika\nSent: Wednesday\nearlier`,
    "From: Nika <nika@outreach.example>\nSent: Wednesday, 23 December 2026\nTo: Test\nSubject: Hi\n\nearlier",
    "Von: Nika <nika@outreach.example>\nGesendet: Mittwoch\nAn: Test\n\nearlier",
    "De : Nika <nika@outreach.example>\nEnvoyé : mercredi\nÀ : Test\n\nearlier",
    "-- \nTest Person\nHead of Testing",
  ];
  for (const tail of quoted)
    assert.equal(stripQuoted(`Sure, Thursday.\r\n\r\n${tail}`), "Sure, Thursday.", tail);
  assert.equal(
    stripQuoted("From: what I hear, this works.\nTell me more."),
    "From: what I hear, this works.\nTell me more.",
  );
});

test("an answer written below the quote is kept", () => {
  const below =
    "On Wed, 23 Dec 2026, Nika <nika@outreach.example> wrote:\n> Hello\n> There\n\nunsubscribe";
  assert.equal(stripQuoted(below), "unsubscribe");
  assert.equal(rawKind(mail({ text: below })), "unsubscribe");
});

test("a bounce names the failed address and tells permanent from temporary", () => {
  const report = (status: string) =>
    mail({
      from: "mailer-daemon@mx.acme.example",
      text: `Your message could not be delivered. Contact postmaster@mx.acme.example.\n\nFinal-Recipient: rfc822; Gone@acme.example\nStatus: ${status}\n`,
    });
  assert.deepEqual(bounceDetails(report("5.1.1")), {
    addresses: ["gone@acme.example"],
    permanent: true,
  });
  assert.deepEqual(bounceDetails(report("4.4.1")), {
    addresses: ["gone@acme.example"],
    permanent: false,
  });
  const plain = mail({
    from: "mailer-daemon@mx.acme.example",
    text: "Delivery to nika@outreach.example's recipient gone@acme.example failed: user unknown",
  });
  assert.deepEqual(bounceDetails(plain), { addresses: ["gone@acme.example"], permanent: true });
  const header = mail({
    headers: { "x-failed-recipients": "gone@acme.example" },
    text: "450 4.2.0 try later",
  });
  assert.deepEqual(bounceDetails(header), { addresses: ["gone@acme.example"], permanent: false });
});
