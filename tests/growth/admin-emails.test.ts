import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { z } from "zod";
import { id, text } from "@/lib/admin/fields";
import { parseView } from "@/lib/admin/view";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import type { Company, Contact, Email, EmailStatus, GuardVerdict } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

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
    `truncate growth.emails, growth.contacts, growth.companies, growth.suppressions, growth.events, growth.settings
     restart identity cascade`,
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
  }> = {},
): Promise<Email> {
  return store.createOutbound({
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

test("approving the clean ones leaves warnings, answers and countries that want a person", async () => {
  const clean = await draft(await prospect());
  const other = await draft(await prospect());
  const warned = await draft(await prospect(), { guard: { ...CLEAN, warnings: ["Long subject"] } });
  const review = await draft(await prospect({ country: "BE" }), {
    guard: { ...CLEAN, needsReview: true },
  });
  const answer = await draft(await prospect(), { kind: "reply", step: null });
  const gone = await prospect();
  const stopped = await draft(gone);
  await crm.setContactStatus(gone.contact.id, "unsubscribed");

  const refs = await panel.cleanDrafts(queue(), DEFAULT_SETTINGS);
  assert.deepEqual(
    refs.map((r) => r.id),
    [clean.id, other.id],
  );
  assert.deepEqual(await panel.cleanDrafts(queue({ check: "warnings" }), DEFAULT_SETTINGS), []);

  // One of them is changed by a colleague after the page was drawn; the others are smuggled in.
  await store.editEmail(other.id, other.subject, `${BODY}!`, CLEAN);
  const said = await panel.approveClean([
    ...refs,
    ...[warned, review, answer, stopped].map((e) => ({ id: e.id, key: panel.textKey(e) })),
  ]);
  assert.match(said, /^1 draft approved\. 5 drafts were left/);
  assert.equal((await reload(clean)).status, "approved");
  for (const e of [other, warned, review, answer, stopped])
    assert.equal((await reload(e)).status, "pending_approval");
  await assert.rejects(panel.approveClean(refs), /None was approved/);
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
  await store.editEmail(email.id, email.subject, BODY.replace("Could", "Would"), CLEAN);
  await assert.rejects(approve(email), /text has changed/);
  await assert.rejects(edit(email, BODY), /text has changed/);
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

test("a card carries the reason, the signal with its source, and the footer without a working link", async () => {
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
  assert.deepEqual(
    [card.signal?.found, card.signal?.signal.url],
    [true, "https://example.com/jobs"],
  );
  assert.match(card.footer, /unsubscribe\?t=…/);
  assert.match(card.footer, /I found this address/, "a recipient in Europe is told");
  assert.equal(panel.signalFor("Nothing alike", card.company!.signals)?.found, false);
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
    assert.equal(state.cap, DEFAULT_SETTINGS.sending.warmupStartCap);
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
});
