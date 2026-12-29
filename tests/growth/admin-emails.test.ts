import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { z } from "zod";
import { id, text } from "@/lib/admin/fields";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email, EmailStatus, GuardVerdict } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";
import { briefFor, storeEmail } from "./stored-email";

process.env.GROWTH_SECRET = "a-test-secret-of-enough-length";
delete process.env.OUTREACH_MAILBOXES;

type Emails = typeof import("@/lib/server/growth/admin/emails");
type Store = typeof import("@/lib/server/growth/store/emails");
type Crm = typeof import("@/lib/server/growth/store/crm");
let panel: Emails;
let store: Store;
let crm: Crm;
let db: typeof import("@/lib/server/growth/db");
let saveSettings: typeof import("@/lib/server/growth/store/settings").saveSettings;

before(async () => {
  await resetDatabase();
  panel = await import("@/lib/server/growth/admin/emails");
  store = await import("@/lib/server/growth/store/emails");
  crm = await import("@/lib/server/growth/store/crm");
  db = await import("@/lib/server/growth/db");
  ({ saveSettings } = await import("@/lib/server/growth/store/settings"));
});

after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

beforeEach(async () => {
  await db.q(
    `truncate growth.emails, growth.contacts, growth.companies, growth.suppressions, growth.events, growth.settings,
       growth.handoffs, growth.campaigns restart identity cascade`,
  );
});

const BODY = `Hello,

You opened three platform roles in November. That usually means a roadmap that is ahead of the hiring, and somebody who has to say which part of it waits.

Linwerk is a software engineering company in Tbilisi, and our senior engineers join teams like yours.

Could you pass this to the person who owns hiring for the platform team?`;

const CLEAN: GuardVerdict = { ok: true, blocks: [], warnings: [], policy: "US: allow" };

let n = 0;
async function prospect(
  o: Partial<{ country: string; email: string; name: string; company: Company }> = {},
): Promise<{ company: Company; contact: Contact }> {
  n += 1;
  const company =
    o.company ??
    (
      await crm.upsertCompany({
        name: `Example ${n}`,
        domain: `example${n}.com`,
        country: o.country ?? "US",
        fit_score: 90,
        fit_reason: "Hires engineers",
        signals: [
          {
            type: "hiring",
            detail: "Three platform roles opened in November",
            url: "https://example.com/jobs",
            date: "2026-11-20",
          },
        ],
      })
    ).company;
  const { contact } = await crm.upsertContact({
    company_id: company.id,
    email: o.email ?? `info@${company.domain}`,
    email_kind: "role",
    email_status: "valid",
    full_name: o.name,
  });
  return { company, contact };
}

async function draft(
  who: { company: Company; contact: Contact },
  o: Partial<{
    status: EmailStatus;
    guard: GuardVerdict;
    body: string;
    step: number | null;
    kind: "sequence" | "reply";
    in_reply_to: string;
    send_after: Date;
    research_brief_id: number | null;
  }> = {},
): Promise<Email> {
  return storeEmail({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: o.kind,
    step: o.step === undefined ? 0 : o.step,
    subject: "Platform roles",
    body_text: o.body ?? BODY,
    to_addr: who.contact.email!,
    status: o.status ?? "pending_approval",
    guard: o.guard ?? CLEAN,
    in_reply_to: o.in_reply_to,
    send_after: o.send_after,
    research_brief_id: o.research_brief_id,
  });
}

const reload = async (e: Email) => (await store.getEmail(e.id))!;
const approve = (e: Email) => panel.approveDraft(e.id, panel.textKey(e));
const edit = (e: Email, body: string, subject = e.subject) =>
  panel.approveEdited(e.id, panel.textKey(e), { subject, body });
const queue = (params: Record<string, string> = {}) =>
  parseView(params, { filters: panel.EMAIL_FILTERS, perPage: 10 });
/** Makes everything that is approved due, whatever the hour the test runs at. */
const makeDue = () => db.q(`update growth.emails set send_after = now() - interval '1 minute'`);

/** The text of another version. */
const OTHER = BODY.replace("Could", "Would");

