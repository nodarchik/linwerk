import "server-only";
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

/** The lessons an agent works by, strongest first. Capped so the prompt stays a fixed, readable size. */
export function activeLessons(agent: AgentId, limit = 20) {
  return q<Lesson>(
    `select * from growth.lessons where status = 'active' and (agent = $1 or agent = 'all')
     order by confidence desc, id desc limit $2`,
    [agent, limit],
  );
}

export async function setLessonStatus(id: number, status: Lesson["status"]) {
  await q(`update growth.lessons set status = $2, updated_at = now() where id = $1`, [id, status]);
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

/** Adds the next version of an agent's playbook. Activating it retires the one in force. */
export function addPlaybook(p: {
  agent: AgentId;
  body: string;
  change_note: string;
  created_by: string;
  activate: boolean;
}): Promise<Playbook> {
  return tx(async (client) => {
    // One writer per agent at a time, so two versions never get the same number.
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
      `linwerk.growth.playbook.${p.agent}`,
    ]);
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
    // The same lock as addPlaybook: two first ticks at once must not store two first versions.
    await client.query(`select pg_advisory_xact_lock(hashtext($1))`, [
      `linwerk.growth.playbook.${agent}`,
    ]);
    const { rowCount } = await client.query(
      `insert into growth.playbooks (agent, version, body, change_note, status, created_by)
       select $1::text, 1, $2::text, 'First version', 'active', 'seed'
       where not exists (select 1 from growth.playbooks where agent = $1)`,
      [agent, body.trim()],
    );
    return rowCount === 1;
  });
}

/** Puts a version in force (a proposed one, or an old one to roll back to). */
export function activatePlaybook(id: number): Promise<void> {
  return tx(async (client) => {
    const { rows } = await client.query<{ agent: string }>(
      `select agent from growth.playbooks where id = $1`,
      [id],
    );
    if (!rows[0]) return;
    await client.query(
      `update growth.playbooks set status = 'retired' where agent = $1 and status = 'active'`,
      [rows[0].agent],
    );
    await client.query(`update growth.playbooks set status = 'active' where id = $1`, [id]);
  });
}

export async function rejectPlaybook(id: number) {
  await q(`update growth.playbooks set status = 'retired' where id = $1 and status = 'proposed'`, [
    id,
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Experiments: two or more ways of doing one thing, compared on one number.

export async function addExperiment(e: {
  name: string;
  hypothesis: string;
  metric: string;
  variants: { key: string; description: string }[];
}): Promise<Experiment> {
  const row = await one<Experiment>(
    `insert into growth.experiments (name, hypothesis, metric, variants) values ($1, $2, $3, $4::jsonb) returning *`,
    [e.name.trim(), e.hypothesis.trim(), e.metric, JSON.stringify(e.variants)],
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
    `update growth.experiments set status = 'concluded', result = $2, concluded_at = now() where id = $1`,
    [id, result.trim()],
  );
}
