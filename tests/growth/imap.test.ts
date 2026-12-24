import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import { test, type TestContext } from "node:test";
import { fetchNew, toRawMail, type Cursor } from "@/lib/server/growth/mail/imap";
import { optsOut, rawKind } from "@/lib/growth/inbound";
import type { Mailbox } from "@/lib/server/growth/mail/mailboxes";

/* Reading a mailbox over a real connection: the client the system uses, against a small mail server on this machine
   that knows the commands the client sends and nothing more. */

interface Stored {
  uid: number;
  source: string;
  /** When the server received it. */
  at?: Date;
  /** The server lists the message and does not hand it over. */
  withheld?: boolean;
}

interface Inbox {
  uidValidity: number;
  messages: Stored[];
  password: string;
  /** Closes the connection after this many messages of a fetch. */
  dropAfter?: number;
  /** Closes the connection when it is asked to search. */
  dropOnSearch?: boolean;
  junk?: number;
  commands: string[];
}

const imapDate = (d: Date) => {
  const [, day, month, year, time] = d.toUTCString().split(" ");
  return `${day}-${month}-${year} ${time} +0000`;
};
const DAY = 86_400_000;

/** Whether a UID is in a set such as "3:*" or "4,7". The star is the last message, as the standard has it. */
function inSet(set: string, uid: number, last: number) {
  return set.split(",").some((part) => {
    const [a, b = a] = part.split(":").map((x) => (x === "*" ? last : Number(x)));
    return uid >= Math.min(a, b) && uid <= Math.max(a, b);
  });
}

