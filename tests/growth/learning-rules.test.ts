import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { resetDatabase } from "./helpers";

/* What a person decides about the coach's proposals, what counts as waiting, and what the coach gets to see. */

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await db();
  await q(
    `truncate growth.companies, growth.contacts, growth.emails, growth.content, growth.lessons, growth.playbooks,
       growth.experiments, growth.events restart identity cascade`,
  );
});

const learning = () => import("@/lib/server/growth/store/learning");
const metrics = () => import("@/lib/server/growth/store/metrics");
const db = () => import("@/lib/server/growth/db");

const version = async (body: string, activate = false) =>
  (await learning()).addPlaybook({
    agent: "outreach",
    body,
    change_note: "Test",
    created_by: "test",
    activate,
  });
const states = async () =>
  Object.fromEntries(
    (await (await learning()).listPlaybooks("outreach")).map((p) => [p.version, p.status]),
  );

test("a rejected playbook cannot be put in force, and the one in force stays", async () => {
  const s = await learning();
  await version("One", true);
  const two = await version("Two");
  assert.equal(await s.rejectPlaybook(two.id), true);
  assert.equal(await s.rejectPlaybook(two.id), false);
  assert.equal(await s.activatePlaybook(two.id), false);
  assert.equal(await s.activatePlaybook(999), false);
  assert.deepEqual(await states(), { 1: "active", 2: "rejected" });
  assert.equal((await metrics().then((m) => m.pending())).playbooks, 0);
});

test("an earlier version can be brought back, and one in force cannot be rejected", async () => {
  const s = await learning();
  const one = await version("One", true);
  await version("Two", true);
  assert.equal(await s.activatePlaybook(one.id), true);
  assert.equal(await s.rejectPlaybook(one.id), false);
  assert.deepEqual(await states(), { 1: "active", 2: "retired" });
});

test("two versions activated at the same moment never end up in force together", async () => {
  const s = await learning();
  const versions = [];
  for (let i = 0; i < 6; i++) versions.push(await version(`Body ${i}`, i === 0));
  for (let round = 0; round < 5; round++) {
    await Promise.all([...versions.map((v) => s.activatePlaybook(v.id)), version("New", true)]);
    const active = Object.values(await states()).filter((x) => x === "active");
    assert.equal(active.length, 1, `round ${round}`);
  }
});

test("a person answers a proposal to retire a lesson, once", async () => {
  const s = await learning();
  const add = () =>
    s.addLesson({
      agent: "outreach",
      scope: "x",
      lesson: "Ask once.",
      evidence: "Draft 1",
      confidence: 0.5,
      status: "active",
    });
  const a = await add();
  assert.equal(await s.decideRetire(a.id, true), false, "nothing was proposed");
  assert.equal(await s.proposeRetire(a.id, " No longer true "), true);
  assert.equal((await metrics().then((m) => m.pending())).lessons, 1);
  assert.equal(await s.decideRetire(a.id, false), true);
  assert.equal((await metrics().then((m) => m.pending())).lessons, 0);
  assert.equal((await s.activeLessons("outreach")).length, 1);

  await s.proposeRetire(a.id, "Still not true");
  const both = await Promise.all([s.decideRetire(a.id, true), s.decideRetire(a.id, true)]);
  assert.deepEqual(both.sort(), [false, true]);
  assert.deepEqual(await s.activeLessons("outreach"), []);
  assert.equal(await s.proposeRetire(a.id, "Again"), false);
  await s.setLessonStatus(a.id, "active");
  assert.equal((await s.activeLessons("outreach"))[0].retire_proposed, null);
});

const experiment = async (name: string, status?: "proposed") =>
  (await learning()).addExperiment({
    name,
    hypothesis: "Better",
    metric: "reply_rate",
    variants: [
      { key: "a", description: "A" },
      { key: "b", description: "B" },
    ],
    status,
  });

test("a proposed experiment starts when it is accepted, and only one runs", async () => {
  const s = await learning();
  const { q } = await db();
  const one = await experiment("One", "proposed");
  const two = await experiment("Two", "proposed");
  const three = await experiment("Three", "proposed");
  await q("update growth.experiments set created_at = now() - interval '9 days'");
  assert.equal((await metrics().then((m) => m.pending())).experiments, 3);
  assert.equal(await s.decideExperiment(three.id, false), true);
  assert.equal(await s.decideExperiment(three.id, true), false, "turned down is final");
  const both = await Promise.all([
    s.decideExperiment(one.id, true),
    s.decideExperiment(two.id, true),
  ]);
  assert.deepEqual(both.sort(), [false, true]);
  const [running, ...rest] = await s.listExperiments("running");
  assert.deepEqual(rest, []);
  assert.ok(Date.now() - running.created_at.getTime() < 60_000, "counted from the acceptance");
});

test("a proposed conclusion is recorded when accepted and dropped when not", async () => {
  const s = await learning();
  const e = await experiment("One");
  const now = async () => (await s.listExperiments())[0];
  assert.equal(await s.decideConclusion(e.id, true), false);
  assert.equal(await s.proposeConclusion(e.id, "No difference"), true);
  assert.equal((await metrics().then((m) => m.pending())).experiments, 1);
  assert.equal(await s.decideConclusion(e.id, false), true);
  assert.deepEqual([(await now()).status, (await now()).proposed_result], ["running", null]);
  await s.proposeConclusion(e.id, "A is better");
  assert.equal(await s.decideConclusion(e.id, true), true);
  const { status, result, proposed_result, concluded_at } = await now();
  assert.deepEqual([status, result, proposed_result], ["concluded", "A is better", null]);
  assert.ok(concluded_at);
  assert.equal(await s.decideConclusion(e.id, true), false);
  assert.equal(await s.proposeConclusion(e.id, "Late"), false);
});

