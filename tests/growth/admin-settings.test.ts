import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

const SECRETS = {
  ANTHROPIC_API_KEY: "sk-fake-anthropic-4711",
  CRON_SECRET: "fake-cron-secret-4712",
  GROWTH_SECRET: "fake-growth-secret-4713",
  RESEND_API_KEY: "re_fake_resend_4714",
  LINKEDIN_ACCESS_TOKEN: "fake-linkedin-token-4715",
  LINKEDIN_AUTHOR_URN: "urn:li:organization:4716",
  HUNTER_API_KEY: "fake-hunter-key-4717",
};
const mailboxes = (imap = true, pass = "fake-app-password-4718") =>
  JSON.stringify([
    {
      address: "nika@outreach.example",
      user: "login-4719",
      pass,
      smtp: { host: "smtp.fake-4720.example", port: 465 },
      ...(imap ? { imap: { host: "imap.fake-4721.example", port: 993 } } : {}),
    },
  ]);
const clearSecrets = () =>
  [...Object.keys(SECRETS), "OUTREACH_MAILBOXES"].forEach((name) => delete process.env[name]);

const load = async () => ({
  forms: await import("@/lib/server/growth/admin/settings"),
  store: await import("@/lib/server/growth/store/settings"),
  db: await import("@/lib/server/growth/db"),
  runs: await import("@/lib/server/growth/store/runs"),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
});
type Forms = Awaited<ReturnType<typeof load>>["forms"];

before(resetDatabase);
after(async () => {
  clearSecrets();
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  clearSecrets();
  const { db } = await load();
  await db.q(
    "truncate growth.settings, growth.kv, growth.events, growth.companies, growth.emails, growth.contacts, growth.handoffs, growth.jobs, growth.runs cascade",
  );
});

/** Sends a form as the browser does, through the same path as the server action. */
async function send(spec: Forms[keyof Forms], fields: Record<string, string | number | undefined>) {
  const { performAction } = await import("@/lib/server/growth/admin/perform");
  const form = new FormData();
  for (const [name, value] of Object.entries(fields))
    if (value !== undefined) form.append(name, String(value));
  return performAction(spec as Parameters<typeof performAction>[0], form);
}
const settings = async () => (await load()).store.getSettings();

async function accepted(...args: Parameters<typeof send>): Promise<Settings> {
  const state = await send(...args);
  assert.equal(state.status, "ok", state.message);
  return settings();
}
/** Refused, with this message, and nothing saved. */
async function refused(message: RegExp, ...args: Parameters<typeof send>) {
  const before = await settings();
  const state = await send(...args);
  assert.equal(state.status, "error");
  assert.match(state.message, message);
  assert.deepEqual(await settings(), before, "a refusal saves nothing");
  return state;
}

/** Everything but the given keys is as it was by default. */
function onlyChanged(now: Settings, ...keys: (keyof Settings)[]) {
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[])
    if (!keys.includes(key)) assert.deepEqual(now[key], DEFAULT_SETTINGS[key], key);
}

// ---------------------------------------------------------------------------------------------------------------------
// Operations

test("the kill switch goes on and off, and another save at the same moment does not undo it", async () => {
  const { forms, store, db } = await load();
  onlyChanged(await accepted(forms.killSwitch, { on: 1 }), "killSwitch");
  assert.equal(await store.isKilled(), true);
  await accepted(forms.killSwitch, { on: 0 });
  assert.equal(await store.isKilled(), false);

  const events = await db.q("select summary from growth.events where type = 'settings.changed'");
  assert.equal(events.length, 2);
  await Promise.all([
    send(forms.killSwitch, { on: 1 }),
    store.saveSettings({ sending: { warmupStartedAt: "2026-12-20T08:00:00Z" } }),
    send(forms.addClaim, { text: "One more" }),
  ]);
  assert.equal(await store.isKilled(), true);
});

test("saves at the same moment do not lose each other", async () => {
  const { forms } = await load();
  const s = await settings();
  const states = await Promise.all([
    send(forms.addClaim, { text: "One" }),
    send(forms.addClaim, { text: "Two" }),
    send(forms.removeClaim, { claim: s.facts.approvedClaims[0] }),
    send(forms.regions, { seen: forms.versionOf("regions", s), US: "on" }),
  ]);
  assert.deepEqual(
    states.map((x) => x.status),
    ["ok", "ok", "ok", "ok"],
  );
  const now = await settings();
  assert.equal(now.facts.approvedClaims.length, s.facts.approvedClaims.length + 1);
  assert.equal(now.regions.EU, false);
});

