import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { q } from "@/lib/server/growth/db";
import { neverLeft, reopenFailed } from "@/lib/server/growth/admin/emails";
import { sendDue } from "@/lib/server/growth/mail/sender";
import {
  MAX_SEND_MS,
  sendSmtp,
  smtpOptions,
  verifySmtp,
  type SendError,
} from "@/lib/server/growth/mail/smtp";
import * as emails from "@/lib/server/growth/store/emails";
import { listEvents } from "@/lib/server/growth/store/runs";
import {
  box,
  clearMailTables,
  contactOf,
  DAY,
  draft,
  email,
  endMailTests,
  person,
  settings,
  startMailTests,
} from "./mail-fixtures";

/** The mail client against a server on this machine: what is known, and what is not, when a send breaks off. */

before(startMailTests);
beforeEach(clearMailTables);
after(endMailTests);

type Step = "AUTH" | "MAIL" | "RCPT" | "DATA";

/** A mail server that hangs up at a step, or does something of its own with a message it has taken. */
async function server(
  o: { hangUpAt?: Step; taken?: (socket: Socket) => void; host?: string } = {},
) {
  const received: string[] = [];
  const said: string[] = [];
  const open = new Set<Socket>();
  const s = createServer((socket) => {
    open.add(socket);
    let data: string[] | null = null;
    let buffer = "";
    socket.on("error", () => {});
    socket.write("220 test.example\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\r\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (data) {
          if (line !== ".") {
            data.push(line);
            continue;
          }
          received.push(data.join("\r\n"));
          data = null;
          if (o.taken) o.taken(socket);
          else socket.write("250 queued\r\n");
          continue;
        }
        said.push(line);
        if (o.hangUpAt && line.toUpperCase().startsWith(o.hangUpAt)) return socket.destroy();
        if (/^EHLO/i.test(line)) socket.write("250-test.example\r\n250 AUTH PLAIN\r\n");
        // A yes would have the client start the encryption that nothing here can carry on.
        else if (/^STARTTLS/i.test(line)) socket.write("502 5.5.1 Not offered\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
        else if (/^DATA/i.test(line)) {
          data = [];
          socket.write("354 go\r\n");
        } else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((done) => s.listen(0, o.host ?? "127.0.0.1", done));
  const { port } = s.address() as { port: number };
  const close = () => {
    for (const socket of open) socket.destroy();
    return new Promise((done) => s.close(done));
  };
  return { port, received, said, close };
}

const MAIL = { to: "test@company.example", subject: "Hello", text: "Plain words." };
const failure = (run: Promise<unknown>) =>
  run.then(
    () => assert.fail("it was sent"),
    (err: SendError) => err,
  );

test("the connection is encrypted and the server's certificate is checked, whatever the port", () => {
  const at = (port: number, host = "smtp.example.com") => smtpOptions({ smtp: { host, port } });
  assert.deepEqual([at(465).secure, at(465).requireTLS], [true, false]);
  for (const port of [587, 25, 2525])
    assert.deepEqual([at(port).secure, at(port).requireTLS], [false, true], String(port));
  for (const o of [at(465), at(587), at(1, "127.0.0.1")])
    assert.equal(o.tls.rejectUnauthorized, true);
  assert.equal(at(2525, "127.0.0.1").requireTLS, false, "nothing leaves this machine");
});

test("a mailbox is tried by signing in and leaving again, without an email", async () => {
  const s = await server();
  await verifySmtp(box("a", s.port));
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(
    s.said.map((line) => line.split(" ")[0]),
    ["EHLO", "AUTH", "QUIT"],
  );
  await s.close();
  await assert.rejects(verifySmtp(box("a", s.port)), { command: "CONN" }); // nobody is there any more

  const refusing = await server({ hangUpAt: "AUTH" });
  await assert.rejects(verifySmtp(box("a", refusing.port)));
  await refusing.close();
  const silent = createServer(() => {});
  await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
  const { port } = silent.address() as { port: number };
  await assert.rejects(verifySmtp(box("a", port), 100), { code: "ETIMEDOUT" });
  silent.close();
});

test("an error says whether the mailbox had signed in", async () => {
  for (const [hangUpAt, signedIn] of [
    ["AUTH", undefined],
    ["RCPT", true],
  ] as const) {
    const s = await server({ hangUpAt });
    assert.equal((await failure(sendSmtp(box("a", s.port), MAIL))).signedIn, signedIn, hangUpAt);
    await s.close();
  }
});

test("a server that offers no encryption is not sent the password", async () => {
  // 127.0.0.2 is this machine too, but not under a name the client makes an exception for.
  const s = await server({ host: "127.0.0.2" });
  try {
    const err = await failure(
      sendSmtp({ ...box("a", s.port), smtp: { host: "127.0.0.2", port: s.port } }, MAIL),
    );
    assert.match(err.message, /STARTTLS|TLS/);
    assert.equal(err.mayHaveLeft, undefined);
    assert.ok(s.said.some((line) => line.startsWith("EHLO")));
    assert.equal(s.said.filter((line) => line.startsWith("AUTH")).length, 0);
  } finally {
    await s.close();
  }
});

test("a connection lost before the content is known to have sent nothing, one lost after is not", async () => {
  for (const hangUpAt of ["AUTH", "MAIL", "RCPT", "DATA"] as const) {
    const s = await server({ hangUpAt });
    const err = await failure(sendSmtp(box("a", s.port), MAIL));
    assert.equal(err.mayHaveLeft, undefined, hangUpAt);
    assert.equal(s.received.length, 0);
    await s.close();
  }
  for (const [how, taken] of [
    ["hangs up", (socket: Socket) => void socket.destroy()],
    ["never answers", () => {}],
  ] as const) {
    const s = await server({ taken });
    const err = await failure(sendSmtp(box("a", s.port), MAIL, 300));
    assert.equal(err.mayHaveLeft, true, how);
    assert.equal(s.received.length, 1);
    await s.close();
  }
  const refusing = await server({ taken: (socket) => void socket.write("554 5.6.0 No\r\n") });
  const err = await failure(sendSmtp(box("a", refusing.port), MAIL));
  assert.deepEqual([err.mayHaveLeft, err.responseCode], [undefined, 554], "a clear no");
  await refusing.close();
});

test("a server gets minutes to confirm, and a tick still has the time for it", () => {
  assert.ok(smtpOptions({ smtp: { host: "x", port: 465 } }).socketTimeout >= 180_000);
  // Reading mail may take three minutes before, and sending two more before the last email starts.
  assert.ok(MAX_SEND_MS + 180_000 + 120_000 <= 600_000);
});

test("an email the server took without confirming is never sent again, and a person is told", async () => {
  const s = await server({ taken: () => {} });
  try {
    const p = await person();
    const e = await draft(p);
    const waiting = await draft(await person());
    const send = (now = new Date()) =>
      sendDue(settings(), {
        transport: (b, m) => sendSmtp(b, m, 300),
        mailboxes: [box("a", s.port)],
        now,
      });
    assert.equal((await send()).failed, 1);
    const lost = await email(e);
    assert.equal(lost.status, "failed");
    assert.ok(lost.sent_at, "it may have arrived");
    assert.equal(neverLeft(lost), false);
    assert.match(lost.error!, /may have arrived.+a person must check/);
    assert.deepEqual(
      [lost.attempts, lost.transport, lost.from_addr],
      [1, "smtp", box("a").address],
    );
    await assert.rejects(reopenFailed(e.id), /may have arrived/);

    // Under the identifier the server has it by, so that a bounce or an answer finds it.
    assert.match(s.received[0], new RegExp(`^Message-ID: ${lost.message_id}$`, "im"));
    assert.equal((await emails.findByMessageId(lost.message_id!))!.id, e.id);

    const contact = await contactOf(p);
    assert.deepEqual([contact.status, contact.sequence_step], ["in_sequence", 1]);
    const since = new Date(Date.now() - DAY);
    assert.equal((await emails.mailboxUsage(box("a").address, since)).sent, 1);
    const [event, ...more] = await listEvents({ types: ["email.failed"] });
    assert.equal(more.length, 0);
    assert.match(event.summary, /did not confirm.+not sent again/);

    // The mailbox rests, so the next email does not end the same way in the same turn, nor in the next.
    assert.equal(s.received.length, 1);
    await send();
    assert.equal(s.received.length, 1);
    assert.equal((await email(waiting)).status, "approved");

    // It did not arrive after all: the notice counts for this email.
    await emails.markBounced(e.id);
    assert.equal((await email(e)).status, "bounced");
  } finally {
    await s.close();
  }
});

test("a server that confirms late has its email counted as sent, once", async () => {
  const s = await server({
    taken: (socket) => void setTimeout(() => socket.write("250 ok\r\n"), 400),
  });
  try {
    const e = await draft(await person());
    const o = { transport: sendSmtp, mailboxes: [box("a", s.port)] };
    assert.equal((await sendDue(settings(), o)).sent, 1);
    assert.equal((await sendDue(settings(), o)).sent, 0);
    assert.equal((await email(e)).status, "sent");
    assert.equal(s.received.length, 1);
  } finally {
    await s.close();
  }
});

test("a connection lost before the content leaves the email as it was, for the mailbox's next try", async () => {
  const s = await server({ hangUpAt: "RCPT" });
  try {
    const e = await draft(await person());
    const r = await sendDue(settings(), { transport: sendSmtp, mailboxes: [box("a", s.port)] });
    assert.equal(r.failed, 1);
    const back = await email(e);
    assert.deepEqual(
      [back.status, back.attempts, back.message_id, back.from_addr, back.sent_at],
      ["approved", 0, null, null, null],
    );
    assert.equal((await q(`select 1 from growth.events where type = 'email.failed'`)).length, 0);
  } finally {
    await s.close();
  }
});
