import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import type { Job } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await import("@/lib/server/growth/db");
  await q(
    `truncate growth.jobs, growth.runs, growth.steps, growth.companies, growth.kv restart identity cascade`,
  );
});

const planner = () => import("@/lib/server/growth/orchestrator/planner");
const settingsWith = (over: unknown = {}): Settings => mergeSettings(DEFAULT_SETTINGS, over);
const idle = { busy: [], toEnrich: false, lastSegment: null };

/** Tbilisi is at UTC+4 all year: 09:30 there is 05:30Z. 2026-12-21 is a Monday. */
const tbilisi = (day: string, time: string) => new Date(`${day}T${time}:00+04:00`);

const clock = (at: Date, tz: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(
    at,
  );

test("a local time is found in any zone, also around a clock change", async () => {
  const { momentAt } = await planner();
  const at = (day: string, h: number, tz: string) => momentAt(day, h * 60, tz).toISOString();
  assert.equal(at("2026-12-22", 8, "Asia/Tbilisi"), "2026-12-22T04:00:00.000Z");
  assert.equal(at("2026-12-22", 8, "America/New_York"), "2026-12-22T13:00:00.000Z");
  assert.equal(at("2026-07-01", 8, "America/New_York"), "2026-07-01T12:00:00.000Z");
  assert.equal(at("2026-12-22", 6.5, "Asia/Kolkata"), "2026-12-22T01:00:00.000Z");
  // Germany changes its clocks on 29 March and 25 October 2026.
  assert.equal(at("2026-03-28", 8, "Europe/Berlin"), "2026-03-28T07:00:00.000Z");
  assert.equal(at("2026-03-29", 8, "Europe/Berlin"), "2026-03-29T06:00:00.000Z");
  assert.equal(at("2026-10-25", 8, "Europe/Berlin"), "2026-10-25T07:00:00.000Z");
  // 02:00 does not exist on that night; the slot moves by an hour and is not lost.
  assert.equal(at("2026-03-29", 2, "Europe/Berlin"), "2026-03-29T01:00:00.000Z");
});

test("a weekday has the slots the settings ask for, at local times", async () => {
  const { slotsOn } = await planner();
  const times = (day: string, s: Settings) =>
    slotsOn(day, s)
      .map((x) => `${clock(x.at, s.timezone).slice(11)} ${x.agent}/${x.kind}`)
      .sort();

  assert.deepEqual(times("2026-12-22", settingsWith()), [
    "02:00 coach/nightly",
    "06:00 scout/prospect",
    "07:00 outreach/draft",
    "08:00 chief/daily",
    "09:00 marketing/blog",
    "09:30 scout/prospect",
    "11:00 outreach/draft",
    "13:00 scout/prospect",
    "15:00 outreach/draft",
    "16:30 scout/prospect",
  ]);
  const monday = settingsWith({
    timezone: "America/New_York",
    scout: { runsPerDay: 1 },
    report: { hour: 7 },
  });
  assert.deepEqual(times("2026-12-21", monday), [
    "02:00 coach/nightly",
    "06:00 scout/prospect",
    "07:00 chief/daily",
    "07:00 outreach/draft",
    "08:30 marketing/plan",
    "10:00 marketing/linkedin",
    "11:00 outreach/draft",
    "15:00 outreach/draft",
  ]);
  // Saturday: research, the review and the report go on; nobody is written to and nothing is planned.
  assert.deepEqual(times("2026-12-26", monday), [
    "02:00 coach/nightly",
    "06:00 scout/prospect",
    "07:00 chief/daily",
  ]);
});

test("content days follow the weekly quotas", async () => {
  const { slotsOn } = await planner();
  const week = Array.from({ length: 7 }, (_, i) => `2026-12-${21 + i}`);
  const days = (kind: string, marketing: Partial<Settings["marketing"]>) =>
    week.flatMap((day, i) =>
      slotsOn(day, settingsWith({ marketing })).some((s) => s.kind === kind) ? [i + 1] : [],
    );
  assert.deepEqual(days("blog", { blogPerWeek: 1 }), [2]);
  assert.deepEqual(days("blog", { blogPerWeek: 2 }), [2, 4]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 3 }), [1, 3, 5]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 7 }), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 40 }), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(days("plan", {}), [1]);
  assert.deepEqual(days("plan", { blogPerWeek: 0, linkedinPerWeek: 0 }), []);
  assert.deepEqual(days("blog", { blogPerWeek: 0 }), []);
});