test("going live is refused for each thing that is missing, and then accepted", async () => {
  const { forms, store, db } = await load();
  const live = { mode: "live", typed: " Send  LIVE " };
  const sender = {
    ...DEFAULT_SETTINGS.sender,
    name: "Test Sender",
    postalAddress: "1 Test Street",
  };
  const ready = async () => {
    process.env.GROWTH_SECRET = SECRETS.GROWTH_SECRET;
    process.env.CRON_SECRET = SECRETS.CRON_SECRET;
    process.env.OUTREACH_MAILBOXES = mailboxes();
    await store.saveSettings({ killSwitch: false, sender });
  };

  await ready();
  assert.deepEqual(await forms.liveBlockers(await settings()), []);
  for (const typed of [undefined, "", "live", "send livee"]) {
    const state = await refused(/Type "send live"/, forms.sendingMode, { mode: "live", typed });
    assert.ok(state.fields?.typed);
  }

  await store.saveSettings({ sender: { name: " " } });
  await refused(/sender's name is empty/, forms.sendingMode, live);
  await ready();
  await store.saveSettings({ sender: { postalAddress: "" } });
  await refused(/postal address is empty/, forms.sendingMode, live);
  await ready();
  delete process.env.OUTREACH_MAILBOXES;
  await refused(/set OUTREACH_MAILBOXES/, forms.sendingMode, live);
  process.env.OUTREACH_MAILBOXES = "[{]";
  await refused(/not valid JSON/, forms.sendingMode, live);
  process.env.OUTREACH_MAILBOXES = mailboxes(true, "");
  await refused(/wrong fields at: 0\.pass/, forms.sendingMode, live);
  process.env.OUTREACH_MAILBOXES = mailboxes(false);
  await refused(/Replies cannot be read in 1 mailbox/, forms.sendingMode, live);
  await ready();
  delete process.env.GROWTH_SECRET;
  await refused(/GROWTH_SECRET is not set/, forms.sendingMode, live);
  process.env.GROWTH_SECRET = "too short";
  await refused(/GROWTH_SECRET is not set/, forms.sendingMode, live);
  await ready();
  await store.saveSettings({ killSwitch: true });
  await refused(/kill switch is on/, forms.sendingMode, live);
  await refused(/kill switch is on/, forms.sendingMode, { mode: "dry_run" });
  await ready();
  await db.q(
    "insert into growth.companies (name, domain, is_demo) values ('Demo', 'demo.example', true)",
  );
  await refused(/Demo data is loaded/, forms.sendingMode, live);
  await refused(/Demo data is loaded/, forms.sendingMode, { mode: "dry_run" });
  await db.q("delete from growth.companies");

  const now = await accepted(forms.sendingMode, live);
  assert.deepEqual(now.sending, { ...DEFAULT_SETTINGS.sending, mode: "live" });

  // While it is live the sender cannot be emptied.
  const fields = { ...sender, seen: forms.versionOf("sender", now) };
  await refused(/Sending is live/, forms.sender, { ...fields, name: "" });
  await refused(/Sending is live/, forms.sender, { ...fields, postalAddress: " \n " });

  assert.equal((await accepted(forms.sendingMode, { mode: "off" })).sending.mode, "off");
  assert.equal((await accepted(forms.sendingMode, { mode: "dry_run" })).sending.mode, "dry_run");
  await refused(/Choose one/, forms.sendingMode, { mode: "everything" });
});

test("a confirmation is a phrase, or sentences when something followed, and the feed names things", async () => {
  const { forms, db } = await load();
  const { offers } = DEFAULT_SETTINGS.facts;
  const offer = { key: offers[0].key, name: offers[0].name, pitch: offers[0].pitch };
  const done = await send(forms.offer, { ...offer, seen: forms.itemVersion(offers[0]) });
  assert.equal(done.message, "Offer saved");
  const [segment] = DEFAULT_SETTINGS.segments;
  await accepted(forms.segmentSwitch, { key: segment.key, enabled: "off" });
  const [pillar] = DEFAULT_SETTINGS.marketing.pillars;
  await accepted(forms.removePillar, { key: pillar.key });
  const feed = await db.q<{ summary: string }>(
    "select summary from growth.events order by id desc",
  );
  assert.deepEqual(
    feed.slice(0, 2).map((e) => e.summary),
    [`Content pillar "${pillar.name}" was removed`, `Segment "${segment.name}" switched off`],
  );
});

test("budget and time zone", async () => {
  const { forms } = await load();
  const seen = forms.versionOf("budget", await settings());
  const fields = { seen, dailyBudgetUsd: "12.50", timezone: "europe/berlin" };
  for (const dailyBudgetUsd of ["", "0", "501", "-5", "abc", "1e2", "NaN", undefined])
    assert.ok(
      (await refused(/./, forms.budget, { ...fields, dailyBudgetUsd })).fields?.dailyBudgetUsd,
    );
  for (const timezone of ["", "Mars/Olympus", "+04:00", "Tbilisi", undefined])
    assert.ok((await refused(/./, forms.budget, { ...fields, timezone })).fields?.timezone);

  const now = await accepted(forms.budget, { ...fields, killSwitch: "on", model: "x" });
  assert.equal(now.dailyBudgetUsd, 12.5);
  assert.equal(now.timezone, "Europe/Berlin");
  onlyChanged(now, "dailyBudgetUsd", "timezone");
  assert.equal(forms.zoneName("UTC"), "UTC");

  await refused(/changed after you opened/, forms.budget, fields);
});

// ---------------------------------------------------------------------------------------------------------------------
// Agents and sender

test("an agent is saved by itself, and going out without review needs a yes", async () => {
  const { forms } = await load();
  const fields = async (agent: "outreach" | "chief" | "coach" | "marketing" | "inbox") => ({
    seen: forms.agentVersion(agent, await settings()),
    agent,
    enabled: "on",
    autonomy: "auto",
    model: "default",
    effort: "default",
  });
  await refused(/has to be confirmed/, forms.agentSettings, await fields("marketing"));

  const now = await accepted(forms.agentSettings, {
    ...(await fields("marketing")),
    sure: "auto",
    model: "claude-sonnet-5-6",
    effort: "high",
  });
  assert.deepEqual(now.agents, {
    ...DEFAULT_SETTINGS.agents,
    marketing: { enabled: true, autonomy: "auto", model: "claude-sonnet-5-6", effort: "high" },
  });
  onlyChanged(now, "agents");

  // Back to the defaults, and off. It is on auto already, so nothing has to be confirmed.
  const off = await accepted(forms.agentSettings, {
    ...(await fields("marketing")),
    enabled: undefined,
  });
  assert.deepEqual(off.agents.marketing, {
    enabled: false,
    autonomy: "auto",
    model: null,
    effort: null,
  });
  assert.equal(
    (await accepted(forms.agentSettings, await fields("coach"))).agents.coach.autonomy,
    "auto",
  );
  const chief = await accepted(forms.agentSettings, {
    ...(await fields("chief")),
    autonomy: "review",
  });
  assert.equal(chief.agents.chief.autonomy, "auto", "the setting means nothing for it and stays");

  const base = { ...(await fields("coach")), seen: forms.agentVersion("coach", chief) };
  await refused(/no price on file/, forms.agentSettings, { ...base, model: "some-model" });
  await refused(/no price on file/, forms.agentSettings, { ...base, model: "constructor" });
  await refused(/Choose one/, forms.agentSettings, { ...base, effort: "extreme" });
  await refused(/Choose one/, forms.agentSettings, { ...base, agent: "intern" });
  await refused(/Choose one/, forms.agentSettings, { ...base, autonomy: "yes" });
});

test("the sender: round trip, one-line fields, and never saying AI needs a yes", async () => {
  const { forms } = await load();
  const fields = {
    seen: forms.versionOf("sender", await settings()),
    name: "Nika\r\nBcc: x@y.example",
    title: "",
    company: "Linwerk LLC",
    postalAddress: " 1 Test  Street \r\n\r\nTbilisi 0100 ",
    website: "https://linwerk.com/",
    aiDisclosure: "always",
    commercialLine: " A business enquiry\r\nfrom {company}. ",
  };
  await refused(/confirmed/, forms.sender, { ...fields, aiDisclosure: "never" });
  await refused(/Choose one/, forms.sender, { ...fields, aiDisclosure: "sometimes" });
  await refused(/Write the company/, forms.sender, { ...fields, company: " " });
  await refused(/Keep it under/, forms.sender, { ...fields, name: "x".repeat(81) });
  await refused(/Keep it under/, forms.sender, { ...fields, postalAddress: "x".repeat(301) });
  for (const website of [
    "linwerk.com",
    "http://linwerk.com",
    "javascript:alert(1)",
    "https://a:b@linwerk.com",
    "https://linwerk.com/?a=1",
  ])
    assert.ok((await refused(/https:/, forms.sender, { ...fields, website })).fields?.website);

  const now = await accepted(forms.sender, fields);
  assert.deepEqual(now.sender, {
    name: "Nika Bcc: x@y.example",
    title: "",
    company: "Linwerk LLC",
    postalAddress: "1 Test Street\nTbilisi 0100",
    website: "https://linwerk.com",
    aiDisclosure: "always",
    commercialLine: "A business enquiry from {company}.",
  });
  onlyChanged(now, "sender");
  const never = await accepted(forms.sender, {
    ...fields,
    seen: forms.versionOf("sender", now),
    aiDisclosure: "never",
    sure: "never",
  });
  assert.equal(never.sender.aiDisclosure, "never");
});

// ---------------------------------------------------------------------------------------------------------------------
// Targeting

test("contacting named people is switched on only with the typed words", async () => {
  const { forms } = await load();
  for (const typed of [undefined, "", "yes", "send live"])
    await refused(/a lawyer has confirmed this/, forms.namedContacts, { on: 1, typed });
  const now = await accepted(forms.namedContacts, { on: 1, typed: "A lawyer has confirmed this" });
  assert.deepEqual(now.outreach, { ...DEFAULT_SETTINGS.outreach, namedContacts: true });
  onlyChanged(now, "outreach");
  const off = await accepted(forms.namedContacts, { on: 0 });
  assert.equal(off.outreach.namedContacts, false);
});

test("regions and limits: round trip and bounds", async () => {
  const { forms } = await load();
  const start = await settings();
  const regions = await accepted(forms.regions, {
    seen: forms.versionOf("regions", start),
    US: "on",
    MARS: "on",
  });
  assert.deepEqual(regions.regions, { EU: false, UK: false, US: true, MENA: false, OTHER: false });

  const fields = {
    seen: forms.versionOf("limits", start),
    minFitScore: 70,
    maxContactsPerCompany: 1,
    preparedPerDay: 4,
    runsPerDay: 2,
    companiesPerRun: 9,
    gaps: "3, 7,14",
  };
  const bad: [string, (string | number)[]][] = [
    ["minFitScore", [0, 39, 101, "", "6.5", "-70"]],
    ["maxContactsPerCompany", [0, 6]],
    ["preparedPerDay", ["", -1, 6]],
    ["runsPerDay", [0, 13]],
    ["companiesPerRun", ["", 0, 21]],
    ["gaps", ["1", "61", "4, x", "-4", "2,2,2,2,2"]],
  ];
  for (const [name, values] of bad)
    for (const value of values)
      assert.ok((await refused(/./, forms.limits, { ...fields, [name]: value })).fields?.[name]);

  const now = await accepted(forms.limits, fields);
  assert.deepEqual(now.scout, { minFitScore: 70, runsPerDay: 2, companiesPerRun: 9 });
  assert.deepEqual(now.outreach, {
    ...DEFAULT_SETTINGS.outreach,
    maxContactsPerCompany: 1,
    preparedPerDay: 4,
    sequenceDays: [0, 3, 10, 24],
  });
  assert.deepEqual(forms.gapsOf(now.outreach.sequenceDays), [3, 7, 14]);
  onlyChanged(now, "regions", "scout", "outreach");
  const single = await accepted(forms.limits, {
    ...fields,
    seen: forms.versionOf("limits", now),
    gaps: "",
  });
  assert.deepEqual(single.outreach.sequenceDays, [0]);
  const none = await accepted(forms.limits, {
    ...fields,
    seen: forms.versionOf("limits", single),
    preparedPerDay: 0,
  });
  assert.equal(none.outreach.preparedPerDay, 0, "nothing is prepared by itself");
});

test("a segment is edited without touching what the form does not show, or the others", async () => {
  const { forms } = await load();
  const [first, ...rest] = (await settings()).segments;
  const fields = {
    seen: forms.itemVersion(first),
    key: first.key,
    name: "Scale-ups",
    offer: "audit",
    description: "One\r\ntwo",
    angle: "Lead with this",
    titles: "CTO\r\n\r\n CTO \r\nVP  Engineering",
    signals: "A new CTO\r\nA  funding round",
    region_US: "on",
    region_MENA: "on",
  };
  await refused(/no longer exists/, forms.segment, { ...fields, key: "none" });
  await refused(/at least one job title/, forms.segment, { ...fields, titles: " \n" });
  await refused(/Choose one/, forms.segment, { ...fields, offer: "free" });
  await refused(/At most 15/, forms.segment, {
    ...fields,
    titles: Array.from({ length: 16 }, (_, i) => `T${i}`).join("\n"),
  });
  await refused(/at least one signal/, forms.segment, { ...fields, signals: "" });
  await refused(/at least one region/, forms.segment, {
    ...fields,
    region_US: undefined,
    region_MENA: undefined,
  });
  const now = await accepted(forms.segment, fields);
  assert.deepEqual(now.segments, [
    {
      ...first,
      name: "Scale-ups",
      offer: "audit",
      description: "One two",
      angle: "Lead with this",
      titles: ["CTO", "VP Engineering"],
      signals: ["A new CTO", "A funding round"],
      regions: ["US", "MENA"],
    },
    ...rest,
  ]);
  onlyChanged(now, "segments");
  await refused(/changed after you opened/, forms.segment, fields);
  // Another segment's name is refused under the field; its own name can be kept, also in other capitals.
  const again = { ...fields, seen: forms.itemVersion(now.segments[0]) };
  const clash = await refused(/with this name/, forms.segment, {
    ...again,
    name: rest[0].name.toUpperCase(),
  });
  assert.deepEqual(clash.fields, { name: "There is a segment with this name already." });
  const recased = await accepted(forms.segment, { ...again, name: "SCALE-UPS" });
  await accepted(forms.segment, { ...again, seen: forms.itemVersion(recased.segments[0]) });

  const off = await accepted(forms.segmentSwitch, { key: first.key, enabled: 0 });
  assert.deepEqual(off.segments, [{ ...now.segments[0], enabled: false }, ...rest]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Facts

test("no word is on the list of words not to use and in an approved claim, an offer or the description at once", async () => {
  const { forms } = await load();
  const { claimProblems } = await import("@/lib/growth/quality");
  const before = (await settings()).facts;
  const [first] = before.approvedClaims;
  const text = "We guarantee the cheapest price.";

  await refused(/“guarantee” is on the list of words the agents never use/, forms.addClaim, {
    text,
  });
  await refused(/“best in class”/, forms.addClaim, { text: "Our work is best-in-class." });
  for (const text of [
    "A risk\u2011free start.",
    "A risk\u2013free start.",
    "A ri\u00adsk-free start.",
  ])
    await refused(/“risk free” is on the list/, forms.addClaim, { text });
  await refused(/“guarantee”/, forms.editClaim, { claim: first, text });
  await refused(/“risk free”/, forms.confirmClaim, { claim: "risk-free trial" });
  const [offer] = before.offers;
  await refused(/“cheapest”/, forms.offer, {
    seen: forms.itemVersion(offer),
    key: offer.key,
    name: offer.name,
    pitch: "The cheapest engineers.",
  });
  await refused(/“guarantee”/, forms.about, {
    seen: forms.versionOf("about", await settings()),
    oneLiner: "We guarantee good software.",
    location: before.location,
  });
  const words = (terms: string[]) => ({
    forbiddenTerms: terms.join("\n"),
    stack: before.stack.join("\n"),
  });
  const seen = forms.versionOf("words", await settings());
  await refused(
    /“recruitment fee” stands in Facts, the offer .* Change that text first.* It says: “No recruitment fee\.”/,
    forms.vocabulary,
    {
      seen,
      ...words([...before.forbiddenTerms, "recruitment fee"]),
    },
  );
  await refused(
    /“runs the whole product” stands in Facts, “What Linwerk is”.*: “Senior engineers join/,
    forms.vocabulary,
    {
      seen,
      ...words([...before.forbiddenTerms, "runs the whole product"]),
    },
  );
  // The same word with another hyphen or a character nobody sees in it.
  for (const typed of ["scale\u2011ups", "scale\u2013ups", "sca\u00adle-ups", "scale-u\u200bps"])
    await refused(new RegExp(`“${typed}” stands in Targeting`), forms.vocabulary, {
      seen,
      ...words([...before.forbiddenTerms, typed]),
    });
  const kept = (await settings()).facts;
  assert.deepEqual(kept, before, "nothing of it was saved");
  assert.match(claimProblems("We guarantee it.", kept).join(), /"guarantee" is on the list/);

  // Taking the word off the list first is the way to a claim that uses it.
  const less = before.forbiddenTerms.filter((t) => t !== "risk free");
  await accepted(forms.vocabulary, { seen, ...words(less) });
  const now = await accepted(forms.confirmClaim, { claim: "risk-free trial" });
  assert.ok(now.facts.approvedClaims.includes("risk-free trial"));
});

/** Each text that is quoted to a writing agent, with the form that changes it. "synergy" is on the list as shipped. */
const QUOTED: [
  place: RegExp,
  form: keyof Forms,
  fields: (s: Settings, forms: Forms, word: string) => Record<string, string>,
][] = [
  [/Facts, “Approved claims”/, "addClaim", (_, __, w) => ({ text: `Pure ${w}.` })],
  ...(["oneLiner", "location"] as const).map((field): (typeof QUOTED)[number] => [
    field === "oneLiner" ? /Facts, “What Linwerk is”/ : /Facts, “Where it is”/,
    "about",
    ({ facts }, forms, w) => ({
      seen: forms.versionOf("about", { facts } as Settings),
      oneLiner: facts.oneLiner,
      location: facts.location,
      [field]: `Pure ${w}`,
    }),
  ]),
  [
    /Facts, “Technologies Linwerk works in”/,
    "vocabulary",
    (s, forms, w) => ({
      seen: forms.versionOf("words", s),
      forbiddenTerms: s.facts.forbiddenTerms.join("\n"),
      stack: `Go\n${w} with Kubernetes`,
    }),
  ],
  [
    /Facts, “Where a prospect can book a call”/,
    "booking",
    (s, forms, w) => ({
      seen: forms.versionOf("booking", s),
      calendarUrl: `https://cal.example.com/${w}`,
    }),
  ],
  ...(["name", "pitch"] as const).map((field): (typeof QUOTED)[number] => [
    field === "name" ? /Facts, the offer .*, “Name”/ : /Facts, the offer .*, “What is offered”/,
    "offer",
    ({ facts: { offers } }, forms, w) => ({
      ...offers[1],
      seen: forms.itemVersion(offers[1]),
      [field]: `Pure ${w}`,
    }),
  ]),
  ...(
    [
      ["name", /Targeting, the segment .*, “Name”/],
      ["description", /Targeting, the segment .*, “Who they are”/],
      ["angle", /Targeting, the segment .*, “What to lead with”/],
      ["titles", /Targeting, the segment .*, “Job titles to look for”/],
      ["signals", /Targeting, the segment .*, “Signs that they need engineers now”/],
    ] as const
  ).map(([field, place]): (typeof QUOTED)[number] => [
    place,
    "segment",
    ({ segments: [s] }, forms, w) => ({
      seen: forms.itemVersion(s),
      key: s.key,
      name: s.name,
      offer: s.offer,
      description: s.description,
      angle: s.angle,
      titles: s.titles.join("\n"),
      signals: s.signals.join("\n"),
      region_US: "on",
      [field]: `Pure ${w}`,
    }),
  ]),
  ...(["name", "description"] as const).flatMap((field): typeof QUOTED => {
    const place =
      field === "name" ? /content, the pillar .*, “Name”/ : /the pillar .*, “What it covers”/;
    return [
      [
        place,
        "pillar",
        ({ marketing: { pillars } }, forms, w) => ({
          ...pillars[1],
          seen: forms.itemVersion(pillars[1]),
          [field]: `Pure ${w}`,
        }),
      ],
      [
        place,
        "addPillar",
        (_, __, w) => ({ name: "New", description: "Something", [field]: `Pure ${w}` }),
      ],
    ];
  }),
  [
    /content, “LinkedIn posts speak for”/,
    "marketing",
    (s, forms, w) => ({
      seen: forms.versionOf("marketing", s),
      blogPerWeek: "1",
      linkedinPerWeek: "3",
      linkedinVoice: `the ${w} page`,
    }),
  ],
  ...(["name", "title", "website"] as const).map((field): (typeof QUOTED)[number] => [
    { name: /Sender, “Name”/, title: /Sender, “Title”/, website: /Sender, “Website”/ }[field],
    "sender",
    ({ sender }, forms, w) => ({
      ...sender,
      seen: forms.versionOf("sender", { sender } as Settings),
      [field]: field === "website" ? `https://${w}.example.com` : `Pure ${w}`,
    }),
  ]),
];

test("no text the agents work from has a word they never use, whichever of the two is saved first", async () => {
  const { forms, store, db } = await load();
  const word = "synergy";
  const shipped = await settings();
  assert.ok(shipped.facts.forbiddenTerms.includes(word));
  assert.deepEqual(forms.wordClashes(shipped), [], "the shipped settings have no clash");

  const list = (s: Settings, terms: string[]) => ({
    seen: forms.versionOf("words", s),
    forbiddenTerms: terms.join("\n"),
    stack: s.facts.stack.join("\n"),
  });
  const others = shipped.facts.forbiddenTerms.filter((t) => t !== word);
  for (const [place, name, fields] of QUOTED) {
    await db.q("truncate growth.settings");
    const form = forms[name] as Parameters<typeof send>[0];
    const text = await refused(place, form, fields(shipped, forms, word));
    assert.match(text.message, /^“synergy” is on the list of words the agents never use/);
    assert.match(text.message, /take the word off that list first\.$/);

    const without = await accepted(forms.vocabulary, list(shipped, others));
    const now = await accepted(form, fields(without, forms, word));
    const added = await refused(place, forms.vocabulary, list(now, [...others, word]));
    assert.match(added.message, /^“synergy” stands in .* Change that text first.*”$/);

    // Once there, by another way than the panel, it is not in the way of a change that has nothing to do with it.
    await store.saveSettings({ facts: { forbiddenTerms: [...others, word] } });
    await accepted(forms.addClaim, { text: "We answer within a day." });
    await accepted(forms.vocabulary, list(await settings(), [...others, word, "bargain"]));
  }
  await db.q("truncate growth.settings");
  await refused(/“Linwerk” stands in the name of the company\. Leave/, forms.vocabulary, {
    ...list(shipped, [...others, "Linwerk"]),
  });
  // A place that the list of the code has and this one has not would go untested.
  const untested = forms
    .agentTexts(shipped)
    .filter((t) => t.text !== shipped.facts.company && !QUOTED.some(([p]) => p.test(t.place)));
  assert.deepEqual(untested, []);
});

test("every text of the settings that a prompt quotes is among those held against the word list", async () => {
  const { forms } = await load();
  const { factsBlock, segmentBlock } = await import("@/lib/server/growth/agents/shared");
  const { linkedinRun } = await import("@/lib/server/growth/agents/marketing");
  let n = 0;
  const marks: string[] = [];
  /** Every string becomes one of its own, apart from those that are no text: keys and choices. */
  const marked = (value: unknown, key = ""): unknown => {
    if (typeof value === "string") {
      if (["key", "offer", "regions", "forbiddenTerms", "aiDisclosure"].includes(key)) return value;
      marks.push(`mark${++n}x`);
      return marks.at(-1);
    }
    if (Array.isArray(value)) return value.map((v) => marked(v, key));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, marked(v, k)]));
    return value;
  };
  const start = await settings();
  const s: Settings = {
    ...start,
    facts: marked(start.facts) as Settings["facts"],
    segments: marked(start.segments) as Settings["segments"],
    marketing: marked(start.marketing) as Settings["marketing"],
    sender: marked(start.sender) as Settings["sender"],
  };
  const prompts = [
    factsBlock(s),
    ...s.segments.map((g) => segmentBlock(g, s)),
    (await linkedinRun(s))!.system,
  ].join("\n");
  const held = new Set(forms.agentTexts(s).map((t) => t.text));
  const quoted = marks.filter((m) => prompts.includes(m));
  assert.ok(quoted.length > 60, String(quoted.length));
  assert.deepEqual(
    quoted.filter((m) => !held.has(m)),
    [],
  );
});

test("confirming a claim moves it; approved claims are added, edited and removed", async () => {
  const { forms } = await load();
  const { approvedClaims, unverifiedClaims } = DEFAULT_SETTINGS.facts;
  const claim = "Founded in 2021";
  await refused(/unconfirmed list/, forms.addClaim, { text: "founded in 2021." });
  await refused(/no longer on/, forms.confirmClaim, { claim: "Best company on earth" });

  const now = await accepted(forms.confirmClaim, { claim });
  assert.deepEqual(now.facts, {
    ...DEFAULT_SETTINGS.facts,
    approvedClaims: [...approvedClaims, claim],
    unverifiedClaims: unverifiedClaims.filter((c) => c !== claim),
  });
  onlyChanged(now, "facts");
  await refused(/no longer on/, forms.confirmClaim, { claim });

  await refused(/approved list already/, forms.addClaim, { text: claim.toUpperCase() });
  await refused(/approved list already/, forms.addClaim, { text: claim.replace("d", "d\u00ad") });
  await refused(/Write a claim/, forms.addClaim, { text: " " });
  await refused(/Keep it under/, forms.addClaim, { text: "x".repeat(301) });
  await accepted(forms.addClaim, { text: "We answer\nin a day" });
  const edited = await accepted(forms.editClaim, {
    claim: "We answer in a day",
    text: "We answer in two days",
  });
  assert.equal(edited.facts.approvedClaims.at(-1), "We answer in two days");
  await accepted(forms.editClaim, { claim, text: "founded in 2021" });
  await refused(/changed or removed/, forms.editClaim, { claim, text: "New" });
  await refused(/unconfirmed list/, forms.editClaim, {
    claim: "founded in 2021",
    text: "150+ specialists",
  });
  const removed = await accepted(forms.removeClaim, { claim: "founded in 2021" });
  assert.equal(removed.facts.approvedClaims.length, approvedClaims.length + 1);
  await refused(/changed or removed/, forms.removeClaim, { claim: "founded in 2021" });
});

// ---------------------------------------------------------------------------------------------------------------------
// Data, content and the report

test("retention, content plan and report: round trip and bounds", async () => {
  const { forms } = await load();
  const start = await settings();
  const retention = {
    seen: forms.versionOf("retention", start),
    neverContactedDays: 14,
    noResponseDays: 180,
    answeredDays: 400,
    traceDays: 30,
  };
  for (const [name, values] of Object.entries({
    neverContactedDays: ["", 0, 366],
    noResponseDays: ["", 0, 59, 1096],
    answeredDays: ["", 89, 1826, "100.5"],
    traceDays: ["", 6, 366],
  }))
    for (const value of values)
      assert.ok(
        (await refused(/./, forms.retention, { ...retention, [name]: value })).fields?.[name],
      );
  assert.deepEqual((await accepted(forms.retention, retention)).retention, {
    neverContactedDays: 14,
    noResponseDays: 180,
    answeredDays: 400,
    traceDays: 30,
  });

  const plan = {
    seen: forms.versionOf("marketing", start),
    blogPerWeek: 0,
    linkedinPerWeek: 7,
    linkedinVoice: "Nika, founder",
  };
  await refused(/At most 7/, forms.marketing, { ...plan, blogPerWeek: 8 });
  await refused(/Write who/, forms.marketing, { ...plan, linkedinVoice: "" });
  assert.deepEqual((await accepted(forms.marketing, plan)).marketing, {
    blogPerWeek: 0,
    linkedinPerWeek: 7,
    linkedinVoice: "Nika, founder",
    pillars: DEFAULT_SETTINGS.marketing.pillars,
  });

  const report = {
    seen: forms.versionOf("report", start),
    hour: 23,
    recipients: "a@linwerk.example\r\nb@linwerk.example\r\na@linwerk.example",
  };
  for (const hour of [24, -1, "", "8.5"])
    assert.ok((await refused(/./, forms.report, { ...report, hour })).fields?.hour);
  assert.ok(
    (await refused(/"nobody" is not an email/, forms.report, { ...report, recipients: "nobody" }))
      .fields?.recipients,
  );
  const now = await accepted(forms.report, report);
  assert.deepEqual(now.report, {
    hour: 23,
    email: false,
    recipients: ["a@linwerk.example", "b@linwerk.example"],
  });
  onlyChanged(now, "retention", "marketing", "report");
});

test("content pillars are added, edited and removed, and one always stays", async () => {
  const { forms } = await load();
  const { pillars } = DEFAULT_SETTINGS.marketing;
  const fields = { name: "Delivery craft", description: "What it covers" };
  const added = await accepted(forms.addPillar, fields);
  assert.equal(added.marketing.pillars.at(-1)!.key, "delivery-craft-2", "a used key is not taken");
  await refused(/with this name/, forms.addPillar, fields);
  // Another pillar's name is refused under the field, however it is typed; its own name can be kept.
  const taken = "There is a pillar with this name already.";
  for (const state of [
    await refused(/with this name/, forms.addPillar, fields),
    await refused(/with this name/, forms.pillar, {
      seen: forms.itemVersion(pillars[0]),
      key: pillars[0].key,
      name: `  ${pillars[1].name.toUpperCase()}. `,
      description: "New text",
    }),
  ]) {
    assert.equal(state.message, taken);
    assert.deepEqual(state.fields, { name: taken });
  }
  await accepted(forms.pillar, {
    seen: forms.itemVersion(pillars[1]),
    key: pillars[1].key,
    name: pillars[1].name,
    description: pillars[1].description,
  });

  const edited = await accepted(forms.pillar, {
    seen: forms.itemVersion(pillars[0]),
    key: pillars[0].key,
    name: "New name",
    description: "New text",
  });
  assert.deepEqual(edited.marketing.pillars[0], {
    key: pillars[0].key,
    name: "New name",
    description: "New text",
  });
  for (const p of edited.marketing.pillars.slice(1))
    await accepted(forms.removePillar, { key: p.key });
  await refused(/at least one pillar/, forms.removePillar, { key: pillars[0].key });
  await refused(/removed already/, forms.removePillar, { key: "none" });
});

// ---------------------------------------------------------------------------------------------------------------------
// What a change in Settings does to what is already waiting

const BODY = `Hello,

You opened three platform roles in November. That usually means a roadmap that is ahead of the hiring, and somebody who has to say which part of it waits.

Linwerk is a software engineering company in Tbilisi, and our senior engineers join teams like yours.

Could you pass this to the person who owns hiring for the platform team?`;

let made = 0;
/** A company in the US with one address: info@ unless a local part is given, which makes it a named person's. */
async function prospect(o: { local?: string; fit?: number; qualify?: boolean } = {}) {
  const { crm } = await load();
  made += 1;
  const { company } = await crm.upsertCompany({
    name: `Example ${made}`,
    domain: `example${made}.com`,
    country: "US",
    fit_score: o.fit ?? 90,
    qualify: o.qualify ?? true,
  });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: `${o.local ?? "info"}@${company.domain}`,
    email_kind: o.local ? "named" : "role",
    email_status: "valid",
    full_name: o.local ? "Jane Roe" : undefined,
  });
  return { company, contact };
}

