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
    `truncate growth.jobs, growth.runs, growth.steps, growth.companies, growth.content, growth.kv restart identity cascade`,
  );
});

const planner = () => import("@/lib/server/growth/orchestrator/planner");
const settingsWith = (over: unknown = {}): Settings => mergeSettings(DEFAULT_SETTINGS, over);
const nothing = { have: 0, tries: 0 };
const idle = {
  busy: [],
  toEnrich: false,
  lastSegment: null,
  week: { plan: nothing, blog: nothing, linkedin: nothing },
};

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
      .filter((x) => !x.extra)
      .map((x) => `${clock(x.at, s.timezone).slice(11)} ${x.agent}/${x.kind}`)
      .sort();

  assert.deepEqual(times("2026-12-22", settingsWith()), [
    "02:00 coach/nightly",
    "05:30 outreach/draft",
    "06:00 scout/prospect",
    "06:30 outreach/draft",
    "07:30 outreach/draft",
    "08:00 chief/daily",
    "09:00 marketing/blog",
    "09:30 scout/prospect",
    "13:00 scout/prospect",
    "16:30 scout/prospect",
  ]);
  const monday = settingsWith({
    timezone: "America/New_York",
    scout: { runsPerDay: 1 },
    report: { hour: 7 },
  });
  assert.deepEqual(times("2026-12-21", monday), [
    "02:00 coach/nightly",
    "05:30 outreach/draft",
    "06:00 scout/prospect",
    "06:30 outreach/draft",
    "07:00 chief/daily",
    "07:30 outreach/draft",
    "08:30 marketing/plan",
  ]);
  // Saturday: research, the review and the report go on; nobody is written to and nothing is planned.
  assert.deepEqual(times("2026-12-26", monday), [
    "02:00 coach/nightly",
    "06:00 scout/prospect",
    "07:00 chief/daily",
  ]);
});

test("content days follow the weekly quotas, and posts come after the article", async () => {
  const { slotsOn } = await planner();
  const week = Array.from({ length: 7 }, (_, i) => `2026-12-${21 + i}`);
  const days = (kind: string, marketing: Partial<Settings["marketing"]>, extra = false) =>
    week.flatMap((day, i) =>
      slotsOn(day, settingsWith({ marketing })).some((s) => s.kind === kind && !!s.extra === extra)
        ? [i + 1]
        : [],
    );
  assert.deepEqual(days("blog", { blogPerWeek: 1 }), [2]);
  assert.deepEqual(days("blog", { blogPerWeek: 2 }), [2, 4]);
  // One article, on Tuesday: every post that fits follows it.
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 1 }), [3]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 2 }), [3, 5]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 3 }), [3, 4, 5]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 4 }), [1, 3, 4, 5]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 7 }), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 40 }), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 3, blogPerWeek: 3 }), [2, 4, 5]);
  assert.deepEqual(days("linkedin", { linkedinPerWeek: 3, blogPerWeek: 0 }), [1, 3, 5]);
  assert.deepEqual(days("plan", {}), [1]);
  assert.deepEqual(days("plan", { blogPerWeek: 0, linkedinPerWeek: 0 }), []);
  assert.deepEqual(days("blog", { blogPerWeek: 0 }), []);
  // The other workdays from the first planned one on are there for a second go.
  assert.deepEqual(days("plan", {}, true), [2, 3, 4, 5]);
  assert.deepEqual(days("blog", { blogPerWeek: 1 }, true), [3, 4, 5]);
  assert.deepEqual(days("blog", { blogPerWeek: 0 }, true), []);
});

