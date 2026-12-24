import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/growth/settings";
import { resetDatabase } from "./helpers";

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
  await db.q("truncate growth.settings, growth.kv, growth.events, growth.companies cascade");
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

test("the kill switch goes on and off, and works while another save is under way", async () => {
  const { forms, store, runs, db } = await load();
  onlyChanged(await accepted(forms.killSwitch, { on: 1 }), "killSwitch");
  assert.equal(await store.isKilled(), true);
  await accepted(forms.killSwitch, { on: 0 });
  assert.equal(await store.isKilled(), false);

  await runs.acquireLease("settings", 60);
  await accepted(forms.killSwitch, { on: 1 });
  assert.equal(await store.isKilled(), true, "it does not wait for its turn");
  await refused(/Another change is being saved/, forms.killSwitch, { on: 0 });
  await runs.releaseLease("settings");

  const events = await db.q("select summary from growth.events where type = 'settings.changed'");
  assert.equal(events.length, 3);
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
  for (const agent of ["outreach", "inbox", "marketing"] as const)
    await refused(/has to be confirmed/, forms.agentSettings, await fields(agent));

  const now = await accepted(forms.agentSettings, {
    ...(await fields("outreach")),
    sure: "auto",
    model: "claude-sonnet-5-6",
    effort: "high",
  });
  assert.deepEqual(now.agents, {
    ...DEFAULT_SETTINGS.agents,
    outreach: { enabled: true, autonomy: "auto", model: "claude-sonnet-5-6", effort: "high" },
  });
  onlyChanged(now, "agents");

  // Back to the defaults, and off. It is on auto already, so nothing has to be confirmed.
  const off = await accepted(forms.agentSettings, {
    ...(await fields("outreach")),
    enabled: undefined,
  });
  assert.deepEqual(off.agents.outreach, {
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
    draftsPerRun: 10,
    runsPerDay: 2,
    gaps: "3, 7,14",
  };
  const bad: [string, (string | number)[]][] = [
    ["minFitScore", [0, 39, 101, "", "6.5", "-70"]],
    ["maxContactsPerCompany", [0, 6]],
    ["draftsPerRun", [0, 21]],
    ["runsPerDay", [0, 13]],
    ["gaps", ["1", "61", "4, x", "-4", "2,2,2,2,2"]],
  ];
  for (const [name, values] of bad)
    for (const value of values)
      assert.ok((await refused(/./, forms.limits, { ...fields, [name]: value })).fields?.[name]);

  const now = await accepted(forms.limits, fields);
  assert.deepEqual(now.scout, { ...DEFAULT_SETTINGS.scout, minFitScore: 70, runsPerDay: 2 });
  assert.deepEqual(now.outreach, {
    ...DEFAULT_SETTINGS.outreach,
    maxContactsPerCompany: 1,
    draftsPerRun: 10,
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
  };
  await refused(/no longer exists/, forms.segment, { ...fields, key: "none" });
  await refused(/at least one job title/, forms.segment, { ...fields, titles: " \n" });
  await refused(/Choose one/, forms.segment, { ...fields, offer: "free" });
  await refused(/At most 15/, forms.segment, {
    ...fields,
    titles: Array.from({ length: 16 }, (_, i) => `T${i}`).join("\n"),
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
    },
    ...rest,
  ]);
  onlyChanged(now, "segments");
  await refused(/changed after you opened/, forms.segment, fields);

  const off = await accepted(forms.segmentSwitch, { key: first.key, enabled: 0 });
  assert.deepEqual(off.segments, [{ ...now.segments[0], enabled: false }, ...rest]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Facts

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
  };
  for (const [name, values] of Object.entries({
    neverContactedDays: ["", 0, 366],
    noResponseDays: ["", 0, 59, 1096],
  }))
    for (const value of values)
      assert.ok(
        (await refused(/./, forms.retention, { ...retention, [name]: value })).fields?.[name],
      );
  assert.deepEqual((await accepted(forms.retention, retention)).retention, {
    neverContactedDays: 14,
    noResponseDays: 180,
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