async function email(
  who: Awaited<ReturnType<typeof prospect>>,
  o: {
    body?: string;
    status?: "pending_approval" | "approved";
    kind?: "sequence" | "reply";
  } = {},
) {
  const row = await storeEmail({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: o.kind,
    step: o.kind === "reply" ? null : 0,
    subject: "Platform roles",
    body_text: o.body ?? BODY,
    to_addr: who.contact.email!,
    status: o.status ?? "pending_approval",
    guard: { ok: true, blocks: [], warnings: [], policy: "US: allow" },
  });
  return row.id;
}

const stored = async (id: number) => (await (await load()).emails.getEmail(id))!;

test("removing a claim blocks the waiting emails that state it, and says how many", async () => {
  const { forms, emails } = await load();
  const claim = "We have 40 engineers on staff.";
  await accepted(forms.addClaim, { text: claim });
  const body = `${BODY}\n\nWe have 40 engineers on staff.`;
  const waiting = await email(await prospect(), { body });
  const approved = await email(await prospect(), { body, status: "approved" });
  const clean = await email(await prospect(), { status: "approved" });
  assert.deepEqual(await forms.recheckWaiting(), { blocked: 0 }, "all pass while it is approved");

  const state = await send(forms.removeClaim, { claim });
  assert.equal(state.status, "ok", state.message);
  assert.match(state.message, /2 waiting emails no longer pass the checks and are now Blocked/);
  for (const id of [waiting, approved]) {
    const now = await stored(id);
    assert.equal(now.status, "blocked");
    assert.equal(now.approved_by, null);
    assert.equal(now.approved_body, null, "the text with the claim is no longer the approved one");
    assert.match(now.guard!.blocks.join(" "), /40 engineers/);
  }
  assert.equal((await stored(clean)).status, "approved");
  assert.equal((await emails.dueToSend(10)).length, 1);
});

