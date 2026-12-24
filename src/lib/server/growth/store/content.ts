import "server-only";
import type {
  ArticleBlock,
  ContentItem,
  ContentSource,
  ContentStatus,
  GuardVerdict,
} from "@/lib/growth/types";
import { one, q } from "../db";

/** The author the demo module (../demo.ts) puts on every piece it makes. Pieces with it never leave the admin panel. */
export const DEMO_AUTHOR = "Demo data";

export interface ContentInput {
  run_id?: number | null;
  channel: "blog" | "linkedin";
  status: ContentStatus;
  pillar?: string | null;
  title: string;
  slug?: string | null;
  summary?: string | null;
  body: ArticleBlock[];
  tag?: string | null;
  minutes?: number | null;
  img?: string | null;
  keyword?: string | null;
  author?: string | null;
  sources?: ContentSource[];
  guard?: GuardVerdict | null;
  scheduled_at?: Date | null;
}

export async function createContent(c: ContentInput): Promise<ContentItem> {
  const row = await one<ContentItem>(
    `insert into growth.content
       (run_id, channel, status, pillar, title, slug, summary, body, original_body, tag, minutes, img, keyword,
        author, sources, guard, scheduled_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $8::jsonb, $9, $10, $11, $12, $13, $14::jsonb, $15::jsonb, $16)
     returning *`,
    [
      c.run_id ?? null,
      c.channel,
      c.status,
      c.pillar ?? null,
      c.title.trim(),
      c.slug ?? null,
      c.summary ?? null,
      JSON.stringify(c.body),
      c.tag ?? null,
      c.minutes ?? null,
      c.img ?? null,
      c.keyword ?? null,
      c.author ?? null,
      JSON.stringify(c.sources ?? []),
      c.guard ? JSON.stringify(c.guard) : null,
      c.scheduled_at ?? null,
    ],
  );
  return row!;
}

export function getContent(id: number) {
  return one<ContentItem>(`select * from growth.content where id = $1`, [id]);
}

export function listContent(
  o: { channel?: "blog" | "linkedin"; statuses?: ContentStatus[]; limit?: number } = {},
) {
  return q<ContentItem>(
    `select * from growth.content
     where ($1::text is null or channel = $1) and ($2::text[] is null or status = any($2))
     order by coalesce(published_at, scheduled_at, created_at) desc, id desc limit $3`,
    [o.channel ?? null, o.statuses ?? null, o.limit ?? 100],
  );
}

export async function slugTaken(slug: string, exceptId?: number): Promise<boolean> {
  const row = await one(
    `select 1 from growth.content where slug = $1 and ($2::int is null or id <> $2)`,
    [slug, exceptId ?? null],
  );
  return row !== null;
}

/** A person's edit. The agent's own text stays in original_body. */
export async function editContent(
  id: number,
  c: {
    title: string;
    summary: string | null;
    body: ArticleBlock[];
    tag?: string | null;
    guard: GuardVerdict;
  },
) {
  await q(
    `update growth.content set title = $2, summary = $3, body = $4::jsonb, tag = coalesce($5, tag), guard = $6::jsonb,
       updated_at = now()
     where id = $1 and status in ('idea', 'draft', 'pending_approval', 'approved')`,
    [id, c.title.trim(), c.summary, JSON.stringify(c.body), c.tag ?? null, JSON.stringify(c.guard)],
  );
}

export async function setContentStatus(
  id: number,
  status: ContentStatus,
  o: { reason?: string; scheduledAt?: Date | null } = {},
): Promise<boolean> {
  const row = await one(
    `update growth.content set status = $2, reject_reason = coalesce($3, reject_reason),
       scheduled_at = coalesce($4, scheduled_at), updated_at = now()
     where id = $1 and status <> 'published' returning id`,
    [id, status, o.reason?.slice(0, 1000) ?? null, o.scheduledAt ?? null],
  );
  return row !== null;
}

/** Marks a piece as published. False means it was already published (by another tick). */
export async function markPublished(
  id: number,
  o: { externalId?: string | null; externalUrl?: string | null } = {},
): Promise<boolean> {
  const row = await one(
    `update growth.content set status = 'published', published_at = now(), external_id = $2, external_url = $3,
       updated_at = now()
     where id = $1 and status = 'approved' returning id`,
    [id, o.externalId ?? null, o.externalUrl ?? null],
  );
  return row !== null;
}

/** Approved pieces whose time has come, without the demo's. */
export function dueToPublish(limit = 5) {
  return q<ContentItem>(
    `select * from growth.content
     where status = 'approved' and coalesce(scheduled_at, now()) <= now() and author is distinct from $2
     order by scheduled_at nulls first, id limit $1`,
    [limit, DEMO_AUTHOR],
  );
}

/** Approved pieces due at a given moment, without the demo's. The publisher reads all of them: LinkedIn posts that wait
    for a person to copy them stay approved, and a short list would let them hide the articles behind. */
export function dueBy(at: Date, limit = 1000) {
  return q<ContentItem>(
    `select * from growth.content
     where status = 'approved' and coalesce(scheduled_at, $1) <= $1 and author is distinct from $3
     order by scheduled_at nulls first, id limit $2`,
    [at, limit, DEMO_AUTHOR],
  );
}

/** Takes a piece that could not be published out of the queue and back to a person, with the reason.
    It is tried again only when someone approves it again. */
export async function holdFailedPublish(id: number, reason: string): Promise<boolean> {
  const row = await one(
    `update growth.content set status = 'pending_approval', reject_reason = $2, updated_at = now()
     where id = $1 and status = 'approved' returning id`,
    [id, reason.slice(0, 1000)],
  );
  return row !== null;
}

/** Published blog articles, newest first: the website reads these, so a demo article is never among them. */
export function publishedPosts() {
  return q<ContentItem>(
    `select * from growth.content where channel = 'blog' and status = 'published' and slug is not null
       and author is distinct from $1
     order by published_at desc, id desc limit 200`,
    [DEMO_AUTHOR],
  );
}

export function publishedPost(slug: string) {
  return one<ContentItem>(
    `select * from growth.content where channel = 'blog' and status = 'published' and slug = $1
       and author is distinct from $2`,
    [slug, DEMO_AUTHOR],
  );
}

/** Everything that went out, on the website or on LinkedIn, newest first, without the demo's. */
export function allPublished(limit = 1000) {
  return q<ContentItem>(
    `select * from growth.content where status = 'published' and author is distinct from $2
     order by published_at desc nulls last, id desc limit $1`,
    [limit, DEMO_AUTHOR],
  );
}

/** The article at an address, whether or not it is on the website at the moment. */
export function articleBySlug(slug: string) {
  return one<ContentItem>(`select * from growth.content where channel = 'blog' and slug = $1`, [
    slug,
  ]);
}

export async function setMetrics(id: number, metrics: Record<string, number>) {
  await q(`update growth.content set metrics = $2::jsonb, updated_at = now() where id = $1`, [
    id,
    JSON.stringify(metrics),
  ]);
}

/** How many pieces of a channel were written (in any live state) since a moment. */
export async function contentSince(channel: "blog" | "linkedin", since: Date): Promise<number> {
  const row = await one<{ n: number }>(
    `select count(*)::int as n from growth.content
     where channel = $1 and created_at >= $2 and status in ('draft', 'pending_approval', 'approved', 'published')`,
    [channel, since],
  );
  return row?.n ?? 0;
}
