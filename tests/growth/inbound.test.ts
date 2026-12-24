import assert from "node:assert/strict";
import { test } from "node:test";
import {
  awayUntil,
  bounceDetails,
  capText,
  isDoubtfulAuto,
  needsPerson,
  optsOut,
  rawKind,
  returnedIds,
  stripQuoted,
  tokensIn,
  type RawMail,
} from "@/lib/growth/inbound";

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

test("an opt-out counts in front of every other kind, in the words people use", () => {
  const auto = { "auto-submitted": "auto-generated" };
  for (const over of [
    { text: "Please remove us from your mailing list and do not contact us again", headers: auto },
    { text: "unsubscribe", headers: { "auto-submitted": "auto-replied" } },
    { subject: "Absence of interest", text: "unsubscribe" },
    { subject: "Out of office", text: "Please take us off your list." },
    { text: "Remove our address" },
    { text: "Do not contact our company again." },
    { text: "Hi Nika,\n\nI am not the right person.\n\nUnsubscribe me please\n\nTest" },
    { subject: "Re: unsubscribe", text: "" },
    { subject: "unsubscribe 12.abc.def", text: "" },
    { text: "\u200bun\u200bsubscribe" },
    { text: "Bitte entfernen Sie mich aus Ihrem Verteiler." },
    { text: "Bonjour,\n\nMerci de me désinscrire de votre liste." },
    { text: "Por favor, no me contacten más." },
    { text: "Cancellami dalla lista" },
    { text: "Graag uitschrijven" },
  ])
    assert.equal(rawKind(mail(over)), "unsubscribe", JSON.stringify(over));
});

test("an opt-out after a few polite words counts, and an answer that only sounds like one does not", () => {
  for (const [text, person] of [
    ["Thanks for your email. Please remove me from your list.", null],
    ["Not interested, please do not contact us again.\n\nTest", null],
    ["No thanks, please unsubscribe me", null],
    ["Hi please unsubscribe me", null],
    ["Remove", null],
    ["Kein Interesse. Bitte keine weiteren E-Mails.", null],
    ["Bitte nehmen Sie uns aus dem Verteiler.", null],
    ["Bitte tragen Sie mich aus.", null],
    ["Retirez-moi de votre liste", null],
    ["Désabonnez-moi", null],
    // What stands before it is read by a person as well.
    [
      "Thanks, we have a team of our own now and need nobody else, so please unsubscribe us.",
      "more",
    ],
    ["I will complain to the ICO. Please do not email me again.", "data"],
  ] as const) {
    assert.equal(rawKind(mail({ text })), "unsubscribe", text);
    assert.equal(needsPerson(mail({ text })), person, text);
  }
  for (const text of [
    "Bitte nehmen Sie meine Kollegin Anna in Kopie.",
    "Nehmen Sie uns gerne in Ihre Liste auf.",
    "Bitte melden Sie uns Ihre Preise.",
    "Delete all the other options, we want B.",
    "Can we meet on Tuesday? Please don't contact me by phone, email is fine.",
    "Sounds good!\n\nTest\nTo stop these, unsubscribe here",
    "Tell me more. If it is no fit, please unsubscribe me.",
    "Yes. Stop by on Tuesday.",
  ])
    assert.equal(rawKind(mail({ text })), "reply", text);
});

test("our own footer opts nobody out, quoted or copied without marks", () => {
  const away = { subject: "Automatic reply: Your roles" };
  for (const text of [
    `I am away until Monday.\n\nOn Wed, 23 Dec 2026, Nika <n@outreach.example> wrote:\n> ${OUR_FOOTER}`,
    `I am away until Monday.\n\n${OUR_FOOTER}`,
  ]) {
    assert.equal(rawKind(mail({ ...away, text })), "auto", text);
    assert.equal(isDoubtfulAuto(mail({ ...away, text })), false, text);
  }
  assert.equal(rawKind(mail({ text: `Sounds good.\n\n${OUR_FOOTER}` })), "reply");
  // The last line of a newsletter is not said to us.
  const newsletter = mail({
    text: "News\n\nUnsubscribe",
    headers: { "list-id": "<n.acme.example>" },
  });
  assert.equal(optsOut(newsletter), false);
});

test("an automatic answer that may be more than an absence is for a person", () => {
  const away = "Automatic reply: Your roles";
  const typed = { "auto-submitted": "auto-generated" };
  for (const [over, doubtful] of [
    [{ subject: away, text: "I am away. To unsubscribe from our newsletter, write to Bea." }, true],
    [{ subject: away, text: "I have left the company." }, true],
    [{ subject: "Out of office", text: "not interested, never write again" }, true],
    [{ text: "No thanks, we do this ourselves.", headers: typed }, true],
    [
      { subject: away, text: "I am on leave until 4 January. Bea can help: bea@acme.example" },
      false,
    ],
    [{ text: "We have received your message. Ticket #4711.", headers: typed }, false],
    [{ text: "Ich bin im Urlaub.", headers: typed }, false],
  ] as const) {
    assert.equal(rawKind(mail(over)), "auto", over.text);
    assert.equal(isDoubtfulAuto(mail(over)), doubtful, over.text);
  }
});

