import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { z } from "zod";
import { WHEN_PREPARED, whenPrepared } from "@/components/admin/outreach/words";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail, type ToStore } from "./stored-email";

// What the pages offer against what the server accepts: a button that is shown leads somewhere, and where one is
// missing the reason is the one the server would give. No model is ever called.

const load = async () => ({
  crm: await import("@/lib/server/growth/store/crm"),
  db: await import("@/lib/server/growth/db"),
  emails: await import("@/lib/server/growth/store/emails"),
  inbox: await import("@/lib/server/growth/admin/inbox"),
  panel: await import("@/lib/server/growth/admin/emails"),
  perform: await import("@/lib/server/growth/admin/perform"),
  pipeline: await import("@/lib/server/growth/admin/pipeline"),
  prepare: await import("@/lib/server/growth/admin/prepare"),
  runs: await import("@/lib/server/growth/store/runs"),
  settings: await import("@/lib/server/growth/store/settings"),
});
let m: Awaited<ReturnType<typeof load>>;

const key = process.env.ANTHROPIC_API_KEY;

before(async () => {
  await resetDatabase();
  // Without a key no run is queued. Nothing here starts one, so nothing is ever called with it.
  process.env.ANTHROPIC_API_KEY = "test-key";
  m = await load();
});

after(async () => {
  if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = key;
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

beforeEach(async () => {
  await m.db
    .q(`truncate growth.companies, growth.contacts, growth.emails, growth.handoffs, growth.suppressions,
    growth.events, growth.settings, growth.jobs, growth.runs, growth.kv restart identity cascade`);
});

let n = 0;
interface Target {
  company: Company;
  contact: Contact;
}
/** A made-up company with its general mailbox, or with the contact given. */
async function target(o: { company?: object; contact?: object } = {}): Promise<Target> {
  const domain = `sample${++n}.example`;
  const { company } = await m.crm.upsertCompany({
    name: `Sample ${n}`,
    domain,
    country: "US",
    fit_score: 90,
    qualify: true,
    ...o.company,
  });
  const { contact } = await m.crm.upsertContact({
    company_id: company.id,
    email: `info@${domain}`,
    email_kind: "role",
    ...o.contact,
  });
  return { company, contact };
}

const draft = (t: Target, over: Partial<ToStore> = {}) =>
  storeEmail({
    contact_id: t.contact.id,
    company_id: t.company.id,
    step: 0,
    subject: "Open roles",
    body_text:
      "Hello,\n\nYour careers page lists open roles in the support team. Could you pass this to the person who owns them?",
    to_addr: t.contact.email!,
    guard: { ok: true, blocks: [], warnings: [] },
    ...over,
  });

/** Somebody there has asked us something: the answer waits, and the to-do about it is open. */
async function asked(t: Target): Promise<Email> {
  const about = { contact_id: t.contact.id, company_id: t.company.id };
  await m.db.q(`update growth.contacts set status = 'replied' where id = $1`, [t.contact.id]);
  const theirs = (await m.emails.saveInbound({
    ...about,
    kind: "inbound",
    subject: "Re: Open roles",
    body_text: "Where are you based?",
    from_addr: t.contact.email!,
    to_addr: "team@linwerk.example",
    message_id: `<in-${++n}@${t.company.domain}>`,
    in_reply_to: null,
    classification: "question",
    received_at: new Date(),
  }))!;
  await m.emails.createHandoff({
    ...about,
    kind: "reply_needed",
    email_id: theirs.id,
    title: "Answer them",
    brief: "They ask where we are.",
  });
  return draft(t, { kind: "reply", step: null, in_reply_to: theirs.message_id });
}

const card = async (e: Email) =>
  (
    await m.panel.describeDrafts(
      [await m.panel.mustBe(e.id, ["pending_approval", "blocked"])],
      await m.settings.getSettings(),
    )
  )[0];
const todo = async () =>
  (await m.inbox.listTodos(parseView({}, { filters: { view: null, kind: null } }))).items[0];
const again = (e: Email) =>
  m.prepare.askAgain({
    kind: "email",
    id: e.id,
    seen: m.panel.textKey(e),
    again: "research",
  });
/** What a refusal says, or null when the action went through. */
const refusal = async (work: Promise<unknown>): Promise<string | null> => {
  try {
    await work;
    return null;
  } catch (err) {
    assert.ok(err instanceof m.perform.Refusal, String(err));
    return err.message;
  }
};
const statusOf = async (e: Email) => (await m.emails.getEmail(e.id))!.status;

// ---------------------------------------------------------------------------------------------------------------------
// Research on a company

test("where a company may not be researched, no page offers it and all say why as the server does", async () => {
  const cases: [string, object, (t: Target) => Promise<unknown>, RegExp][] = [
    ["free", {}, async () => {}, /^$/],
    [
      "stopped",
      {},
      (t) => m.crm.stopCompanyOutreach(t.company.id, "Pause"),
      /^Sample \d+ cannot be researched: outreach to it is stopped\.$/,
    ],
    [
      "listed",
      {},
      (t) => m.crm.suppress("domain", t.company.domain, "manual", "Sample"),
      /^Sample \d+ cannot be researched: sample\d+\.example is on the do-not-contact list\.$/,
    ],
    [
      "related",
      {},
      async (t) => {
        const { company } = await target({
          company: { name: "Sample branch", domain: `eu.${t.company.domain}` },
        });
        await m.crm.stopCompanyOutreach(company.id, "Pause");
      },
      /cannot be researched: outreach to Sample branch \(eu\..*\), which shares its website address, is stopped\.$/,
    ],
    ["closed", { country: "DE" }, async () => {}, /cannot be researched: Germany is closed: .*\.$/],
    // The run would look for the country, so nothing stands against it.
    ["no country", { country: null }, async () => {}, /^$/],
    [
      "demo",
      {},
      (t) => m.db.q(`update growth.companies set is_demo = true where id = $1`, [t.company.id]),
      /^Sample \d+ cannot be researched: it is demo data\.$/,
    ],
  ];
  for (const [name, company, happens, says] of cases) {
    await m.db.q(
      `truncate growth.companies, growth.handoffs, growth.emails, growth.jobs restart identity cascade`,
    );
    const t = await target({ company });
    const answer = await asked(t);
    await happens(t);
    const said = await refusal(m.prepare.researchCompany(t.company.id));
    assert.match(said ?? "", says, name);
    assert.equal((await card(answer)).researchProblem, said, `${name}: the answer's card`);
    assert.equal((await todo()).researchProblem, said, `${name}: the to-do`);
    assert.equal(
      (await m.pipeline.companyDetail(t.company.id))!.researchProblem,
      said,
      `${name}: the company's page`,
    );
    assert.equal(await refusal(m.pipeline.researchAgain(t.company.id)), said, `${name}: scout`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// A message written again

const switchOff = (segment: string) =>
  m.settings.saveSettings({
    segments: DEFAULT_SETTINGS.segments.map((s) => ({ ...s, enabled: s.key !== segment })),
  });

test("a draft offers to be written again only where the server would do it", async () => {
  const segment = DEFAULT_SETTINGS.segments[0].key;
  const t = await target({ company: { segment } });
  const bare = await draft(t, { research_brief_id: null });
  assert.equal((await card(bare)).againProblem, null);

  await switchOff(segment);
  const why = (await card(bare)).againProblem;
  assert.match(why ?? "", /^No new message can be written: The segment ".+" is switched off\.$/);
  assert.equal(await refusal(again(bare)), why);

  // Also one that has its research, so that nothing on the card stands against it.
  const other = await target({ company: { segment } });
  const whole = await draft(other);
  const shown = await card(whole);
  assert.deepEqual([shown.stops, shown.againProblem], [[], why]);
  assert.equal(await refusal(again(whole)), why);
  assert.equal(await statusOf(whole), "pending_approval");
});

test("the reasons against another message end in one full stop, and the card knows when it has said them", async () => {
  const t = await target();
  const e = await draft(t);
  assert.equal((await card(e)).againSaid, false, "there is no reason");
  // A country rule is a sentence with a full stop of its own.
  await m.db.q(`update growth.companies set country = 'CN' where id = $1`, [t.company.id]);
  const closed = await card(e);
  assert.ok(closed.stops.some((s) => s.endsWith(".")));
  assert.match(closed.againProblem ?? "", /^No new message can be written: .*[^.]\.$/);
  assert.doesNotMatch(closed.againProblem ?? "", /\.;/);
  assert.equal(closed.againSaid, true);
  assert.equal(await refusal(again(e)), closed.againProblem);
  assert.doesNotMatch(
    (await refusal(m.prepare.prepareMessage(t.company.id, t.contact.id))) ?? "",
    /\.\.$/,
  );

  // Nothing on the card says that another one is being prepared.
  const other = await target();
  const waits = await draft(other);
  await m.runs.enqueueMessage(other.contact.id, {
    agent: "outreach",
    kind: "draft",
    payload: { contactId: other.contact.id },
  });
  const shown = await card(waits);
  assert.deepEqual(
    [shown.againProblem, shown.againSaid],
    ["A message to them is being prepared already.", false],
  );
});

/** A text that is long enough to be approved. */
const LONG = `Hello,

Your careers page lists open roles in the support team. We bring engineers who know such work and who join your own team, so that the people you have keep their pace while you look for more of them.

Could you pass this to the person who owns these roles?`;

test("approving an edited text names what is still to be checked in it, and stores it for the list", async () => {
  const t = await target();
  const research = await briefFor(
    { contact_id: t.contact.id, company_id: t.company.id },
    {
      findings: [
        {
          fact: "They plan to hire 40 engineers in 2027",
          date: null,
          quote: "We plan to hire 40 engineers in 2027",
          url: "https://news.example/plans",
          checked: true,
        },
      ],
    },
  );
  const e = await draft(t, { research_brief_id: research.id, body_text: LONG });
  const approve = (email: Email, body: string) =>
    m.panel.approveEdited(email.id, m.panel.textKey(email), { subject: email.subject, body });
  const body = e.body_text.replace(
    "Your careers page",
    "I read that you plan to hire 40 engineers in 2027. Your careers page",
  );
  const said = await approve(e, body);
  const stored = (await m.emails.getEmail(e.id))!;
  assert.equal(stored.status, "approved");
  const { warnings } = stored.guard!;
  assert.ok(warnings.some((w) => w.includes("40 engineers")));
  assert.match(said, /^Approved\. .* Check this: /);
  for (const w of warnings) assert.ok(said.includes(w.replace(/\.$/, "")), w);
  assert.match(said, /Until it is sent it is under Scheduled, where "Do not send" stops it\.$/);

  // A text without anything to check gets no such words, and nor does the plain approval, whose card has shown it.
  const plain = await draft(await target(), { body_text: LONG });
  assert.doesNotMatch(await approve(plain, `${plain.body_text} Thank you.`), /Check this/);
  const read = await draft(await target(), {
    body_text: LONG,
    guard: { ok: true, blocks: [], warnings: ["Look at the first sentence"] },
  });
  assert.match(await approve(read, read.body_text), /Check this: Look at the first sentence\. /);
  const button = await draft(await target(), {
    body_text: LONG,
    guard: { ok: true, blocks: [], warnings: ["Look at the first sentence"] },
  });
  assert.doesNotMatch(await m.panel.approveDraft(button.id, m.panel.textKey(button)), /Check this/);
});

test("what the checks found only after a draft was written is stored when it is approved", async () => {
  const stored = "Look at the first sentence";
  const waiting = async (over: Partial<ToStore> = {}) => {
    const t = await target();
    const research = await briefFor(
      { contact_id: t.contact.id, company_id: t.company.id },
      {
        findings: [
          {
            fact: "They employ 40 engineers",
            date: null,
            quote: "We employ 40 engineers",
            url: "https://news.example/team",
            checked: true,
          },
        ],
      },
    );
    return draft(t, {
      research_brief_id: research.id,
      body_text: LONG.replace("Your careers page", "You employ 40 engineers. Your careers page"),
      guard: { ok: true, blocks: [], warnings: [stored], policy: "US: allow" },
      ...over,
    });
  };
  const approvals = [
    (e: Email) =>
      m.panel.approveEdited(e.id, m.panel.textKey(e), { subject: e.subject, body: e.body_text }),
    (e: Email) => m.panel.approveDraft(e.id, m.panel.textKey(e)),
  ];
  for (const approve of approvals) {
    const e = await waiting();
    await approve(e);
    const { status, guard } = (await m.emails.getEmail(e.id))!;
    assert.equal(status, "approved");
    assert.equal(guard!.warnings.length, 2);
    assert.equal(guard!.warnings[0], stored);
    assert.match(guard!.warnings[1], /only the research has "40 engineers"/);
    assert.deepEqual([guard!.ok, guard!.blocks, guard!.policy], [true, [], "US: allow"]);
  }

  // An answer is approved together with its to-do, and the warning is stored in the same step.
  const { id } = await asked(await target());
  await m.db.q(`update growth.emails set body_text = $2 where id = $1`, [
    id,
    "Hello,\n\nWe are in Tbilisi, Georgia, at UTC+4. Please see the attached document.",
  ]);
  await m.db.q("update growth.handoffs set draft = 'The answer' where status = 'open'");
  const answer = (await m.emails.getEmail(id))!;
  const known = answer.guard!.warnings;
  assert.match(await approvals[0](answer), /Its task in the Inbox is closed\..* attachment/);
  const row = (await m.emails.getEmail(id))!;
  assert.equal(row.status, "approved");
  assert.equal(row.guard!.warnings.length, known.length + 1);
  assert.match(row.guard!.warnings.at(-1)!, /attachment/);

  // Somebody else decides while the approval is on its way: it does not win, and stores nothing.
  const lost = await waiting();
  let approval: Promise<string> | undefined;
  await m.db.tx(async (db) => {
    await db.query(`update growth.emails set status = 'rejected' where id = $1`, [lost.id]);
    approval = approvals[1](lost);
    approval.catch(() => {});
    for (let i = 0; i < 200; i++) {
      const held = await m.db.q(
        `select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (held.length) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail("the approval did not wait for the other decision");
  });
  await assert.rejects(approval!, m.perform.Refusal);
  const after = (await m.emails.getEmail(lost.id))!;
  assert.deepEqual([after.status, after.guard!.warnings], ["rejected", [stored]]);
});

test("a blocked draft that is approved as it stands says what is still to be checked", async () => {
  const t = await target();
  const research = await briefFor(
    { contact_id: t.contact.id, company_id: t.company.id },
    {
      findings: [
        {
          fact: "They employ 40 engineers",
          date: null,
          quote: "We employ 40 engineers",
          url: "https://news.example/team",
          checked: true,
        },
      ],
    },
  );
  const e = await draft(t, {
    status: "blocked",
    research_brief_id: research.id,
    body_text: LONG.replace("Your careers page", "You employ 40 engineers. Your careers page"),
    guard: { ok: false, blocks: ["Not allowed then"], warnings: [] },
  });
  const said = await m.panel.approveEdited(e.id, m.panel.textKey(e), {
    subject: e.subject,
    body: e.body_text,
  });
  assert.match(said, /Check this: .*40 engineers/);
});

test("a draft of demo data does not offer to be written again", async () => {
  const t = await target();
  const e = await draft(t);
  await m.db.q(`update growth.companies set is_demo = true where id = $1`, [t.company.id]);
  assert.match((await card(e)).againProblem ?? "", /This company is demo data/);
  assert.notEqual(await refusal(again(e)), null);
});

test("a fit score below the bar does not keep a draft from being written again", async () => {
  const e = await draft(await target({ company: { fit_score: 10 } }));
  const shown = await card(e);
  assert.ok(shown.stops.length);
  assert.equal(shown.againProblem, null);
  assert.equal(await refusal(again(e)), null);
});

test("a LinkedIn note offers to be written again only where the server would do it", async () => {
  await m.settings.saveSettings({
    outreach: { ...DEFAULT_SETTINGS.outreach, namedContacts: true },
  });
  const segment = DEFAULT_SETTINGS.segments[0].key;
  const t = await target({
    company: { segment },
    contact: {
      email: null,
      email_kind: null,
      full_name: "Ana Example",
      linkedin_url: "https://www.linkedin.com/in/example-ana",
    },
  });
  const about = { contact_id: t.contact.id, company_id: t.company.id };
  await m.emails.createHandoff({
    ...about,
    kind: "linkedin_touch",
    title: "Connect",
    brief: "x",
    draft: "Hi Ana, I would be glad to connect.",
    research_brief_id: (await briefFor(about)).id,
  });
  assert.equal((await todo()).againProblem, null);
  await switchOff(segment);
  const { handoff, noteKey, noteProblem, againProblem } = await todo();
  assert.equal(noteProblem, null);
  assert.match(againProblem ?? "", /^No new message can be written: The segment/);
  assert.equal(
    await refusal(
      m.prepare.askAgain({ kind: "note", id: handoff.id, seen: noteKey!, again: "research" }),
    ),
    againProblem,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// The Outreach page

test("the LinkedIn notes among the waiting messages are counted apart, however many answers wait", async () => {
  const t = await target();
  await draft(t);
  await asked(await target());
  await asked(await target());
  assert.deepEqual(await m.emails.waitingForDecision(), { emails: 1, notes: 0 });
  await m.emails.createHandoff({
    kind: "linkedin_touch",
    research_brief_id: null,
    title: "Connect",
    brief: "x",
  });
  assert.deepEqual(await m.emails.waitingForDecision(), { emails: 1, notes: 1 });
});

test("while the outreach agent is switched off, the page promises neither the timetable nor a request", async () => {
  const { agents, outreach } = DEFAULT_SETTINGS;
  const off = { ...agents, outreach: { ...agents.outreach, enabled: false } };
  const none = { ...outreach, preparedPerDay: 0 };
  assert.equal(whenPrepared(DEFAULT_SETTINGS), "timetable");
  assert.equal(whenPrepared({ ...DEFAULT_SETTINGS, outreach: none }), "asked");
  for (const o of [outreach, none])
    assert.equal(whenPrepared({ ...DEFAULT_SETTINGS, agents: off, outreach: o }), "off");
  assert.doesNotMatch(WHEN_PREPARED.off, /weekdays|when you ask/);
  // As the server has it.
  await m.settings.saveSettings({ agents: off });
  const t = await target();
  assert.match(
    (await refusal(m.prepare.prepareMessage(t.company.id, t.contact.id))) ?? "",
    /is switched off/,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// What a refusal says

test("a refusal shows a whole LinkedIn note, and a text that is cut says so", async () => {
  await m.settings.saveSettings({
    outreach: { ...DEFAULT_SETTINGS.outreach, namedContacts: true },
  });
  const t = await target();
  const words = `${"Hi Ana, you look after the support team. ".repeat(7)}END OF NOTE`;
  assert.ok(words.length > 280 && words.length <= 300);
  const { id } = await m.emails.createHandoff({
    contact_id: t.contact.id,
    company_id: t.company.id,
    kind: "linkedin_touch",
    title: "Connect",
    brief: "x",
    draft: words,
    research_brief_id: (await briefFor({ company_id: t.company.id })).id,
  });
  const perform = (run: () => Promise<string>) =>
    m.perform.performAction({ input: z.object({}), run }, new FormData());
  const said = await perform(() => m.inbox.markNoteSent(id, "000000000000"));
  assert.equal(said.status, "error");
  assert.ok(said.message?.endsWith('END OF NOTE"'), said.message);

  const long = await perform(async () => {
    throw new m.perform.Refusal("x".repeat(5000));
  });
  assert.equal(long.message, `${"x".repeat(999)}…`);
  // The words of another error may not be ours.
  assert.equal(m.perform.explain(new Error("y".repeat(5000))), `${"y".repeat(399)}…`);
  assert.equal(m.perform.explain(new Error("y".repeat(400))), "y".repeat(400));
});

// ---------------------------------------------------------------------------------------------------------------------
// Two people at once

test("whoever asks again or rejects does not undo an approval that came first", async () => {
  const undecided = ["pending_approval", "blocked"] as const;
  const approved = await draft(await target(), { status: "approved" });
  assert.equal(await m.emails.rejectEmail(approved.id, "Late", [...undecided]), false);
  assert.equal(await statusOf(approved), "approved");
  assert.equal(await m.emails.rejectEmail(approved.id, "Stop", ["approved"]), true);

  // "Do not send" is for what is approved, and leaves one that went back to a person alone.
  const waiting = await draft(await target());
  assert.equal(await m.emails.rejectEmail(waiting.id, "Stop", ["approved"]), false);

  for (let round = 0; round < 5; round += 1) {
    const e = await draft(await target());
    const said = await Promise.all([
      refusal(m.panel.approveDraft(e.id, m.panel.textKey(e))),
      refusal(again(e)),
    ]);
    assert.equal(said.filter((s) => s === null).length, 1, JSON.stringify(said));
    assert.equal(await statusOf(e), said[0] === null ? "approved" : "rejected");
  }
});