test("what is due depends on the clock and the zone", async () => {
  const { dueSlots } = await planner();
  const due = (at: Date, s = settingsWith()) =>
    dueSlots(s, at)
      .map((x) => `${x.agent}/${x.kind} ${clock(x.at, s.timezone)}`)
      .sort();

  assert.deepEqual(due(tbilisi("2026-12-22", "01:59")), []);
  assert.deepEqual(due(tbilisi("2026-12-22", "02:00")), ["coach/nightly 2026-12-22 02:00"]);
  assert.deepEqual(due(tbilisi("2026-12-22", "08:03")), [
    "chief/daily 2026-12-22 08:00",
    "outreach/draft 2026-12-22 07:00",
    "scout/prospect 2026-12-22 06:00",
  ]);
  // The same moment is still the evening before in New York, hours after the last slot there.
  assert.deepEqual(
    due(tbilisi("2026-12-22", "08:03"), settingsWith({ timezone: "America/New_York" })),
    [],
  );
  // A slot late in the evening is still found after midnight.
  assert.deepEqual(due(tbilisi("2026-12-23", "00:30"), settingsWith({ report: { hour: 23 } })), [
    "chief/daily 2026-12-22 23:00",
  ]);
});

test("a missed slot is made up within a few hours, dropped after that, and never replayed as a backlog", async () => {
  const { dueSlots } = await planner();
  const kinds = (at: Date) => dueSlots(settingsWith(), at).map((s) => s.kind);
  assert.ok(
    kinds(tbilisi("2026-12-22", "11:55")).includes("daily"),
    "the 08:00 report, almost four hours late",
  );
  assert.ok(!kinds(tbilisi("2026-12-22", "12:05")).includes("daily"), "and given up after four");

  // Down since Friday night, back on Tuesday at 15:30: one round of work, each the most recent of its kind.
  const back = dueSlots(settingsWith(), tbilisi("2026-12-22", "15:30"));
  assert.deepEqual(back.map((s) => `${s.kind} ${clock(s.at, "Asia/Tbilisi").slice(11)}`).sort(), [
    "draft 15:00",
    "prospect 13:00",
  ]);
});

test("agents that are switched off, and quotas of zero, get no jobs", async () => {
  const { planDue, slotsOn } = await planner();
  const off = { enabled: false };
  const s = settingsWith({ agents: { scout: off, chief: off } });
  const agents = new Set(slotsOn("2026-12-21", s).map((x) => x.agent));
  assert.deepEqual([...agents].sort(), ["coach", "marketing", "outreach"]);
  assert.deepEqual(
    planDue(s, tbilisi("2026-12-22", "08:03"), idle).map((j) => j.agent),
    ["outreach"],
  );
  assert.ok(
    !slotsOn("2026-12-22", settingsWith({ scout: { runsPerDay: 0 } })).some(
      (x) => x.agent === "scout",
    ),
  );
});

test("scouting rotates through the segments that are switched on", async () => {
  const { nextSegment, planDue } = await planner();
  const base = settingsWith();
  const keys = base.segments.map((s) => s.key);
  const without = (key: string) =>
    settingsWith({ segments: base.segments.map((s) => ({ ...s, enabled: s.key !== key })) });

  assert.equal(nextSegment(base, null)?.key, keys[0]);
  assert.equal(nextSegment(base, keys[0])?.key, keys[1]);
  assert.equal(nextSegment(base, keys[4])?.key, keys[0], "it starts again after the last");
  assert.equal(nextSegment(base, "no-longer-there")?.key, keys[0]);
  assert.equal(
    nextSegment(without(keys[1]), keys[0])?.key,
    keys[2],
    "one that is off is passed over",
  );
  assert.equal(
    nextSegment(without(keys[1]), keys[1])?.key,
    keys[2],
    "switching off the last one keeps the place",
  );
  const noGulf = settingsWith({ regions: { MENA: false } });
  assert.equal(
    nextSegment(noGulf, "ai-product")?.key,
    keys[0],
    "a segment without an open region is passed over",
  );

  const none = settingsWith({ segments: [] });
  assert.deepEqual(
    planDue(none, tbilisi("2026-12-22", "06:01"), idle).filter((j) => j.agent === "scout"),
    [],
  );
});

test("a scout slot researches imported companies while there are any", async () => {
  const { planDue } = await planner();
  const at = tbilisi("2026-12-22", "06:01");
  const scout = (state: Partial<typeof idle>) =>
    planDue(settingsWith(), at, { ...idle, ...state }).filter((j) => j.agent === "scout");

  const [prospect] = scout({});
  assert.equal(prospect.kind, "prospect");
  assert.deepEqual(prospect.payload, { segment: "scaleup-hiring" });
  const [enrich] = scout({ toEnrich: true });
  assert.equal(enrich.kind, "enrich");
  assert.equal(enrich.dedupeKey, prospect.dedupeKey, "both kinds use the same slot");
});

