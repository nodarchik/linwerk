import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Settings } from "@/lib/growth/settings";
import type { Job } from "@/lib/growth/types";
import type { RunPlan } from "@/lib/server/growth/agents/shared";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/registry")),
  crm: await import("@/lib/server/growth/store/crm"),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
  db: await import("@/lib/server/growth/db"),
});

before(resetDatabase);
beforeEach(async () => {
  const { db } = await load();
  await db.q(`truncate growth.companies, growth.contacts, growth.emails, growth.runs, growth.events, growth.content,
    growth.suppressions, growth.handoffs, growth.settings restart identity cascade`);
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const job = (agent: Job["agent"], kind: string, payload: Record<string, unknown> = {}) =>
  ({ id: 1, agent, kind, payload }) as Job;

let n = 0;
/** A company from an imported list, without research. */
async function imported(over: Record<string, unknown> = {}) {
  const { crm } = await load();
  const domain = `import-${++n}.example`;
  return (await crm.upsertCompany({ name: `Import ${n}`, domain, country: "US", ...over })).company;
}
/** A researched company that a person asked to have looked at again. */
async function requested() {
  const { crm } = await load();
  const company = await imported({ fit_score: 80, summary: "Known", qualify: true });
  await crm.requestResearch(company.id);
  return company;
}

/** The domains of the companies a research job would look at, or why there are none. */
async function researched(
  payload?: Record<string, unknown>,
  change: Partial<Record<keyof Settings, unknown>> = {},
) {
  const { planFor, settings } = await load();
  const inForce = await settings.saveSettings({
    scout: { companiesPerRun: 3 },
    ...change,
  } as never);
  const plan = await planFor(job("scout", "enrich", payload), inForce);
  return "skip" in plan ? plan.skip : (plan as RunPlan).input!.companies;
}

test("a research run takes imported companies first and fills its room with those to look at again", async () => {
  assert.equal(await researched(), "No company is waiting for research");
  const again = await requested();
  const one = await imported();
  assert.deepEqual(await researched(), [one.domain, again.domain]);
  const [two, three] = [await imported(), await imported()];
  assert.deepEqual(await researched(), [one.domain, two.domain, three.domain], "no room is left");
});

test("a company from a research run that failed is researched by itself", async () => {
  const { runs } = await load();
  await requested();
  const bad = await imported();
  const run = await runs.createRun({
    agent: "scout",
    kind: "enrich",
    trigger: "test",
    model: "test",
    title: "Research",
    input: { companies: [bad.domain] },
  });
  await runs.finishRun(run.id, { status: "refused" });
  assert.deepEqual(await researched(), [bad.domain]);
});

test("a run that a fault ended before the model answered says nothing about its companies", async () => {
  const { runs } = await load();
  const again = await requested();
  const one = await imported();
  const run = await runs.createRun({
    agent: "scout",
    kind: "enrich",
    trigger: "test",
    model: "test",
    title: "Research",
    input: { companies: [one.domain] },
  });
  await runs.finishRun(run.id, { status: "error" });
  assert.deepEqual(await researched(), [one.domain, again.domain]);
});

test("a job for one company researches that one, unless nobody there may be written to", async () => {
  const { crm } = await load();
  await imported();
  const known = await imported({ fit_score: 80, qualify: true });
  assert.deepEqual(await researched({ companyId: known.id }), [known.domain]);
  assert.match(String(await researched({ companyId: 999_999 })), /no longer exists/);
  assert.match(String(await researched({ companyId: "x" })), /no longer exists/);

  assert.match(
    String(await researched({ companyId: known.id }, { regions: { US: false } })),
    /switched off/,
  );
  await researched({}, { regions: { US: true } });
  await crm.stopCompanyOutreach(known.id, "asked");
  assert.match(String(await researched({ companyId: known.id })), /has been stopped/);
});

test("a job queued before a related company was stopped researches nothing", async () => {
  const { crm, db } = await load();
  const company = await imported({ fit_score: 80, qualify: true });
  const above = await crm.upsertCompany({ name: "Europe", domain: `eu.${company.domain}` });
  assert.deepEqual(await researched({ companyId: company.id }), [company.domain]);

  await crm.stopCompanyOutreach(above.company.id, "asked");
  assert.equal(
    await researched({ companyId: company.id }),
    `Outreach to Europe has been stopped, and by its web address ${company.name} is the same company, so there is nothing to research it for`,
  );
  await crm.clearCompanyStop(above.company.id);
  assert.deepEqual(await researched({ companyId: company.id }), [company.domain]);

  // An objection from a domain below it that nobody has a record of is only on the do-not-contact list.
  await db.q("delete from growth.companies where id = $1", [above.company.id]);
  await crm.suppress("domain", `shop.${company.domain}`, "unsubscribed");
  assert.match(String(await researched({ companyId: company.id })), /is the same company/);
});

test("the morning report is on the day before its slot, also when the job is late", async () => {
  const { planFor, settings } = await load();
  const inForce = await settings.saveSettings({ report: { hour: 23 } as never });
  const day = async (now: string, dedupe_key?: string) => {
    const daily = { ...job("chief", "daily"), dedupe_key } as Job;
    const plan = await planFor(daily, inForce, { now: new Date(now) });
    return "skip" in plan ? plan.skip : plan.input!.day;
  };
  const slot = "slot:chief:daily:2026-12-22:1";
  assert.equal(await day("2026-12-22T23:10:00+04:00", slot), "2026-12-21");
  assert.equal(await day("2026-12-23T00:10:00+04:00", slot), "2026-12-21");
  // A person who asks after midnight gets the day that has just ended.
  assert.equal(await day("2026-12-23T00:10:00+04:00"), "2026-12-22");
});

test("the content runs count in the week of the moment they are given", async () => {
  const { planFor, settings, db } = await load();
  const inForce = await settings.saveSettings({ marketing: { blogPerWeek: 1 } as never });
  await db.q(
    `insert into growth.content (channel, status, title, body, created_at)
     values ('blog', 'published', 'This week', '["x"]', '2026-06-02T09:00:00Z')`,
  );
  const plan = (now: string) => planFor(job("marketing", "blog"), inForce, { now: new Date(now) });
  assert.ok("skip" in (await plan("2026-06-03T09:00:00Z")));
  const next = await plan("2026-06-10T09:00:00Z");
  assert.ok("task" in next);
  assert.match(next.task, /10 June 2026|June 10, 2026/);

  // The planner's jobs for posts carry the number of the post in the week; each writes one.
  const post = await planFor(job("marketing", "linkedin", { slot: 2 }), inForce);
  assert.ok("task" in post);
  assert.match(post.task, /Write one LinkedIn post/);
});

/** So many first emails that wait for a decision, each to somebody at a company of their own. */
async function waiting(count: number) {
  const { crm } = await load();
  for (let i = 0; i < count; i++) {
    const c = await imported();
    const { contact } = await crm.upsertContact({ company_id: c.id, email: `info@${c.domain}` });
    await storeEmail({
      contact_id: contact.id,
      company_id: c.id,
      step: 0,
      subject: "Hello",
      body_text: "Hello",
      to_addr: contact.email!,
      guard: { ok: true, blocks: [], warnings: [] },
    });
  }
}

test("with ten messages waiting for a decision the timetable prepares no other, and a person may", async () => {
  const { planFor, settings, db } = await load();
  const { createHandoff, waitingForDecision } = await import("@/lib/server/growth/store/emails");
  const inForce = await settings.getSettings();
  const skip = async (trigger: Job["trigger"]) => {
    const plan = await planFor({ ...job("outreach", "draft"), trigger }, inForce);
    return "skip" in plan ? plan.skip : null;
  };
  const nobody = "Nobody is due for a message";
  await waiting(9);
  assert.equal(await skip("schedule"), nobody);

  // Not counted: an answer, an email that is decided, and another kind of task.
  const [first] = await db.q("select contact_id, company_id from growth.emails limit 1");
  await storeEmail({
    contact_id: first.contact_id,
    company_id: first.company_id,
    kind: "reply",
    step: null,
    subject: "Re",
    body_text: "Hello",
    to_addr: "info@import.example",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await createHandoff({ kind: "review", title: "Look", brief: "x" });
  assert.deepEqual(await waitingForDecision(), { emails: 9, notes: 0 });
  assert.equal(await skip("schedule"), nobody);

  await createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    title: "Connect",
    brief: "x",
  });
  assert.deepEqual(await waitingForDecision(), { emails: 9, notes: 1 });
  assert.equal(
    await skip("schedule"),
    "10 messages already wait for a decision, so no new one is prepared by itself",
  );
  assert.equal(await skip("manual"), nobody);
  await db.q("update growth.handoffs set status = 'done'");
  assert.equal(await skip("schedule"), nobody);
});

test("research on a company is refused with the reason, before a run is planned", async () => {
  const { planFor, settings, crm } = await load();
  const inForce = await settings.getSettings();
  const skip = async (payload: Record<string, unknown>) => {
    const plan = await planFor(job("outreach", "brief", payload), inForce);
    return "skip" in plan ? plan.skip : null;
  };
  assert.match((await skip({ companyId: 999 }))!, /no longer exists/);
  assert.match((await skip({}))!, /no longer exists/);
  const c = await imported();
  await crm.stopCompanyOutreach(c.id, "asked");
  assert.match((await skip({ companyId: c.id }))!, /has been stopped/);
});