test("removing a claim does not say the agents stop when the same is said elsewhere", async () => {
  const { forms } = await load();
  const claim = "Delivered projects carry a 90-day warranty after launch.";
  const state = await send(forms.removeClaim, { claim });
  assert.equal(state.status, "ok", state.message);
  assert.doesNotMatch(state.message, /no longer state/);
  assert.match(state.message, /still said in .*the offer “A product built end to end”/);
  assert.match(state.message, /the segment “Mid-market companies replacing old systems”/);

  const listed = await forms.stillStated(await settings());
  assert.equal(listed.length, 1);
  assert.ok(
    listed[0].places.some((p) => p.href === "/admin/settings?section=facts#offer-delivery"),
    "a link to the form",
  );
  await accepted(forms.dismissWithdrawn, { claim });
  assert.deepEqual(await forms.stillStated(await settings()), []);
});

test("the search for a claim finds the other places and not every text with a number in it", async () => {
  const { forms } = await load();
  const s = await settings();
  const where = (claim: string) => forms.statedElsewhere(s, claim).map((p) => p.label);
  assert.ok(where("There is no recruitment fee.").includes("the offer “Engineers in your team”"));
  assert.ok(
    where("Each engineer starts with a trial period, on the terms set out in the contract.")
      .length >= 2,
  );
  assert.ok(
    where("Linwerk is based in Tbilisi, Georgia, at UTC+4.").includes("the one-line description"),
  );
  assert.ok(
    !where("A code audit report in two weeks after the repository is shared.").includes(
      "the offer “Engineers in your team”",
    ),
    "two weeks alone is not the same promise",
  );
  assert.deepEqual(where("We publish our salary bands."), []);
  // Also when it is written with characters that nobody sees.
  const spelled = "There is no recruit\u00adment\u00a0fe\u200be.";
  assert.ok(where(spelled).includes("the offer “Engineers in your team”"));
});