/** Waits until so many statements are held up by a lock. */
async function waiting(n: number) {
  for (let i = 0; i < 200; i++) {
    const row = await db.one<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
       where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (row!.n >= n) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("nobody waits for the row");
}

test("approving sets the status, who approved it and a time in the recipient's working hours", async () => {
  const email = await draft(await prospect());
  assert.match(await approve(email), /^Approved\. Sending is off, so it waits/);
  const row = await reload(email);
  assert.equal(row.status, "approved");
  assert.equal(row.approved_by, "person");
  const local = new Date(row.send_after!.getTime() - 5 * 3_600_000); // the United States are at UTC-5 here
  assert.ok(![0, 6].includes(local.getUTCDay()), "a weekday");
  assert.ok(local.getUTCHours() >= 8 && local.getUTCHours() < 16, "between 8 and 16 there");

  await saveSettings({ sending: { ...DEFAULT_SETTINGS.sending, mode: "live" } });
  assert.match(await approve(await draft(await prospect())), /^Approved\. It goes out/);
});

test("a pause that is already on a draft is kept, and an answer does not wait for working hours", async () => {
  const until = new Date(Date.now() + 20 * 86_400_000);
  const held = await draft(await prospect(), { send_after: until });
  await approve(held);
  assert.ok((await reload(held)).send_after! >= until);

  const answer = await draft(await prospect(), { kind: "reply", step: null });
  await approve(answer);
  assert.ok(Math.abs((await reload(answer)).send_after!.getTime() - Date.now()) < 30_000);
});

test("a recipient who was suppressed, answered or bounced after drafting cannot be approved, edited or not", async () => {
  const change: [string, (c: Contact) => Promise<unknown>, RegExp][] = [
    ["suppressed", (c) => crm.suppress("email", c.email!, "unsubscribed"), /suppression list/],
    ["replied", (c) => crm.setContactStatus(c.id, "replied"), /They replied/],
    ["bounced", (c) => crm.setEmailStatus(c.id, "bounced"), /invalid/],
  ];
  for (const [what, happen, why] of change) {
    const who = await prospect();
    const email = await draft(who);
    await happen(who.contact);
    await assert.rejects(approve(email), why, what);
    await assert.rejects(edit(email, BODY.replace("Could", "Would")), why, `${what}, edited`);
    const row = await reload(email);
    assert.deepEqual([row.status, row.body_text], ["pending_approval", BODY], what);
    const [card] = await panel.describeDrafts(
      (await panel.findEmails(queue({ q: who.company.domain }))).rows,
      DEFAULT_SETTINGS,
    );
    assert.match(card.stops.join(), why, "the screen says it before the click");
  }
});

test("an email that is out of step with the sequence is refused, as the sender would drop it", async () => {
  const who = await prospect();
  const followUp = await draft(who, { step: 1 });
  await assert.rejects(approve(followUp), /before this one has not been sent/);
});

test("edit and approve keeps the agent's words and checks the new ones", async () => {
  const email = await draft(await prospect());
  await edit(email, `${BODY.replace("Could you", "Would you")}\n`, "Your platform\r\nroles");
  const row = await reload(email);
  assert.equal(row.status, "approved");
  assert.equal(row.original_body, BODY);
  assert.match(row.body_text, /Would you pass this/);
  assert.equal(row.subject, "Your platform roles", "one line, whatever was sent");
  assert.equal(row.guard?.ok, true);
  assert.ok(panel.wasEdited(row));
  assert.equal(panel.wasEdited(email), false);
});

test("an edit that adds an unapproved claim is refused and changes nothing", async () => {
  const email = await draft(await prospect());
  await assert.rejects(
    edit(
      email,
      BODY.replace("our senior", "our 150+ engineers are ISO 27001 certified, and our senior"),
    ),
    /Change this first: .*150/,
  );
  const row = await reload(email);
  assert.deepEqual([row.status, row.body_text], ["pending_approval", BODY]);
});

test("a follow-up keeps the subject of its thread", async () => {
  const who = await prospect();
  const first = await draft(who, { status: "approved" });
  await store.markSent(first.id, {
    from: "a@b.example",
    transport: "smtp",
    messageId: "<1@b>",
    body: BODY,
  });
  await store.advanceSequence(who.contact.id, 0, new Date());
  const second = await draft(who, {
    step: 1,
    body: "One more thought on the platform roles: the trial costs you nothing but an hour.",
  });
  const [card] = await panel.describeDrafts(
    (await panel.findEmails(queue())).rows,
    DEFAULT_SETTINGS,
  );
  assert.deepEqual([card.subject, card.subjectFixed], ["Re: Platform roles", true]);
  assert.deepEqual(
    card.earlier.map((e) => e.id),
    [first.id],
  );
  await edit(
    second,
    "One more thought on the platform roles: a trial shows more than a call.",
    "Another subject",
  );
  assert.deepEqual(
    [(await reload(second)).status, (await reload(second)).subject],
    ["approved", "Platform roles"],
  );
});

test("an answer may repeat their own figure after a small edit, but not a new one", async () => {
  const who = await prospect();
  await store.saveInbound({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: "inbound",
    subject: "Re: Platform roles",
    body_text: "We need 120 engineers by March. Can you do that?",
    from_addr: who.contact.email!,
    to_addr: "a@b.example",
    message_id: "<in@example>",
    in_reply_to: null,
    classification: "question",
    received_at: new Date(),
  });
  const body =
    "Hello,\n\nThank you. You mention 120 engineers; a colleague will confirm the dates.";
  const answer = await draft(who, { kind: "reply", step: null, in_reply_to: "<in@example>", body });
  const [card] = await panel.describeDrafts(
    (await panel.findEmails(queue())).rows,
    DEFAULT_SETTINGS,
  );
  assert.match(card.answers!.body_text, /120 engineers/);
  await assert.rejects(
    edit(answer, body.replace("Thank you.", "We have 800 engineers.")),
    /800 engineers/,
  );
  await edit(answer, body.replace("the dates", "dates"));
  const row = await reload(answer);
  assert.equal(row.status, "approved");
  assert.match(row.guard!.warnings.join(), /repeats a figure/);
});

test("a blocked draft can be fixed and approved, or discarded, but not approved as it is", async () => {
  const claim = BODY.replace("our senior", "our 150+ senior");
  const guard = { ok: false, blocks: ["a claim"], warnings: [] };
  const blocked = await draft(await prospect(), { status: "blocked", body: claim, guard });
  await assert.rejects(approve(blocked), /blocked by a rule/);
  await assert.rejects(edit(blocked, claim), /Change this first/);
  assert.equal((await reload(blocked)).status, "blocked");
  await edit(blocked, BODY);
  assert.equal((await reload(blocked)).status, "approved");
  assert.equal((await reload(blocked)).original_body, claim);

  const reviewed = await draft(await prospect(), {
    status: "blocked",
    guard: { ok: false, blocks: ["Reviewer: fits any company"], warnings: [] },
  });
  await assert.rejects(edit(reviewed, BODY), /second reading refused/);
  assert.equal(await panel.rejectDraft(reviewed.id, "Too general"), "Draft discarded");
  assert.equal((await reload(reviewed)).status, "rejected");
});

test("rejecting needs a reason, and a decided email cannot be rejected again", async () => {
  const { performAction } = await import("@/lib/server/growth/admin/perform");
  const email = await draft(await prospect());
  // The same schema as rejectDraftAction, which only Next can load.
  const spec = {
    input: z.object({ id, reason: text(500, "a reason") }),
    run: (i: { id: number; reason: string }) => panel.rejectDraft(i.id, i.reason),
  };
  const send = (reason: string) => {
    const form = new FormData();
    form.append("id", String(email.id));
    form.append("reason", reason);
    return performAction(spec, form);
  };
  assert.deepEqual((await send("  ")).fields, { reason: "Write a reason" });
  assert.equal((await reload(email)).status, "pending_approval");
  assert.equal((await send("Too generic")).status, "ok");
  const row = await reload(email);
  assert.deepEqual([row.status, row.reject_reason], ["rejected", "Too generic"]);
  assert.match((await send("Again")).message, /rejected already/);
});

test("there is no way to approve several drafts at once, or one that was not read", async () => {
  // Only the two approvals of one draft are left. Rejecting may still be done for several.
  assert.deepEqual(
    Object.keys(panel).filter((name) => /approv/i.test(name)),
    ["approveDraft", "approveEdited"],
  );
  assert.ok(!Object.keys(panel).some((name) => /together|clean/i.test(name)));
  const email = await draft(await prospect());
  await assert.rejects(panel.approveDraft(email.id, ""));
  assert.equal((await reload(email)).status, "pending_approval");
});

test("a first email without research cannot be approved, and an answer needs none", async () => {
  const bare = await draft(await prospect(), { research_brief_id: null });
  const [card] = await panel.describeDrafts(
    (await panel.findEmails(queue())).rows,
    DEFAULT_SETTINGS,
  );
  assert.match(card.stops.join(), /No research was done for this message/);
  await assert.rejects(approve(bare), /may not be sent: .*No research was done/);
  await assert.rejects(edit(bare, BODY.replace("Could", "Would")), /No research was done/);
  assert.equal((await reload(bare)).status, "pending_approval");

  const { answer } = await conversation();
  assert.equal(answer.research_brief_id, null);
  await approve(answer);
  assert.equal((await reload(answer)).status, "approved");
});

test("other research behind the same words asks for another look", async () => {
  const who = await prospect();
  const email = await draft(who);
  const other = await briefFor({ contact_id: who.contact.id, company_id: who.company.id });
  await db.q(`update growth.emails set research_brief_id = $2 where id = $1`, [email.id, other.id]);
  await assert.rejects(approve(email));
  assert.equal((await reload(email)).status, "pending_approval");
  await approve(await reload(email));
});

test("a second approval changes nothing, one after the other or at the same moment", async () => {
  const email = await draft(await prospect());
  await approve(email);
  const once = await reload(email);
  await assert.rejects(approve(email), /approved already/);
  await assert.rejects(edit(email, BODY.replace("Could", "Would")), /approved already/);
  assert.deepEqual(await reload(email), once);

  const raced = await draft(await prospect());
  const results = await Promise.allSettled([approve(raced), approve(raced), approve(raced)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});

test("a decision counts only for the text that was on the screen", async () => {
  const email = await draft(await prospect());
  await db.q(`update growth.emails set body_text = $2 where id = $1`, [email.id, OTHER]);
  await assert.rejects(approve(email), /text or the address has changed/);
  await assert.rejects(edit(email, BODY), /text or the address has changed/);
});

test("a text or research that is replaced while an approval is under way is not approved unseen", async () => {
  const { getPool } = await import("@/lib/server/db");
  for (const decide of [approve, (e: Email) => edit(e, `${BODY} Thank you.`)]) {
    for (const change of ["body_text", "research_brief_id"]) {
      const who = await prospect();
      const email = await draft(who);
      const value =
        change === "body_text"
          ? OTHER
          : (await briefFor({ contact_id: who.contact.id, company_id: who.company.id })).id;
      const hold = await getPool().connect();
      try {
        await hold.query("begin");
        await hold.query(`update growth.emails set ${change} = $2 where id = $1`, [
          email.id,
          value,
        ]);
        const decision = decide(email).then(
          () => "approved",
          (err: Error) => err.message,
        );
        await waiting(1);
        await hold.query("commit");
        assert.match(await decision, /text or the address has changed/);
      } finally {
        hold.release();
      }
      const row = await reload(email);
      assert.deepEqual([row.status, row.approved_body], ["pending_approval", null]);
    }
  }
});

test("a cancelled email is never due again, and one that is being sent cannot be cancelled", async () => {
  const email = await draft(await prospect());
  await approve(email);
  await makeDue();
  assert.deepEqual(
    (await store.dueToSend(10)).map((d) => d.email.id),
    [email.id],
  );
  await panel.cancelScheduled(email.id, "");
  assert.deepEqual(await store.dueToSend(10), []);
  const row = await reload(email);
  assert.deepEqual([row.status, row.reject_reason], ["rejected", panel.CANCELLED]);

  const leaving = await draft(await prospect(), { status: "approved" });
  await store.claimForSending(leaving.id);
  await assert.rejects(panel.cancelScheduled(leaving.id, ""), /being sent at this moment/);
  assert.equal((await reload(leaving)).status, "sending");
});

test("a failed email goes back for approval, unless it may have arrived", async () => {
  const failed = await draft(await prospect(), { status: "approved" });
  await store.markFailed(failed.id, "refused");
  await panel.reopenFailed(failed.id);
  const row = await reload(failed);
  assert.deepEqual(
    [row.status, row.error, row.approved_by, row.attempts],
    ["pending_approval", null, null, 0],
  );

  const cut = await draft(await prospect(), { status: "approved" });
  await store.claimForSending(cut.id);
  await store.markInterrupted(cut.id, "interrupted");
  await assert.rejects(panel.reopenFailed(cut.id), /may have arrived/);
});

test("after Try again the message promises a sending only where the email can be approved", async () => {
  const again = async (
    over: Parameters<typeof draft>[1],
    before?: (p: Awaited<ReturnType<typeof prospect>>) => Promise<unknown>,
  ) => {
    const p = await prospect();
    const email = await draft(p, { status: "approved", ...over });
    await store.markFailed(email.id, "refused");
    await before?.(p);
    const said = await panel.reopenFailed(email.id);
    assert.equal((await reload(email)).status, "pending_approval");
    return { said, email: await reload(email) };
  };
  const bare = await again({ research_brief_id: null });
  assert.equal(
    bare.said,
    "It waits under Needs approval again, but it may not be sent: No research was done for this message. Its card there says what you can do.",
  );
  await assert.rejects(approve(bare.email), /may not be sent: .*No research was done/);

  const stopped = await again({}, (p) => crm.suppress("email", p.contact.email!, "manual"));
  assert.match(
    stopped.said,
    /^It waits under Needs approval again, but it may not be sent: .*suppression list.*\. Its card there says what you can do\.$/,
  );
  await assert.rejects(approve(stopped.email), /may not be sent/);

  const fine = await again({});
  assert.equal(
    fine.said,
    "It waits under Needs approval again. It is sent once you approve it there.",
  );
  assert.match(await approve(fine.email), /^Approved/);
});

/** Somebody writes to us, and the agent drafts an answer and a task for it. */
async function conversation(
  o: Partial<{
    from: string;
    kind: "reply_needed" | "meeting";
    brief: string;
    read: "question" | "interested" | "referral";
  }> = {},
) {
  const who = await prospect();
  const from = o.from ?? who.contact.email!;
  const theirs = (await store.saveInbound({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: "inbound",
    subject: "Re: Platform roles",
    body_text: "Which languages do your engineers work in?",
    from_addr: from,
    to_addr: "a@b.example",
    message_id: `<in-${who.contact.id}@example>`,
    in_reply_to: null,
    classification: o.read ?? "question",
    received_at: new Date(),
  }))!;
  const body = "Hello,\n\nThank you for the question. A colleague will write with the details.";
  const answer = await storeEmail({
    contact_id: who.contact.id,
    company_id: who.company.id,
    kind: "reply",
    step: null,
    subject: "Re: Platform roles",
    body_text: body,
    to_addr: from,
    status: "pending_approval",
    guard: { ...CLEAN, warnings: from === who.contact.email ? [] : [`The answer goes to ${from}`] },
    in_reply_to: theirs.message_id,
  });
  const task = await store.createHandoff({
    kind: o.kind ?? "reply_needed",
    contact_id: who.contact.id,
    company_id: who.company.id,
    email_id: theirs.id,
    title: "They asked a question",
    brief: o.brief ?? "They ask about languages.",
    draft: body,
  });
  const taskIs = async (id = task.id) =>
    (await db.one<{ status: string }>(`select status from growth.handoffs where id = $1`, [id]))!
      .status;
  return { ...who, theirs, answer, task, taskIs };
}

const withClaim = async (claim: string | null) => {
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const { facts } = await getSettings();
  const claims = DEFAULT_SETTINGS.facts.approvedClaims;
  await saveSettings({ facts: { ...facts, approvedClaims: claim ? [...claims, claim] : claims } });
  return getSettings();
};

test("a draft with a claim that was withdrawn since cannot be approved, as it is or edited", async () => {
  const claimed = BODY.replace("our senior", "our 150+ specialists and our senior");
  let settings = await withClaim("150+ specialists");
  const email = await draft(await prospect(), { body: claimed });
  const cards = async () => panel.describeDrafts((await panel.findEmails(queue())).rows, settings);
  assert.deepEqual((await cards())[0].fixes, [], "clean at first");

  settings = await withClaim(null);
  const [card] = await cards();
  assert.deepEqual(card.stops, [], "the person may be written to");
  assert.match(card.fixes.join(), /150/, "the screen says what to correct");
  await assert.rejects(approve(email), /Change this first: .*150/);
  await assert.rejects(edit(email, claimed.replace("Could", "Would")), /Change this first: .*150/);
  assert.equal((await reload(email)).status, "pending_approval");

  await edit(email, BODY);
  assert.equal((await reload(email)).status, "approved");
});

test("an answer is not approved once they have said no, or written something nobody has read", async () => {
  for (const [read, why] of [
    ["not_interested", /said no since/],
    [null, /written again since/],
  ] as const) {
    const c = await conversation();
    await store.saveInbound({
      contact_id: c.contact.id,
      company_id: c.company.id,
      kind: "inbound",
      subject: "Re: Platform roles",
      body_text: "Actually, not for us.",
      from_addr: c.contact.email!,
      to_addr: "a@b.example",
      message_id: `<later-${c.contact.id}@example>`,
      in_reply_to: null,
      classification: read,
      received_at: new Date(Date.now() + 1000),
    });
    await assert.rejects(approve(c.answer), why);
    await assert.rejects(edit(c.answer, "Hello,\n\nThank you for the question."), why);
    assert.equal(await c.taskIs(), "open");
  }
});

test("turning a draft down can stop the person or the company, and the words of the reason stop nobody", async () => {
  const words = await prospect();
  const first = await draft(words);
  assert.equal(
    await panel.rejectDraft(first.id, "Existing client, never contact them"),
    "Draft rejected",
  );
  assert.equal((await crm.getContact(words.contact.id))!.status, "new");

  const person = await prospect();
  assert.match(
    await panel.rejectDraft((await draft(person)).id, "Existing client", "person"),
    /^Draft rejected\. .*will not be contacted/,
  );
  assert.equal((await crm.getContact(person.contact.id))!.status, "do_not_contact");
  assert.ok(await crm.isSuppressed(person.contact.email!));
  assert.equal(await crm.isSuppressed(`other@${person.company.domain}`), null);

  const company = await prospect();
  const kept = await draft(company, { status: "approved" });
  assert.match(
    await panel.cancelScheduled(kept.id, "A competitor", "company"),
    /do-not-contact list/,
  );
  assert.equal((await reload(kept)).reject_reason, "A competitor");
  assert.ok(await crm.isSuppressed(`other@${company.company.domain}`));

  // From an answer, the address they wrote from is stopped as well.
  const c = await conversation({ from: "anna@elsewhere.example" });
  await panel.rejectDraft(c.answer.id, "They are a supplier", "person");
  assert.ok(await crm.isSuppressed("anna@elsewhere.example"));
  assert.ok(await crm.isSuppressed(c.contact.email!));

  // Also when the answer was pointed at the address on record, and when it is the company that is stopped.
  for (const stop of ["person", "company"] as const) {
    const from = `anna-${stop}@elsewhere.example`;
    const moved = await conversation({ from });
    await panel.setAnswerAddress(
      moved.answer.id,
      panel.textKey(moved.answer),
      moved.contact.email!,
    );
    await panel.rejectDraft(moved.answer.id, "They are a supplier", stop);
    assert.ok(await crm.isSuppressed(from), stop);
    assert.ok(await crm.isSuppressed(moved.contact.email!), stop);
  }

  // Being on the list already is not a failure: the draft is turned down all the same.
  const listed = await prospect();
  const last = await draft(listed);
  await crm.suppress("domain", listed.company.domain, "manual");
  assert.match(await panel.rejectDraft(last.id, "No", "company"), /^Draft rejected\. .*already/);
});

test("an answer goes to the address they wrote from or the one on record, as the owner chooses", async () => {
  const c = await conversation({ from: "anna@example-group.example" });
  const card = async () =>
    (await panel.describeDrafts((await panel.findEmails(queue())).rows, DEFAULT_SETTINGS)).find(
      (d) => d.email.id === c.answer.id,
    )!;
  assert.equal(panel.recipientOf(await card()), "anna@example-group.example");
  assert.deepEqual((await card()).instead, { address: c.contact.email, wrote: false });

  const key = panel.textKey(c.answer);
  await assert.rejects(
    panel.setAnswerAddress(c.answer.id, key, "someone@else.example"),
    /nowhere else/,
  );
  await panel.setAnswerAddress(c.answer.id, key, c.contact.email!);
  const row = await reload(c.answer);
  assert.equal(row.to_addr, c.contact.email);
  assert.match(row.guard!.warnings.join(), /address on record; they wrote from anna@/);
  assert.equal(row.guard!.warnings.length, 1, "the old sentence about the address is gone");
  await assert.rejects(approve(c.answer), /address has changed/, "it was read with the other one");
  await assert.rejects(panel.setAnswerAddress(c.answer.id, key, "anna@example-group.example"));

  await crm.suppress("email", "anna@example-group.example", "unsubscribed");
  await assert.rejects(
    panel.setAnswerAddress(c.answer.id, panel.textKey(row), "anna@example-group.example"),
    /do-not-contact list/,
  );
  await approve(row);
  assert.equal((await reload(c.answer)).status, "approved");

  // Suppressed after it was drafted: the address it goes to is the one that counts.
  const other = await conversation({ from: "ben@example-group.example" });
  await crm.suppress("email", "ben@example-group.example", "unsubscribed");
  await assert.rejects(approve(other.answer), /suppression list/);
  // An address nobody wrote from is not sent to, as the sender would refuse it.
  const odd = await conversation();
  await db.q(`update growth.emails set to_addr = 'x@y.example' where id = $1`, [odd.answer.id]);
  await assert.rejects(approve(await reload(odd.answer)), /neither the one on record/);
});

test("approving an answer closes its task, unless something is left for a person", async () => {
  const done = await conversation();
  const complaint = await store.createHandoff({
    kind: "reply_needed",
    contact_id: done.contact.id,
    company_id: done.company.id,
    email_id: done.theirs.id,
    title: "They also complain",
    brief: "A separate matter.",
  });
  assert.match(await approve(done.answer), /Its task in the Inbox is closed\.$/);
  assert.equal(await done.taskIs(), "done");
  assert.equal(await done.taskIs(complaint.id), "open", "raised for another reason");

  // The answer is taken back, so they are waiting again.
  assert.match(await panel.cancelScheduled(done.answer.id, ""), /open again in the Inbox/);
  assert.equal(await done.taskIs(), "open");

  for (const o of [
    { brief: "They ask two things.\n\nStill to be answered by a person: the start date" },
    { kind: "meeting" as const, read: "interested" as const },
    { read: "referral" as const },
  ]) {
    const c = await conversation(o);
    assert.match(await approve(c.answer), /task in the Inbox stays open: /);
    assert.equal(await c.taskIs(), "open");
  }

  const edited = await conversation();
  await edit(edited.answer, "Hello,\n\nThank you. A colleague will write with the details.");
  assert.equal(await edited.taskIs(), "done");
});

test("an approved answer that is turned down after it was blocked or failed opens its task again", async () => {
  const failed = async () => {
    const c = await conversation();
    await approve(c.answer);
    assert.equal(await c.taskIs(), "done");
    await store.markFailed(c.answer.id, "refused");
    return c;
  };
  const blocked = await conversation();
  await approve(blocked.answer);
  await store.blockApproved(blocked.answer.id, { ok: false, blocks: ["a claim"], warnings: [] });
  assert.match(await panel.rejectDraft(blocked.answer.id, "Wrong"), /^Draft discarded\. .*Inbox/);
  assert.equal(await blocked.taskIs(), "open");

  const again = await failed();
  await panel.reopenFailed(again.answer.id);
  const said = await panel.rejectSelected([panel.refOf(await reload(again.answer))], "Wrong");
  assert.match(said, /1 task is open again in the Inbox/);
  assert.equal(await again.taskIs(), "open");

  const aside = await failed();
  assert.match(await panel.setAside(aside.answer.id), /open again in the Inbox/);
  assert.equal(await aside.taskIs(), "open");

  // By the function the store has for it, which writes the event with the change, in one statement.
  const why = await db.q<{ summary: string }>(
    `select summary from growth.events where type = 'handoff.reopened'`,
  );
  assert.equal(why.length, 3);
  for (const { summary } of why) assert.match(summary, /because the answer did not reach them/);

  // Nobody is to answer whom a person has just stopped.
  const stopped = await failed();
  await panel.reopenFailed(stopped.answer.id);
  await panel.rejectDraft(stopped.answer.id, "A supplier", "person");
  assert.equal(await stopped.taskIs(), "done");
});

test("when an answer cannot be approved, its task stays as it was", async () => {
  const c = await conversation();
  await db.q(`create function growth.refuse() returns trigger language plpgsql as
    $$ begin raise exception 'the database refused'; end $$`);
  await db.q(`create trigger refuse before update on growth.emails for each row
    when (new.status = 'approved') execute function growth.refuse()`);
  try {
    await assert.rejects(approve(c.answer), /the database refused/);
  } finally {
    await db.q(`drop trigger refuse on growth.emails`);
    await db.q(`drop function growth.refuse()`);
  }
  assert.deepEqual(
    [await c.taskIs(), (await reload(c.answer)).status],
    ["open", "pending_approval"],
  );
});

test("many answers approved at once do not wait for each other's connections", async () => {
  const all = [];
  for (let i = 0; i < 12; i++) all.push(await conversation());
  const done = Promise.all(all.map((c) => approve(c.answer)));
  const late = new Promise((_, reject) => {
    setTimeout(() => reject(new Error("the approvals hang")), 10_000).unref();
  });
  await Promise.race([done, late]);
  for (const c of all) assert.equal((await reload(c.answer)).status, "approved");
});

test("an approval holds only for the address that was read", async () => {
  const c = await conversation({ from: "anna@example-group.example" });
  const seen = "anna@example-group.example";
  await db.q(`update growth.emails set to_addr = $2 where id = $1`, [c.answer.id, c.contact.email]);
  const { id, subject, body_text: body } = c.answer;
  const next = { subject, body, guard: CLEAN, sendAfter: null };
  assert.equal(await store.approveEmail(id, c.answer, null, { to: seen }), false);
  assert.equal(await store.approveWithText(id, c.answer, next, { to: seen }), false);
  assert.equal((await reload(c.answer)).status, "pending_approval");
  assert.equal(await store.approveEmail(id, c.answer, null, { to: c.contact.email }), true);
});

test("an edit that comes too late does not replace what a colleague has just approved", async () => {
  const { getPool } = await import("@/lib/server/db");
  const email = await draft(await prospect());
  // Both have read the draft and press at the same moment. The row is held, so that they queue in this order.
  const hold = await getPool().connect();
  try {
    await hold.query("begin");
    await hold.query(`select 1 from growth.emails where id = $1 for update`, [email.id]);
    const first = approve(email);
    await waiting(1);
    const second = edit(email, BODY.replace("Could", "Would")).then(
      () => "approved",
      (err: Error) => err.message,
    );
    await waiting(2);
    await hold.query("commit");
    await first;
    assert.match(await second, /approved already/);
  } finally {
    hold.release();
  }
  const row = await reload(email);
  assert.deepEqual([row.status, row.body_text, row.approved_body], ["approved", BODY, BODY]);
});

test("the selected drafts are rejected with one reason, each only if it is as it was on the screen", async () => {
  const { performAction } = await import("@/lib/server/growth/admin/perform");
  const drafts = [
    await draft(await prospect()),
    await draft(await prospect(), { status: "blocked" }),
    await draft(await prospect()),
    await draft(await prospect()),
  ];
  const refs = drafts.map(panel.refOf);
  await db.q(`update growth.emails set subject = 'Another subject' where id = $1`, [drafts[2].id]);
  await approve(drafts[3]);
  const send = (reason: string) => {
    const form = new FormData();
    form.append("drafts", panel.packRefs(refs));
    form.append("reason", reason);
    return performAction(panel.rejectSelectedSpec, form);
  };
  assert.deepEqual((await send("")).fields, { reason: "Write a reason" });
  assert.match((await send("Wrong season")).message, /^2 drafts rejected\. 2 drafts were left/);
  const now = await Promise.all(drafts.map(reload));
  assert.deepEqual(
    now.map((e) => [e.status, e.reject_reason]),
    [
      ["rejected", "Wrong season"],
      ["rejected", "Wrong season"],
      ["pending_approval", null],
      ["approved", null],
    ],
  );
  assert.match((await send("Again")).message, /None was rejected/);
});

test("an approved email that is held by a paused segment or campaign says so", async () => {
  const [segment, second] = DEFAULT_SETTINGS.segments;
  const inSegment = async (key: string) => {
    const who = await prospect();
    await db.q(`update growth.companies set segment = $2 where id = $1`, [who.company.id, key]);
    return draft({ ...who, company: (await crm.getCompany(who.company.id))! });
  };
  await saveSettings({
    sending: { ...DEFAULT_SETTINGS.sending, mode: "live" },
    segments: DEFAULT_SETTINGS.segments.map((s) => ({ ...s, enabled: s.key !== segment.key })),
  });
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const settings = await getSettings();
  const off = await inSegment(segment.key);
  const on = await inSegment(second.key);
  assert.match(await approve(off), /segment ".*" is switched off, so it waits/);
  assert.match(await approve(on), /It goes out/);
  const { rows } = await panel.findEmails(queue({ view: "scheduled" }));
  const held = await panel.heldEmails(rows, settings);
  assert.match(held.get(off.id)!, /switched off/);
  assert.equal(held.has(on.id), false);

  await makeDue();
  assert.equal((await panel.sendingState(settings)).heldByPlan, null, "one of the two can go");
  // However many held ones are in front of it: the sender looks past them.
  await db.q(
    `insert into growth.emails (contact_id, company_id, direction, kind, step, subject, body_text, status, approved_by, research_brief_id, send_after)
     select contact_id, company_id, 'out', 'sequence', 0, subject, body_text, 'approved', 'person', research_brief_id, now() - interval '1 day'
     from growth.emails cross join generate_series(1, 120) where id = $1`,
    [off.id],
  );
  assert.equal((await panel.sendingState(settings)).heldByPlan, null, "the one behind them can go");
  await panel.cancelScheduled(on.id, "");
  assert.match((await panel.sendingState(settings)).heldByPlan!, /switched off/);
});

test("a failed email is set aside once and stays in the list below the open ones", async () => {
  const cut = await draft(await prospect(), { status: "approved" });
  await store.claimForSending(cut.id, { from: "a@out.example", transport: "smtp" });
  await store.markInterrupted(cut.id, "interrupted");
  const refused = await draft(await prospect(), { status: "approved" });
  await store.markFailed(refused.id, "refused");
  assert.deepEqual(
    [panel.neverLeft(await reload(cut)), panel.neverLeft(await reload(refused))],
    [false, true],
  );
  assert.equal((await panel.countViews()).failed, 2);

  assert.match(await panel.setAside(cut.id), /^Set aside/);
  assert.equal((await panel.countViews()).failed, 1);
  const { pending } = await import("@/lib/server/growth/store/metrics");
  assert.equal((await pending()).failed, 1, "Overview counts it no longer");
  const { rows } = await panel.findEmails(queue({ view: "failed" }));
  assert.deepEqual(
    rows.map((r) => r.email.id),
    [refused.id, cut.id],
  );
  assert.equal((await reload(cut)).status, "failed", "it still counts as one that may have left");
  await assert.rejects(panel.setAside(cut.id), /set aside already/);
  await assert.rejects(panel.reopenFailed(cut.id), /may have arrived/);

  // One that never left can be tried again even after it was set aside, and then waits like any other.
  await panel.setAside(refused.id);
  await panel.reopenFailed(refused.id);
  const again = await reload(refused);
  assert.deepEqual([again.status, again.settled_at], ["pending_approval", null]);
});

test("a mailbox that does not work is named with its reason, without a credential", async () => {
  process.env.OUTREACH_MAILBOXES = JSON.stringify([
    { address: "a@out.example", pass: "hunter2-secret", smtp: { host: "h", port: 465 } },
  ]);
  try {
    const { kvSet } = await import("@/lib/server/growth/db");
    await kvSet("mailbox:a@out.example:trouble", {
      since: "2026-12-20T08:00:00.000Z",
      reason: "535 sign-in failed for hunter2-secret",
      nextTry: "2026-12-20T09:00:00.000Z",
      side: "send",
    });
    const [trouble] = (await panel.sendingState(DEFAULT_SETTINGS)).trouble;
    assert.equal(trouble.address, "a@out.example");
    assert.equal(trouble.side, "send");
    assert.equal(trouble.reason, "535 sign-in failed for [hidden]");
    assert.equal(trouble.nextTry!.toISOString(), "2026-12-20T09:00:00.000Z");

    const failed = await draft(await prospect(), { status: "approved" });
    // As an older version stored it.
    await db.q(`update growth.emails set status = 'failed', error = $2 where id = $1`, [
      failed.id,
      "refused: hunter2-secret",
    ]);
    const { rows } = await panel.findEmails(queue({ view: "failed" }));
    assert.equal(rows[0].email.error, "refused: [hidden]");
  } finally {
    delete process.env.OUTREACH_MAILBOXES;
    await db.q(`delete from growth.kv where key like 'mailbox:%'`);
  }
});

test("the lists: counts, answers first, search, filters and pages", async () => {
  const first = await draft(await prospect());
  const answer = await draft(await prospect(), { kind: "reply", step: null });
  await draft(await prospect(), { status: "blocked" });
  const ids = async (params: Record<string, string>) =>
    (await panel.findEmails(queue(params))).rows.map((r) => r.email.id);
  assert.deepEqual(await ids({}), [answer.id, first.id]);
  assert.deepEqual(await ids({ touch: "first" }), [first.id]);
  assert.deepEqual(await ids({ q: "100%" }), [], "a percent sign is a letter, not a wildcard");
  assert.deepEqual(await ids({ page: "2" }), []);
  const counts = await panel.countViews();
  assert.deepEqual([counts.approval, counts.blocked, counts.scheduled], [2, 1, 0]);
});

test("a card carries the reason, the research, and the footer without a working link", async () => {
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  const email = await draft(await prospect({ country: "DE" }));
  await logEvent("email.drafted", "Email 1", {
    refType: "email",
    refId: email.id,
    data: { why: "They opened three roles" },
  });
  const [card] = await panel.describeDrafts(
    (await panel.findEmails(queue())).rows,
    DEFAULT_SETTINGS,
  );
  assert.equal(card.why, "They opened three roles");
  assert.equal(card.brief?.id, email.research_brief_id);
  assert.match(card.footer, /unsubscribe\?t=…/);
  assert.match(card.footer, /I found this address/, "a recipient in Europe is told");
});

test("a card shows the research of its own message, and an answer the newest on the company", async () => {
  const who = await prospect();
  const cards = async () =>
    panel.describeDrafts((await panel.findEmails(queue())).rows, DEFAULT_SETTINGS);
  const answer = await draft(who, { kind: "reply", step: null });
  const [bare] = await cards();
  assert.equal(bare.brief, null);
  assert.deepEqual(bare.stops, [], "an answer needs none");

  const brief = await briefFor({ contact_id: who.contact.id, company_id: who.company.id });
  await draft(who, { research_brief_id: brief.id });
  const [reply, first] = await cards();
  assert.equal(reply.email.id, answer.id);
  assert.deepEqual([reply.brief?.id, first.brief?.id], [brief.id, brief.id]);
});

test("the state of sending names what is missing and never a password", async () => {
  await saveSettings({ sending: { ...DEFAULT_SETTINGS.sending, mode: "live" } });
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  const none = await panel.sendingState(await getSettings());
  assert.match(none.problems.join(), /OUTREACH_MAILBOXES/);
  assert.equal(none.waiting.total, 0);

  process.env.OUTREACH_MAILBOXES = JSON.stringify([
    { address: "a@out.example", pass: "hunter2-secret", smtp: { host: "h", port: 465 } },
  ]);
  try {
    const sent = await draft(await prospect(), { status: "approved" });
    await store.markSent(sent.id, {
      from: "a@out.example",
      transport: "smtp",
      messageId: "<2@b>",
      body: BODY,
    });
    await draft(await prospect(), { status: "approved" });
    const state = await panel.sendingState(await getSettings());
    assert.deepEqual([state.mailboxes[0].address, state.mailboxes[0].sent], ["a@out.example", 1]);
    assert.equal(state.mailboxes[0].cap, DEFAULT_SETTINGS.sending.warmupStartCap);
    assert.deepEqual([state.waiting.total, state.waiting.due], [1, 1]);
    assert.ok(!JSON.stringify(state).includes("hunter2"));
  } finally {
    delete process.env.OUTREACH_MAILBOXES;
  }
});

test("sending that paused itself is said until something real was sent again", async () => {
  const { logEvent } = await import("@/lib/server/growth/store/runs");
  await logEvent("sending.paused", "Sending paused itself: 4 of 40");
  assert.match((await panel.sendingState(DEFAULT_SETTINGS)).paused!.why, /4 of 40/);
  const later = await draft(await prospect(), { status: "approved" });
  await store.markSent(later.id, {
    from: "a@b.example",
    transport: "smtp",
    messageId: "<3@b>",
    body: BODY,
  });
  assert.equal((await panel.sendingState(DEFAULT_SETTINGS)).paused, null);

  await logEvent("sending.paused", "Sending paused itself: 5 of 50");
  assert.match((await panel.sendingState(DEFAULT_SETTINGS)).paused!.why, /5 of 50/);
  await logEvent("settings.changed", "Sending mode: off");
  assert.equal(
    (await panel.sendingState(DEFAULT_SETTINGS)).paused,
    null,
    "a person has set the mode since, as the Overview says too",
  );
});

const box = (address: string, read = true) => ({
  address,
  pass: "hunter2-secret",
  smtp: { host: "h", port: 465 },
  ...(read ? { imap: { host: "h", port: 993 } } : {}),
});
/** Runs with these mailboxes, and takes them and what is known about them away again. */
async function withMailboxes(boxes: ReturnType<typeof box>[], work: () => Promise<void>) {
  process.env.OUTREACH_MAILBOXES = JSON.stringify(boxes);
  try {
    await work();
  } finally {
    delete process.env.OUTREACH_MAILBOXES;
    await db.q(`delete from growth.kv where key like 'mailbox:%' or key like 'imap:%'`);
  }
}
const goLive = async () => {
  await saveSettings({ sending: { ...DEFAULT_SETTINGS.sending, mode: "live" } });
  const { getSettings } = await import("@/lib/server/growth/store/settings");
  return getSettings();
};

test("while mail goes unread Outreach and Overview say why cold email waits, naming no mailbox twice", async () => {
  const { overview } = await import("@/lib/server/growth/admin/overview");
  await withMailboxes([box("a@out.example"), box("b@out.example", false)], async () => {
    const settings = await goLive();
    await db.kvSet("imap:a@out.example:read_at", new Date().toISOString());
    await draft(await prospect(), { status: "approved" });

    const state = await panel.sendingState(settings);
    assert.match(state.unread!, /^First emails and follow-ups wait, .*b@out\.example has no imap/);
    assert.doesNotMatch(state.unread!, /a@out/);
    assert.deepEqual([state.waiting.cold, state.waiting.answersDue], [1, 0]);
    const need = async () => (await overview(settings, 7)).needs.find((n) => n.key === "unread");
    assert.match((await need())!.hint, /b@out\.example has no imap/);

    // That it cannot send either does not say why cold email waits.
    const trouble = { since: new Date().toISOString(), reason: "535 failed", nextTry: null };
    await db.kvSet("mailbox:b@out.example:trouble", { ...trouble, side: "send" });
    assert.match((await panel.sendingState(settings)).unread!, /b@out\.example has no imap/);
    assert.match((await need())!.hint, /b@out\.example has no imap/);

    // The list of troubles says now that it cannot be read, so the reason for the hold does not name it again.
    await db.kvSet("mailbox:b@out.example:trouble:read", { ...trouble, side: "read" });
    const said = "First emails and follow-ups wait, because an opt-out may be lying unread";
    assert.equal((await panel.sendingState(settings)).unread, said);
    assert.equal((await need())!.hint, said);

    // Only live sending is held by it.
    const rehearsal = { ...settings, sending: { ...settings.sending, mode: "dry_run" as const } };
    assert.equal((await panel.sendingState(rehearsal)).unread, null);
    assert.equal((await panel.sendingState(DEFAULT_SETTINGS)).unread, null);
  });
});

test("an approval says how many are ahead when the day's limit cannot take them all", async () => {
  await withMailboxes([box("a@out.example")], async () => {
    await goLive();
    // Nothing is promised while an opt-out may lie unread. An answer is not held by that.
    const unread =
      /^Approved\. Mail to us lies unread, so it waits until every mailbox has been read\./;
    const early = await draft(await prospect());
    assert.match(await approve(early), unread);
    assert.doesNotMatch(await approve((await conversation()).answer), /unread/);
    await db.q(`delete from growth.emails`);
    await db.kvSet("imap:a@out.example:read_at", new Date().toISOString());
    const cap = DEFAULT_SETTINGS.sending.warmupStartCap;
    for (let i = 0; i < cap; i++) await draft(await prospect(), { status: "approved" });
    // As many ahead as a day takes: its turn comes with the time that is named.
    assert.doesNotMatch(await approve(await draft(await prospect())), /daily limit/);
    const late = await draft(await prospect());
    assert.match(
      await approve(late),
      new RegExp(
        `^Approved\\. It goes out from .+, as the daily limit allows; ${cap + 1} are ahead of it\\.$`,
      ),
    );
    // An answer goes before all of them.
    const answered = await conversation();
    assert.doesNotMatch(await approve(answered.answer), /daily limit/);
  });
});
