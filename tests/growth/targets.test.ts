import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from "@/lib/growth/settings";
import type { Company, Contact, EmailStatus } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { storeEmail } from "./stored-email";

const load = async () => ({
  ...(await import("@/lib/server/growth/targets")),
  crm: await import("@/lib/server/growth/store/crm"),
  emails: await import("@/lib/server/growth/store/emails"),
  db: await import("@/lib/server/growth/db"),
});

before(resetDatabase);
beforeEach(async () => {
  const { db } = await load();
  await db.q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.campaigns restart identity cascade`);
});
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const settings = (over: Record<string, unknown> = {}): Settings =>
  mergeSettings(DEFAULT_SETTINGS, {
    sender: { name: "Test Sender", postalAddress: "1 Test Street, Testville" },
    outreach: { namedContacts: true },
    ...over,
  });

let n = 0;
async function company(over: Record<string, unknown> = {}): Promise<Company> {
  const { crm } = await load();
  const domain = `sample${++n}.example`;
  return (
    await crm.upsertCompany({
      name: `Sample ${n}`,
      domain,
      country: "US",
      fit_score: 80,
      qualify: true,
      segment: DEFAULT_SETTINGS.segments[0].key,
      ...over,
    })
  ).company;
}
async function person(c: Company, over: Partial<Contact> = {}) {
  const { crm } = await load();
  const { contact } = await crm.upsertContact({
    company_id: c.id,
    // By a name of their own: the same one twice at a company is one person.
    full_name: `Test Person ${++n}`,
    email: `test.person${n}@${c.domain}`,
    email_kind: "named",
    ...over,
  });
  return { company: c, contact };
}
const byProfile = (c: Company) =>
  person(c, {
    email: null,
    email_kind: null,
    linkedin_url: `https://www.linkedin.com/in/test-person-${++n}`,
  });
type Target = Awaited<ReturnType<typeof person>>;

const email = (t: Target, status?: EmailStatus, step = 0) =>
  storeEmail({
    contact_id: t.contact.id,
    company_id: t.company.id,
    step,
    subject: "Hello",
    body_text: "Hello",
    to_addr: t.contact.email!,
    status,
    guard: { ok: true, blocks: [], warnings: [] },
  });

const note = async (t: Target) =>
  (await load()).emails.createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    contact_id: t.contact.id,
    company_id: t.company.id,
    title: "Connect",
    brief: "x",
    draft: "Hello",
  });

test("an address means an email, a profile alone a note, and neither means neither", async () => {
  const { wayTo } = await load();
  const c = await company();
  const s = settings();
  assert.deepEqual(await wayTo(await person(c), s), {
    channel: "email",
    step: 0,
    stops: [],
    inTheWay: null,
  });
  const profile = await byProfile(c);
  assert.deepEqual(await wayTo(profile, s), {
    channel: "linkedin",
    step: 0,
    stops: [],
    inTheWay: null,
  });
  const without = "There is no email address on record";
  const nothing = await person(c, { email: null, email_kind: null });
  assert.deepEqual((await wayTo(nothing, s)).stops, [without]);
  const off = settings({ outreach: { namedContacts: false } });
  assert.deepEqual((await wayTo(profile, off)).stops, [without], "a note goes to a named person");
});

test("an email of the same step is in the way, whatever became of it, with what can be done about it", async () => {
  const { wayTo, db } = await load();
  const s = settings();
  const inTheWay = async (t: Target) => (await wayTo(t, s)).inTheWay;
  for (const [status, text] of [
    ["pending_approval", /^A message to them is waiting under Outreach already\.$/],
    ["approved", /is waiting under Outreach already/],
    ["sending", /is waiting under Outreach already/],
    ["blocked", /was blocked by a rule\. Open it under Outreach, Blocked/],
    ["failed", /failed and never left\. Choose Try again under Outreach, Failed/],
    ["sent", /may have arrived, so it is not written a second time/],
    ["bounced", /may have arrived/],
  ] as const) {
    const t = await person(await company());
    const e = await email(t, status);
    const found = (await inTheWay(t))!;
    assert.deepEqual([found.kind, found.id, found.status], ["email", e.id, status]);
    assert.match(found.text, text, status);
  }

  // One that failed after the server had taken it may have arrived.
  const cut = await person(await company());
  await email(cut, "failed");
  await db.q("update growth.emails set sent_at = now() where contact_id = $1", [cut.contact.id]);
  assert.match((await inTheWay(cut))!.text, /may have arrived/);

  // A failed one that was set aside still takes the place of its step.
  const aside = await person(await company());
  await email(aside, "failed");
  await db.q("update growth.emails set settled_at = now() where contact_id = $1", [
    aside.contact.id,
  ]);
  assert.match((await inTheWay(aside))!.text, /failed and never left/);

  // These leave room for another.
  const free = await person(await company());
  await email(free, "rejected");
  await email(free, "cancelled");
  assert.equal(await inTheWay(free), null);
});

