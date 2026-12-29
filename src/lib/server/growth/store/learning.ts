import "server-only";
import type { PoolClient } from "pg";
import type { AgentId, Experiment, Lesson, Playbook } from "@/lib/growth/types";
import { one, q, tx } from "../db";

// ---------------------------------------------------------------------------------------------------------------------
// Lessons: short rules the coach draws from results. Active lessons are part of every prompt of the agent they are for.

export async function addLesson(l: {
  agent: AgentId | "all";
  scope: string;
  lesson: string;
  evidence: string;
  confidence: number;
  status: Lesson["status"];
  run_id?: number | null;
}): Promise<Lesson> {
  const row = await one<Lesson>(
    `insert into growth.lessons (agent, scope, lesson, evidence, confidence, status, run_id)
     values ($1, $2, $3, $4, $5, $6, $7) returning *`,
    [
      l.agent,
      l.scope,
      l.lesson.trim(),
      l.evidence.trim(),
      Math.min(1, Math.max(0, l.confidence)),
      l.status,
      l.run_id ?? null,
    ],
  );
  return row!;
}

export function listLessons(o: { agent?: string; status?: Lesson["status"]; limit?: number } = {}) {
  return q<Lesson>(
    `select * from growth.lessons
     where ($1::text is null or agent = $1 or agent = 'all') and ($2::text is null or status = $2)
     order by case status when 'proposed' then 0 when 'active' then 1 else 2 end, confidence desc, id desc limit $3`,
    [o.agent ?? null, o.status ?? null, o.limit ?? 200],
  );
}

/** How many lessons reach an agent's prompt, so that it stays a fixed, readable size. */
export const LESSONS_IN_PROMPT = 20;

/** The lessons an agent works by, strongest first. Those beyond the limit are in force but never read. */
export function activeLessons(agent: AgentId, limit = LESSONS_IN_PROMPT) {
  return q<Lesson>(
    `select * from growth.lessons where status = 'active' and (agent = $1 or agent = 'all')
     order by confidence desc, id desc limit $2`,
    [agent, limit],
  );
}

export async function setLessonStatus(id: number, status: Lesson["status"]) {
  // Whatever a person or the coach does with a lesson answers a proposal to retire it.
  await q(
    `update growth.lessons set status = $2, retire_proposed = null, updated_at = now() where id = $1`,
    [id, status],
  );
}

/** Notes why a lesson in force should go; it stays in force until a person decides. False when it is not in force. */
export async function proposeRetire(id: number, reason: string): Promise<boolean> {
  const rows = await q(
    `update growth.lessons set retire_proposed = $2, updated_at = now()
     where id = $1 and status = 'active' returning id`,
    [id, reason.trim()],
  );
  return rows.length > 0;
}

/** A person's answer to a proposal to retire a lesson. False when it has been decided already. */
export async function decideRetire(id: number, accept: boolean): Promise<boolean> {
  const rows = await q(
    `update growth.lessons set status = case when $2::boolean then 'retired' else status end,
       retire_proposed = null, updated_at = now()
     where id = $1 and status = 'active' and retire_proposed is not null returning id`,
    [id, accept],
  );
  return rows.length > 0;
}

