import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Settings } from "@/lib/growth/settings";
import type { Contact, Finding } from "@/lib/growth/types";
import type { Subject } from "@/lib/server/growth/agents/brief";
import type { RunPlan } from "@/lib/server/growth/agents/shared";
import type { RunCtx } from "@/lib/server/growth/llm/tools";
import { briefInput, NEWS, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";

/** What research is compared with: which sites are open to it, and what a page has to say before a finding is saved. */

const load = async () => ({
  ...(await import("@/lib/server/growth/agents/brief")),
  crm: await import("@/lib/server/growth/store/crm"),
  briefs: await import("@/lib/server/growth/store/briefs"),
  db: await import("@/lib/server/growth/db"),
  settings: await import("@/lib/server/growth/store/settings"),
});

before(resetDatabase);
beforeEach(async () => {
  const { db } = await load();
  await db.q("truncate growth.companies, growth.runs restart identity cascade");
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

async function settingsWith(namedContacts = true): Promise<Settings> {
  const s = await (await load()).settings.getSettings();
  return { ...s, outreach: { ...s.outreach, namedContacts } };
}

let n = 0;
async function target(over: Partial<Contact> = {}) {
  const { crm } = await load();
  const domain = `sample${++n}.example`;
  const { company } = await crm.upsertCompany({ name: `Sample ${n}`, domain, country: "US" });
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    full_name: "Test Person",
    title: "CTO",
    email: `test.person@${domain}`,
    email_kind: "named",
    ...over,
  });
  return { company, contact };
}

/** Saves research as a run does that has opened these pages. */
async function saver(
  pages: Record<string, string>,
  o: { named?: boolean; target?: Awaited<ReturnType<typeof target>> } = {},
) {
  const { saveBrief } = await load();
  const { createRun } = await import("@/lib/server/growth/store/runs");
  const settings = await settingsWith(o.named ?? true);
  const { company, contact } = o.target ?? (await target());
  const subject: Subject = {
    company,
    contact,
    step: 0,
    ownerNote: null,
    brief: null,
    closed: null,
  };
  const run = await createRun({
    agent: "outreach",
    kind: "draft",
    trigger: "test",
    model: "test",
    title: "Test",
  });
  const web = { fetched: new Map(Object.entries(pages)), found: new Set() };
  const ctx = { runId: run.id, settings, bump: () => {}, web } as unknown as RunCtx;
  const tool = saveBrief(subject, settings);
  let answer: Record<string, unknown> = {};
  const save = async (over: Record<string, unknown> = {}) => {
    const input = briefInput({
      contact_id: contact.id,
      ...(o.named === false ? {} : { person_findings: [] }),
      ...over,
    });
    answer = (await tool.run(tool.input.parse(input), ctx)) as Record<string, unknown>;
    return subject.brief!;
  };
  return { save, tool, company, contact, answer: () => answer };
}

const URL_OF_STORY = "https://news.example/story";
const finding = (over: Partial<Finding> = {}) => ({ ...briefInput().findings[0], ...over });

/** What becomes of one finding on a page with this text. */
async function one(
  text: string,
  over: Partial<Finding>,
  o: Parameters<typeof saver>[1] & { url?: string } = {},
): Promise<Finding> {
  const url = o.url ?? URL_OF_STORY;
  const { save } = await saver({ [url]: text }, o);
  return (await save({ findings: [finding({ date: null, url, ...over })] })).findings[0];
}
const refused = (saving: Promise<unknown>, why: RegExp) =>
  assert.rejects(saving, (err: Error) => {
    assert.match(err.message, why);
    return true;
  });

// ---------------------------------------------------------------------------------------------------------------------
// Closed sites

test("LinkedIn is closed to the page fetching of every agent, and to the searches of the outreach research", async () => {
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { briefRun, outreachRun } = await import("@/lib/server/growth/agents/outreach");
  const scout = await import("@/lib/server/growth/agents/scout");
  const marketing = await import("@/lib/server/growth/agents/marketing");
  const settings = await settingsWith();
  const { company, contact } = await target();

  /** The sites that the request to the model leaves out, for each of the two web tools. */
  const closedTo = async (plan: RunPlan | { skip: string } | null) => {
    assert.ok(plan && !("skip" in plan), JSON.stringify(plan));
    const model = scripted([reply("Done.")]);
    await runLoop({
      ...plan,
      trigger: "test",
      deadline: Date.now() + 60_000,
      client: model.client,
    });
    const tools = model.requests[0].tools as { name: string; blocked_domains?: string[] }[];
    const of = (name: string) => {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool, name);
      return tool.blocked_domains ?? [];
    };
    return { search: of("web_search"), fetch: of("web_fetch") };
  };
  const NETWORK = ["linkedin.com", "lnkd.in"];
  const has = (sites: string[], wanted: string[]) => wanted.every((s) => sites.includes(s));

  for (const plan of [
    await outreachRun(settings, { request: { contactId: contact.id } }),
    await briefRun(settings, company),
  ]) {
    const { search, fetch } = await closedTo(plan);
    for (const sites of [search, fetch]) {
      assert.ok(has(sites, [...NETWORK, "facebook.com", "threads.net", "threads.com"]), `${sites}`);
      assert.equal(new Set(sites).size, sites.length, "the API takes each site once");
    }
  }
  const now = new Date("2026-12-28T09:00:00Z");
  for (const plan of [
    await scout.prospectRun(settings, settings.segments[0]),
    await scout.enrichRun(settings, [company]),
    await marketing.planRun(settings, now),
    await marketing.blogRun(settings, now),
    await marketing.linkedinRun(settings, now),
  ]) {
    const { search, fetch } = await closedTo(plan);
    assert.deepEqual(fetch, NETWORK);
    assert.deepEqual(search, [], "a search may still show the address of a profile");
  }
});

test("a page on a closed site is no source and no opened page, whatever led to it", async () => {
  const text = "Test Person leads the platform team.";
  for (const host of ["www.linkedin.com", "de.linkedin.com", "lnkd.in", "www.threads.com"]) {
    const url = `https://${host}/in/test-person`;
    const { save } = await saver({
      [url]: text,
      "https://go.example/tp": text,
      [NEWS.url]: NEWS.text,
    });
    await refused(
      save({ findings: [finding({ url })] }),
      /closed to this research|where people are private/,
    );
    const { sources } = await save();
    assert.deepEqual(
      sources.map((s) => s.url),
      [NEWS.url],
    );
  }
});

test("the agent is told which pages about a person are meant, and that LinkedIn is not among them", async () => {
  const { outreachRun } = await import("@/lib/server/growth/agents/outreach");
  const { contact } = await target();
  const plan = await outreachRun(await settingsWith(), { request: { contactId: contact.id } });
  assert.ok(plan && "system" in plan);
  assert.match(plan.system, /team page, a conference or speaker page, an article by or about them/);
  assert.match(plan.system, /LinkedIn and [^.]*are closed to you/);
  assert.doesNotMatch(plan.system, /professional profile/);
});