test("an article that was not written is tried again on later days, three times a week at most", async () => {
  const { planJobs } = await planner();
  const { q } = await import("@/lib/server/growth/db");
  const s = settingsWith({ marketing: { linkedinPerWeek: 0 } });
  /** What the marketing agent is given at 9:01 of a day in December, and how its jobs end. */
  const on = async (day: number, status = "done") => {
    const at = (time: string) => tbilisi(`2026-12-${day}`, time);
    const kinds: string[] = [];
    for (const time of ["09:01", "09:06", "12:30"]) {
      const jobs = (await planJobs(s, at(time))).filter((j) => j.kind === "blog");
      kinds.push(...jobs.map((j) => j.kind));
      await q("update growth.jobs set status = $1, created_at = $2 where status = 'queued'", [
        status,
        at(time),
      ]);
    }
    return kinds.length;
  };
  assert.equal(await on(21), 0, "Monday has no article");
  assert.equal(await on(22), 1, "once a day, however often the tick comes");
  assert.equal(await on(23, "failed"), 1, "the run on Tuesday ended with nothing saved");
  assert.equal(await on(24), 1);
  assert.equal(await on(25), 0, "three tries are enough");
  assert.equal(await on(29), 1, "a new week starts afresh");
  // This time it was written.
  await q(
    `insert into growth.content (channel, status, title, body, created_at)
     values ('blog', 'pending_approval', 'Test article', '[]', '2026-12-29T06:00:00Z')`,
  );
  assert.equal(await on(30), 0);
  await q("update growth.content set status = 'rejected'");
  assert.equal(await on(31), 1, "a rejected article is replaced");
});

test("a plan without ideas is made again, and one that was not needed is not", async () => {
  const { planJobs } = await planner();
  const { q } = await import("@/lib/server/growth/db");
  const { createRun, finishRun } = await import("@/lib/server/growth/store/runs");
  const s = settingsWith();
  const plans = async (day: number) => {
    const at = tbilisi(`2026-12-${day}`, "08:31");
    const [job] = (await planJobs(s, at)).filter((j) => j.kind === "plan");
    await q("update growth.jobs set status = 'done', created_at = $1 where status = 'queued'", [
      at,
    ]);
    return job ?? null;
  };
  /** The run of a plan job, with this many ideas saved. */
  const ran = async (job: Job | null, ideas: number) => {
    assert.ok(job);
    const run = await createRun({
      jobId: job.id,
      agent: "marketing",
      kind: "plan",
      trigger: "schedule",
      model: "m",
      title: "t",
    });
    await finishRun(run.id, { status: "ok", stats: ideas ? { ideas_saved: ideas } : {} });
    await q("update growth.runs set started_at = $1 where id = $2", [
      tbilisi("2026-12-21", "08:31"),
      run.id,
    ]);
  };
  await ran(await plans(21), 0);
  await ran(await plans(22), 4);
  assert.equal(await plans(23), null);
  // The week after, enough ideas were open on Monday, so the job asked no model.
  assert.ok(await plans(28));
  assert.equal(await plans(29), null);
});

test("each post has its own day and number", async () => {
  const { planDue } = await planner();
  const at = (day: number, have: number, tries: number) =>
    planDue(settingsWith(), tbilisi(`2026-12-${day}`, "10:01"), {
      ...idle,
      week: { plan: { have: 1, tries: 1 }, blog: { have: 1, tries: 1 }, linkedin: { have, tries } },
    })
      .filter((j) => j.agent === "marketing")
      .map((j) => [j.kind, j.payload]);
  assert.deepEqual(at(22, 0, 0), [], "none before the article");
  assert.deepEqual(at(23, 0, 0), [["linkedin", { slot: 1 }]]);
  assert.deepEqual(at(24, 1, 1), [["linkedin", { slot: 2 }]]);
  assert.deepEqual(at(24, 2, 1), [], "one was written by hand; it counts");
  assert.deepEqual(at(25, 1, 2), [["linkedin", { slot: 3 }]]);
  assert.deepEqual(at(25, 0, 5), []);
});