test("a request about personal data is seen next to an opt-out and alone", () => {
  for (const [text, why] of [
    ["unsubscribe", null],
    [
      "Please remove me from your list.\n\nThanks and kind regards,\nTest Person\nHead of Testing at Test Company Ltd",
      null,
    ],
    ["Please delete my data and send me a copy of what you hold.", "data"],
    ["Remove me. Under GDPR I also want to know where you got my address.", "data"],
    ["Stop. My lawyer will be in touch.", "data"],
    ["Bitte löschen Sie meine Daten gemäß Art. 17 DSGVO.", "data"],
    ["Veuillez supprimer mes données personnelles.", "data"],
    ["Quiero ejercer el derecho sobre mis datos personales.", "data"],
    ["Which personal data do you hold on me?", "data"],
    [
      "Unsubscribe. Our new buyer starts in March and she may well want to talk to you about this then.",
      "more",
    ],
    ["Do you help with GDPR work as well?", null],
    ["Tell me more.", null],
  ] as const)
    assert.equal(needsPerson(mail({ text })), why, text);
});

test("no message can hold the process: every pattern's work grows with the length only", () => {
  const long = (s: string, n: number) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  const inputs: Partial<RawMail>[] = [
    // The input that took 37 seconds.
    { text: `Am xxxxxx${long("schrieb", 196)}${long(" ", 39_000)}\u2028x` },
    ...[
      "\n",
      " ",
      "On ",
      "Hi ",
      "a@",
      "a.",
      "1.",
      "until ",
      "delete my ",
      "> ",
      "\u200b",
      "24 may ",
      "please remove us from ",
      "nehmen sie uns ",
      ", ",
    ].map((s) => ({ text: long(s, 390_000) })),
    { headers: { "x-failed-recipients": long("a", 390_000), "content-type": long("a.", 390_000) } },
    { subject: long("re: ", 390_000), fromName: long("delivery ", 390_000) },
    { returned: long("Message-ID: <a", 200_000) },
  ];
  for (const over of inputs) {
    const m = mail(over);
    const from = performance.now();
    rawKind(m);
    bounceDetails(m);
    returnedIds(m);
    tokensIn(m);
    isDoubtfulAuto(m);
    awayUntil(m);
    const ms = performance.now() - from;
    assert.ok(ms < 1500, `${JSON.stringify(over).slice(0, 60)} took ${Math.round(ms)} ms`);
  }
});

test("a long mail is cut in the middle, so an opt-out at either end is still read", () => {
  const filler = "> an old line of the thread\n".repeat(10_000);
  assert.ok(capText(filler).length <= 40_000);
  assert.equal(rawKind(mail({ text: `Unsubscribe\n\n${filler}` })), "unsubscribe");
  assert.equal(rawKind(mail({ text: `${filler}\nPlease remove me.` })), "unsubscribe");
  assert.equal(capText("short"), "short");
});

test("a failure notice is tied to our message by what it returns", () => {
  const m = mail({
    from: "mailer-daemon@mx.acme.example",
    inReplyTo: "<a@outreach.example>",
    text: "Failed.\n\nMessage-ID: <c@outreach.example>\nSubject: Hi",
    returned:
      "Message-ID: <b@outreach.example>\nList-Unsubscribe: <https://linwerk.example/api/growth/unsubscribe?t=7.YQ.mac_-1>, <mailto:a@outreach.example>",
  });
  assert.deepEqual(returnedIds(m), [
    "<a@outreach.example>",
    "<b@outreach.example>",
    "<c@outreach.example>",
  ]);
  assert.deepEqual(tokensIn(m), ["7.YQ.mac_-1"]);
  assert.deepEqual(tokensIn(mail({ subject: "Unsubscribe 7.YQ.mac", text: "" })), ["7.YQ.mac"]);
});

test("an absence note's date is read, and the later of two readings counts", () => {
  const until = (text: string, date = "2026-12-23T10:00:00Z") =>
    awayUntil(mail({ subject: "Out of office", text, date: new Date(date) }))
      ?.toISOString()
      .slice(0, 10) ?? null;
  for (const [text, day] of [
    ["I am on leave until 4 January.", "2027-01-05"],
    ["Back on January 11th, 2027.", "2027-01-12"],
    ["Away 2026-12-23 to 2027-01-08", "2027-01-09"],
    ["Ich bin bis zum 10.01.2027 im Urlaub.", "2027-01-11"],
    ["Ich bin wieder ab dem 7. Januar da.", "2027-01-08"],
    ["Je serai absent jusqu'au 4 janvier 2027.", "2027-01-05"],
    ["Estaré de vuelta el 1 de febrero de 2027.", "2027-02-02"],
    ["Sono assente fino al 6 gennaio.", "2027-01-07"],
    ["I return on 03/04/2027", "2027-04-04"],
    ["I return on 13/02/2027", "2027-02-14"],
    // Not after half a year, whatever the note says.
    ["Parental leave until 1 December 2027.", "2027-06-21"],
    ["I am away. Back soon.", null],
    ["Back in January.", null],
    ["Away until 31 February.", null],
    ["I was at the fair on 4 January.", null],
    ["Away until 20 December 2026.", null],
  ] as const)
    assert.equal(until(text), day, text);
});