export async function editLesson(id: number, lesson: string) {
  await q(`update growth.lessons set lesson = $2, updated_at = now() where id = $1`, [
    id,
    lesson.trim(),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Playbooks: each agent's working method, versioned. One version is active; earlier ones are kept to go back to.

export function activePlaybook(agent: AgentId) {
  return one<Playbook>(
    `select * from growth.playbooks where agent = $1 and status = 'active' order by version desc limit 1`,
    [agent],
  );
}

export function listPlaybooks(agent?: string) {
  return q<Playbook>(
    `select * from growth.playbooks where ($1::text is null or agent = $1) order by agent, version desc`,
    [agent ?? null],
  );
}

/**
 * One writer per agent at a time, so that two versions never get the same number and never are in force together.
 */
const lockPlaybook = (client: PoolClient, agent: string) =>
  client.query(`select pg_advisory_xact_lock(hashtext($1))`, [`linwerk.growth.playbook.${agent}`]);

interface NewPlaybook {
  agent: AgentId;
  body: string;
  change_note: string;
  created_by: string;
  activate: boolean;
}

/** Stores the next version. The caller holds the lock of the agent's playbook. */
async function insertVersion(client: PoolClient, p: NewPlaybook): Promise<Playbook> {
  const { rows: v } = await client.query<{ next: number }>(
    `select coalesce(max(version), 0) + 1 as next from growth.playbooks where agent = $1`,
    [p.agent],
  );
  if (p.activate) {
    await client.query(
      `update growth.playbooks set status = 'retired' where agent = $1 and status = 'active'`,
      [p.agent],
    );
  }
  const { rows } = await client.query<Playbook>(
    `insert into growth.playbooks (agent, version, body, change_note, status, created_by)
     values ($1, $2, $3, $4, $5, $6) returning *`,
    [
      p.agent,
      v[0].next,
      p.body.trim(),
      p.change_note.trim(),
      p.activate ? "active" : "proposed",
      p.created_by,
    ],
  );
  return rows[0];
}

/** Adds the next version of an agent's playbook. Activating it retires the one in force. */
export function addPlaybook(p: NewPlaybook): Promise<Playbook> {
  return tx(async (client) => {
    await lockPlaybook(client, p.agent);
    return insertVersion(client, p);
  });
}

/** The agents that have a playbook in any version. */
export async function agentsWithPlaybook(): Promise<string[]> {
  const rows = await q<{ agent: string }>(`select distinct agent from growth.playbooks`);
  return rows.map((r) => r.agent);
}

/** Stores version 1 of an agent's playbook and puts it in force. False when the agent has one already. */
export function addFirstPlaybook(agent: AgentId, body: string): Promise<boolean> {
  return tx(async (client) => {
    // Two first ticks at once must not store two first versions.
    await lockPlaybook(client, agent);
    const { rowCount } = await client.query(
      `insert into growth.playbooks (agent, version, body, change_note, status, created_by)
       select $1::text, 1, $2::text, 'First version', 'active', 'seed'
       where not exists (select 1 from growth.playbooks where agent = $1)`,
      [agent, body.trim()],
    );
    return rowCount === 1;
  });
}

/**
 * Puts the present starting text in force as the next version, when the version in force is word for word one of the
 * `former` ones. Null, with nothing changed, for any other text, and when the agent was given the present text before:
 * then a person has gone back to the old one, and that is their decision.
 */
export function renewFirstPlaybook(
  agent: AgentId,
  body: string,
  former: readonly string[],
): Promise<Playbook | null> {
  return tx(async (client) => {
    // Read under the lock: a person may be saving a text of their own, or another tick be doing the same.
    await lockPlaybook(client, agent);
    const { rowCount } = await client.query(
      `select 1 from growth.playbooks where agent = $1 and status = 'active' and body = any($2::text[])
         and not exists (select 1 from growth.playbooks where agent = $1 and created_by = 'seed' and body = $3)`,
      [agent, former.map((text) => text.trim()), body.trim()],
    );
    if (!rowCount) return null;
    return insertVersion(client, {
      agent,
      body,
      change_note:
        "The software was updated, and with it the starting text. The version that was in force until then was still the old starting text, word for word, so the new one took its place.",
      created_by: "seed",
      activate: true,
    });
  });
}

/**
 * Puts a version in force: a proposed one, or an old one to go back to. False, with nothing changed, for a version
 * that a person rejected, or that is gone.
 */
export function activatePlaybook(id: number): Promise<boolean> {
  return tx(async (client) => {
    const { rows } = await client.query<{ agent: string }>(
      `select agent from growth.playbooks where id = $1`,
      [id],
    );
    if (!rows[0]) return false;
    await lockPlaybook(client, rows[0].agent);
    // Read under a row lock: it may have been rejected since the page was drawn, or be about to be.
    const { rows: now } = await client.query<{ status: Playbook["status"] }>(
      `select status from growth.playbooks where id = $1 for update`,
      [id],
    );
    if (!now[0] || now[0].status === "rejected") return false;
    await client.query(
      `update growth.playbooks set status = 'retired' where agent = $1 and status = 'active' and id <> $2`,
      [rows[0].agent, id],
    );
    await client.query(`update growth.playbooks set status = 'active' where id = $1`, [id]);
    return true;
  });
}

/** Turns a proposed version down. False when it was not waiting any more. */
export async function rejectPlaybook(id: number): Promise<boolean> {
  const rows = await q(
    `update growth.playbooks set status = 'rejected' where id = $1 and status = 'proposed' returning id`,
    [id],
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// Experiments: two or more ways of doing one thing, compared on one number.

export async function addExperiment(e: {
  name: string;
  hypothesis: string;
  metric: string;
  variants: { key: string; description: string }[];
  /** proposed: it waits for a person. Default running. */
  status?: "running" | "proposed";
}): Promise<Experiment> {
  const row = await one<Experiment>(
    `insert into growth.experiments (name, hypothesis, metric, variants, status) values ($1, $2, $3, $4::jsonb, $5) returning *`,
    [
      e.name.trim(),
      e.hypothesis.trim(),
      e.metric,
      JSON.stringify(e.variants),
      e.status ?? "running",
    ],
  );
  return row!;
}

export function listExperiments(status?: Experiment["status"]) {
  return q<Experiment>(
    `select * from growth.experiments where ($1::text is null or status = $1) order by created_at desc, id desc`,
    [status ?? null],
  );
}

export async function concludeExperiment(id: number, result: string) {
  await q(
    `update growth.experiments set status = 'concluded', result = $2, proposed_result = null, concluded_at = now()
     where id = $1`,
    [id, result.trim()],
  );
}

/** Notes the conclusion the coach wants to record. The experiment runs on until a person decides. */
export async function proposeConclusion(id: number, result: string): Promise<boolean> {
  const rows = await q(
    `update growth.experiments set proposed_result = $2 where id = $1 and status = 'running' returning id`,
    [id, result.trim()],
  );
  return rows.length > 0;
}

/**
 * A person's answer to a proposed experiment. An accepted one counts from this moment, because results are counted
 * from its start. False when it has been decided already, or when another one is running: a draft carries one label.
 */
export function decideExperiment(id: number, accept: boolean): Promise<boolean> {
  return tx(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext('linwerk.growth.experiments'))");
    const { rowCount } = accept
      ? await client.query(
          `update growth.experiments set status = 'running', created_at = now()
           where id = $1 and status = 'proposed'
             and not exists (select 1 from growth.experiments where status = 'running')`,
          [id],
        )
      : await client.query(
          `update growth.experiments set status = 'rejected' where id = $1 and status = 'proposed'`,
          [id],
        );
    return rowCount === 1;
  });
}

/** A person's answer to a proposed conclusion; when refused the experiment runs on. False when decided already. */
export async function decideConclusion(id: number, accept: boolean): Promise<boolean> {
  const rows = await q(
    accept
      ? `update growth.experiments set status = 'concluded', result = proposed_result, proposed_result = null,
           concluded_at = now()
         where id = $1 and status = 'running' and proposed_result is not null returning id`
      : `update growth.experiments set proposed_result = null
         where id = $1 and status = 'running' and proposed_result is not null returning id`,
    [id],
  );
  return rows.length > 0;
}
