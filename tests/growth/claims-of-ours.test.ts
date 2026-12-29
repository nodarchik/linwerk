import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Email, Handoff } from "@/lib/growth/types";
import { call, reply, scripted } from "./fake-model";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

/*
 * A figure that they asked about and that the research has as well is still no figure of ours: neither the agent nor the
 * owner may answer "Yes, we have 40 engineers." Every company and person here is invented.
 */

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const crm = () => import("@/lib/server/growth/store/crm");
const settingsStore = () => import("@/lib/server/growth/store/settings");
const db = () => import("@/lib/server/growth/db");
let n = 0;

const QUESTION = "Do you have 40 engineers? And how do you work?";
const CLAIM = "Yes, we have 40 engineers.";
const body = (sentence: string) =>
  `Hi Casey,\n\n${sentence} Each engineer starts with a trial period.`;

/** Somebody who wrote to us and asked, with or without a finding of the research that has the same figure. */
async function asked(researched: boolean) {
  const { upsertCompany, upsertContact } = await crm();
  const domain = `sample-${++n}.example`;
  const { company } = await upsertCompany({
    name: `Sample Works ${n}`,
    domain,
    country: "GB",
    summary: "Builds test software.",
    fit_score: 80,
    qualify: true,
  });
  const address = `casey.sample@${domain}`;
  const { contact } = await upsertContact({
    company_id: company.id,
    full_name: "Casey Sample",
    title: "CTO",
    email: address,
    email_kind: "named",
  });
  const quote = "Employs 40 engineers";
  const brief = researched
    ? await briefFor(
        { company_id: company.id, contact_id: contact.id },
        {
          findings: [
            { fact: quote, date: null, quote, url: `https://${domain}/about`, checked: true },
          ],
        },
      )
    : null;
  const { ingest } = await import("@/lib/server/growth/mail/inbound");
  const { findByMessageId } = await import("@/lib/server/growth/store/emails");
  const messageId = `<in-${n}@${domain}>`;
  await ingest(
    {
      messageId,
      inReplyTo: null,
      references: [],
      from: address,
      fromName: "Casey Sample",
      to: "team@linwerk.example",
      subject: "Your engineers",
      text: QUESTION,
      headers: {},
      date: new Date(),
    },
    { read: 0, replies: 0, bounces: 0, autoReplies: 0, unsubscribes: 0, unmatched: 0, errors: [] },
  );
  const question = (await findByMessageId(messageId))!;
  return { company, contact, brief, question };
}

/** What the agent is told when it saves an answer with this sentence, and what is stored then. */
async function agentAnswers(who: Awaited<ReturnType<typeof asked>>, sentence: string) {
  const { triageRun } = await import("@/lib/server/growth/agents/inbox");
  const { runLoop } = await import("@/lib/server/growth/llm/loop");
  const { saveSettings } = await settingsStore();
  const plan = await triageRun(
    await saveSettings({ outreach: { namedContacts: true } }),
    who.question.id,
  );
  assert.ok(plan, "there is a run for this message");
  const say = (block: unknown) => reply([block] as never);
  const model = scripted([
    say(
      call("classify", {
        classification: "question",
        summary: "They asked about engineers.",
        brief: "What they want.",
        wants_call: false,
        referred_person: null,
        days: null,
      }),
    ),
    say(
      call("draft_reply", {
        subject: "Re: Your engineers",
        body: body(sentence),
        left_for_person: null,
      }),
    ),
    reply("Enough."),
    reply("Done."),
  ]);
  const { onDone, ...options } = plan;
  const result = await runLoop({
    ...options,
    trigger: "test",
    deadline: Date.now() + 60_000,
    client: model.client,
  });
  await onDone?.(result);
  const { q } = await db();
  const stored = await q<Email>(
    "select * from growth.emails where contact_id = $1 and direction = 'out' and kind = 'reply'",
    [who.contact.id],
  );
  return { told: JSON.stringify(model.requests[2].messages.at(-1)!.content), stored };
}

for (const researched of [false, true]) {
  const also = researched ? "and the research has it too" : "and no page has it";

  test(`the agent may not claim the figure they asked about, ${also}`, async () => {
    const { told, stored } = await agentAnswers(await asked(researched), CLAIM);
    assert.match(told, /40 engineers.* is a company figure that is not on the approved fact sheet/);
    assert.deepEqual(stored, []);
  });

  test(`the agent may repeat the figure they wrote, for a person to read, ${also}`, async () => {
    const { stored } = await agentAnswers(
      await asked(researched),
      "A team of 40 engineers is large.",
    );
    assert.equal(stored.length, 1);
    assert.equal(stored[0].status, "pending_approval");
    const { warnings, needsReview } = stored[0].guard!;
    assert.equal(needsReview, true);
    assert.ok(
      warnings.includes(
        '"40 engineers" is a company figure that is not on the approved fact sheet; it repeats a figure from their message, check that it is not a claim about us',
      ),
      warnings.join("\n"),
    );
  });

  test(`the owner may not approve that claim either, ${also}`, async () => {
    const { approveDraft, approveEdited, textKey } =
      await import("@/lib/server/growth/admin/emails");
    const { getEmail } = await import("@/lib/server/growth/store/emails");
    const { contact, company, brief, question } = await asked(researched);
    const draft = (sentence: string) =>
      storeEmail({
        contact_id: contact.id,
        company_id: company.id,
        step: null,
        kind: "reply",
        subject: "Re: Your engineers",
        body_text: body(sentence),
        to_addr: contact.email!,
        in_reply_to: question.message_id,
        status: "pending_approval",
        guard: { ok: true, blocks: [], warnings: [] },
        research_brief_id: brief?.id ?? null,
      });
    const email = await draft("We work in your time zone.");
    const edit = (sentence: string) =>
      approveEdited(email.id, textKey(email), { subject: email.subject, body: body(sentence) });
    await assert.rejects(edit(CLAIM), /"40 engineers" is a company figure/);
    assert.equal((await getEmail(email.id))!.status, "pending_approval");
    // Stored before, by a version that let it through.
    const claimed = await draft(CLAIM);
    await assert.rejects(approveDraft(claimed.id, textKey(claimed)), /company figure/);
    await edit("A team of 40 engineers is large.");
    assert.equal((await getEmail(email.id))!.status, "approved");
  });
}

test("the to-do of a note quotes the sentence behind the greeting from its first word", async () => {
  const { listTodos } = await import("@/lib/server/growth/admin/inbox");
  const { parseView } = await import("@/lib/admin/view");
  const { q } = await db();
  const { contact, company, brief } = await asked(true);
  const [note] = await q<Handoff>(
    `insert into growth.handoffs (kind, title, brief, draft, contact_id, company_id, research_brief_id)
     values ('linkedin_touch', 'LinkedIn note', 'A note', $1, $2, $3, $4) returning *`,
    [
      "Hi Casey, I saw that you employ 40 engineers in one place. I would like to connect.",
      contact.id,
      company.id,
      brief!.id,
    ],
  );
  const view = parseView({}, { filters: { view: null, kind: null }, sorts: ["from"] });
  const todo = (await listTodos(view)).items.find((t) => t.handoff.id === note.id)!;
  assert.deepEqual(todo.noteWarnings, [
    '"I saw that you employ 40 engineers in one place.": only the research has "40 engineers"; check it there, and make sure the sentence says it of them and not of us',
  ]);
});