test("nothing is queued on top of a job that is still waiting or running", async () => {
  const { planDue } = await planner();
  const at = tbilisi("2026-12-22", "08:03");
  const agents = (busy: string[]) =>
    planDue(settingsWith(), at, { ...idle, busy } as Parameters<typeof planDue>[2])
      .map((j) => j.agent)
      .sort();
  assert.deepEqual(agents([]), ["chief", "outreach", "scout"]);
  assert.deepEqual(agents(["scout/enrich", "chief/ask"]), ["chief", "outreach"]);
  assert.deepEqual(agents(["outreach/draft", "chief/daily"]), ["scout"]);
});

test("overlapping ticks queue each slot once, and the rotation moves on once", async () => {
  const { planJobs } = await planner();
  const { q, kvGet } = await import("@/lib/server/growth/db");
  const { finishJob } = await import("@/lib/server/growth/store/runs");
  const s = settingsWith();
  const morning = tbilisi("2026-12-22", "08:03");

  const both = await Promise.all([planJobs(s, morning), planJobs(s, morning)]);
  assert.equal(both.flat().length, 3, "the two ticks share the three slots between them");
  assert.equal((await planJobs(s, tbilisi("2026-12-22", "08:08"))).length, 0);

  // With the jobs finished, the used slots stay used although they are still within their grace.
  for (const job of await q<Job>("select * from growth.jobs")) await finishJob(job.id, "done");
  assert.equal((await planJobs(s, tbilisi("2026-12-22", "08:13"))).length, 0);
  // Nor does a change of the timetable give today's report a second slot.
  assert.equal(
    (await planJobs(settingsWith({ report: { hour: 9 } }), tbilisi("2026-12-22", "09:05"))).filter(
      (j) => j.agent === "chief",
    ).length,
    0,
  );

  const jobs = await q<Job>("select * from growth.jobs where agent <> 'marketing' order by agent");
  assert.deepEqual(
    jobs.map((j) => [`${j.agent}/${j.kind}`, j.payload, j.trigger]),
    [
      ["chief/daily", {}, "schedule"],
      ["outreach/draft", {}, "schedule"],
      ["scout/prospect", { segment: "scaleup-hiring" }, "schedule"],
    ],
  );
  assert.equal(await kvGet("scout:segment"), "scaleup-hiring");

  const next = (await planJobs(s, tbilisi("2026-12-22", "09:31"))).filter(
    (j) => j.agent === "scout",
  );
  assert.deepEqual(
    next.map((j) => j.payload),
    [{ segment: "agency-overflow" }],
  );
});

test("a company the scout keeps leaving unresearched stops blocking the search for new ones", async () => {
  const { planJobs } = await planner();
  const { upsertCompany, companiesLeftToEnrich } = await import("@/lib/server/growth/store/crm");
  const { createRun, finishRun } = await import("@/lib/server/growth/store/runs");
  const { q } = await import("@/lib/server/growth/db");
  await upsertCompany({ name: "Sample Import", domain: "import.example", country: "GB" });

  const scoutAt = async (day: string) => {
    const [job] = (await planJobs(settingsWith(), tbilisi(day, "06:01"))).filter(
      (j) => j.agent === "scout",
    );
    await q("update growth.jobs set status = 'done'");
    return job.kind;
  };
  assert.equal(await scoutAt("2026-12-22"), "enrich");

  const run = async (status: "ok" | "error") => {
    const input = { companies: ["import.example"] };
    const { id } = await createRun({
      agent: "scout",
      kind: "enrich",
      trigger: "test",
      model: "m",
      title: "t",
      input,
    });
    await finishRun(id, { status });
  };
  await run("error");
  await run("ok");
  await run("ok");
  assert.equal(
    (await companiesLeftToEnrich(10)).length,
    1,
    "two real tries, and one that failed and does not count",
  );
  await run("ok");
  assert.equal((await companiesLeftToEnrich(10)).length, 0);
  assert.equal(await scoutAt("2026-12-23"), "prospect");
});

test("the preview shows the next slot of each agent", async () => {
  const { schedulePreview } = await planner();
  const s = settingsWith({ agents: { coach: { enabled: false } } });
  const next = schedulePreview(s, tbilisi("2026-12-25", "15:00")); // a Friday
  const show = (x: { kind: string; at: Date } | null) =>
    x && `${x.kind} ${clock(x.at, s.timezone)}`;
  assert.equal(show(next.scout), "prospect 2026-12-25 16:30");
  assert.equal(show(next.outreach), "draft 2026-12-28 07:00");
  assert.equal(show(next.marketing), "plan 2026-12-28 08:30");
  assert.equal(show(next.chief), "daily 2026-12-26 08:00");
  assert.equal(next.coach, null);
  assert.equal(next.inbox, null);
});
