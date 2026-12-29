import assert from "node:assert/strict";
import { test } from "node:test";
import {
  closedReason,
  countryCode,
  isAboutScore,
  judgeRecipient,
  senderProblems,
  usableChannel,
  type RecipientFacts,
} from "@/lib/growth/compliance";
import {
  COUNTRY_RULES,
  FREE_MAIL,
  isCorporateBody,
  isRoleAddress,
  mailboxKind,
  recipientRule,
  regionOf,
  ruleFor,
} from "@/lib/growth/compliance-rules";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";

/** As shipped: named people are switched off. */
const defaults: Settings = DEFAULT_SETTINGS;
/** With named people switched on the country table decides, which is what most of these tests are about. */
const settings: Settings = mergeSettings(defaults, { outreach: { namedContacts: true } });
const allRegions = mergeSettings(settings, { regions: { OTHER: true } });

interface Over {
  contact?: Partial<RecipientFacts["contact"]>;
  company?: Partial<RecipientFacts["company"]>;
  step?: number;
  suppressed?: string | null;
  othersContacted?: number;
  isReply?: boolean;
  relatedStop?: string | null;
}

function facts(country: string | null, over: Over = {}): RecipientFacts {
  return {
    contact: {
      email: "test.person@acme.example",
      email_kind: "named",
      email_status: "unverified",
      status: "new",
      country: null,
      ...over.contact,
    },
    company: {
      country,
      fit_score: 80,
      stage: "qualified",
      legal_form: "Ltd",
      legal_form_source: "https://acme.example/legal",
      ...over.company,
    },
    step: over.step ?? 0,
    suppressed: over.suppressed ?? null,
    othersContacted: over.othersContacted ?? 0,
    isReply: over.isReply,
    relatedStop: over.relatedStop,
  };
}

const general = { email: "info@acme.example", email_kind: "role" as const };

const why = (f: RecipientFacts, s: Settings = settings) => judgeRecipient(f, s).blocks.join(" | ");

// ---------------------------------------------------------------------------------------------------------------------
// The setting for named people

test("named people are off by default, also for settings saved before the switch existed", () => {
  assert.equal(defaults.outreach.namedContacts, false);
  const saved = { outreach: { preparedPerDay: 1, sequenceDays: [0, 5] }, regions: { UK: false } };
  const merged = mergeSettings(defaults, saved);
  assert.equal(merged.outreach.namedContacts, false);
  assert.equal(merged.outreach.preparedPerDay, 1);
  assert.equal(
    mergeSettings(defaults, { outreach: { namedContacts: true } }).outreach.namedContacts,
    true,
  );
});

test("with the setting off every address that is not a general mailbox is blocked, in every country", () => {
  for (const country of [...Object.keys(COUNTRY_RULES), "EE", "ZZ", null]) {
    for (const contact of [{}, { email: "jane@acme.example", email_kind: "role" as const }]) {
      assert.match(
        why(facts(country, { contact }), defaults),
        /"Contacting named people" is switched off in Settings/,
        `${country}`,
      );
    }
  }
  // Someone already in a sequence when it is switched off gets no further email either.
  const mid = facts("US", { step: 1, contact: { status: "in_sequence" } });
  assert.equal(judgeRecipient(mid, settings).ok, true);
  assert.equal(judgeRecipient(mid, defaults).ok, false);
  // General mailboxes go on, and so do answers to people who wrote to us.
  assert.equal(why(facts("US", { contact: general }), defaults), "");
  assert.equal(why(facts("US", { isReply: true, contact: { status: "replied" } }), defaults), "");
});

// ---------------------------------------------------------------------------------------------------------------------
// The country table

test("with the setting on a named address may be emailed where the table allows it", () => {
  const review = { US: false, us: false, GB: false, IE: true, FR: true, FI: true };
  for (const [country, needsReview] of Object.entries(review)) {
    const v = judgeRecipient(facts(country), settings);
    assert.equal(v.ok, true, `${country}: ${v.blocks.join("; ")}`);
    assert.equal(v.needsReview, needsReview, country);
  }
});

test("some countries allow only a general mailbox, with a person's review", () => {
  for (const country of [
    "SE",
    "BE",
    "NO",
    "AE",
    "BH",
    "CA",
    "EE",
    "HR",
    "HU",
    "LT",
    "LU",
    "LV",
    "SI",
    "SK",
  ]) {
    assert.match(
      why(facts(country), allRegions),
      /only a company's published general address/,
      country,
    );
    const role = judgeRecipient(facts(country, { contact: general }), allRegions);
    assert.equal(role.ok, true, `${country}: ${role.blocks.join("; ")}`);
    assert.equal(role.needsReview, true, country);
  }
});