test("switching named people off closes the notes and blocks the unsent emails to them", async () => {
  const { forms, emails, db } = await load();
  await accepted(forms.namedContacts, { on: 1, typed: "a lawyer has confirmed this" });
  const jane = await prospect({ local: "jane.roe" });
  const general = await prospect();
  const toJane = await email(jane, { status: "approved" });
  const toInfo = await email(general, { status: "approved" });
  const answer = await email(await prospect({ local: "john.doe" }), { kind: "reply" });
  const note = await emails.createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    contact_id: jane.contact.id,
    company_id: jane.company.id,
    title: "Send a note",
    brief: "By hand",
  });
  const other = await emails.createHandoff({ kind: "review", title: "Read this", brief: "x" });
  assert.deepEqual(await forms.namedWaiting(), { notes: 1, emails: 1 });

  const state = await send(forms.namedContacts, { on: 0 });
  assert.equal(state.status, "ok", state.message);
  assert.match(state.message, /1 LinkedIn note closed and 1 unsent email set to Blocked/);
  const handoffs = await db.q<{ id: number; status: string }>(
    "select id, status from growth.handoffs order by id",
  );
  assert.deepEqual(handoffs, [
    { id: note.id, status: "dismissed" },
    { id: other.id, status: "open" },
  ]);
  assert.equal((await stored(toJane)).status, "blocked");
  assert.match((await stored(toJane)).guard!.blocks[0], /switched off/);
  assert.equal((await stored(toJane)).approved_body, null);
  assert.equal((await stored(toInfo)).status, "approved");
  assert.equal((await stored(answer)).status, "pending_approval", "an answer is not cold email");
  assert.deepEqual(await forms.namedWaiting(), { notes: 0, emails: 0 });
});

test("nobody can let outreach or the inbox agent send without a person", async () => {
  const { forms, store, db } = await load();
  const save = async (agent: "outreach" | "inbox", autonomy: string) => ({
    seen: forms.agentVersion(agent, await settings()),
    agent,
    enabled: "on",
    autonomy,
    model: "default",
    effort: "default",
    sure: "auto",
  });
  for (const agent of ["outreach", "inbox"] as const) {
    assert.equal(forms.hasAutonomy(agent), false);
    assert.ok(!forms.OUTWARD.includes(agent));
    await refused(
      /^Every message waits for you\. This cannot be changed\.$/,
      forms.agentSettings,
      await save(agent, "auto"),
    );
    // Saved from code, or left in the database by an earlier version: it counts for nothing.
    await store.saveSettings({
      agents: { [agent]: { enabled: true, autonomy: "auto", model: null, effort: null } },
    });
    assert.equal((await settings()).agents[agent].autonomy, "review");
    await db.q(
      `update growth.settings set value = jsonb_set(value, $1, '"auto"') where key = 'main'`,
      [["agents", agent, "autonomy"]],
    );
    assert.equal((await settings()).agents[agent].autonomy, "review");
    const saved = await send(forms.agentSettings, await save(agent, "review"));
    assert.equal(saved.status, "ok", saved.message);
  }
});

