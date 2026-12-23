import assert from "node:assert/strict";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { getPool } from "@/lib/server/db";
import { TEST_DB } from "./helpers";

/* The app's one pool against a real Postgres, reached through a relay that can stop answering or drop its
   connections. Nothing is written to the database. */

const sockets = new Set<Socket>();
let silent = false;

const relay = createServer((client) => {
  sockets.add(client);
  client.on("error", () => {});
  // A silent database takes the connection and then says nothing.
  if (silent) return;
  const target = new URL(TEST_DB);
  const upstream = connect(Number(target.port || 5432), target.hostname);
  sockets.add(upstream);
  upstream.on("error", () => client.destroy());
  client.on("close", () => upstream.destroy());
  client.pipe(upstream).pipe(client);
});

const dropAll = () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
};

before(async () => {
  assert.ok(TEST_DB, "set TEST_DATABASE_URL");
  await new Promise<void>((done) => relay.listen(0, "127.0.0.1", done));
  const url = new URL(TEST_DB);
  url.hostname = "127.0.0.1";
  url.port = String((relay.address() as AddressInfo).port);
  process.env.DATABASE_URL = url.href;
});

after(async () => {
  await getPool().end();
  dropAll();
  relay.close();
});

test("a database that does not answer fails the query after a few seconds", async () => {
  silent = true;
  const started = Date.now();
  try {
    await assert.rejects(getPool().query("select 1"), /timeout/i);
  } finally {
    silent = false;
    dropAll();
  }
  const waited = Date.now() - started;
  assert.ok(waited >= 4000 && waited < 9000, `waited ${waited} ms`);
});

test("a query waiting for a busy pool is not timed out", async () => {
  const busy = await Promise.all(Array.from({ length: 5 }, () => getPool().connect()));
  let outcome = "waiting";
  const sixth = getPool()
    .query("select 1 as n")
    .then(
      (result) => {
        outcome = "answered";
        return result.rows[0].n;
      },
      (err: Error) => {
        outcome = err.message;
      },
    );
  await new Promise((done) => setTimeout(done, 6000));
  assert.equal(outcome, "waiting");
  for (const client of busy) client.release();
  assert.equal(await sixth, 1);
});

test("a dropped idle connection is logged without the password, and the pool carries on", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  await getPool().query("select 1");
  assert.ok(getPool().idleCount > 0);
  dropAll();
  await new Promise((done) => setTimeout(done, 200));
  assert.ok(log.mock.callCount() > 0, "the error was logged");
  const logged = log.mock.calls.map((call) => call.arguments.join(" ")).join("\n");
  assert.match(logged, /^Database: an idle connection failed: /);
  const { password } = new URL(TEST_DB);
  assert.ok(!password || !logged.includes(`:${password}@`));
  assert.ok(log.mock.calls.every((call) => call.arguments.every((a) => typeof a === "string")));
  assert.equal((await getPool().query("select 2 as n")).rows[0].n, 2);
});