test("consent countries, and those nobody has checked, are blocked for a general mailbox too", () => {
  const consent = "DE AT CH PL ES DK IT NL CZ GR RO MT SA QA OM IL GE";
  const unchecked = "PT BG CY IS LI KW TR EG JO ZZ";
  for (const country of `${consent} ${unchecked}`.split(" ")) {
    assert.equal(ruleFor(country).policy, "block", country);
    for (const contact of [{}, general]) {
      for (const s of [allRegions, mergeSettings(defaults, { regions: { OTHER: true } })]) {
        assert.match(why(facts(country, { contact }), s), /no unsolicited email/, country);
      }
    }
  }
});

test("a missing country is unknown, and unknown is blocked", () => {
  for (const company of [null, ""]) {
    const v = judgeRecipient(facts(company, { contact: general }), allRegions);
    assert.equal(v.ok, false);
    assert.match(v.blocks.join(), /Unknown country: no unsolicited email/);
  }
  // A person's country does not make up for a company whose country nobody knows.
  assert.match(why(facts(null, { contact: { ...general, country: "US" } }), allRegions), /Unknown/);
});

test("when the person's country and the company's differ, the stricter rule applies", () => {
  const of = (person: string | null, company: string, contact = {}) =>
    judgeRecipient(facts(company, { contact: { ...contact, country: person } }), settings);
  for (const [person, company] of [
    ["DE", "US"],
    ["US", "DE"],
  ]) {
    const v = of(person, company, general);
    assert.match(v.blocks.join(), /^DE: no unsolicited email/);
    assert.match(v.policy ?? "", /^DE: block/);
  }
  for (const [person, company] of [
    ["SE", "US"],
    ["US", "SE"],
  ]) {
    assert.match(of(person, company).blocks.join(), /^SE: only a company's/);
    assert.equal(of(person, company, general).ok, true);
  }
  // Equally strict countries: a review asked for by either one stands.
  assert.equal(of("US", "FR").needsReview, true);
  assert.equal(of("FR", "US").needsReview, true);
  assert.equal(of(null, "US").needsReview, false);
  assert.equal(recipientRule(null, "us").country, "US");
  // A region that is switched off counts for either side as well.
  const noEu = mergeSettings(settings, { regions: { EU: false } });
  for (const f of [
    facts("US", { contact: { country: "FR" } }),
    facts("FR", { contact: { country: "US" } }),
  ]) {
    assert.match(why(f, noEu), /region EU is switched off/);
  }
});

test("every rule is stated in one or two sentences and names its source", () => {
  for (const [country, rule] of Object.entries(COUNTRY_RULES)) {
    assert.ok(rule.law && rule.note, country);
    assert.match(rule.source, /^https:\/\//, country);
    assert.ok(rule.note.split(/(?<=[a-z)]\.) (?=[A-Z])/).length <= 2, `${country}: ${rule.note}`);
    assert.ok(rule.policy === "allow" || rule.review, country);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// The United Kingdom

test("a British recipient needs a corporate legal form on record, with the page it was read on", () => {
  const gb = (company: Over["company"], contact: Over["contact"] = general) =>
    why(facts("GB", { company, contact }));
  for (const s of [settings, defaults]) {
    assert.equal(why(facts("GB", { contact: general }), s), "");
  }
  assert.equal(gb({ legal_form: "LLP" }, {}), "");
  assert.match(gb({ legal_form: null, legal_form_source: null }), /legal form is not on record/);
  assert.match(gb({ legal_form: " " }), /legal form is not on record/);
  assert.match(gb({ legal_form: "Sole trader" }), /"Sole trader" is not known to be a company/);
  assert.match(gb({ legal_form_source: null }), /page that states the legal form "Ltd" is not/);
  assert.match(gb({ legal_form_source: "their website" }), /page that states/);
  // Nobody else is asked for it, unless the person works in the United Kingdom.
  const bare = { legal_form: null, legal_form_source: null };
  assert.equal(why(facts("US", { company: bare })), "");
  assert.match(why(facts("US", { company: bare, contact: { country: "GB" } })), /legal form/);
  assert.match(why(facts("GB", { company: bare, contact: { country: "US" } })), /legal form/);
  // A reply to someone who wrote to us is not held up by it.
  assert.equal(why(facts("GB", { company: bare, isReply: true })), "");
});

test("a legal form counts as corporate only when it plainly is", () => {
  for (const form of [
    "Ltd",
    "Private limited company (Ltd), registered in England and Wales, company no. 01234567",
    "PLC",
    "Limited liability partnership",
    "LLP",
    "Community Interest Company",
    "Company limited by guarantee, not-for-profit",
    "Charitable incorporated organisation",
    "NHS Foundation Trust",
    "Local authority",
    "Inc.",
    "GmbH",
  ]) {
    assert.equal(isCorporateBody(form), true, form);
  }
  for (const form of [
    null,
    "",
    "Sole trader",
    "Sole proprietorship",
    "Partnership",
    "General partnership",
    "Limited partnership",
    "Unincorporated association",
    "Self-employed",
    "Unknown",
    "Probably Ltd",
    "Not a limited company",
    "Ltd?",
    "Trading as Acme",
  ]) {
    assert.equal(isCorporateBody(form), false, String(form));
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Mailboxes

test("a general mailbox is known by its local part, in several languages", () => {
  for (const local of `info hello hi contact office sales enquiries inquiries team mail business partnerships
    general.enquiries new-business contact_us info2 info-de sales.uk info+web INFO
    kontakt buero vertrieb empfang bonjour accueil commercial contacto ventas oficina
    contatti ufficio commerciale segreteria verkoop kantoor receptie`.split(/\s+/)) {
    assert.equal(mailboxKind(`${local}@acme.example`), "general", local);
    assert.equal(isRoleAddress(`${local}@acme.example`), true, local);
  }
});

test("a mailbox for another purpose is blocked everywhere, whatever the label or the setting", () => {
  for (const local of `jobs careers recruiting hr press media support help billing accounts legal privacy security
    abuse admin postmaster webmaster noreply no-reply do-not-reply hr-uk press.office customer.service it.support
    karriere bewerbung presse datenschutz buchhaltung kundenservice recrutement emploi facturation
    empleo prensa facturacion soporte lavoro stampa assistenza vacatures klantenservice boekhouding`.split(
    /\s+/,
  )) {
    const email = `${local}@acme.example`;
    assert.equal(mailboxKind(email), "functional", local);
    for (const s of [settings, defaults]) {
      const f = facts("US", { contact: { email, email_kind: "role" } });
      assert.match(why(f, s), /mailbox for another purpose/, local);
    }
  }
});

test("an address on neither list is a person's, whatever label an agent gave it", () => {
  for (const local of `jane jdoe jane.doe j_smith hi.nguyen hr.smith info.jones ceo reservations uk it 123`.split(
    " ",
  )) {
    const email = `${local}@acme.example`;
    assert.equal(mailboxKind(email), "named", local);
    const f = facts("BE", { contact: { email, email_kind: "role" } });
    assert.match(why(f), /not a named person/, local);
    assert.match(why(f, defaults), /named person's address/, local);
  }
  // The label does no harm the other way round either.
  const box = { email: "info@acme.example", email_kind: "named" as const };
  assert.equal(why(facts("BE", { contact: box })), "");
});

test("personal mailboxes are refused, national variants of the large providers included", () => {
  for (const domain of [
    "gmail.com",
    "hotmail.co.uk",
    "live.co.uk",
    "btinternet.com",
    "yahoo.fr",
    "outlook.de",
  ]) {
    assert.equal(FREE_MAIL.has(domain), true, domain);
    const v = judgeRecipient(
      facts("GB", { contact: { email: `test.person@${domain}` } }),
      settings,
    );
    assert.equal(v.ok, false, domain);
    assert.match(v.blocks.join(), /free-mail/);
  }
});

test("a suppression blocks first emails and replies alike", () => {
  for (const isReply of [false, true]) {
    const v = judgeRecipient(facts("US", { suppressed: "unsubscribed", isReply }), settings);
    assert.equal(v.ok, false);
    assert.match(v.blocks.join(), /suppression list \(unsubscribed\)/);
  }
});

test("people who opted out, bounced, said no or already replied get no sequence email", () => {
  for (const status of [
    "unsubscribed",
    "bounced",
    "do_not_contact",
    "not_interested",
    "replied",
    "interested",
    "finished",
  ] as const) {
    assert.equal(judgeRecipient(facts("US", { contact: { status } }), settings).ok, false, status);
  }
  for (const email_status of ["invalid", "bounced"] as const) {
    for (const isReply of [false, true]) {
      assert.equal(
        judgeRecipient(facts("US", { contact: { email_status }, isReply }), settings).ok,
        false,
      );
    }
  }
});

test("a reply passes the country rule, the region switch and the limits, but not an opt-out", () => {
  const reply = (over: Over) => judgeRecipient(facts("DE", { isReply: true, ...over }), settings);
  assert.equal(
    reply({
      contact: { status: "replied", email: "test.person@gmail.com" },
      step: 9,
      othersContacted: 9,
    }).ok,
    true,
  );
  assert.equal(reply({ contact: { status: "unsubscribed" } }).ok, false);
  assert.equal(reply({ contact: { status: "do_not_contact" } }).ok, false);
});

test("a company that a person chose is not held up by its fit score, but by everything else", () => {
  const low = facts("US");
  low.company.fit_score = 40;
  assert.match(why(low), /fit score 40 is below the bar/);
  low.company.chosen_at = new Date();
  assert.equal(why(low), "");
  low.company.fit_score = null;
  assert.equal(why(low), "");
  low.company.stage = "won";
  assert.match(why(low), /The company is marked "won"/);
  low.suppressed = "unsubscribed";
  assert.notEqual(why({ ...low, company: { ...low.company, stage: "qualified" } }), "");
});

test("a company without a fit score is told apart from one below the bar", () => {
  const bar = settings.scout.minFitScore;
  const said = (fit_score: number | null) =>
    judgeRecipient(facts("US", { company: { fit_score } }), settings).blocks;
  assert.deepEqual(said(null), [`This company has no fit score yet (the bar is ${bar})`]);
  assert.deepEqual(said(0), [`The fit score 0 is below the bar of ${bar}`]);
  for (const block of [...said(null), ...said(0)]) assert.ok(isAboutScore(block), block);
  const others = judgeRecipient(
    facts("DE", { step: 9, company: { stage: "won" } }),
    settings,
  ).blocks;
  assert.ok(others.length > 2);
  for (const block of others) assert.ok(!isAboutScore(block), block);
});

test("the sequence stops after the last touch and a company has a cap on people", () => {
  assert.equal(judgeRecipient(facts("US", { step: 2 }), settings).ok, true);
  assert.match(
    judgeRecipient(facts("US", { step: 3 }), settings).blocks.join(),
    /^At most 3 emails go to one person; this would be number 4$/,
  );
  assert.equal(judgeRecipient(facts("US", { othersContacted: 1 }), settings).ok, true);
  assert.match(
    judgeRecipient(facts("US", { othersContacted: 2 }), settings).blocks.join(),
    /limit is 2/,
  );
  // A follow-up to someone already in the sequence is not a new person at the company.
  assert.equal(judgeRecipient(facts("US", { step: 1, othersContacted: 2 }), settings).ok, true);
});

test("a low fit score or a closed company blocks", () => {
  assert.equal(judgeRecipient(facts("US", { company: { fit_score: 10 } }), settings).ok, false);
  assert.equal(judgeRecipient(facts("US", { company: { fit_score: null } }), settings).ok, false);
  for (const stage of ["won", "lost", "disqualified", "meeting"] as const) {
    assert.equal(judgeRecipient(facts("US", { company: { stage } }), settings).ok, false, stage);
  }
});

test("region switches are respected", () => {
  const noUk = mergeSettings(settings, { regions: { UK: false } });
  assert.match(judgeRecipient(facts("GB"), noUk).blocks.join(), /region UK is switched off/);
  assert.equal(judgeRecipient(facts("US"), noUk).ok, true);
  assert.deepEqual(["US", "GB", "CH", "NO", "AE", "GE"].map(regionOf), [
    "US",
    "UK",
    "EU",
    "EU",
    "MENA",
    "OTHER",
  ]);
});

test("a missing sender name or postal address is listed", () => {
  assert.equal(senderProblems(settings).length, 2);
  const blank = mergeSettings(settings, { sender: { name: "  ", postalAddress: "1 Test Street" } });
  assert.deepEqual(senderProblems(blank), ["Settings: the sender's name is empty"]);
  const full = mergeSettings(settings, {
    sender: { name: "Test Sender", postalAddress: "1 Test Street" },
  });
  assert.deepEqual(senderProblems(full), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Which countries are open at all

test("a country is open as far as the table, its region and the setting for people allow", () => {
  const everywhere = mergeSettings(defaults, { regions: { OTHER: true } });
  const noUk = mergeSettings(settings, { regions: { UK: false } });
  const cases: [string | null, Settings, ReturnType<typeof usableChannel>][] = [
    ["US", settings, "email"],
    ["us", settings, "email"],
    ["US", defaults, "general_mailbox"],
    ["BE", settings, "general_mailbox"],
    ["BE", defaults, "general_mailbox"],
    ["DE", settings, "linkedin"],
    ["DE", defaults, null],
    ["SA", defaults, null],
    ["GB", noUk, null],
    // Nobody has checked these: the region is off, and with it on the cautious default blocks email.
    ["ZZ", defaults, null],
    [null, settings, null],
    ["ZZ", everywhere, null],
    ["ZZ", allRegions, "linkedin"],
  ];
  for (const [country, s, channel] of cases)
    assert.equal(usableChannel(country, s), channel, `${country}`);
  assert.match(closedReason("DE", defaults), /^Germany is closed: no unsolicited email/);
  assert.match(closedReason("GB", noUk), /^United Kingdom is in a region that is switched off/);
  assert.match(closedReason(null, settings), /^An unknown country is in a region.*Everywhere else/);
});

test("the everyday codes for the United Kingdom and Greece are the ones of the table", () => {
  assert.deepEqual([" uk ", "EL", "gb", "", null].map(countryCode), ["GB", "GR", "GB", null, null]);
});

test("an open country and an allowed recipient are the same decision", () => {
  for (const s of [defaults, settings, allRegions]) {
    for (const country of [...Object.keys(COUNTRY_RULES), "EE", "ZZ"]) {
      const mailbox = judgeRecipient(facts(country, { contact: general }), s).ok;
      const person = judgeRecipient(facts(country), s).ok;
      const channel = usableChannel(country, s);
      assert.equal(mailbox, channel === "email" || channel === "general_mailbox", country);
      assert.equal(person, channel === "email", country);
    }
  }
});

test("a company that asked for it gets no more of a sequence, but an answer to its own message", () => {
  const stopped = { outreach_stopped_at: new Date() };
  for (const step of [0, 1])
    assert.match(why(facts("US", { step, company: stopped })), /this company has been stopped/);
  const reply = { isReply: true, company: stopped };
  assert.equal(why(facts("US", { ...reply, contact: { status: "replied" } })), "");
  assert.match(why(facts("US", { ...reply, contact: { status: "unsubscribed" } })), /not to be/);
});

test("a stop on another record of the company blocks a sequence and no answer", () => {
  const relatedStop = "Acme Europe";
  for (const step of [0, 1])
    assert.match(
      why(facts("US", { step, relatedStop })),
      /Outreach to Acme Europe has been stopped/,
    );
  assert.equal(why(facts("US", { relatedStop: null })), "");
  assert.equal(why(facts("US", { relatedStop, isReply: true })), "");
});

test("no message names a setting by its name in the code", () => {
  const seen = new Set<string>();
  for (const s of [defaults, settings, mergeSettings(settings, { regions: { US: false } })]) {
    for (const country of [...Object.keys(COUNTRY_RULES), "ZZ", null]) {
      for (const over of [{}, { contact: general }, { step: 9 }, { company: { fit_score: 1 } }]) {
        const v = judgeRecipient(facts(country, over), s);
        for (const m of [...v.blocks, ...v.warnings, closedReason(country, s)]) seen.add(m);
      }
    }
  }
  assert.ok(seen.size > 10);
  // The names of settings are written likeThis or like.this; "ePrivacy" is a word of the law.
  for (const message of seen)
    assert.doesNotMatch(
      message.replaceAll("ePrivacy", ""),
      /\b[a-z]+[A-Z]\w*\b|\b(?:settings|outreach|sending)\.\w/,
      message,
    );
});

test("no note of a country says that a person approves each email, because that holds for every country", () => {
  const notes = { ...COUNTRY_RULES, "EU without a rule of its own": ruleFor("LU") };
  for (const [country, { note }] of Object.entries(notes))
    assert.doesNotMatch(note, /person approves/i, country);
  // What the remark stood beside is still said, and the rules still ask for special care.
  assert.match(COUNTRY_RULES.IE.note, /a condition of lawfulness and a model judges it\.$/);
  assert.match(ruleFor("LU").note, /No national rule has been read in full\.$/);
  for (const rule of [COUNTRY_RULES.IE, COUNTRY_RULES.AE, COUNTRY_RULES.BH, ruleFor("LU")])
    assert.equal(rule.review, true);
});