test("companies that wait for a decision are counted when the scout is on review or the bar drops", async () => {
  const { forms } = await load();
  await prospect({ fit: 80, qualify: false });
  await prospect({ fit: 60, qualify: false });
  await prospect({ fit: 90 });
  assert.equal(await forms.companiesAwaitingDecision(65), 1);

  const scout = await send(forms.agentSettings, {
    seen: forms.agentVersion("scout", await settings()),
    agent: "scout",
    enabled: "on",
    autonomy: "review",
    model: "default",
    effort: "default",
  });
  assert.match(scout.message, /^Scout saved\. 1 company .* waits in Pipeline for your decision/);

  const limits = async (minFitScore: number) =>
    send(forms.limits, {
      seen: forms.versionOf("limits", await settings()),
      minFitScore,
      maxContactsPerCompany: 2,
      preparedPerDay: 2,
      runsPerDay: 4,
      companiesPerRun: 6,
      gaps: "4, 6",
    });
  assert.match((await limits(55)).message, /2 companies .* wait in Pipeline/);
  assert.equal((await limits(70)).message, "Limits saved");
});

// ---------------------------------------------------------------------------------------------------------------------
// The forms for the settings that had none

test("sending limits: round trip and bounds; the mode and the warm-up start stay", async () => {
  const { forms, store } = await load();
  await store.saveSettings({ sending: { warmupStartedAt: "2026-11-02T08:00:00Z" } });
  const fields = {
    seen: forms.versionOf("sending", await settings()),
    dailyCapPerMailbox: 20,
    warmupStartCap: 4,
    warmupWeeklyStep: 3,
    windowStartHour: 9,
    windowEndHour: 17,
    gapMinutes: 6,
    maxPerCompanyDomainPerDay: 2,
    bouncePercent: "2.5",
    publicBaseUrl: "https://go.linwerk.example/",
    mode: "live",
  };
  const bad: [string, (string | number)[]][] = [
    ["dailyCapPerMailbox", ["", 0, 101, "1.5"]],
    ["warmupStartCap", [0, 21, 51]],
    ["warmupWeeklyStep", [-1, 26]],
    ["windowStartHour", [24]],
    ["windowEndHour", [9, 25]],
    ["gapMinutes", [0, 241]],
    ["maxPerCompanyDomainPerDay", [0, 6]],
    ["bouncePercent", ["", "0.4", "11", "2,5"]],
    ["publicBaseUrl", ["", "http://linwerk.com", "linwerk.com"]],
  ];
  for (const [name, values] of bad)
    for (const value of values)
      assert.ok(
        (await refused(/./, forms.sendingLimits, { ...fields, [name]: value })).fields?.[name],
        `${name} ${value}`,
      );
  const now = await accepted(forms.sendingLimits, fields);
  assert.deepEqual(now.sending, {
    mode: "off",
    dailyCapPerMailbox: 20,
    warmupStartCap: 4,
    warmupWeeklyStep: 3,
    warmupStartedAt: "2026-11-02T08:00:00Z",
    maxPerCompanyDomainPerDay: 2,
    windowStartHour: 9,
    windowEndHour: 17,
    weekdaysOnly: false,
    minGapSeconds: 360,
    publicBaseUrl: "https://go.linwerk.example",
    pauseAtBounceRate: 0.025,
  });
  onlyChanged(now, "sending");
  await refused(/changed after you opened/, forms.sendingLimits, fields);
});

test("default model and the second reading", async () => {
  const { forms } = await load();
  const model = {
    seen: forms.versionOf("defaults", await settings()),
    model: "claude-sonnet-5-6",
    effort: "high",
  };
  await refused(/no price on file/, forms.defaultModel, { ...model, model: "toString" });
  await refused(/Choose one/, forms.defaultModel, { ...model, effort: "default" });
  const now = await accepted(forms.defaultModel, model);
  assert.equal(now.model, "claude-sonnet-5-6");
  assert.equal(now.effort, "high");
  onlyChanged(now, "model", "effort");

  const review = { seen: forms.versionOf("review", now), llmReview: "off" };
  await refused(/has to be confirmed/, forms.outreachReview, review);
  const off = await accepted(forms.outreachReview, { ...review, sure: "off" });
  assert.equal(off.outreach.llmReview, false);
  const on = await accepted(forms.outreachReview, {
    seen: forms.versionOf("review", off),
    llmReview: "on",
  });
  assert.equal(on.outreach.llmReview, true);
});

test("an offer is edited, and emails that now state what nothing says are blocked", async () => {
  const { forms } = await load();
  const [first, second, third] = (await settings()).facts.offers;
  const said = "Discovery of one to two weeks. We have 40 engineers on staff.";
  await refused(/no longer exists/, forms.offer, {
    seen: forms.itemVersion(second),
    key: "none",
    name: second.name,
    pitch: said,
  });
  await accepted(forms.offer, {
    seen: forms.itemVersion(second),
    key: second.key,
    name: second.name,
    pitch: said,
  });
  const waiting = await email(await prospect(), {
    body: `${BODY}\n\nWe have 40 engineers on staff.`,
  });
  assert.deepEqual(await forms.recheckWaiting(), { blocked: 0 }, "the offer says it");

  const fields = {
    seen: forms.itemVersion((await settings()).facts.offers[1]),
    key: second.key,
    name: "A product built end to end",
    pitch: "Discovery of one to two weeks, then a fixed-price or time-and-materials build.",
  };
  await refused(/Write what is offered/, forms.offer, { ...fields, pitch: " " });
  const state = await send(forms.offer, fields);
  assert.equal(
    state.message,
    "Offer saved. 1 waiting email no longer passes the checks and is now Blocked.",
  );
  assert.deepEqual((await settings()).facts.offers, [
    first,
    { ...second, pitch: fields.pitch },
    third,
  ]);
  assert.equal((await stored(waiting)).status, "blocked");
  await refused(/changed after you opened/, forms.offer, fields);
});

test("the description of the company, the words and stack, and the booking link", async () => {
  const { forms } = await load();
  const start = await settings();
  const about = await accepted(forms.about, {
    seen: forms.versionOf("about", start),
    oneLiner: "A software company\r\nin Tbilisi.",
    location: "Tbilisi",
  });
  assert.equal(about.facts.oneLiner, "A software company in Tbilisi.");
  assert.equal(about.facts.location, "Tbilisi");
  await refused(/Write what the company is/, forms.about, {
    seen: forms.versionOf("about", about),
    oneLiner: "",
    location: "Tbilisi",
  });

  const waiting = await email(await prospect(), { body: `${BODY}\n\nIt is a bargain.` });
  const words = await send(forms.vocabulary, {
    seen: forms.versionOf("words", start),
    forbiddenTerms: "bargain\r\n\r\nninja",
    stack: "Go",
  });
  assert.match(words.message, /^Words and stack saved\. 1 waiting email/);
  assert.deepEqual((await settings()).facts.forbiddenTerms, ["bargain", "ninja"]);
  assert.deepEqual((await settings()).facts.stack, ["Go"]);
  assert.equal((await stored(waiting)).status, "blocked");

  const seen = forms.versionOf("booking", start);
  for (const calendarUrl of ["cal.example.com/x", "http://cal.example.com/x"])
    await refused(/https:/, forms.booking, { seen, calendarUrl });
  const link = "https://cal.example.com/linwerk?length=30";
  const booked = await accepted(forms.booking, { seen, calendarUrl: link });
  assert.equal(booked.facts.calendarUrl, link);
  const gone = await accepted(forms.booking, {
    seen: forms.versionOf("booking", booked),
    calendarUrl: "",
  });
  assert.equal(gone.facts.calendarUrl, "");
});

// ---------------------------------------------------------------------------------------------------------------------
// Dry run, go live, the kill switch

