import assert from "node:assert/strict";
import { test } from "node:test";
import {
  awayUntil,
  bounceDetails,
  asksInPassing,
  capText,
  copiedTo,
  isDoubtfulAuto,
  mayOptOut,
  namedIn,
  needsPerson,
  onlyOptsOut,
  optsOut,
  rawKind,
  returnedIds,
  speaksForNamed,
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
    cause: "address",
  });
  assert.deepEqual(bounceDetails(report("4.4.1")), {
    addresses: ["gone@acme.example"],
    permanent: false,
    cause: "other",
  });
  const plain = mail({
    from: "mailer-daemon@mx.acme.example",
    text: "Delivery to nika@outreach.example's recipient gone@acme.example failed: user unknown",
  });
  assert.deepEqual(bounceDetails(plain), {
    addresses: ["gone@acme.example"],
    permanent: true,
    cause: "address",
  });
  const header = mail({
    headers: { "x-failed-recipients": "gone@acme.example" },
    text: "450 4.2.0 try later",
  });
  assert.deepEqual(bounceDetails(header), {
    addresses: ["gone@acme.example"],
    permanent: false,
    cause: "other",
  });
});

test("a notice says whether the address failed, our own mailbox or something else", () => {
  const cause = (text: string) => {
    const { permanent, cause } = bounceDetails(mail({ from: "mailer-daemon@mx.example", text }));
    assert.equal(permanent, true, text);
    return cause;
  };
  const report = (status: string, said: string) =>
    `Your message to gone@acme.example could not be delivered.\n\nFinal-Recipient: rfc822; gone@acme.example\nAction: failed\nStatus: ${status}\nDiagnostic-Code: smtp; ${said}\n`;
  assert.equal(cause(report("5.0.0", "550 No such user\n    here")), "address");
  assert.equal(cause(report("5.1.1", "550 5.1.1 user unknown")), "address");
  assert.equal(
    cause(report("5.4.1", "550 5.4.1 Recipient address\n rejected: Access denied. AS(201806281)")),
    "address",
  );
  assert.equal(cause(report("5.4.5", "550 5.4.5 Daily user sending limit exceeded")), "account");
  assert.equal(cause(report("5.7.1", "554 5.7.1 Message rejected as spam by policy")), "other");
  assert.equal(cause(report("5.2.2", "552 5.2.2 The email account is over quota")), "other");
  assert.equal(
    cause(
      "<gone@acme.example>: 550 no such user\n\n--- Below this line is a copy of the message.\n\nWe answer up to 200 emails per hour.",
    ),
    "address",
    "our own words below it do not count",
  );
  // The next server asked ours about the sender, in a notice that has no fields. Our address elsewhere says nothing.
  for (const said of [
    "host mx.acme.example said:\n550 Callout to <nika@outreach.example> failed: User unknown",
    "host mx.acme.example said: 550 5.1.1 <nika@outreach.example>: unknown user (in reply to RCPT TO)",
  ])
    assert.equal(cause(`<gone@acme.example>: ${said}`), "other", said);
  assert.equal(
    cause("From nika@outreach.example\n<gone@acme.example>: 550 5.1.1 User unknown"),
    "address",
  );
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

test("an opt-out may name the address or the domain it is about", () => {
  for (const text of [
    "Please remove info@acme.example from your mailing list.",
    "Hello,\n\nplease take info@acme.example off your list.",
    "Please unsubscribe info@acme.example",
    "Remove info@acme.example.",
    "Please remove acme.example from your database",
    "Do not send any more emails to info@acme.example",
    "Thank you, but please delete the address info@acme.example from your list.",
    "Bitte nehmen Sie info@acme.example aus Ihrem Verteiler.",
    "Bitte streichen Sie die Adresse info@acme.example aus Ihrem Verteiler.",
    "Merci de supprimer l'adresse info@acme.example de votre liste.",
    "Por favor, eliminen info@acme.example de su lista.",
    "Cancellate l'indirizzo info@acme.example",
    "Verwijder info@acme.example uit uw lijst",
  ]) {
    assert.equal(rawKind(mail({ text })), "unsubscribe", text);
    assert.equal(needsPerson(mail({ text })), null, text);
  }
  assert.equal(
    rawKind(mail({ subject: "Unsubscribe info@acme.example", text: "" })),
    "unsubscribe",
  );
  for (const text of [
    "Please remove tom@acme.example from the thread and add anna@acme.example, she is keen.",
    "Remove Node.js from the scope and send the offer to info@acme.example.",
    "We would like to talk. Write to info@acme.example",
  ])
    assert.equal(rawKind(mail({ text })), "reply", text);
  assert.deepEqual(
    namedIn(
      mail({
        subject: "Unsubscribe X@Other.example",
        text: "Please remove info@acme.example.\n\nTest\nwww.brand.example\n\n> to you@quoted.example",
      }),
    ),
    {
      addresses: ["x@other.example", "info@acme.example"],
      domains: ["other.example", "acme.example", "brand.example"],
    },
  );
});

test("an interested answer is no opt-out, or is shown to a person when it counts as one in doubt", () => {
  for (const text of [
    "Klingt interessant. Bitte nehmen Sie meine Kollegin aus dem Einkauf in Kopie.",
    "Bitte nehmen Sie meine Kollegin aus der Technik mit in den Verteiler.",
    "Klingt gut. Melden Sie uns bitte die Preise von allen Paketen.",
    "Keine Mail nötig, rufen Sie mich einfach morgen an.",
    "Please delete my last email, the right number is +49 30 1234. Thursday works.",
    "Don't send me a deck yet, call me on Tuesday instead.",
    "Perfecto, no me envíen el contrato todavía. Hablamos el martes.",
  ])
    assert.equal(rawKind(mail({ text })), "reply", text);
  for (const text of [
    "Stop, this is exactly what we need! Can we talk tomorrow?",
    "No more emails needed, let's just talk. Tuesday 10:00?",
    "Do not contact Anna, contact me directly: +44 20 1234.",
    "Don't write to me here, use anna@acme.example, we do need two engineers.",
    "Unsubscribe flows and email preferences are what we need",
    "Klingt gut, schreiben Sie mir bitte nicht mehr vor Januar, dann gerne.",
    "Me interesa. No me escriba a esta dirección, mejor a ana@acme.example",
    "Sounds good. Please remove tom@acme.example from the list and add me.",
    "Take me off your list and call me on Tuesday",
  ]) {
    assert.equal(rawKind(mail({ text })), "unsubscribe", text);
    assert.equal(needsPerson(mail({ text })), "more", text);
    assert.equal(onlyOptsOut({ subject: "Re: your open roles", text }), false, text);
  }
});

test("a message that says nothing but the opt-out needs no person, whatever stands around it", () => {
  for (const text of [
    "unsubscribe",
    "Stop writing to info@acme.example.",
    "Please don't send me any more emails.",
    "Don't send us emails",
    "Stop sending me your newsletter please",
    "Nehmen Sie uns bitte aus dem Verteiler!",
    "Bitte keine E-Mails mehr.",
    "No nos envíen más correos, por favor.",
    "Hi Nika,\n\nI am not the right person.\n\nUnsubscribe me please\n\nTest",
    "Thank you, but we are not interested. Please remove us from your list.",
    "I never signed up for this. Unsubscribe me.",
    "Please remove us from your list.\n\nTest van der Person\nHead of Purchasing\nTest Company Ltd",
    "Bitte entfernen Sie uns umgehend aus Ihrem Verteiler.\n\nMfG\nTest Person, Leiter Einkauf",
    "Bonjour,\n\nMerci de ne plus nous contacter.\n\nCordialement\nTest Person",
    "Please remove us and all our colleagues from your list and confirm.",
    "Unsubscribe\n\nGet Outlook for iOS<https://outlook.example>",
    "Bitte abmelden\n\nVon meinem iPhone gesendet",
    "unsubscribe\n\nTest Person | Head of Purchasing | Test Company Ltd\nT +49 30 1234",
    // Recognised before the patterns were narrowed, and still.
    "Don't send me cold emails",
    "Do not send us any proposals.",
    "Do not send me unsolicited commercial offers.",
    "Don't send me an email again",
    "Never send me another message",
    "Don't send me any of this.",
    "Please delete my previous email address from your list.",
    "Nehmen Sie uns aus Ihrer Kundendatei.",
    "Nehmen Sie uns, bitte, aus dem Verteiler.",
    "Bitte nehmen Sie unsere Adresse aus Ihren Unterlagen.",
    "Keine E-Mails dieser Art mehr, bitte.",
    "Bitte keine Werbung per Mail.",
    "Bitte keine Mails zuschicken.",
    "Keine Werbung erwünscht.",
    "No nos envíen ofertas.",
    "No me envíe su publicidad.",
    "No nos envíe ningún correo.",
  ]) {
    assert.equal(rawKind(mail({ text })), "unsubscribe", text);
    assert.equal(needsPerson(mail({ text })), null, text);
    assert.equal(onlyOptsOut({ subject: "Re: your open roles", text }), true, text);
  }
  assert.equal(onlyOptsOut({ subject: "Re: unsubscribe", text: "Call me" }), true);
  assert.equal(onlyOptsOut({ subject: "Hello", text: "Tell me more." }), false);
});

test("words that may be a no are for a person, and what sales emails say about unsubscribing is not", () => {
  for (const text of [
    "Ich möchte keine weiteren E-Mails erhalten.",
    "No thanks. Please don't email again.",
    "Je ne souhaite plus recevoir vos emails.",
    "No quiero recibir más correos.",
    "How do I unsubscribe?",
    "Leave us alone.",
    "We are not interested.",
    "Ich möchte keine E-Mails mehr von Ihnen.",
    "Bitte senden Sie uns keine E-Mails mehr.",
    "Hören Sie auf, uns zu schreiben.",
    "I don't want to receive your emails.",
    "I asked you to stop.",
    "Why do you keep emailing us?",
    "I would appreciate it if you would remove us from your list.",
    "I will report you if you don't stop emailing me.",
    "Your unsubscribe link does not work.",
    "I clicked the unsubscribe link and still get your emails.",
    "Ne m'écrivez plus.",
    "Quítenme de su lista",
    "Toglietemi dalla lista",
    "Haal mij van de lijst",
  ]) {
    assert.equal(rawKind(mail({ text })), "reply", text);
    assert.equal(mayOptOut(mail({ text })), true, text);
  }
  for (const text of [
    "We build apps. Open to a call?\n\nIf you do not want to hear from me, reply unsubscribe.",
    'Leads for you.\n\nNot interested? Just reply "no" and I won\'t email again.',
    "Great offer.\n\nTo opt out, reply STOP.",
    "I totally understand if you're not interested.",
    "Our offer.\n\nClick here to unsubscribe.",
    "Kein Interesse? Einfach kurz antworten.",
    "We remove the noise from your inbox.",
    "Don't want to receive these emails? Let me know.",
    "Let me know if you would like me to stop emailing.",
  ])
    assert.equal(mayOptOut(mail({ text })), false, text);
  const bulk = { text: "We are not interested.", headers: { "list-id": "<n.acme.example>" } };
  assert.equal(mayOptOut(mail(bulk)), false);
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
      "remove a@a.a.",
      "remove a.a.a ",
      "nehmen sie a@a.aa ",
      "take my a a ",
      "Aa ",
      "A\n",
      "Status: 5\n ",
      "not a ",
      "don't send me a ",
      "unsubscribe me and ",
      "do not want link ",
      "keine mails ",
      "no me envie a ",
      "a, ",
      "ab.",
      "From: a\n",
      "From: a\nTo: a@a.aa\n",
      "(#5.1.",
      "do not send any more ",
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
    needsPerson(m);
    onlyOptsOut(m);
    mayOptOut(m);
    namedIn(m);
    copiedTo(m, new Set());
    asksInPassing(m);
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

test("a failure notice that quotes our own address does not say that the recipient's is wrong", () => {
  const cause = (said: string) =>
    bounceDetails(
      mail({
        from: "mailer-daemon@mx.example",
        to: "nika@outreach.example",
        text: `Final-Recipient: rfc822; info@acme.example\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; ${said}`,
      }),
    ).cause;
  assert.equal(cause("550 5.1.1 <nika@outreach.example>: User unknown"), "other");
  assert.equal(cause("550 5.1.1 <info@acme.example>: User unknown"), "address");
});

test("a dead address is read in the usual words of older mail servers, and a passing refusal is none", () => {
  const read = (text: string) => {
    const { permanent, cause } = bounceDetails(mail({ from: "mailer-daemon@mx.example", text }));
    return `${permanent ? "failed" : "delayed"}: ${cause}`;
  };
  const qmail = (code: string) =>
    `Hi. This is the qmail-send program at mx.acme.example.\n\n<gone@acme.example>:\nSorry, no mailbox here by that name. (#${code})\n\n--- Below this line is a copy of the message.\n\nHi`;
  assert.equal(read(qmail("5.1.1")), "failed: address");
  assert.equal(read(qmail("4.3.0")), "delayed: other");
  assert.equal(
    read(
      "The original message was received at Wed, 23 Dec 2026 10:00:00\nfrom mx.example [192.0.2.7]\n\n   ----- The following addresses had permanent fatal errors -----\n<gone@acme.example>\n    (reason: 550 5.1.1 User unknown)\n",
    ),
    "failed: address",
  );
  assert.equal(
    read(
      "Original Message Details\nSender Address: nika@outreach.example\nRecipient Address: gone@acme.example\nError: 550 5.4.1 Recipient address rejected: Access denied.",
    ),
    "failed: address",
  );
  // The other server only ever put it off. Ours gave up and calls that final.
  const report = (said: string) =>
    `Final-Recipient: rfc822; info@acme.example\nAction: failed\nStatus: 5.0.0\nDiagnostic-Code: smtp; ${said}`;
  assert.equal(
    read(report("450 Requested action not taken: mailbox unavailable")),
    "failed: other",
  );
  assert.equal(
    read(report("550 Requested action not taken: mailbox unavailable")),
    "failed: address",
  );
  assert.equal(read(report("The address does not exist (5.1.1)")), "failed: address");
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
    ["Closed for the holidays. We reopen on Monday, January 4.", "2027-01-05"],
    ["I was at the fair on 4 January.", null],
    ["Away until 20 December 2026.", null],
  ] as const)
    assert.equal(until(text), day, text);
});

test("a short no after a few other words is an opt-out, and needs no person", () => {
  for (const text of [
    "Hi, no thank you. Unsubscribe please.",
    "Not for us. Remove us please.",
    "Not relevant for us. Please remove me, thanks.",
    "No thanks, remove from list please.",
    "Sorry, no. Please opt us out.",
    "Not interested. Unsubscribe now.",
    "Thanks, but remove us please.",
    "Not a fit. Do not contact us please.",
    "We are all set, thanks. Please remove me from your list.",
    "No thank you. Kindly remove us from your database.",
    "Thank you for the note, we are fully staffed at the moment and for all of next\nyear. Please remove me from your\nmailing list.",
  ]) {
    assert.equal(rawKind(mail({ text })), "unsubscribe", text);
    if (!text.includes("staffed")) assert.equal(needsPerson(mail({ text })), null, text);
  }
  for (const text of [
    "That sounds good. Don't email me on Friday, I am out.",
    "We need a tool that lets people unsubscribe in one click. Can you build it?",
    "Good timing. We had to remove two engineers from the project.",
  ])
    assert.equal(rawKind(mail({ text })), "reply", text);
});

test("a question about stored data is told apart from what a customer asks", () => {
  for (const text of [
    "Welche Daten haben Sie über mich gespeichert?",
    "Was haben Sie über mich gespeichert?",
    "Bitte teilen Sie mir mit, welche Daten Sie über mich speichern.",
    "What do you know about me?",
    "What do you hold about me? Please send me my personal data (GDPR)",
    "Under the GDPR, tell me where you got my details.",
    "Send me everything you have stored about me.",
    "Please delete everything you hold on me.",
    "Please restrict the use of my data.",
    "Quelles informations avez-vous sur moi ?",
    "D'où tenez-vous mon adresse ?",
    "¿Qué datos tienen sobre mí?",
    "¿De dónde sacaron mi correo?",
    "Quali informazioni avete su di me?",
    "Che dati avete su di me?",
    "Welke gegevens hebben jullie van mij?",
    "Can I see what you have on file about me?",
    "Who gave you my address?",
    "Ich möchte wissen, was Sie über mich gespeichert haben.",
    "Je voudrais savoir ce que vous avez sur moi.",
    "Hiermit verlange ich die Einschränkung der Verarbeitung.",
  ]) {
    assert.equal(needsPerson(mail({ text })), "data", text);
    // The law's month runs whatever a ticket system writes above it.
    const auto = mail({
      subject: "Automatic reply: Question",
      text,
      headers: { "auto-submitted": "auto-replied" },
    });
    assert.equal(isDoubtfulAuto(auto), true, text);
  }
  for (const text of [
    "What information do you need from me?",
    "What do you know about our industry?",
    "Everything you have about the project, please.",
    "Welche Daten brauchen Sie von uns?",
    "Was haben Sie für uns gefunden?",
    "Bitte schreiben Sie mir, was Sie von mir brauchen.",
    "Tell me what you have for us.",
    "Quelles informations souhaitez-vous de nous ?",
    "I am out of office until 4 January.",
  ])
    assert.equal(needsPerson(mail({ text })), null, text);
});

test("an opt-out that is limited, or is about something else, is read by a person and can be corrected", () => {
  for (const text of [
    "Please do not contact me before Monday.",
    "Do not contact us in January.",
    "Do not contact me by phone.",
    "Do not email me at this address, use anna@acme.example",
    "Don't email me at my old address any more.",
    "Don't write to me in German please.",
    "Do not contact me on weekends.",
    "Do not contact us via the web form.",
    "Don't send me emails with attachments.",
    "Please delete my old address.",
    "Please delete my name from the CC line.",
    "Remove us from the January slot.",
    "Remove me from the invite, add Anna.",
    "Take our name off the slide.",
    "Take me off mute",
    "Unsubscribe me from the newsletter but do send the offer we discussed",
    "Unsubscribe from the newsletter only please.",
    "Opt out of the trial?",
    "Stop. Call me.",
    "Don't email me, call me.",
    "Bitte löschen Sie meine alte Nummer.",
    "Löschen Sie uns nicht aus der Planung!",
    "Bitte streichen Sie uns für Montag, Mittwoch passt.",
    "Bitte schreiben Sie mir nicht vor Montag.",
    "Kontaktieren Sie mich bitte nicht telefonisch.",
    "Ne me contactez pas avant lundi.",
    // Whatever a plain no is not made of may limit it.
    "Do not contact me for the next three months.",
    "Do not contact me about this role.",
    "Do not contact me yet.",
    "Do not contact us in Q1.",
    "Don't contact me so often.",
    "Do not send me any more profiles of juniors.",
    "Take us off your list for two weeks.",
    "Bitte kontaktieren Sie mich nicht im Urlaub.",
    "No me escriban en verano.",
    "Ne me contactez plus à ce sujet.",
  ]) {
    const m = mail({ text });
    assert.equal(rawKind(m), "unsubscribe", text);
    assert.equal(needsPerson(m), "more", text);
    assert.equal(onlyOptsOut(m), false, text);
  }
  for (const text of [
    "Please remove us from all your lists now.",
    "Please do not contact us by phone or email again.",
    "Do not contact us again in any way.",
    "Never contact me by phone or email again.",
    "Remove me from your list immediately.",
    "Take me off this email chain.",
    "Remove me from future mailings.",
    "Delete my contact details from your records please",
    "Please remove my email address from your list.",
    "Bitte löschen Sie unsere E-Mail-Adresse.",
    "Retirez-nous de vos fichiers.",
    "Please remove test@acme.example [mailto:test@acme.example] from your\nlist.",
  ]) {
    const m = mail({ text });
    assert.equal(needsPerson(m), null, text);
    assert.equal(onlyOptsOut(m), true, text);
  }
});

test("an opt-out speaks for whom it names when it is about them, not when it only mentions them", () => {
  for (const text of [
    "I'd like info@acme.example to be removed from your mailing list.",
    "Please remove both info@acme.example and office@acme.example.",
    "Please remove all addresses ending in @acme.example from your list.",
    "info@acme.example wants to be removed from your list.",
    "Please remove our address\ninfo@acme.example from\nyour mailing list.",
    "Bitte info@acme.example löschen",
    "Hiermit melde ich info@acme.example vom Newsletter ab.",
    "Je vous prie de supprimer info@acme.example de votre liste.",
    "¿Pueden eliminar info@acme.example de su lista?",
    "Non scrivete più a info@acme.example",
    "Kunt u info@acme.example verwijderen uit uw lijst?",
    // A mail program writes the link behind the address.
    "Please remove info@acme.example<mailto:info@acme.example> from your list",
    "Please take info@acme.example <mailto:info@acme.example?subject=hello> off your list",
    "Bitte info@acme.example<mailto:info@acme.example> löschen",
    "info@acme.example <mailto:info@acme.example> wants to be removed from your list.",
    "Unsubscribe. We are acme.example.",
    "Please unsubscribe us.\n\nTest\nwww.acme.example",
  ]) {
    assert.equal(optsOut(mail({ text })), true, text);
    assert.equal(speaksForNamed(mail({ text })), true, text);
    assert.ok(namedIn(mail({ text })).domains.includes("acme.example"), text);
  }
  for (const text of [
    "No more emails to answer by hand - ask acme.example how.",
    "Stop sending invoices to acme.example by hand.",
    "Stop spam in your inbox! Our filter is trusted by acme.example.",
    "Stop emailing leads by hand. Teams like acme.example use our tool. Book a demo.",
    "Unsubscribe rates down 40% at acme.example. Want to know how?",
    "Opt out of high fees! acme.example saves 20%.",
    "Opt out of paper invoices like acme.example did.",
    "No more messages from angry customers, says acme.example.",
  ])
    assert.equal(speaksForNamed(mail({ text })), false, text);
});

test("an address counts as named in a signature and in the form that hides it, not in a quote", () => {
  const text =
    "Please stop.\n\nWrite to desk[at]other.example\n-- \nTest Person\ninfo (at) acme (dot) example\n\nOn Wed, 23 Dec 2026, Sender <a@b.example> wrote:\n> you@quoted.example";
  assert.deepEqual(namedIn(mail({ subject: "", text })).addresses, [
    "desk@other.example",
    "info@acme.example",
  ]);
});

test("the words strangers use to refuse are for a person", () => {
  for (const text of [
    "Hi, I would like to be removed from your list please.",
    "get me off this list",
    "Please lose my email address.",
    "Please cease all communication with our company.",
    "Please refrain from contacting us in the future.",
    "hiermit widerspreche ich der Nutzung meiner E-Mail-Adresse zu Werbezwecken.",
    "Bitte senden Sie uns keine weiteren Angebote.",
    "Lassen Sie uns bitte in Ruhe.",
    "STOP PUB",
    "Vi chiedo di cancellare il mio indirizzo dal vostro database",
    "Basta email per favore!",
    "Smettetela di scrivermi",
    "Wilt u ons niet meer benaderen?",
    "I am the owner of acme.example. Please stop all emails to our domain.",
    "Nobody at acme.example wants your emails.",
  ])
    assert.equal(mayOptOut(mail({ text })) || optsOut(mail({ text })), true, text);
});
