import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeRecipient, senderProblems, type RecipientFacts } from "@/lib/growth/compliance";
import {
  FREE_MAIL,
  isRoleAddress,
  looksPersonal,
  regionOf,
  ruleFor,
} from "@/lib/growth/compliance-rules";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";

const settings: Settings = DEFAULT_SETTINGS;
const allRegions = mergeSettings(settings, { regions: { OTHER: true } });

interface Over {
  contact?: Partial<RecipientFacts["contact"]>;
  company?: Partial<RecipientFacts["company"]>;
  step?: number;
  suppressed?: string | null;
  othersContacted?: number;
  isReply?: boolean;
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
    company: { country, fit_score: 80, stage: "qualified", ...over.company },
    step: over.step ?? 0,
    suppressed: over.suppressed ?? null,
    othersContacted: over.othersContacted ?? 0,
    isReply: over.isReply,
  };
}

const general = { email: "info@acme.example", email_kind: "role" as const };

test("a named address may be emailed in the US, the UK and France", () => {
  for (const country of ["US", "GB", "FR", "us"]) {
    const v = judgeRecipient(facts(country), settings);
    assert.equal(v.ok, true, `${country}: ${v.blocks.join("; ")}`);
    assert.equal(v.needsReview, false, country);
  }
});

test("Germany, Austria, Poland and Spain are blocked, for a general mailbox too", () => {
  for (const country of ["DE", "AT", "PL", "ES"]) {
    for (const contact of [{}, general]) {
      const v = judgeRecipient(facts(country, { contact }), settings);
      assert.equal(v.ok, false, country);
      assert.match(v.blocks.join(), /prior consent/);
    }
  }
});

test("the Netherlands, Italy and the Emirates allow only a general mailbox, with a person's review", () => {
  for (const country of ["NL", "IT", "AE"]) {
    const named = judgeRecipient(facts(country), settings);
    assert.equal(named.ok, false, country);
    assert.match(named.blocks.join(), /general address/);
    const role = judgeRecipient(facts(country, { contact: general }), settings);
    assert.equal(role.ok, true, `${country}: ${role.blocks.join("; ")}`);
    assert.equal(role.needsReview, true, country);
  }
});

test("a person's address is not a general mailbox because it starts with a role word or is labelled role", () => {
  for (const email of [
    "hi.nguyen@acme.example",
    "hr.smith@acme.example",
    "info.jones@acme.example",
  ]) {
    assert.equal(isRoleAddress(email), false, email);
    assert.equal(judgeRecipient(facts("NL", { contact: { email } }), settings).ok, false, email);
  }
  // The scout labels any address saved without a name as "role"; the shape of the address still counts.
  for (const email of ["jan.devries@acme.example", "m_rossi@acme.example"]) {
    assert.equal(looksPersonal(email), true, email);
    const v = judgeRecipient(facts("IT", { contact: { email, email_kind: "role" } }), settings);
    assert.equal(v.ok, false, email);
  }
  for (const email of [
    "info@a.example",
    "info-de@a.example",
    "sales.uk@a.example",
    "contact_us@a.example",
    "info2@a.example",
  ]) {
    assert.equal(isRoleAddress(email), true, email);
  }
  // A general mailbox that is not on the list is taken from the record.
  for (const email of ["reservations@acme.example", "customer.service@acme.example"]) {
    const v = judgeRecipient(facts("NL", { contact: { email, email_kind: "role" } }), settings);
    assert.equal(v.ok, true, email);
  }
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

test("the sequence stops after the last touch and a company has a cap on people", () => {
  assert.equal(judgeRecipient(facts("US", { step: 2 }), settings).ok, true);
  assert.match(judgeRecipient(facts("US", { step: 3 }), settings).blocks.join(), /allows 3 emails/);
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

test("an unknown country gets the cautious default", () => {
  for (const country of [null, "ZZ"]) {
    assert.equal(ruleFor(country).policy, "role_only");
    assert.equal(judgeRecipient(facts(country), allRegions).ok, false);
    const v = judgeRecipient(facts(country, { contact: general }), allRegions);
    assert.equal(v.ok, true, v.blocks.join("; "));
    assert.equal(v.needsReview, true);
    // With the default settings the region "OTHER" is off altogether.
    assert.equal(judgeRecipient(facts(country, { contact: general }), settings).ok, false);
  }
});

test("the person's country decides before the company's, and region switches are respected", () => {
  assert.equal(judgeRecipient(facts("US", { contact: { country: "DE" } }), settings).ok, false);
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
