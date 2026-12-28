import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Company, Contact, Handoff } from "@/lib/growth/types";
import { getPool } from "@/lib/server/db";
import {
  dismissHandoff,
  markNoteSent,
  noteKey,
  reopenHandoff,
} from "@/lib/server/growth/admin/inbox";
import { q } from "@/lib/server/growth/db";
import { listSuppressions, upsertCompany, upsertContact } from "@/lib/server/growth/store/crm";
import { createHandoff } from "@/lib/server/growth/store/emails";
import { saveSettings } from "@/lib/server/growth/store/settings";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

/** The limit of people per company, when a LinkedIn note that was dismissed is opened again. It is two here. */

before(resetDatabase);
beforeEach(async () => {
  await listSuppressions(); // makes the schema on the first run
  await q("truncate growth.companies, growth.settings, growth.events restart identity cascade");
  await saveSettings({ outreach: { namedContacts: true, maxContactsPerCompany: 2 } });
});
after(() => getPool().end());

let n = 0;
async function firm(): Promise<Company> {
  n += 1;
  const domain = `sample${n}.example`;
  const { company } = await upsertCompany({
    name: `Sample Firm ${n}`,
    domain,
    country: "US",
    fit_score: 90,
    qualify: true,
  });
  return company;
}

async function person(company: Company, email = false): Promise<Contact> {
  n += 1;
  const { contact } = await upsertContact({
    company_id: company.id,
    full_name: `Sample Person ${n}`,
    email: email ? `person${n}@${company.domain}` : null,
    linkedin_url: `https://www.linkedin.com/in/sample-${n}`,
  });
  return contact;
}

async function note(contact: Contact, kind: Handoff["kind"] = "linkedin_touch"): Promise<Handoff> {
  const about = { contact_id: contact.id, company_id: contact.company_id };
  return createHandoff({
    ...about,
    kind,
    title: `About ${contact.full_name}`,
    brief: "Why now",
    draft: "Hi, I read about the open roles in your support team and would be glad to connect.",
    research_brief_id: kind === "linkedin_touch" ? (await briefFor(about)).id : null,
  });
}

async function dismissed(company: Company, kind?: Handoff["kind"]) {
  const h = await note(await person(company), kind);
  await dismissHandoff(h.id);
  return h;
}

const openAt = async (company: Company) =>
  (
    await q<{ id: number }>(
      "select id from growth.handoffs where company_id = $1 and status = 'open' order by id",
      [company.id],
    )
  ).map((h) => h.id);

test("two dismissed notes opened again at the same moment do not pass the limit", async () => {
  for (let round = 1; round <= 10; round++) {
    const company = await firm();
    await note(await person(company));
    const pair = [await dismissed(company), await dismissed(company)];
    const results = await Promise.allSettled(pair.map((h) => reopenHandoff(h.id)));
    const refused = results.filter((r) => r.status === "rejected");
    assert.equal(refused.length, 1, `round ${round}`);
    assert.match(
      String(refused[0].reason),
      /This note stays closed: 2 other people at this company have been contacted or have a message waiting \(the limit is 2\)\./,
    );
    assert.equal((await openAt(company)).length, 2);
  }
});

test("two notes at two companies, or two below the limit, are both opened again", async () => {
  const [one, two] = [await firm(), await firm()];
  for (const company of [one, two]) await note(await person(company));
  const apart = [await dismissed(one), await dismissed(two)];
  await Promise.all(apart.map((h) => reopenHandoff(h.id)));
  const free = await firm();
  const pair = [await dismissed(free), await dismissed(free)];
  await Promise.all(pair.map((h) => reopenHandoff(h.id)));
  assert.deepEqual(
    await openAt(free),
    pair.map((h) => h.id),
  );
});

test("a refusal at the limit leaves nothing behind", async () => {
  const company = await firm();
  const h = await dismissed(company);
  for (let i = 0; i < 2; i++) await note(await person(company));
  await assert.rejects(reopenHandoff(h.id), /stays closed: 2 other people/);
  const [row] = await q<Handoff>("select * from growth.handoffs where id = $1", [h.id]);
  assert.equal(row.status, "dismissed");
  assert.ok(row.closed_at);
  assert.deepEqual(await q("select 1 from growth.events where type = 'handoff.reopened'"), []);
});

test("a colleague's draft that waits for approval counts against a dismissed note", async () => {
  const company = await firm();
  const h = await dismissed(company);
  await note(await person(company));
  const colleague = await person(company, true);
  await storeEmail({
    contact_id: colleague.id,
    company_id: company.id,
    step: 0,
    subject: "Your open roles",
    body_text: "Hi, a short note.",
    to_addr: colleague.email!,
    guard: { ok: true, blocks: [], warnings: [] },
  });
  await assert.rejects(reopenHandoff(h.id), /stays closed: 2 other people/);
});

test("the person's own message does not count against their note", async () => {
  const company = await firm();
  await note(await person(company));
  const own = await person(company, true);
  const h = await note(own);
  await dismissHandoff(h.id);
  await storeEmail({
    contact_id: own.id,
    company_id: company.id,
    step: 0,
    subject: "Your open roles",
    body_text: "Hi, a short note.",
    to_addr: own.email!,
    status: "sent",
    guard: { ok: true, blocks: [], warnings: [] },
  });
  assert.match(await reopenHandoff(h.id), /^Back in To do/);
});

test("the limit is only for a dismissed note: a sent one and another to-do are opened again", async () => {
  const company = await firm();
  const sent = await note(await person(company));
  await markNoteSent(sent.id, noteKey(sent));
  const other = await dismissed(company, "review");
  // The sent note and these two are one more than the limit, as when the limit was lowered later.
  for (let i = 0; i < 2; i++) await note(await person(company));
  assert.match(await reopenHandoff(sent.id), /^Back in To do/);
  assert.match(await reopenHandoff(other.id), /^Back in To do/);
});