test("what is in the way is what the store would refuse", async () => {
  const { wayTo, emails } = await load();
  const s = settings();
  for (const status of ["blocked", "failed", "sent", "rejected"] as const) {
    const t = await person(await company());
    await email(t, status);
    if ((await wayTo(t, s)).inTheWay) await assert.rejects(email(t), emails.DuplicateEmail, status);
    else await email(t);
  }
});

test("a follow-up is asked about its own step", async () => {
  const { wayTo, crm, db } = await load();
  const t = await person(await company());
  await email(t, "sent");
  await db.q("update growth.contacts set status = 'in_sequence', sequence_step = 1 where id = $1", [
    t.contact.id,
  ]);
  const again = { ...t, contact: (await crm.getContact(t.contact.id))! };
  const way = await wayTo(again, settings());
  assert.deepEqual([way.step, way.inTheWay], [1, null]);
  const next = await email(t, "pending_approval", 1);
  assert.equal((await wayTo(again, settings())).inTheWay!.id, next.id);
});

test("an open note is in the way, and `except` leaves out the message that is about to be rejected", async () => {
  const { wayTo, emails } = await load();
  const s = settings();
  const byNote = await byProfile(await company());
  const open = await note(byNote);
  const way = await wayTo(byNote, s);
  assert.deepEqual(way.stops, [], "their own note takes no place at the company");
  assert.deepEqual(way.inTheWay, {
    kind: "note",
    id: open.id,
    status: "open",
    text: "A LinkedIn note to them is waiting in the Inbox already.",
  });
  assert.equal((await wayTo(byNote, s, { except: { handoffId: open.id } })).inTheWay, null);
  assert.ok((await wayTo(byNote, s, { except: { emailId: open.id } })).inTheWay);
  await emails.closeHandoff(open.id, "dismissed");
  assert.equal((await wayTo(byNote, s)).inTheWay, null);

  const byMail = await person(await company());
  const e = await email(byMail);
  assert.equal((await wayTo(byMail, s, { except: { emailId: e.id } })).inTheWay, null);
  assert.ok((await wayTo(byMail, s, { except: { emailId: e.id + 1 } })).inTheWay);
});

test("a note that was sent is in the way of another, and one that was turned down is not", async () => {
  const { wayTo, emails, db } = await load();
  const s = settings();
  const t = await byProfile(await company());
  const sent = await note(t);
  await emails.closeHandoff(sent.id, "done");
  await db.q("update growth.handoffs set closed_at = '2026-12-03T09:00Z' where id = $1", [sent.id]);
  await emails.closeHandoff((await note(t)).id, "dismissed");
  assert.deepEqual((await wayTo(t, s, { chosen: true })).inTheWay, {
    kind: "note",
    id: sent.id,
    status: "done",
    text: "A LinkedIn note was sent to them on 3 December 2026, so no second one is written.",
  });
  // One that waits as well is named first: something can be done about it.
  const open = await note(t);
  assert.equal((await wayTo(t, s)).inTheWay!.id, open.id);
  assert.equal((await wayTo(t, s, { except: { handoffId: open.id } })).inTheWay!.id, sent.id);
});

test("a chosen company is not held up by its fit score, and by everything else as before", async () => {
  const { wayTo, crm } = await load();
  const s = settings();
  const c = await company({ fit_score: 20 });
  const t = await person(c);
  assert.match((await wayTo(t, s)).stops.join(), /fit score 20 is below/);
  assert.deepEqual((await wayTo(t, s, { chosen: true })).stops, []);

  await crm.suppress("email", t.contact.email!, "unsubscribed");
  assert.match((await wayTo(t, s, { chosen: true })).stops.join(), /suppression list/);

  const demo = await person(await company({ is_demo: true }));
  const invented = /^This company is demo data, so nothing is written to it$/;
  assert.match((await wayTo(demo, s, { chosen: true })).stops.join(), invented);

  const paused = settings({
    segments: DEFAULT_SETTINGS.segments.map((x, i) => (i ? x : { ...x, enabled: false })),
  });
  const held = await person(await company());
  assert.match((await wayTo(held, paused, { chosen: true })).stops.join(), /switched off/);
});

