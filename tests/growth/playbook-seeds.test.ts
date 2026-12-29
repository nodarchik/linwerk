import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { AGENT_IDS, type AgentId, type Playbook } from "@/lib/growth/types";
import { resetDatabase } from "./helpers";

/* The starting text of each agent's playbook: the first one, and what becomes of an old one after an update. */

before(resetDatabase);
after(async () => {
  const { getPool } = await import("@/lib/server/db");
  await getPool().end();
});
beforeEach(async () => {
  const { q } = await db();
  await q("truncate growth.playbooks, growth.events restart identity cascade");
});

const db = () => import("@/lib/server/growth/db");
const store = () => import("@/lib/server/growth/store/learning");
const seed = async () =>
  (await import("@/lib/server/growth/agents/registry")).ensureSeedPlaybooks();
const former = async (agent: AgentId) =>
  (await import("@/lib/server/growth/agents/former-playbooks")).FORMER_PLAYBOOKS[agent] ?? [];
const present = async (agent: AgentId): Promise<string> =>
  (await import(`@/lib/server/growth/agents/${agent}`)).seedPlaybook;

const rows = async (agent?: AgentId) =>
  (await (await store()).listPlaybooks(agent)).sort((a, b) => a.id - b.id);
const brief = (p: Playbook) => [p.version, p.status, p.created_by];
const events = async () =>
  (await db()).q("select type, summary, ref_type, ref_id from growth.events order by id");

/** What the new version says. It has to be true whatever a person or the coach had added before (see below). */
const RENEWED =
  "The software was updated, and with it the starting text. The version that was in force until then was still the old starting text, word for word, so the new one took its place.";

/** A database as the older code left it: every agent has version 1, the outreach agent the former text. */
async function olderDatabase(outreach?: string) {
  const { addFirstPlaybook } = await store();
  const old = outreach ?? (await former("outreach")).at(-1)!;
  for (const agent of AGENT_IDS)
    assert.ok(await addFirstPlaybook(agent, agent === "outreach" ? old : await present(agent)));
  return old.trim();
}

test("a playbook that still is a former starting text gets the present one as its next version", async () => {
  const old = await olderDatabase();
  const others = (await rows()).filter((p) => p.agent !== "outreach");

  // Nobody got a first playbook, which is what the report of the tick tells.
  assert.deepEqual(await seed(), []);

  const [one, two, ...more] = await rows("outreach");
  assert.deepEqual(more, []);
  assert.deepEqual(brief(one), [1, "retired", "seed"]);
  assert.equal(one.body, old);
  assert.deepEqual(brief(two), [2, "active", "seed"]);
  assert.equal(two.body, (await present("outreach")).trim());
  assert.equal(two.change_note, RENEWED);
  assert.equal((await (await store()).activePlaybook("outreach"))?.id, two.id);
  assert.deepEqual(await events(), [
    {
      type: "playbook.renewed",
      summary: "Replaced by the new starting text: Outreach playbook version 2",
      ref_type: "playbook",
      ref_id: two.id,
    },
  ]);
  assert.deepEqual(
    (await rows()).filter((p) => p.agent !== "outreach"),
    others,
    "the other agents are untouched",
  );
});

test("a second run changes nothing, and neither do several at once", async () => {
  await olderDatabase();
  await Promise.all([seed(), seed(), seed()]);
  const after = await rows();
  assert.equal(after.filter((p) => p.agent === "outreach").length, 2);
  assert.equal((await events()).length, 1);

  assert.deepEqual(await seed(), []);
  assert.deepEqual(await rows(), after);
  assert.equal((await events()).length, 1);
});

test("a playbook that differs from the former text by one character is not touched", async () => {
  const old = (await former("outreach")).at(-1)!.trim();
  for (const changed of [`${old}.`, old.replace("Rotate", "rotate"), old.replace("\n", "\n\n")]) {
    await (await db()).q("truncate growth.playbooks restart identity cascade");
    await olderDatabase(changed);
    const before = await rows();
    assert.deepEqual(await seed(), []);
    assert.deepEqual(await rows(), before);
  }
  assert.deepEqual(await events(), []);
});

test("a former text that is no longer in force is left where it is", async () => {
  await olderDatabase();
  await (
    await store()
  ).addPlaybook({
    agent: "outreach",
    body: "Lead with their news.",
    change_note: "Edited by hand",
    created_by: "person",
    activate: true,
  });
  const before = await rows();
  await seed();
  assert.deepEqual(await rows(), before);
  assert.deepEqual(await events(), []);
});

