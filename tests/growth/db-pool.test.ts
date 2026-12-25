import assert from "node:assert/strict";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { after, before, test } from "node:test";
import { Client } from "pg";
import { db, getPool } from "@/lib/server/db";
import { TEST_DB } from "./helpers";

/* The app's one pool against a real Postgres, reached through a relay that can stop answering or drop its
   connections. Nothing but the empty schema is written to the database. */

const sockets = new Set<Socket>();
let silent = false;
/** How long the database takes to answer a new connection, as one does that has to wake up first. */
let wakesIn = 0;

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
  setTimeout(() => client.pipe(upstream).pipe(client), wakesIn);
});

/** The connections stay open, but nothing the database says gets through any more. */
const freeze = () => {
  for (const socket of sockets) {
    socket.unpipe();
    socket.pause();
  }
};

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
  assert.ok(waited >= 9000 && waited < 13_000, `waited ${waited} ms`);
});

test("a database that takes seven seconds to accept a connection is waited for", async () => {
  wakesIn = 7000;
  try {
    assert.equal((await getPool().query("select 1 as n")).rows[0].n, 1);
  } finally {
    wakesIn = 0;
  }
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

test("a caller who finds the pool busy for too long is refused, and the pool carries on", async () => {
  const busy = await Promise.all(Array.from({ length: 5 }, () => getPool().connect()));
  const started = Date.now();
  try {
    await assert.rejects(getPool().query("select 1"), /timeout exceeded when trying to connect/);
  } finally {
    for (const client of busy) client.release();
  }
  const waited = Date.now() - started;
  assert.ok(waited >= 9000 && waited < 13_000, `waited ${waited} ms`);
  assert.equal((await getPool().query("select 1 as n")).rows[0].n, 1);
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

/* The next two come before anything that brings the schema up to date: db() remembers a success. A visitor's request
   waits for that first run, and the platform ends it after 60 seconds. */

/** Holds the lock of the website's migrations, as another instance would, while `fn` runs. */
async function withMigrationsLocked(fn: () => Promise<void>) {
  const other = new Client({ connectionString: TEST_DB });
  await other.connect();
  try {
    await other.query("select pg_advisory_lock(7204118)");
    await fn();
  } finally {
    await other.end();
  }
}

test("the website does not wait long for another instance's migrations, and tries again", async () => {
  await withMigrationsLocked(async () => {
    const started = Date.now();
    await assert.rejects(db(), /statement timeout/);
    const waited = Date.now() - started;
    assert.ok(waited >= 14_000 && waited < 20_000, `waited ${waited} ms`);
  });
});

test("a database that stalls during the website's migrations fails the call in time", async (t) => {
  t.mock.method(console, "error", () => {});
  await withMigrationsLocked(async () => {
    const started = Date.now();
    const call = assert.rejects(db(), /Query read timeout/);
    await new Promise((done) => setTimeout(done, 1000));
    freeze();
    await call;
    const waited = Date.now() - started;
    assert.ok(waited < 30_000, `waited ${waited} ms`);
  });
  dropAll();
  const { rows } = await (await db()).query("select count(*)::int as n from schema_migrations");
  assert.ok(rows[0].n > 0, "the next call brought the schema up to date");
});

test("a query of the website that takes too long is given up, and the next one is answered", async () => {
  const pool = await db();
  const started = Date.now();
  await assert.rejects(pool.query("select pg_sleep(20)"), /Query read timeout/);
  const waited = Date.now() - started;
  assert.ok(waited >= 14_000 && waited < 19_000, `waited ${waited} ms`);
  assert.equal((await pool.query("select 1 as n")).rows[0].n, 1);
});

/** Transactions through growth/db.ts, on a pool that holds no connection from before. */
async function transactions() {
  const { tx, ensureSchema } = await import("@/lib/server/growth/db");
  await ensureSchema();
  return tx;
}

test("a connection that drops in the middle of a transaction fails that transaction and nothing else", async (t) => {
  t.mock.method(console, "error", () => {});
  const tx = await transactions();
  await assert.rejects(
    tx(async (client) => {
      await client.query("select 1");
      dropAll();
      // The connection is idle inside the transaction when the link breaks: no query is there to carry the error.
      await new Promise((done) => setTimeout(done, 200));
      await client.query("select 2");
    }),
  );
  assert.equal(await tx(async (c) => (await c.query("select 3 as n")).rows[0].n), 3);
});

test("a statement that takes too long is ended by the server, and the limit does not stay on the connection", async () => {
  const tx = await transactions();
  const pid = "select pg_backend_pid() as pid";
  let slow = 0;
  await assert.rejects(
    tx(
      async (client) => {
        slow = (await client.query(pid)).rows[0].pid;
        await client.query("select pg_sleep(5)");
      },
      { timeoutMs: 200 },
    ),
    /statement timeout/,
  );
  const next = await getPool().connect();
  try {
    assert.equal((await next.query(pid)).rows[0].pid, slow, "the connection still works");
    assert.equal((await next.query("show statement_timeout")).rows[0].statement_timeout, "0");
  } finally {
    next.release();
  }
  await tx((client) => client.query("select pg_sleep(0.5)"));
});

test("a database that stalls in a transaction costs one connection, not the next caller", async (t) => {
  t.mock.method(console, "error", () => {});
  const tx = await transactions();
  const started = Date.now();
  await assert.rejects(
    tx(
      async (client) => {
        await client.query("select 1");
        freeze();
        await client.query("select 2");
      },
      { timeoutMs: 100 },
    ),
    /timeout/i,
  );
  const waited = Date.now() - started;
  assert.ok(waited < 8000, `the rollback was not waited for as well (${waited} ms)`);
  dropAll();
  assert.equal(await tx(async (c) => (await c.query("select 4 as n")).rows[0].n), 4);
});

test("an ordinary failure rolls back and gives the connection back", async () => {
  const tx = await transactions();
  const before = getPool().totalCount;
  for (let i = 0; i < 8; i++) {
    await assert.rejects(
      tx(async () => {
        throw new Error("refused");
      }),
      /refused/,
    );
  }
  assert.ok(getPool().totalCount <= Math.max(before, 1));
});
