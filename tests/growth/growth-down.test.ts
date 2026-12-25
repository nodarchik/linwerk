import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { Client } from "pg";
import { parseView } from "@/lib/admin/view";
import { resetDatabase, TEST_DB } from "./helpers";

/* The growth system's tables cannot be made, the website's can. A file of its own: ensureSchema() must never have
   succeeded in this process. What people sent through the website still has to be read, answered and erased. */

/** A connection that is not the app's. */
let other: Client;

before(async () => {
  await resetDatabase();
  other = new Client({ connectionString: TEST_DB });
  await other.connect();
  // A table that is not ours stands where the first step of the growth system wants to make its own.
  await other.query("create schema growth; create table growth.companies (x int)");
});

after(async () => {
  await other.end();
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});

const send = async (email: string) => {
  const { addMessage } = await import("@/lib/server/messages");
  return addMessage({
    name: "Visitor",
    email,
    topic: "request",
    details: [["Role or stack", "Backend"]],
    message: "",
  });
};

/** What the server log is told, in place of the log itself. */
const logged = (t: TestContext) => {
  const lines: string[] = [];
  t.mock.method(console, "error", (...said: unknown[]) => lines.push(said.join(" ")));
  return lines;
};

test("the frame stays up without the growth system's tables, and says what waits on the website", async (t) => {
  const lines = logged(t);
  const { ensureSchema } = await import("@/lib/server/growth/db");
  await assert.rejects(ensureSchema(), /"companies" already exists/);
  const { panelState } = await import("@/lib/server/growth/admin/shell");
  await send("first@visitor.example");
  const state = await panelState();
  assert.deepEqual([state.database, state.growth], ["ok", "down"]);
  assert.deepEqual(state.waiting, { messages: 1 });
  assert.match(lines.join("\n"), /growth system's data could not be read/);
});

test("the frame waits five seconds at most for a growth migration that waits itself", async (t) => {
  logged(t);
  const { panelState } = await import("@/lib/server/growth/admin/shell");
  await other.query("select pg_advisory_lock(hashtext('linwerk.growth.migrate'))");
  try {
    const start = Date.now();
    const state = await panelState();
    assert.deepEqual([state.database, state.growth], ["ok", "down"]);
    const took = Date.now() - start;
    assert.ok(took > 4_000 && took < 8_000, `${took} ms`);
  } finally {
    await other.query("select pg_advisory_unlock_all()");
  }
});

test("messages are read, searched, marked, exported and erased without the growth system's tables", async () => {
  const { findMessages, markMessage, removeMessage, MESSAGE_FILTERS } =
    await import("@/lib/server/growth/admin/messages");
  const { allFrom, countUnread, eraseAllFrom } = await import("@/lib/server/messages");
  const find = (params: Record<string, string> = {}, q = "") =>
    findMessages(parseView(params, { filters: MESSAGE_FILTERS }), q);
  const second = await send("second@visitor.example");
  await send("Second@visitor.example");

  const all = await find();
  assert.deepEqual([all.total, all.unread, all.topics], [3, 3, ["request"]]);
  assert.deepEqual(all.rows[0].details, [["Role or stack", "Backend"]]);
  assert.equal((await find({}, "second@")).total, 2);
  assert.equal(await markMessage(second, true), "Marked as read");
  assert.equal((await find({ view: "unread" })).total, 2);
  assert.equal((await allFrom("second@visitor.example")).length, 2);
  assert.equal(await removeMessage(second), "Message deleted");
  await assert.rejects(removeMessage(second), /deleted already/);
  await eraseAllFrom("second@visitor.example");
  assert.equal(await countUnread(), 1);
});

test("the activity log is written and read without the growth system's tables", async () => {
  const { readLog, record } = await import("@/lib/server/admin-log");
  await record("exported a person's data", "abcd1234");
  const { entries, total } = await readLog();
  assert.deepEqual([entries[0].event, total], ["exported a person's data", 1]);
});

test("without the database itself the frame says so", async (t) => {
  logged(t);
  const { panelState } = await import("@/lib/server/growth/admin/shell");
  const { getPool } = await import("@/lib/server/db");
  // The app keeps one pool, so its connections are refused here, as by a server that is not there.
  t.mock.method(getPool(), "query", () =>
    Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })),
  );
  const state = await panelState();
  assert.deepEqual([state.database, state.growth, state.waiting], ["down", "down", {}]);
});