test("a dry run is refused when it would do nothing, and otherwise names what is missing", async () => {
  const { forms, store } = await load();
  await refused(/A dry run would do nothing yet.*name is empty.*GROWTH_SECRET/, forms.sendingMode, {
    mode: "dry_run",
  });
  process.env.GROWTH_SECRET = SECRETS.GROWTH_SECRET;
  await refused(/A dry run would do nothing yet.*postal address/, forms.sendingMode, {
    mode: "dry_run",
  });
  await store.saveSettings({ sender: { name: "N", postalAddress: "1 Test Street" } });
  // Nothing but the scheduler calls the sender, and its route refuses without this.
  for (const secret of [undefined, "too short"]) {
    if (secret) process.env.CRON_SECRET = secret;
    await refused(/A dry run would do nothing yet.*CRON_SECRET/, forms.sendingMode, {
      mode: "dry_run",
    });
  }
  process.env.CRON_SECRET = SECRETS.CRON_SECRET;
  const state = await send(forms.sendingMode, { mode: "dry_run" });
  assert.equal(state.status, "ok", state.message);
  assert.match(state.message, /nothing leaves\. Before live sending: .*OUTREACH_MAILBOXES/);
  assert.match(state.message, /ANTHROPIC_API_KEY is not set/);
});

test("the go-live dialog is told what would start", async () => {
  const { forms, store, db } = await load();
  process.env.OUTREACH_MAILBOXES = mailboxes();
  process.env.CRON_SECRET = SECRETS.CRON_SECRET;
  process.env.ANTHROPIC_API_KEY = SECRETS.ANTHROPIC_API_KEY;
  await store.saveSettings({
    agents: { inbox: { enabled: true, autonomy: "auto", model: null, effort: null } },
  });
  for (let i = 0; i < 7; i++) await email(await prospect(), { status: "approved" });
  await email(await prospect(), { status: "approved", kind: "reply" });
  await email(await prospect(), {});
  // A follow-up to someone who was only rehearsed is cancelled when sending goes live.
  const rehearsed = await prospect();
  const first = await email(rehearsed, { status: "approved" });
  await db.q(
    `update growth.emails set status = 'sent', transport = 'dry_run', sent_at = now(),
       from_addr = 'nika@outreach.example' where id = $1`,
    [first],
  );

  const plan = await forms.goLivePlan(await settings(), new Date());
  assert.deepEqual(plan.mailboxes, [{ address: "nika@outreach.example", cap: 5, since: null }]);
  assert.equal(plan.bounces, null);
  assert.equal(plan.emails, 7);
  assert.equal(plan.answers, 1);
  assert.equal(plan.today, 6, "five in the first week, whatever was rehearsed, and the answer");
  assert.deepEqual(plan.countries, [{ name: "United States", emails: 8 }]);
  assert.deepEqual(
    plan.auto,
    ["scout"],
    "the answers wait for a person, whatever was saved for the inbox agent",
  );
  assert.equal(plan.named, false);
  assert.deepEqual(plan.also, []);
  delete process.env.CRON_SECRET;
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal((await forms.goLivePlan(await settings())).also.length, 1, "the model's key only");
  assert.match(
    (await forms.liveBlockers(await settings())).join(),
    /CRON_SECRET/,
    "nothing would call the sender, so live is refused like a dry run",
  );
});

test("after a bounce pause the dialog says so, the message is true, and each mailbox has its own warm-up", async () => {
  const { forms, store, db } = await load();
  Object.assign(process.env, SECRETS);
  process.env.OUTREACH_MAILBOXES = mailboxes();
  await store.saveSettings({ sender: { name: "N", postalAddress: "1 Test Street" } });
  const who = await prospect();
  const delivered = (n: number, bounced: number, days: number) =>
    db.q(
      `insert into growth.emails (contact_id, company_id, direction, kind, subject, body_text, status, sent_at, transport, from_addr)
       select $1, $2, 'out', 'sequence', 's', 'b', case when i <= $4 then 'bounced' else 'sent' end,
              now() - make_interval(days => $5), 'smtp', 'nika@outreach.example'
       from generate_series(1, $3) i`,
      [who.contact.id, who.company.id, n, bounced, days],
    );
  await delivered(1, 0, 15);
  await delivered(40, 2, 1);

  const plan = await forms.goLivePlan(await settings());
  assert.equal(plan.mailboxes[0].cap, 15, "two full weeks since its own first email");
  assert.ok(plan.mailboxes[0].since);
  assert.deepEqual([plan.bounces?.sent, plan.bounces?.bounced], [40, 2]);
  assert.ok(plan.bounces?.clearsAt);
  assert.equal(
    plan.bounces?.accepted,
    false,
    "the dialog must not promise what the message denies",
  );

  // Nothing has recorded a pause yet, so the sender would switch off at its next turn.
  const live = () => send(forms.sendingMode, { mode: "live", typed: "send live" });
  assert.match((await live()).message, /switches it off again: 2 of 40 emails bounced/);
  // After the sender has paused, going live accepts what has bounced.
  await send(forms.sendingMode, { mode: "off" });
  await db.kvSet("sending:bounce_pause", { at: new Date().toISOString(), resumedAt: null });
  assert.equal((await forms.goLivePlan(await settings())).bounces?.accepted, true);
  assert.match((await live()).message, /You have accepted the bounces so far/);
});

// ---------------------------------------------------------------------------------------------------------------------
// The Overview

test("the overview names what stands still, and says nothing is waiting only when nothing is", async () => {
  const { forms, db, runs } = await load();
  const { overview } = await import("@/lib/server/growth/admin/overview");
  const now = new Date().toISOString();
  // The website's messages live outside the schema that is wiped, so another file's may still be there.
  const stoppages = async () =>
    (await overview(await settings(), 7)).needs.filter((n) => n.key !== "messages");
  const keys = async () => (await stoppages()).map((n) => n.key);
  assert.deepEqual(await keys(), ["scheduler"], "it has never called");
  await db.kvSet("tick:last", { finishedAt: now, steps: {}, jobs: [] });
  assert.deepEqual(await keys(), []);
  await db.kvSet("tick:last", {
    finishedAt: new Date(Date.now() - 31 * 60_000).toISOString(),
    steps: {},
    jobs: [],
  });
  assert.deepEqual(await keys(), ["scheduler"]);
  await db.kvSet("tick:last", { finishedAt: now, steps: {}, jobs: [] });

  const why = "Sending paused itself: 2 of 40 emails bounced in 7 days (5.0%)";
  await runs.logEvent("sending.paused", why);
  await db.q(
    `insert into growth.jobs (agent, kind, status, finished_at)
     values ('scout', 'prospect', 'failed', now()), ('scout', 'prospect', 'failed', now() - interval '2 days')`,
  );
  // One that can neither send nor be read is stored once for each, and counted as the one mailbox it is.
  const trouble = (side: "send" | "read", reason: string) => ({
    since: now,
    reason,
    nextTry: null,
    side,
  });
  await db.kvSet(
    "mailbox:nika@outreach.example:trouble",
    trouble("send", "535 authentication failed"),
  );
  await db.kvSet(
    "mailbox:nika@outreach.example:trouble:read",
    trouble("read", "The connection timed out"),
  );
  assert.deepEqual((await forms.goLivePlan(await settings())).also.slice(-2), [
    "nika@outreach.example cannot send: 535 authentication failed",
    "nika@outreach.example cannot be read: The connection timed out",
  ]);
  const needs = await stoppages();
  assert.deepEqual(
    needs.map((n) => [n.key, n.count]),
    [
      ["paused", 1],
      ["mailboxes", 1],
      ["jobs", 1],
    ],
  );
  assert.equal(needs[0].hint, why);
  assert.equal(
    needs[1].hint,
    "nika@outreach.example cannot send: 535 authentication failed; cannot be read: The connection timed out",
  );

  // A person setting the mode has seen it, whichever mode they chose.
  await accepted(forms.sendingMode, { mode: "off" });
  assert.deepEqual(await keys(), ["mailboxes", "jobs"]);
  await db.q("delete from growth.jobs");
});

test("the budget says when it is used up and when it starts again", async () => {
  const { db, store } = await load();
  const { budgetState } = await import("@/lib/server/growth/admin/scheduler");
  await store.saveSettings({ dailyBudgetUsd: 2 });
  const fresh = await budgetState();
  assert.deepEqual([fresh.spent, fresh.limit, fresh.usedUp], [0, 2, false]);
  await db.q(
    `insert into growth.runs (agent, kind, trigger, status, cost_usd)
     values ('scout', 'prospect', 'manual', 'ok', 2.5)`,
  );
  const spent = await budgetState();
  assert.deepEqual([spent.spent, spent.usedUp], [2.5, true]);
  assert.ok(spent.resetsAt > new Date());
  assert.match(spent.resetsAt.toISOString(), /T00:00:00\.000Z$/);
  const { overview } = await import("@/lib/server/growth/admin/overview");
  assert.equal((await overview(await settings(), 7)).budget.usedUp, true);
  await db.q("delete from growth.runs");
});

// ---------------------------------------------------------------------------------------------------------------------
// Health