function answer(socket: Socket, inbox: Inbox, line: string) {
  const [tag, ...rest] = line.split(" ");
  const command = rest.join(" ");
  const verb = (/^UID/i.test(command) ? rest.slice(0, 2).join(" ") : rest[0]).toUpperCase();
  inbox.commands.push(command);
  const last = inbox.messages.at(-1)?.uid ?? 0;
  const say = (s: string) => socket.write(`* ${s}\r\n`);
  const ok = (s = "done") => socket.write(`${tag} OK ${s}\r\n`);
  switch (verb) {
    case "CAPABILITY":
      say("CAPABILITY IMAP4rev1");
      return ok();
    case "LOGIN":
      return command.includes(inbox.password)
        ? ok()
        : socket.write(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
    case "LIST":
    case "LSUB":
      if (!/""$/.test(command)) {
        say('LIST (\\HasNoChildren) "/" INBOX');
        if (inbox.junk) say('LIST (\\HasNoChildren \\Junk) "/" Spam');
      } else say('LIST (\\Noselect) "/" ""');
      return ok();
    case "STATUS":
      say(`STATUS Spam (UIDNEXT ${inbox.junk})`);
      return ok();
    case "SELECT":
      say("FLAGS (\\Seen)");
      say(`${inbox.messages.length} EXISTS`);
      say(`OK [UIDVALIDITY ${inbox.uidValidity}] ok`);
      say(`OK [UIDNEXT ${last + 1}] ok`);
      return ok("[READ-WRITE] done");
    case "UID SEARCH": {
      if (inbox.dropOnSearch) return socket.destroy();
      const since = /SINCE (\S+)/i.exec(command)?.[1].replaceAll('"', "");
      const set = /(?:UID )([\d:,*]+)\s*$/i.exec(command.slice(10))?.[1];
      const found = inbox.messages.filter((m) =>
        since
          ? (m.at ?? new Date()).getTime() >= Date.parse(`${since} UTC`)
          : inSet(set!, m.uid, last),
      );
      say(`SEARCH ${found.map((m) => m.uid).join(" ")}`.trim());
      return ok();
    }
    case "UID FETCH": {
      const max = Number(/<0\.(\d+)>/.exec(command)?.[1]);
      const asked = inbox.messages.filter((m) => inSet(rest[2], m.uid, last));
      for (const [i, m] of asked.entries()) {
        if (i === inbox.dropAfter) return socket.destroy();
        if (m.withheld) continue;
        const source = Buffer.from(m.source).subarray(0, max);
        socket.write(
          `* ${inbox.messages.indexOf(m) + 1} FETCH (UID ${m.uid} INTERNALDATE "${imapDate(m.at ?? new Date())}" BODY[]<0> {${source.length}}\r\n`,
        );
        socket.write(source);
        socket.write(")\r\n");
      }
      return ok();
    }
    case "LOGOUT":
      say("BYE");
      ok();
      return socket.end();
    default:
      return socket.write(`${tag} BAD unknown\r\n`);
  }
}

/** Starts a server with an inbox and returns the inbox, to change between reads, and the way to read it. */
async function serve(t: TestContext, over: Partial<Inbox> = {}) {
  const inbox: Inbox = {
    uidValidity: 1,
    messages: [],
    password: "right-password",
    commands: [],
    ...over,
  };
  const server = createServer((socket) => {
    let buffer = "";
    socket.on("error", () => {});
    socket.write("* OK ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\r\n");
      buffer = lines.pop()!;
      for (const line of lines) if (!socket.destroyed) answer(socket, inbox, line);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const box: Mailbox = {
    address: "a@outreach.example",
    name: "Test Sender",
    user: "a@outreach.example",
    pass: "right-password",
    smtp: { host: "127.0.0.1", port: 1 },
    imap: { host: "127.0.0.1", port: (server.address() as { port: number }).port },
  };
  return {
    inbox,
    box,
    read: (cursor: Cursor | null, limit?: number) => fetchNew(box, cursor, limit),
  };
}

const message = (n: number, body = `Message ${n}`, headers = "") =>
  `From: Test <test${n}@company.example>\r\nMessage-ID: <m${n}@company.example>\r\nSubject: Hi\r\n${headers}\r\n${body}\r\n`;
const messages = (...uids: number[]): Stored[] =>
  uids.map((uid) => ({ uid, source: message(uid) }));
const uids = (r: { mails: { uid?: number }[] }) => r.mails.map((m) => m.uid);
const at = (lastUid: number, uidValidity = "1", days = 0): Cursor => ({
  uidValidity,
  lastUid,
  at: new Date(Date.now() - days * DAY).toISOString(),
});

test("the first read takes nothing and notes where the inbox ends", async (t) => {
  const { inbox, read } = await serve(t, { messages: messages(3, 7) });
  const first = await read(null);
  assert.deepEqual([first.mails, first.cursor.lastUid, first.more], [[], 7, undefined]);
  assert.ok(!inbox.commands.some((c) => /FETCH/.test(c)));
  inbox.messages.push(...messages(9));
  const second = await read(first.cursor);
  assert.deepEqual([uids(second), second.cursor.lastUid], [[9], 9]);
  assert.equal(second.mails[0].text.trim(), "Message 9");
  assert.deepEqual((await read(second.cursor)).mails, []);
});

test("a full inbox comes in batches, whatever gaps deleted mail has left", async (t) => {
  const { read } = await serve(t, { messages: messages(2, 5000, 5001, 90_000, 90_001) });
  const got: unknown[] = [];
  let cursor = at(1);
  for (;;) {
    const r = await read(cursor, 2);
    got.push(uids(r));
    cursor = r.cursor;
    if (!r.more) break;
  }
  assert.deepEqual(got, [[2, 5000], [5001, 90_000], [90_001]]);
  assert.equal(cursor.lastUid, 90_001);
});

test("a renumbered inbox is read again from the day before the last read, so nothing in between is lost", async (t) => {
  const { read } = await serve(t, {
    uidValidity: 2,
    messages: [
      { uid: 1, source: message(1), at: new Date(Date.now() - 9 * DAY) },
      { uid: 2, source: message(2), at: new Date(Date.now() - DAY) },
      { uid: 3, source: message(3), at: new Date() },
    ],
  });
  // Message 2 is from the day before the last read by our clock, and may be from after it by the server's.
  const r = await read(at(700));
  assert.deepEqual([uids(r), r.cursor.uidValidity, r.cursor.lastUid], [[2, 3], "2", 3]);
  // A cursor from before the time was kept cannot tell, and starts at the end.
  const old = await read({ uidValidity: "1", lastUid: 700 });
  assert.deepEqual([uids(old), old.cursor.lastUid], [[], 3]);
});

test("a connection that breaks halfway fails the whole read, so the cursor stays", async (t) => {
  const { inbox, read } = await serve(t, { messages: messages(1, 2, 3), dropAfter: 1 });
  await assert.rejects(read(at(0)));
  delete inbox.dropAfter;
  inbox.dropOnSearch = true;
  await assert.rejects(read(at(0)));
  inbox.dropOnSearch = false;
  assert.deepEqual(uids(await read(at(0))), [1, 2, 3]);
});

test("a wrong password is named as the reason, without the password", async (t) => {
  const { box } = await serve(t);
  await assert.rejects(fetchNew({ ...box, pass: "wrong-password" }, null), (err: Error) => {
    assert.match(err.message, /refused the sign-in: .*Invalid credentials/);
    assert.doesNotMatch(err.message, /wrong-password/);
    return true;
  });
});

test("a message over the size limit is read from its start", async (t) => {
  const huge = message(1, `Please remove me.\r\n\r\n${"> an old line\r\n".repeat(60_000)}`);
  assert.ok(huge.length > 800_000);
  const { read } = await serve(t, { messages: [{ uid: 1, source: huge }, ...messages(2)] });
  const r = await read(at(0));
  assert.deepEqual(uids(r), [1, 2]);
  assert.ok(r.mails[0].text.length <= 40_000);
  assert.equal(optsOut(r.mails[0]), true);
});

test("a message that cannot be read is named, and the ones after it still come", async (t) => {
  t.mock.method(console, "error", () => {});
  const { read } = await serve(t, {
    messages: [
      { uid: 1, source: `${"X-Long: y\r\n".repeat(35_000)}\r\nHi` },
      { uid: 2, source: "", withheld: true },
      ...messages(3),
    ],
  });
  const r = await read(at(0));
  assert.deepEqual([uids(r), r.unreadable, r.cursor.lastUid], [[3], [1, 2], 3]);
});

test("a message that names no sender is listed for a person, not dropped", async (t) => {
  const { read } = await serve(t, {
    messages: [
      { uid: 1, source: "Subject: Undelivered\r\nMessage-ID: <x@mx.example>\r\n\r\nunsubscribe" },
      ...messages(2),
    ],
  });
  const r = await read(at(0));
  assert.deepEqual([uids(r), r.unreadable, r.cursor.lastUid], [[2], [1], 2]);
});

test("the address somebody asks to be answered at is passed on, without its name", async () => {
  const to = "a@outreach.example";
  const m = await toRawMail(message(1, "x", "Reply-To: Test <Other@Elsewhere.example>\r\n"), to);
  assert.equal(m!.replyTo, "other@elsewhere.example");
  assert.equal((await toRawMail(message(2), to))!.replyTo, undefined);
});

test("the spam folder is looked up, not read", async (t) => {
  const { inbox, read } = await serve(t, { messages: messages(1), junk: 12 });
  assert.deepEqual((await read(at(0))).junk, { path: "Spam", uidNext: 12 });
  assert.ok(!inbox.commands.some((c) => /^SELECT .*Spam/i.test(c)));
});

test("a message arrived when our server says so, whatever its Date header claims", async (t) => {
  const received = new Date("2026-12-23T10:00:00Z");
  const { read } = await serve(t, {
    messages: [
      {
        uid: 1,
        at: received,
        source: message(1, "a", "Date: Wed, 01 Jan 2020 10:00:00 +0000\r\n"),
      },
      {
        uid: 2,
        at: received,
        source: message(2, "a", "Date: Fri, 01 Jan 2100 10:00:00 +0000\r\n"),
      },
    ],
  });
  const r = await read(at(0));
  assert.deepEqual(
    r.mails.map((m) => m.date.getTime()),
    [received.getTime(), received.getTime()],
  );
  // Without a time from the server the header is used, but not one from the future.
  const future = message(3, "a", "Date: Fri, 01 Jan 2100 10:00:00 +0000\r\n");
  assert.ok((await toRawMail(future, "a@outreach.example"))!.date.getTime() <= Date.now());
});

test("an empty text part does not hide what the HTML part says", async () => {
  const parts = (text: string, html: string) =>
    [
      "From: test@company.example",
      'Content-Type: multipart/alternative; boundary="b"',
      "",
      "--b",
      "Content-Type: text/plain; charset=utf-8",
      "",
      text,
      "--b",
      "Content-Type: text/html; charset=utf-8",
      "",
      html,
      "--b--",
      "",
    ].join("\r\n");
  const html =
    "<p>Please remove me</p><blockquote>Hello, here is an earlier email</blockquote><p>later</p>";
  for (const blank of ["", " ", "\u00a0\r\n\u200b"]) {
    const m = (await toRawMail(parts(blank, html), "a@outreach.example"))!;
    assert.equal(rawKind(m), "unsubscribe", JSON.stringify(blank));
    assert.match(m.text, /> Hello, here is an earlier email/);
  }
  const full = (await toRawMail(parts("Tell me more.", html), "a@outreach.example"))!;
  assert.equal(full.text.trim(), "Tell me more.");
  const long = (await toRawMail(
    parts("", `<p>${"word ".repeat(60_000)}</p>`),
    "a@outreach.example",
  ))!;
  assert.ok(long.text.length <= 40_000);
});

test("the cells of a table in an email without a text part stay apart", async () => {
  const table = "<table><tr><td>Test Person</td><td>acme.example</td><td>Imprint</td></tr></table>";
  const read = async (type: string, body: string) =>
    (await toRawMail(
      `From: test@private.example\r\nContent-Type: ${type}\r\n\r\n${body}`,
      "a@outreach.example",
    ))!.text;
  const text = await read("text/html; charset=utf-8", `<p>No, thank you.</p>${table}`);
  assert.match(text, /^No, thank you\.\s+Test Person acme\.example Imprint\s*$/);
  // A text part of their own is what they wrote, whatever the HTML part says.
  const both = `--b\r\nContent-Type: text/plain\r\n\r\nMy words.\r\n--b\r\nContent-Type: text/html\r\n\r\n${table}\r\n--b--\r\n`;
  assert.equal((await read('multipart/alternative; boundary="b"', both)).trim(), "My words.");
});

test("the message a failure notice returns, and the marks of a newsletter, are kept", async () => {
  const to = "a@outreach.example";
  const notice = [
    "From: mailer-daemon@mx.example",
    'Content-Type: multipart/report; report-type=delivery-status; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Failed.",
    "--b",
    "Content-Type: message/rfc822",
    "",
    "Message-ID:",
    " <sent@outreach.example>",
    "",
    "the text of our email",
    "--b--",
    "",
  ].join("\r\n");
  assert.equal((await toRawMail(notice, to))!.returned, "Message-ID: <sent@outreach.example>");
  const list = (await toRawMail(message(1, "x", "List-Unsubscribe: <https://a.example>\r\n"), to))!;
  assert.equal(list.headers["list-unsubscribe"], "<https://a.example>");
  assert.equal(await toRawMail("Subject: no sender\r\n\r\nx", to), null);
});
