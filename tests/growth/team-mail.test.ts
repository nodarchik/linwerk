import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { DEFAULT_SETTINGS } from "@/lib/growth/settings";
import { canMailTeam, teamMail } from "@/lib/server/growth/team-mail";
import { sendTeamEmail } from "@/lib/server/mail";

/** Resend is never reached: fetch is replaced for the whole file, and the key is made up. */
interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}
let sent: Sent[] = [];
let answer = () => new Response("{}");
mock.method(
  globalThis,
  "fetch",
  async (url: string, init: { headers: Record<string, string>; body: string }) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return answer();
  },
);
beforeEach(() => {
  sent = [];
  answer = () => new Response("{}");
  process.env.RESEND_API_KEY = "synthetic-key";
  delete process.env.CONTACT_FROM;
});

const settings = {
  ...DEFAULT_SETTINGS,
  sender: { ...DEFAULT_SETTINGS.sender, website: "https://site.example/" },
  report: { ...DEFAULT_SETTINGS.report, recipients: ["owner@team.example"] },
};
const mail = (body: string) => teamMail(settings, { subject: "a\n b", body, key: "report-1" });

test("an email to the team is one request to Resend with the key, the recipients and both forms", async () => {
  await sendTeamEmail(mail("See [the inbox](/admin/inbox)"));
  assert.equal(sent.length, 1);
  const [{ url, headers, body }] = sent;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(headers.Authorization, "Bearer synthetic-key");
  assert.equal(headers["Content-Type"], "application/json");
  assert.match(headers["Idempotency-Key"], /^report-1-[0-9a-f]{16}$/);
  assert.deepEqual(body.to, ["owner@team.example"]);
  assert.equal(body.subject, "Linwerk growth: a b");
  assert.equal(body.text, "See [the inbox](https://site.example/admin/inbox)");
  assert.match(String(body.html), /href="https:\/\/site\.example\/admin\/inbox"/);
});

test("the same message keeps its name, and one with another text gets its own", async () => {
  for (const text of ["one", "one", "two"]) await sendTeamEmail(mail(text));
  const names = sent.map((s) => s.headers["Idempotency-Key"]);
  assert.equal(names[0], names[1], "or a second try would arrive twice");
  assert.notEqual(names[0], names[2], "or Resend would refuse it");
  const more = { ...settings, report: { ...settings.report, recipients: ["other@team.example"] } };
  const other = teamMail(more, { subject: "a b", body: "one", key: "report-1" });
  assert.notEqual(other.key, mail("one").key, "other recipients make it another request");
  await sendTeamEmail({ subject: "s", text: "t", html: "t" });
  assert.ok(!("Idempotency-Key" in sent[3].headers));
});

test("a refusal is an error with the status and a bounded part of the answer", async () => {
  answer = () =>
    new Response(`{"message":"domain not verified"}${"x".repeat(5000)}`, { status: 403 });
  await assert.rejects(sendTeamEmail(mail("x")), (err: Error) => {
    assert.match(err.message, /^Resend answered 403: .*domain not verified/);
    assert.ok(err.message.length < 600);
    return true;
  });
  delete process.env.RESEND_API_KEY;
  await assert.rejects(sendTeamEmail(mail("x")), /RESEND_API_KEY is not set/);
  assert.equal(sent.length, 1, "nothing is asked for without a key");
  assert.equal(canMailTeam(), false);
  assert.equal(
    canMailTeam(async () => {}),
    true,
  );
});