test("outreach prepares as many messages a day as the settings say, the last at half past seven", async () => {
  const { slotsOn } = await planner();
  const times = (preparedPerDay: number) => {
    const s = settingsWith({ outreach: { preparedPerDay } });
    return slotsOn("2026-12-22", s)
      .filter((x) => x.agent === "outreach")
      .map((x) => clock(x.at, s.timezone).slice(11));
  };
  assert.deepEqual(times(0), []);
  assert.deepEqual(times(1), ["07:30"]);
  assert.deepEqual(times(5), ["03:30", "04:30", "05:30", "06:30", "07:30"]);
  assert.deepEqual(times(50), times(5), "never more than five");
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
    "outreach/draft 2026-12-22 07:30",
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
    "prospect 13:00",
  ]);
  // Back in the morning: one message, not the three of the day.
  const morning = dueSlots(settingsWith(), tbilisi("2026-12-22", "09:00"));
  assert.deepEqual(
    morning.filter((s) => s.agent === "outreach").map((s) => clock(s.at, "Asia/Tbilisi").slice(11)),
    ["07:30"],
  );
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

test("companies worth a second look take turns with the search for new ones, and imported ones go first", async () => {
  const { planJobs } = await planner();
  const { upsertCompany } = await import("@/lib/server/growth/store/crm");
  const { q } = await import("@/lib/server/growth/db");
  // Researched, but the rule for the United Kingdom asks for a legal form and none is on record.
  const known = { country: "GB", fit_score: 90, qualify: true };
  await upsertCompany({ name: "Known", domain: "known.example", ...known });
  const scoutAt = async (time: string) => {
    const jobs = await planJobs(settingsWith(), tbilisi("2026-12-22", time));
    await q("update growth.jobs set status = 'done'");
    return jobs.filter((j) => j.agent === "scout").map((j) => j.kind);
  };
  assert.deepEqual(await scoutAt("06:01"), ["enrich"]);
  assert.deepEqual(await scoutAt("09:31"), ["prospect"]);
  assert.deepEqual(await scoutAt("13:01"), ["enrich"]);
  await upsertCompany({ name: "Imported", domain: "imported.example", country: "US" });
  assert.deepEqual(await scoutAt("16:31"), ["enrich"]);
});

test("with nowhere to search, companies worth a second look get every scout slot", async () => {
  const { planJobs } = await planner();
  const { upsertCompany } = await import("@/lib/server/growth/store/crm");
  const { q } = await import("@/lib/server/growth/db");
  const known = { country: "GB", fit_score: 90, qualify: true };
  await upsertCompany({ name: "Known", domain: "known.example", ...known });
  const scoutKinds = async (settings: Settings) => {
    await q("truncate growth.jobs, growth.kv restart identity cascade");
    const kinds: string[] = [];
    for (const time of ["06:01", "09:31", "13:01"]) {
      const jobs = await planJobs(settings, tbilisi("2026-12-22", time));
      await q("update growth.jobs set status = 'done'");
      kinds.push(...jobs.filter((j) => j.agent === "scout").map((j) => j.kind));
    }
    return kinds;
  };
  const segments = (change: object) =>
    settingsWith({ segments: DEFAULT_SETTINGS.segments.map((s) => ({ ...s, ...change })) });
  const always = ["enrich", "enrich", "enrich"];
  assert.deepEqual(await scoutKinds(segments({ enabled: false })), always);
  // Segments are on, but only for a region that is off; the companies on record are elsewhere.
  const elsewhere = segments({ regions: ["US"] });
  elsewhere.regions = { ...elsewhere.regions, US: false };
  assert.deepEqual(await scoutKinds(elsewhere), always);
  assert.deepEqual(await scoutKinds(settingsWith()), ["enrich", "prospect", "enrich"]);

  await q("truncate growth.companies cascade");
  assert.deepEqual(await scoutKinds(segments({ enabled: false })), [], "nothing is left to do");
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
  assert.equal(show(next.outreach), "draft 2026-12-28 05:30");
  assert.equal(show(next.marketing), "plan 2026-12-28 08:30");
  assert.equal(show(next.chief), "daily 2026-12-26 08:00");
  assert.equal(next.coach, null);
  assert.equal(next.inbox, null);
});
