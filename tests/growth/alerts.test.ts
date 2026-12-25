import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mergeSettings } from "@/lib/growth/settings";
import { kvSet, q } from "@/lib/server/growth/db";
import type { Mailbox } from "@/lib/server/growth/mail/mailboxes";
import { sendDue, unreadMail } from "@/lib/server/growth/mail/sender";
import { raiseAlerts } from "@/lib/server/growth/orchestrator/alerts";
import { saveSettings } from "@/lib/server/growth/store/settings";
import {
  A,
  B,
  clearMailTables,
  DAY,
  draft,
  endMailTests,
  fake,
  mailboxRead,
  person,
  settings,
  startMailTests,
} from "./mail-fixtures";

/** What the owners are told about their mailboxes: what does not work, once, and not what has long worked again. */

const MINUTE = 60_000;
const live = (sending = {}) => mergeSettings(settings(sending), { report: { email: true } });
const use = (...boxes: Mailbox[]) => {
  process.env.OUTREACH_MAILBOXES = JSON.stringify(
    boxes.map(({ imap, ...b }) => (imap ? { ...b, imap } : b)),
  );
};

before(startMailTests);
beforeEach(async () => {
  await clearMailTables();
  await saveSettings(live());
  use(A, B);
});
after(async () => {
  delete process.env.OUTREACH_MAILBOXES;
  await endMailTests();
});

const alert = async (now = new Date()) => {
  const mails: { subject: string; text: string }[] = [];
  await raiseAlerts({
    now,
    silentSince: null,
    sendTeam: async (m) => void mails.push({ subject: m.subject, text: m.text }),
  });
  return mails;
};

test("one failure is not told day after day when no email has been due since", async () => {
  await draft(await person());
  const lost = fake(() =>
    Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", command: "CONN", mayHaveLeft: true }),
  );
  await sendDue(live(), { transport: lost.transport, mailboxes: [A] });
  for (let day = 0; day < 4; day += 1) {
    const now = new Date(Date.now() + day * DAY + 120 * MINUTE);
    await sendDue(live(), { transport: fake().transport, mailboxes: [A], now });
    assert.deepEqual(await alert(now), [], `day ${day}`);
  }
});

test("trouble that goes on is told once a day, and an address once in it", async () => {
  const since = new Date(Date.now() - 180 * MINUTE).toISOString();
  const nextTry = new Date(Date.now() + 5 * MINUTE).toISOString();
  const key = `mailbox:${A.address}:trouble`;
  const failing = { since, nextTry, side: "send", kind: "sending" };
  await kvSet(key, { ...failing, reason: "554 refused x@company.example" });
  await kvSet(`${key}:read`, { since, nextTry, side: "read", reason: "The sign-in failed" });
  const [mail, ...more] = await alert();
  assert.equal(more.length, 0);
  assert.match(mail.subject, /a mailbox does not work/);
  assert.equal(mail.text.split(`- ${A.address}`).length, 2);
  assert.match(mail.text, /554 refused \[an address\]; The sign-in failed/);
  assert.deepEqual(await alert(), []);
  // Its next try is over by an hour and more, and so is the one of the trouble with reading, which is tried each tick.
  const nextDay = new Date(Date.now() + DAY);
  const [again] = await alert(nextDay);
  assert.doesNotMatch(again.text, /554 refused/);
  assert.match(again.text, /The sign-in failed/);
});

test("the owners are told when cold email stands still because a mailbox is never read", async () => {
  assert.deepEqual(await alert(), []);
  assert.equal(await unreadMail(), null);

  use(A, { ...B, imap: null });
  assert.match((await unreadMail())!, /^First emails and follow-ups wait.*b@outreach.* no imap/);
  const [mail] = await alert();
  assert.match(mail.subject, /first emails and follow-ups are held back/);
  assert.match(mail.text, /b@outreach\.example has no imap setting/);
  assert.doesNotMatch(mail.text, /a@outreach/);

  // A failure to send that is known as well does not hide it.
  await q(`delete from growth.kv where key like 'alert:%'`);
  const refused = { since: new Date().toISOString(), reason: "x", nextTry: null, side: "send" };
  await kvSet(`mailbox:${B.address}:trouble`, refused);
  assert.match((await alert())[0].text, /b@outreach\.example has no imap setting/);
  await q(`delete from growth.kv where key = $1`, [`mailbox:${B.address}:trouble`]);

  // Reading that never comes to its end, but not a mailbox that has only just missed a turn.
  use(A, B);
  const read = (minutes: number) =>
    mailboxRead([B.address], new Date(Date.now() - minutes * MINUTE));
  const fresh = () => q(`delete from growth.kv where key like 'alert:%'`);
  await fresh();
  await read(30);
  assert.ok(await unreadMail());
  assert.deepEqual(await alert(), []);
  await read(50);
  assert.match((await alert())[0].text, /b@outreach\.example was last read 50 minutes ago/);

  // Not while sending is off, and not twice for one that is known to be in trouble.
  await fresh();
  await saveSettings(live({ mode: "off" }));
  assert.deepEqual(await alert(), []);
  await saveSettings(live());
  await kvSet(`mailbox:${B.address}:trouble:read`, {
    since: new Date().toISOString(),
    reason: "x",
    nextTry: null,
    side: "read",
  });
  assert.deepEqual(await alert(), []);
});

test("no alert leaves once everything is stopped, and it is told after the release", async () => {
  const since = new Date(Date.now() - 180 * MINUTE).toISOString();
  const trouble = { since, reason: "The sign-in failed", nextTry: null, side: "read" };
  await kvSet(`mailbox:${A.address}:trouble:read`, trouble);
  await saveSettings({ killSwitch: true });
  assert.deepEqual(await alert(), []);
  await saveSettings({ killSwitch: false });
  assert.match((await alert())[0].subject, /a mailbox does not work/);
});