test("health says what is configured and never shows a secret", async () => {
  const { forms, db } = await load();
  const states = (v: Awaited<ReturnType<Forms["healthView"]>>) =>
    Object.fromEntries(v.health.checks.map((c) => [c.part, c.ok]));

  const bare = await forms.healthView(await settings());
  assert.equal(bare.tick, null);
  assert.equal(bare.standstill, "ANTHROPIC_API_KEY is not set");
  assert.equal(states(bare).database, true);
  assert.equal(Object.values(states(bare)).filter(Boolean).length, 1);

  Object.assign(process.env, SECRETS);
  process.env.OUTREACH_MAILBOXES = mailboxes(false);
  await db.kvSet("tick:last", {
    startedAt: "2026-12-22T08:00:00Z",
    finishedAt: "2026-12-22T08:00:04Z",
    ms: 4000,
    stopped: `The tick could not start: password authentication failed for user "linwerk"`,
    held: `Bad key ${SECRETS.ANTHROPIC_API_KEY}`,
    jobs: [],
    steps: {
      send: { ms: 1, error: `535 ${SECRETS.RESEND_API_KEY} login-4719 refused` },
      inbox: { ms: 1, result: { errors: ["nika@outreach.example: fake-app-password-4718"] } },
    },
  });
  const outputs = [await forms.healthView(await settings(), new Date("2026-12-22T09:00:00Z"))];
  const [full] = outputs;
  assert.deepEqual(full.tick?.failed, ["Sending"]);
  assert.equal(full.tick?.unreadMailboxes, 1);
  assert.equal(full.tick?.late, true);
  assert.equal(full.health.mailboxes.sending, 1);
  assert.equal(states(full).mailboxes, false, "without imap no reply can be read");
  assert.equal(full.next.find((n) => n.agent === "chief")?.kind, "daily");
  assert.equal(full.next.find((n) => n.agent === "inbox")?.at, null);

  process.env.OUTREACH_MAILBOXES = mailboxes(true, "").replace("993", '"fake-app-password-4718"');
  outputs.push(await forms.healthView(await settings()));
  process.env.OUTREACH_MAILBOXES = `broken ${mailboxes()}`;
  outputs.push(await forms.healthView(await settings()));

  const text = JSON.stringify(outputs) + JSON.stringify(await forms.liveBlockers(await settings()));
  // The values, and the number that marks each part of them.
  for (const secret of [...Object.values(SECRETS), process.env.TEST_DATABASE_URL!])
    assert.ok(!text.includes(secret), secret);
  assert.doesNotMatch(text, /47(?:1[1-9]|2[01])|authentication failed/);
});

test("a published piece that states a withdrawn claim is named until it is changed or accepted", async () => {
  const { forms, db } = await load();
  await db.q("truncate growth.content cascade");
  const { createContent } = await import("@/lib/server/growth/store/content");
  const { overview } = await import("@/lib/server/growth/admin/overview");
  const { contentDetail } = await import("@/lib/server/growth/admin/content");
  const { unpublishArticle } = await import("@/lib/server/growth/admin/content");
  const claim = "We have 40 engineers on staff.";
  await accepted(forms.addClaim, { text: claim });

  const publish = (channel: "blog" | "linkedin", title: string, text: string, more = {}) =>
    createContent({ channel, status: "published", title, body: [text], ...more });
  const article = await publish("blog", "Who we are", claim, { slug: "who-we-are" });
  const post = await publish("linkedin", "A post", `${claim} Ask us.`);
  await publish("linkedin", "Another post", "Release on a quiet day.");
  await publish("blog", "Demo", claim, { slug: "demo", author: "Demo data" });
  // A post may repeat a figure of the article it was made from, also while that article is off the website.
  const market = await publish("blog", "The market", "Hiring takes 61 days.", {
    slug: "the-market",
    guard: {
      ok: true,
      blocks: [],
      warnings: ['Check the figure "61 days" against https://source.example/report'],
    },
  });
  await publish("linkedin", "From the article", "Hiring takes 61 days.", {
    sources: [{ title: "The market", url: "https://linwerk.example/blog/the-market" }],
  });

  const needs = async () =>
    (await overview(await settings(), 7)).needs.find((n) => n.key === "claims");
  assert.equal(await needs(), undefined, "everything passes while the claim is approved");
  await unpublishArticle({ id: market.id, version: market.updated_at.toISOString() });

  const removed = await send(forms.removeClaim, { claim });
  assert.equal(removed.status, "ok", removed.message);
  assert.match(removed.message, /2 published pieces say something the fact sheet does not carry/);
  assert.match(removed.message, /“Who we are”/);
  assert.match(removed.message, /“A post”/);
  assert.match(removed.message, /not for every wording/);
  assert.equal((await needs())!.count, 2);
  assert.equal((await needs())!.href, "/admin/settings?section=facts#published");
  const { publishedStating } = await import("@/lib/server/growth/publish/claims");
  const listed = async () => publishedStating((await settings()).facts);
  assert.deepEqual((await listed()).map((p) => p.id).sort(), [article.id, post.id]);
  const onPage = (await contentDetail(post.id))!.stated!;
  assert.match(onPage.claims.join(), /40 engineers/);
  // Nothing is taken down by itself.
  const published = await db.q<{ n: number }>(
    "select count(*)::int as n from growth.content where status = 'published'",
  );
  assert.equal(published[0].n, 5);

  const stale = await send(forms.acceptClaims, { id: post.id, mark: "another" });
  assert.match(stale.message, /changed since this page was opened/);
  const ok = await send(forms.acceptClaims, { id: post.id, mark: onPage.mark });
  assert.equal(ok.status, "ok", ok.message);
  assert.equal((await needs())!.count, 1);
  assert.equal((await contentDetail(post.id))!.stated, null);

  // A later change of the text, or of what it claims, asks again.
  await db.q("update growth.content set body = $2::jsonb where id = $1", [
    post.id,
    JSON.stringify([`${claim} Write to us.`]),
  ]);
  assert.equal((await needs())!.count, 2);
  await unpublishArticle({ id: article.id, version: article.updated_at.toISOString() });
  assert.equal((await needs())!.count, 1, "what is off the website states nothing");
  // And it goes when the claim is back.
  await accepted(forms.addClaim, { text: claim });
  assert.equal(await needs(), undefined);
});

test("a published piece that states a withdrawn claim in words alone is named too", async () => {
  const { forms, db } = await load();
  await db.q("truncate growth.content cascade");
  await db.q("delete from growth.kv where key = 'claims:withdrawn'");
  const { createContent } = await import("@/lib/server/growth/store/content");
  const { publishedStating } = await import("@/lib/server/growth/publish/claims");
  const fee = "There is no recruitment fee.";
  const warranty = "Delivered projects carry a 90-day warranty after launch.";
  const facts = (await settings()).facts;
  for (const text of [fee, warranty]) assert.ok(facts.approvedClaims.includes(text), text);

  const post = (title: string, text: string) =>
    createContent({ channel: "linkedin", status: "published", title, body: [text] });
  await post("Word for word", `Hiring is slow. ${fee}`);
  await post("In other words", "We charge no recruitment fee.");
  await post("The market", "Agencies charge a recruitment fee of a fifth of the first salary.");
  await post("Warranty", "Every project we deliver carries a 90-day warranty.");
  const listed = async () =>
    (await publishedStating((await settings()).facts)).map((p) => p.title).sort();
  assert.deepEqual(await listed(), [], "all of it is approved");

  const removed = await send(forms.removeClaim, { claim: fee });
  assert.match(removed.message, /2 published pieces say something the fact sheet does not carry/);
  assert.deepEqual(await listed(), ["In other words", "Word for word"]);
  // Leaving the offers as they are says nothing about what is published.
  await accepted(forms.dismissWithdrawn, { claim: fee });
  assert.deepEqual(await listed(), ["In other words", "Word for word"]);

  // The same promise in better words leaves nothing to correct; a shorter one does.
  const reworded = "Delivered projects come with a 90-day warranty after launch.";
  await accepted(forms.editClaim, { claim: warranty, text: reworded });
  assert.deepEqual(await listed(), ["In other words", "Word for word"]);
  const shorter = "Delivered projects come with a 60-day warranty after launch.";
  const edited = await send(forms.editClaim, { claim: reworded, text: shorter });
  assert.match(edited.message, /“Warranty”/);
  assert.deepEqual(await listed(), ["In other words", "Warranty", "Word for word"]);

  await accepted(forms.editClaim, { claim: shorter, text: warranty });
  await accepted(forms.addClaim, { text: fee });
  assert.deepEqual(await listed(), [], "both are approved again");
});
