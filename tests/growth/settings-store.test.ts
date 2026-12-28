import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { usableChannel } from "@/lib/growth/compliance";
import { claimProblems } from "@/lib/growth/quality";
import {
  DEFAULT_SETTINGS,
  mergeSettings,
  settingsInForce,
  type Settings,
} from "@/lib/growth/settings";
import { teachingProblems } from "@/lib/growth/teaching";
import { resetDatabase, SHIPPED_KILL_SWITCH } from "./helpers";

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q("truncate growth.settings");
});

const store = () => import("@/lib/server/growth/store/settings");

test("settings stored before a field existed get its default, and keep what they hold", () => {
  const old = {
    sender: { name: "Test Sender", postalAddress: "1 Test Street" },
    retention: { neverContactedDays: 20, noResponseDays: 200 },
    prices: { "claude-haiku-5-5": { input: 0.2 } },
  };
  const s = mergeSettings(DEFAULT_SETTINGS, old);
  assert.equal(s.sender.name, "Test Sender");
  assert.match(s.sender.commercialLine, /business enquiry from \{company\}/);
  assert.deepEqual(s.retention, {
    neverContactedDays: 20,
    noResponseDays: 200,
    answeredDays: 730,
    traceDays: 90,
  });
  assert.equal(s.prices["claude-haiku-5-5"].input, 0.2);
  assert.equal(s.prices["claude-haiku-5-5"].above?.tokens, 100_000);
  assert.deepEqual(s.prices["claude-opus-5"], s.prices["claude-opus-4-8"]);
  // An empty line is a choice and not a missing value.
  assert.equal(
    mergeSettings(DEFAULT_SETTINGS, { sender: { commercialLine: "" } }).sender.commercialLine,
    "",
  );
});

test("the system is shipped stopped, and says so while nothing is saved about it", async () => {
  const { getSettings, isKilled, saveSettings } = await store();
  assert.equal(SHIPPED_KILL_SWITCH, true);
  DEFAULT_SETTINGS.killSwitch = SHIPPED_KILL_SWITCH;
  try {
    assert.deepEqual([(await getSettings()).killSwitch, await isKilled()], [true, true]);
    // A saved row that says nothing about the switch leaves it on.
    await saveSettings({ dailyBudgetUsd: 30 });
    assert.equal(await isKilled(), true);
    await saveSettings({ killSwitch: false });
    assert.deepEqual([(await getSettings()).killSwitch, await isKilled()], [false, false]);
  } finally {
    DEFAULT_SETTINGS.killSwitch = false;
  }
});

test("a save does not undo another one made at the same moment", async () => {
  const { getSettings, saveSettings } = await store();
  // The automatic pause of sending against saves of other fields: before, nearly every round lost one of them.
  for (let round = 0; round < 20; round++) {
    await saveSettings({ sending: { mode: "live" }, killSwitch: false });
    await Promise.all([
      saveSettings({ dailyBudgetUsd: 30 + round }),
      saveSettings({ sending: { mode: "off" } }),
      saveSettings({ killSwitch: true }),
    ]);
    const s = await getSettings();
    assert.deepEqual(
      [s.sending.mode, s.killSwitch, s.dailyBudgetUsd],
      ["off", true, 30 + round],
      `round ${round}`,
    );
  }
});

test("a change given as a function sees the settings as the save finds them", async () => {
  const { getSettings, saveSettings } = await store();
  const add = (claim: string) =>
    saveSettings((now: Settings) => ({
      facts: { approvedClaims: [...now.facts.approvedClaims, claim] },
    }));
  await Promise.all(["One", "Two", "Three", "Four", "Five", "Six"].map(add));
  const { approvedClaims } = (await getSettings()).facts;
  assert.equal(approvedClaims.length, DEFAULT_SETTINGS.facts.approvedClaims.length + 6);

  // A failing function changes nothing and does not keep the lock.
  await assert.rejects(
    saveSettings(() => {
      throw new Error("not now");
    }),
    /not now/,
  );
  await saveSettings({ dailyBudgetUsd: 7 });
  assert.equal((await getSettings()).dailyBudgetUsd, 7);
});

test("no default angle asks for something the fact sheet does not hold", () => {
  const { facts, segments } = DEFAULT_SETTINGS;
  for (const s of segments) {
    assert.deepEqual(claimProblems(s.angle, facts), [], s.key);
    assert.deepEqual(teachingProblems(s.angle, facts), { refuse: [], doubt: [] }, s.key);
    // The claim check knows figures and names, not these promises, which no approved claim or offer makes.
    assert.doesNotMatch(s.angle, /white[- ]label|every day|(?:can )?start in two weeks/i, s.key);
    // What is promised in weeks or days belongs to the offer the segment is approached with.
    if (s.offer === "delivery") assert.doesNotMatch(s.angle, /in two weeks,|matched CVs/i, s.key);
  }
});

test("the Gulf segment names countries as the country table has them", () => {
  const { description } = DEFAULT_SETTINGS.segments.find((s) => s.key === "gulf-digital")!;
  const [open, closed] = description.split("Saudi Arabia");
  assert.match(open, /United Arab Emirates and Bahrain/);
  assert.match(closed, /Qatar are closed/);
  for (const code of ["AE", "BH"])
    assert.equal(usableChannel(code, DEFAULT_SETTINGS), "general_mailbox", code);
  const named = mergeSettings(DEFAULT_SETTINGS, { outreach: { namedContacts: true } });
  for (const code of ["SA", "QA"]) {
    assert.equal(usableChannel(code, DEFAULT_SETTINGS), null, code);
    assert.equal(usableChannel(code, named), "linkedin", code);
  }
});

test("a stored setting that would let a message leave unread does not count, and is not stored again", async () => {
  const { getSettings, saveSettings } = await store();
  const { q } = await import("@/lib/server/growth/db");
  const auto = { enabled: true, autonomy: "auto", model: null, effort: null };
  await q("insert into growth.settings (key, value) values ('main', $1)", [
    {
      agents: { outreach: auto, inbox: auto, marketing: auto },
      outreach: { draftsPerRun: 20, preparedPerDay: 40 },
    },
  ]);
  const s = await getSettings();
  assert.deepEqual(
    [s.agents.outreach.autonomy, s.agents.inbox.autonomy, s.agents.marketing.autonomy],
    ["review", "review", "auto"],
  );
  assert.equal(s.outreach.preparedPerDay, 5, "never more than the timetable has room for");

  const saved = await saveSettings({ agents: { outreach: auto } } as never);
  assert.equal(saved.agents.outreach.autonomy, "review");
  const [{ value }] = await q("select value from growth.settings where key = 'main'");
  assert.equal(value.agents.outreach.autonomy, undefined);
  assert.equal(value.agents.inbox.autonomy, undefined);
  assert.equal(value.agents.marketing.autonomy, "auto");
});

test("the number of messages prepared a day is a whole number from 0 to 5", () => {
  const perDay = (preparedPerDay: unknown) =>
    settingsInForce({ outreach: { preparedPerDay } }).outreach.preparedPerDay;
  assert.deepEqual([0, 5, 6, -1, 2.4, Number.NaN].map(perDay), [0, 5, 5, 0, 2, 3]);
  assert.equal(settingsInForce({}).outreach.preparedPerDay, 3);
});