async function mail(status: string, o: Record<string, unknown> = {}) {
  const { one } = await db();
  const row: Record<string, unknown> = {
    direction: "out",
    status,
    subject: "Subject",
    original_body: "The agent's text.",
    body_text: "The agent's text.",
    approved_by: status === "approved" ? "person" : null,
    ...o,
  };
  const keys = Object.keys(row);
  return (await one<{ id: number }>(
    `insert into growth.emails (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(row),
  ))!.id;
}
const recent = () => new Date(Date.now() - 86_400_000);

test("a failed email counts as waiting until somebody sets it aside", async () => {
  const { pending } = await metrics();
  await mail("failed");
  await mail("failed", { settled_at: new Date() });
  assert.equal((await pending()).failed, 1);
});

test("an edit is what the team changed, not what sending added", async () => {
  const { feedback } = await metrics();
  const text = "The agent's text.";
  const footer = `${text}\n\n--\nTest Sender\nunsubscribe`;
  await mail("sent", { body_text: footer, approved_body: text, original_subject: "Subject" });
  await mail("sent", { body_text: footer });
  const subject = await mail("sent", { body_text: footer, original_subject: "Agent's subject" });
  const longer = await mail("approved", {
    approved_body: `${text} One more line.`,
    body_text: `${text} One more line.`,
  });
  const old = await mail("sent", { body_text: "Rewritten.\n\n--\nTest Sender" });
  const reply = await mail("approved", {
    kind: "reply",
    approved_body: "Rewritten.",
    body_text: "Rewritten.",
  });
  // Changed once more after it was approved: what stands counts.
  const late = await mail("approved", { approved_body: text, body_text: "Changed late." });
  const { edited } = await feedback(recent());
  assert.deepEqual(
    edited.map((e) => e.id).sort((a, b) => a - b),
    [subject, longer, old, reply, late],
  );
  const by = (id: number) => edited.find((e) => e.id === id)!;
  assert.equal(by(subject).original_subject, "Agent's subject");
  assert.equal(by(longer).final, `${text} One more line.`);
  assert.equal(by(reply).kind, "reply");
  assert.equal(by(late).final, "Changed late.");
});

test("feedback holds why drafts were blocked, people skipped and companies lost, without naming them", async () => {
  const { feedback } = await metrics();
  const { one, q } = await db();
  const company = (await one<{ id: number }>(
    "insert into growth.companies (name, domain, segment) values ('Acme (UK)', 'acme.example', 'x') returning id",
  ))!.id;
  const contact = (await one<{ id: number }>(
    `insert into growth.contacts (company_id, full_name, first_name, email)
     values ($1, 'Robin Tester', 'Robin', 'robin@acme.example') returning id`,
    [company],
  ))!.id;
  await q(
    `insert into growth.contacts (company_id, full_name, last_contacted_at) values ($1, 'Kim Sample', now())`,
    [company],
  );
  await mail("blocked", {
    company_id: company,
    contact_id: contact,
    subject: "Robin, a question",
    guard: JSON.stringify({
      blocks: ["Names Robin Tester twice", "Links to https://acme.example/x"],
    }),
  });
  const event = (type: string, ref: string, id: number, data: object) =>
    q(
      `insert into growth.events (type, summary, ref_type, ref_id, data) values ($1, 's', $2, $3, $4::jsonb)`,
      [type, ref, id, JSON.stringify(data)],
    );
  await event("contact.skipped", "contact", contact, { reason: "Ms Tester left Acme (UK)" });
  await event("company.stage", "company", company, {
    stage: "lost",
    from: "replied",
    reason: "Robin says ACME.example hires in house, and so does Ms Sample; ask robin@acme.example",
  });
  await event("company.stage", "company", company, {
    stage: "won",
    from: "replied",
    reason: "Yes",
  });
  await q(`insert into growth.content (channel, status, title, metrics)
    values ('linkedin', 'published', 'Post', '{"impressions": 900}'), ('blog', 'published', 'No figures', '{}')`);
  for (let i = 0; i < 20; i++)
    await event("contact.skipped", "contact", contact, { reason: `Reason ${i}` });

  const f = await feedback(recent(), 30);
  assert.deepEqual(f.blocked[0].issues, ["Names [the person] twice", "Links to [link]"]);
  assert.equal(f.blocked[0].subject, "[the person], a question");
  assert.equal(f.skipped.at(-1)!.reason, "Ms [the person] left [the company]");
  assert.deepEqual(
    f.lost.map((l) => [l.from, l.reason]),
    [
      [
        "replied",
        "[the person] says [the company] hires in house, and so does Ms [the person]; ask [address]",
      ],
    ],
  );
  assert.deepEqual(
    f.contentResults.map((c) => [c.title, c.metrics]),
    [["Post", { impressions: 900 }]],
  );
  assert.doesNotMatch(JSON.stringify(f), /robin|tester|sample|acme/i);
  assert.equal((await feedback(recent())).skipped.length, 12, "the lists are capped");
});