test("a proposal that waits for a decision goes on waiting", async () => {
  await olderDatabase();
  const proposal = await (
    await store()
  ).addPlaybook({
    agent: "outreach",
    body: "Lead with their news.",
    change_note: "Three corrections said so",
    created_by: "coach",
    activate: false,
  });
  await seed();
  const all = await rows("outreach");
  assert.deepEqual(all.map(brief), [
    [1, "retired", "seed"],
    [2, "proposed", "coach"],
    [3, "active", "seed"],
  ]);
  assert.deepEqual(all[1], proposal);
});

test("a person who goes back to the former text after the update keeps it", async () => {
  await olderDatabase();
  await seed();
  const [one] = await rows("outreach");
  assert.ok(await (await store()).activatePlaybook(one.id));
  const before = await rows();
  await seed();
  assert.deepEqual(await rows(), before);
  assert.equal((await events()).length, 1);
});

test("after a person wrote a version and went back, the note says only what was checked", async () => {
  await olderDatabase();
  const { activatePlaybook, addPlaybook } = await store();
  await addPlaybook({
    agent: "outreach",
    body: "Lead with their news.",
    change_note: "Shorter",
    created_by: "person",
    activate: true,
  });
  const [one] = await rows("outreach");
  assert.ok(await activatePlaybook(one.id));
  await seed();
  const all = await rows("outreach");
  assert.deepEqual(all.map(brief), [
    [1, "retired", "seed"],
    [2, "retired", "person"],
    [3, "active", "seed"],
  ]);
  // Version 2 was changed by a person, so nothing may be said about "the version before".
  assert.equal(all[2].change_note, RENEWED);
  assert.doesNotMatch(all[2].change_note, /nobody|before this one/i);
});

test("a fresh database gets the present texts as first versions", async () => {
  assert.deepEqual(await seed(), [...AGENT_IDS]);
  const all = await rows();
  assert.equal(all.length, AGENT_IDS.length);
  for (const p of all) {
    assert.deepEqual(brief(p), [1, "active", "seed"], p.agent);
    assert.equal(p.body, (await present(p.agent)).trim(), p.agent);
    assert.equal(p.change_note, "First version");
  }
  assert.deepEqual(await events(), []);
  assert.deepEqual(await seed(), []);
  assert.deepEqual(await rows(), all);
});

/**
 * Fingerprints of the starting texts of each agent, oldest first; the last one is the text in force today.
 *
 * When the test below fails because you changed a starting text (seedPlaybook in agents/<agent>.ts):
 * 1. Copy the text as it was before your change, word for word, to the end of that agent's list in
 *    src/lib/server/growth/agents/former-playbooks.ts. Without it, databases that hold the old text keep it for ever.
 * 2. Add the new fingerprint, which the failure shows, to the end of the agent's list here. Never replace or remove one:
 *    those before it prove that the former texts are still word for word what databases hold.
 */
const STARTING_TEXTS: Record<AgentId, string[]> = {
  scout: ["eab252c7193e10c42d03b68c9a13dbef3a8787800ba32d07f9f1f02616b17b1f"],
  outreach: [
    "344878ecce269d7e0e257206a6591a6c63e26acd6030d2850f34f28001c82f98",
    "6d5505675a26c2b00ae7ce24d8e0eb08195ed506d42f7cf3a3b308d1ef0511cb",
  ],
  inbox: ["da7062342ec40d6903d079c2df5bf6785a93fd34405e7515a2e5ca0062184eea"],
  marketing: ["21e6f74718f488af11a46747ac250f5892c174d0526f58280ff7ff8380c5598b"],
  coach: ["d4fa2c6d48b50ef44d3e06fd80d5024fa290240e6b9e39f86f15cc5c8921b8bb"],
  chief: ["050d64ba502959552ef25fee99c95d083c82e54fc83e4dd26da2c93ee4c5aad4"],
};

test("a starting text that is changed joins the former ones", async () => {
  const fingerprint = (s: string) => createHash("sha256").update(s.trim()).digest("hex");
  for (const agent of AGENT_IDS)
    assert.deepEqual(
      [...(await former(agent)), await present(agent)].map(fingerprint),
      STARTING_TEXTS[agent],
      `${agent}: the starting text or a former one has changed. The comment above STARTING_TEXTS says what to do.`,
    );
});