test("a follow-up is held back while the campaign of the first email is paused, and a first email is not", async () => {
  const { wayTo, crm, db } = await load();
  const s = settings();
  const [{ key }] = s.segments;
  const earlier = await crm.ensureCampaign(key, "audit", "Earlier offer");
  const t = await person(await company());
  const e = await email(t);
  await db.q(
    `update growth.emails set status = 'sent', sent_at = now(), campaign_id = $2 where id = $1`,
    [e.id, earlier.id],
  );
  await db.q(`update growth.contacts set status = 'in_sequence', sequence_step = 1 where id = $1`, [
    t.contact.id,
  ]);
  await db.q(`update growth.campaigns set status = 'paused' where id = $1`, [earlier.id]);
  const contact = (await crm.getContact(t.contact.id))!;
  const paused = /Messages for this segment are paused/;
  const way = await wayTo({ ...t, contact }, s);
  assert.equal(way.step, 1);
  assert.match(way.stops.join(), paused);
  assert.doesNotMatch((await wayTo(await person(await company()), s)).stops.join(), paused);
});

test("whoever had a note counts against the limit for a first email, and a note and an email count once", async () => {
  const { wayTo, crm, emails } = await load();
  const s = settings();
  const c = await company();
  const [first, second] = [await byProfile(c), await byProfile(c)];
  const third = await person(c);
  const stops = async (t: Target) => (await wayTo(t, s)).stops.join();
  await emails.closeHandoff((await note(first)).id, "done");
  // The same person has an email as well, since an address was found.
  await email({ ...first, contact: { ...first.contact, email: `found@${c.domain}` } });
  assert.deepEqual([await stops(third), await stops(second)], ["", ""]);
  const open = await note(second);
  assert.match(await stops(third), /^2 people at this company have already been contacted/);
  const { checkRecipient } = await import("@/lib/server/growth/guards");
  assert.equal((await checkRecipient(third, 1, s)).ok, true, "a follow-up opens nothing new");
  assert.equal((await checkRecipient(third, 0, s, { isReply: true })).ok, true);
  await emails.closeHandoff(open.id, "dismissed");
  assert.equal(await stops(third), "");
  assert.equal(await crm.contactedAtCompany(c.id, third.contact.id), 0, "as the sender counts");
});

test("a note obeys a no, a region that is off, the stage and the room at the company, not the law on email", async () => {
  const { noteStops, crm, db } = await load();
  const s = settings();
  const stops = async (t: Target, over = s) => (await noteStops(t, over)).join(" | ");

  const c = await company({ country: "DE" });
  const t = await byProfile(c);
  assert.equal(await stops(t), "", "Germany is closed to email, not to a note sent by hand");
  assert.match(await stops(t, settings({ regions: { EU: false } })), /The region EU is switched/);
  assert.match(
    await stops(t, settings({ outreach: { namedContacts: false } })),
    /"Contacting named people" is switched off/,
  );
  for (const [status, why] of [
    ["not_interested", /not interested/],
    ["unsubscribed", /asked not to be contacted/],
  ] as const)
    assert.match(await stops({ ...t, contact: { ...t.contact, status } }), why);
  assert.match(await stops({ ...t, company: { ...c, stage: "won" } }), /marked "won"/);

  // Two others there have a note or an email.
  await note(await byProfile(c));
  assert.equal(await stops(t), "");
  await email(await person(c, { country: "US" }));
  assert.match(await stops(t), /^2 people at this company have already been contacted/);
  await db.q("delete from growth.handoffs");
  assert.equal(await stops(t), "");

  await crm.suppress("domain", c.domain, "manual");
  assert.match(await stops(t), /is on the suppression list/);
  const family = await byProfile(await company({ domain: "acme-family.example" }));
  const other = await company({ domain: "eu.acme-family.example" });
  await crm.stopCompanyOutreach(other.id, "They asked for it");
  assert.match(await stops(family), /by its web address this is the same company/);
});
