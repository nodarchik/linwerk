import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Finding } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

const load = async () => ({
  ...(await import("@/lib/server/growth/store/briefs")),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
  db: await import("@/lib/server/growth/db"),
});

before(resetDatabase);
beforeEach(async () => {
  const { db } = await load();
  await db.q("truncate growth.companies, growth.emails, growth.handoffs restart identity cascade");
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

let n = 0;
async function company() {
  const { crm } = await load();
  return (await crm.upsertCompany({ name: `Sample ${++n}`, domain: `sample${n}.example` })).company;
}
async function person(company_id: number) {
  const { crm } = await load();
  const email = `person${++n}@people.example`;
  return (await crm.upsertContact({ company_id, email, full_name: "Test Person" })).contact;
}

const finding = (fact: string): Finding => ({
  fact,
  date: "2026-12-01",
  quote: `${fact}, says the page`,
  url: "https://sample.example/news",
  checked: true,
});

test("research is kept as it was saved, each time in a row of its own", async () => {
  const { addBrief, getBrief, latestBrief, briefsByIds } = await load();
  const c = await company();
  const k = await person(c.id);
  const full = {
    company_id: c.id,
    contact_id: k.id,
    what_they_do: "Sells route planning.",
    findings: [finding("A depot opened")],
    person: [finding("Leads the platform team")],
    why_fit: "They are hiring.",
    angle: "The depot.",
    not_found: ["Who leads hiring"],
    sources: [{ title: "News", url: "https://sample.example/news" }],
    reason_to_write: "The depot opened after the first email.",
    reason_from: "research" as const,
    owner_note: "",
  };
  const first = await addBrief(full);
  const { id, run_id, created_at, ...kept } = (await getBrief(first.id))!;
  assert.equal(id, first.id);
  assert.equal(run_id, null);
  assert.ok(created_at instanceof Date);
  assert.deepEqual(kept, full, "an empty note says that somebody asked and wrote nothing");

  const second = await addBrief({ company_id: c.id, what_they_do: "Sells planning." });
  assert.deepEqual(
    [second.contact_id, second.findings, second.person, second.why_fit, second.owner_note],
    [null, [], null, "", null],
  );
  assert.equal((await latestBrief(c.id))!.id, second.id);
  assert.equal(await latestBrief((await company()).id), null);
  assert.equal(await getBrief(999), null);

  assert.deepEqual([...(await briefsByIds([first.id, second.id, first.id, 999])).keys()].sort(), [
    first.id,
    second.id,
  ]);
  assert.equal((await briefsByIds([])).size, 0);
});

test("what is known about one person is not shown with a message to another", async () => {
  const { addBrief, latestBrief } = await load();
  const c = await company();
  const [k, other] = [await person(c.id), await person(c.id)];
  await addBrief({
    company_id: c.id,
    contact_id: k.id,
    what_they_do: "x",
    findings: [finding("A depot opened")],
    person: [finding("Leads the platform team")],
  });
  assert.equal((await latestBrief(c.id, k.id))!.person!.length, 1);
  assert.equal((await latestBrief(c.id))!.person!.length, 1, "nobody in particular was asked for");
  for (const id of [other.id, null]) {
    const seen = (await latestBrief(c.id, id))!;
    assert.equal(seen.person, null);
    assert.equal(seen.findings.length, 1, "what is about the company stays");
  }
});

test("a message shows its own research, and only an answer falls back to the newest on the company", async () => {
  const { addBrief, briefForEmail, db, emails } = await load();
  const c = await company();
  const k = await person(c.id);
  const message = {
    contact_id: k.id,
    company_id: c.id,
    subject: "Hello",
    body_text: "Hello",
    to_addr: k.email!,
    guard: { ok: true, blocks: [], warnings: [] },
  };
  const first = await storeEmail({ ...message, step: 0 });
  const bare = await storeEmail({ ...message, step: 1, research_brief_id: null });
  const answer = await storeEmail({ ...message, kind: "reply", step: null });
  const newer = await addBrief({ company_id: c.id, what_they_do: "Newer" });

  assert.equal((await briefForEmail(first))!.id, first.research_brief_id);
  assert.notEqual(first.research_brief_id, newer.id);
  assert.equal(await briefForEmail(bare), null);
  assert.equal((await briefForEmail(answer))!.id, newer.id);

  // Research that is deleted leaves the message without any; it does not take the message with it.
  await db.q("delete from growth.research_briefs");
  const left = (await emails.getEmail(first.id))!;
  assert.equal(left.research_brief_id, null);
  assert.equal(await briefForEmail(left), null);
});

test("a LinkedIn note cannot be stored without saying what research it rests on", async () => {
  const { addBrief, emails } = await load();
  const c = await company();
  const k = await person(c.id);
  const note = {
    kind: "linkedin_touch",
    contact_id: k.id,
    company_id: c.id,
    title: "Note",
    brief: "Why",
    draft: "Hello",
  } as const;
  // @ts-expect-error `npm run types` fails here once the research can be left out without a word.
  const bare = await emails.createHandoff(note);
  assert.equal(bare.research_brief_id, null);
  await assert.rejects(
    emails.createHandoff({ ...note, research_brief_id: null }),
    /already has a note waiting/,
  );
  await emails.closeHandoff(bare.id, "dismissed");
  const brief = await addBrief({ company_id: c.id, contact_id: k.id, what_they_do: "x" });
  const stored = await emails.createHandoff({ ...note, research_brief_id: brief.id });
  assert.equal(stored.research_brief_id, brief.id);
  // Other tasks rest on no research.
  await emails.createHandoff({ kind: "review", title: "Look at this", brief: "x" });
});

test("no research is stored about somebody who was erased while it was done", async () => {
  const { addBrief, db, emails } = await load();
  const { erasePerson } = await import("@/lib/server/growth/retention");
  const c = await company();
  const k = await person(c.id);
  await erasePerson(k.id, { suppress: false });
  const brief = { company_id: c.id, what_they_do: "x" };
  await assert.rejects(addBrief({ ...brief, contact_id: k.id }), emails.ErasedContact);
  await assert.rejects(addBrief({ ...brief, contact_id: 999_999 }), emails.ErasedContact);
  assert.equal((await db.q("select 1 from growth.research_briefs")).length, 0);
  await addBrief(brief);
});
