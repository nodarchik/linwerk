/**
 * The growth system's tables, in the Postgres schema `growth`. The website's own tables are in `public` and come from
 * src/lib/server/migrations.ts, whose steps always run before these. Migrations run in order, once each, on first use;
 * add a new entry instead of editing an old one.
 */
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
create table growth.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- Small pieces of state the orchestrator keeps between ticks (mailbox cursors, the tick lease).
create table growth.kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table growth.jobs (
  id integer generated always as identity primary key,
  agent text not null,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','done','failed','cancelled')),
  trigger text not null default 'schedule',
  priority integer not null default 0,
  run_after timestamptz not null default now(),
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  locked_at timestamptz,
  last_error text,
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index jobs_due_idx on growth.jobs (run_after, priority desc, id) where status = 'queued';
create index jobs_recent_idx on growth.jobs (created_at desc);

create table growth.runs (
  id integer generated always as identity primary key,
  job_id integer references growth.jobs(id) on delete set null,
  agent text not null,
  kind text not null,
  trigger text not null default 'schedule',
  status text not null default 'running' check (status in ('running','ok','error','stopped','refused')),
  model text,
  title text,
  summary text,
  input jsonb,
  stats jsonb not null default '{}'::jsonb,
  turns integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cache_read_tokens integer not null default 0,
  cache_write_tokens integer not null default 0,
  web_searches integer not null default 0,
  cost_usd numeric(12,6) not null default 0,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index runs_agent_idx on growth.runs (agent, started_at desc);
create index runs_time_idx on growth.runs (started_at desc);

create table growth.steps (
  id integer generated always as identity primary key,
  run_id integer not null references growth.runs(id) on delete cascade,
  seq integer not null,
  type text not null,
  name text,
  input jsonb,
  output jsonb,
  ok boolean not null default true,
  ms integer,
  created_at timestamptz not null default now()
);
create index steps_run_idx on growth.steps (run_id, seq);

create table growth.companies (
  id integer generated always as identity primary key,
  name text not null,
  domain text not null unique,
  website text,
  country text,
  region text,
  city text,
  industry text,
  size text,
  summary text,
  segment text,
  signals jsonb not null default '[]'::jsonb,
  fit_score integer,
  fit_reason text,
  stage text not null default 'new',
  source text,
  source_url text,
  notes text,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index companies_stage_idx on growth.companies (stage, fit_score desc);

create table growth.contacts (
  id integer generated always as identity primary key,
  company_id integer not null references growth.companies(id) on delete cascade,
  full_name text,
  first_name text,
  title text,
  email text unique,
  email_kind text,
  email_source text,
  email_status text not null default 'unverified',
  linkedin_url text,
  country text,
  status text not null default 'new',
  sequence_step integer not null default 0,
  last_contacted_at timestamptz,
  next_step_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index contacts_company_idx on growth.contacts (company_id);
create index contacts_status_idx on growth.contacts (status, next_step_at);

create table growth.suppressions (
  id integer generated always as identity primary key,
  kind text not null check (kind in ('email','domain')),
  value text not null,
  reason text not null,
  note text,
  created_at timestamptz not null default now(),
  unique (kind, value)
);

create table growth.campaigns (
  id integer generated always as identity primary key,
  name text not null,
  segment text not null,
  offer text not null,
  brief text not null default '',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (segment, offer)
);

create table growth.emails (
  id integer generated always as identity primary key,
  contact_id integer references growth.contacts(id) on delete set null,
  company_id integer references growth.companies(id) on delete set null,
  campaign_id integer references growth.campaigns(id) on delete set null,
  run_id integer references growth.runs(id) on delete set null,
  direction text not null check (direction in ('out','in')),
  kind text not null default 'sequence',
  step integer,
  variant text,
  subject text not null default '',
  body_text text not null default '',
  original_body text,
  from_addr text,
  to_addr text,
  status text not null,
  guard jsonb,
  classification text,
  transport text,
  provider_id text,
  message_id text,
  in_reply_to text,
  reject_reason text,
  error text,
  send_after timestamptz,
  sent_at timestamptz,
  received_at timestamptz,
  replied_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index emails_status_idx on growth.emails (status, send_after);
create index emails_contact_idx on growth.emails (contact_id, created_at);
create index emails_time_idx on growth.emails (created_at desc);
create unique index emails_message_id_idx on growth.emails (message_id) where message_id is not null;

create table growth.handoffs (
  id integer generated always as identity primary key,
  kind text not null,
  contact_id integer references growth.contacts(id) on delete cascade,
  company_id integer references growth.companies(id) on delete cascade,
  email_id integer references growth.emails(id) on delete set null,
  run_id integer references growth.runs(id) on delete set null,
  title text not null,
  brief text not null default '',
  draft text,
  status text not null default 'open' check (status in ('open','done','dismissed')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index handoffs_open_idx on growth.handoffs (status, created_at desc);

create table growth.content (
  id integer generated always as identity primary key,
  run_id integer references growth.runs(id) on delete set null,
  channel text not null check (channel in ('blog','linkedin')),
  status text not null default 'draft',
  pillar text,
  title text not null,
  slug text unique,
  summary text,
  body jsonb not null default '[]'::jsonb,
  original_body jsonb,
  tag text,
  minutes integer,
  img text,
  keyword text,
  author text,
  sources jsonb not null default '[]'::jsonb,
  guard jsonb,
  external_id text,
  external_url text,
  metrics jsonb not null default '{}'::jsonb,
  reject_reason text,
  scheduled_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index content_status_idx on growth.content (channel, status, scheduled_at);

create table growth.lessons (
  id integer generated always as identity primary key,
  agent text not null,
  scope text not null,
  lesson text not null,
  evidence text not null default '',
  confidence real not null default 0.5,
  status text not null default 'proposed' check (status in ('proposed','active','retired')),
  run_id integer references growth.runs(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lessons_agent_idx on growth.lessons (agent, status);

create table growth.playbooks (
  id integer generated always as identity primary key,
  agent text not null,
  version integer not null,
  body text not null,
  change_note text not null default '',
  status text not null default 'proposed' check (status in ('proposed','active','retired')),
  created_by text not null default 'seed',
  created_at timestamptz not null default now(),
  unique (agent, version)
);

create table growth.experiments (
  id integer generated always as identity primary key,
  name text not null,
  hypothesis text not null,
  metric text not null default 'positive_reply_rate',
  variants jsonb not null default '[]'::jsonb,
  status text not null default 'running' check (status in ('running','concluded')),
  result text,
  created_at timestamptz not null default now(),
  concluded_at timestamptz
);

create table growth.reports (
  id integer generated always as identity primary key,
  run_id integer references growth.runs(id) on delete set null,
  kind text not null,
  title text not null,
  question text,
  body_md text not null default '',
  metrics jsonb not null default '{}'::jsonb,
  period_start timestamptz,
  period_end timestamptz,
  emailed_at timestamptz,
  created_at timestamptz not null default now()
);
create index reports_time_idx on growth.reports (kind, created_at desc);

create table growth.events (
  id integer generated always as identity primary key,
  type text not null,
  agent text,
  summary text not null,
  ref_type text,
  ref_id integer,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index events_time_idx on growth.events (created_at desc);
create index events_type_idx on growth.events (type, created_at desc);
`,
  },
  {
    id: 2,
    sql: `
-- Who let an email go: 'person' from the admin panel, 'auto' when the agent runs in auto mode. Null until approved.
alter table growth.emails add column approved_by text;
-- How many times sending was tried, so a message that keeps failing is not retried for ever.
alter table growth.emails add column attempts integer not null default 0;

-- UK law lets a company be emailed without consent but not a sole trader; the page is kept as the evidence.
alter table growth.companies add column legal_form text;
alter table growth.companies add column legal_form_source text;

-- When a person's details were erased under the retention rule.
alter table growth.contacts add column purged_at timestamptz;
`,
  },
  {
    id: 3,
    sql: `
-- What the agent wrote and what was approved, so that an edit can be read without the footer that sending adds.
alter table growth.emails add column original_subject text;
alter table growth.emails add column approved_body text;
-- When a person set a failed email aside.
alter table growth.emails add column settled_at timestamptz;

-- An opt-out that speaks for the whole company. It is not a suppressed domain: the address may be at a mail provider.
alter table growth.companies add column outreach_stopped_at timestamptz;
alter table growth.companies add column outreach_stopped_reason text;
alter table growth.companies add column researched_again_at timestamptz;
alter table growth.companies add column research_requested_at timestamptz;
alter table growth.companies add column country_source text;

alter table growth.runs add column effort text;

-- What the coach proposes while it works in review mode, until a person decides.
alter table growth.lessons add column retire_proposed text;
alter table growth.experiments add column proposed_result text;
alter table growth.playbooks drop constraint if exists playbooks_status_check;
alter table growth.playbooks add constraint playbooks_status_check
  check (status in ('proposed','active','retired','rejected'));
alter table growth.experiments drop constraint if exists experiments_status_check;
alter table growth.experiments add constraint experiments_status_check
  check (status in ('proposed','running','concluded','rejected'));
`,
  },
  {
    id: 4,
    sql: `
-- What an agent found out about a company, and about a person there, before it wrote to them. A row is never changed
-- after it is saved, except to take a person out of it, so an approval can name the research it was given with.
create table growth.research_briefs (
  id integer generated always as identity primary key,
  company_id integer not null references growth.companies(id) on delete cascade,
  contact_id integer references growth.contacts(id) on delete cascade,
  run_id integer references growth.runs(id) on delete set null,
  what_they_do text not null,
  findings jsonb not null default '[]',   -- [{fact, date, quote, url, checked}]
  person jsonb,                           -- the same shape, about the person; null when nobody was looked up
  why_fit text not null default '',
  angle text not null default '',
  not_found jsonb not null default '[]',  -- [text]
  sources jsonb not null default '[]',    -- [{title, url}]: the pages the run opened
  reason_to_write text,                   -- why write again, for a follow-up
  reason_from text check (reason_from in ('research', 'thread')),
  owner_note text,                        -- what the person who asked wanted to say; '' when they said nothing, null when nobody asked
  created_at timestamptz not null default now()
);
create index research_briefs_company on growth.research_briefs (company_id, id desc);
create index research_briefs_contact on growth.research_briefs (contact_id);

alter table growth.emails add column research_brief_id integer references growth.research_briefs(id) on delete set null;
alter table growth.handoffs add column research_brief_id integer references growth.research_briefs(id) on delete set null;
alter table growth.handoffs add column reject_reason text;
-- When a person asked for a message to this company. The fit score does not hold up a company a person chose.
alter table growth.companies add column chosen_at timestamptz;
-- When a tick looked at what became of a job a person had asked for (takeEndedRequests).
alter table growth.jobs add column settled_at timestamptz;

-- Nothing leaves that nobody read. Every approved first email and follow-up goes back, whoever is noted on it: none of
-- them was researched, and before release 6716935 a bulk click was stored as 'person' too. An answer goes back unless a
-- person approved it: answers were never part of a bulk approval. The task about the message such an answer replies to
-- comes back with it. The inbox agent had closed it without an event, so rejecting the answer could not open it again,
-- and whoever wrote to us would be forgotten. A task that a person closed has an event and stays closed.
with returned as (
  update growth.emails set status = 'pending_approval', approved_by = null, approved_body = null, send_after = null,
    guard = jsonb_set(coalesce(guard, '{"ok":true,"blocks":[],"warnings":[]}'), '{warnings}',
      coalesce(guard->'warnings', '[]') || '["It had been approved without research, or without a person reading it, so it waits for you again"]'),
    updated_at = now()
  where direction = 'out' and status = 'approved'
    and (kind = 'sequence' or approved_by is distinct from 'person')
  returning kind, in_reply_to, body_text
), waiting as (
  select h.id, h.status, r.body_text from returned r
  join growth.emails m on m.message_id = r.in_reply_to and m.direction = 'in'
  join growth.handoffs h on h.email_id = m.id and h.kind in ('reply_needed', 'meeting')
  where r.kind = 'reply' and (
    (h.status = 'done' and not exists (select 1 from growth.events v
      where v.ref_type = 'handoff' and v.ref_id = h.id and v.type = 'handoff.closed'))
    or (h.status = 'open' and strpos(h.brief, 'An answer goes out on its own; what is left for you is below.') > 0))
), changed as (
  -- With the answer in its draft, approving the answer closes the task as usual.
  update growth.handoffs h set status = 'open', closed_at = null, draft = w.body_text,
    brief = replace(h.brief, 'An answer goes out on its own; what is left for you is below.',
      'An answer waits for your approval under Outreach; what it leaves open is below.')
  from waiting w where h.id = w.id returning h.id, h.title, w.status as was
)
insert into growth.events (type, agent, summary, ref_type, ref_id)
select 'handoff.reopened', 'system', left('Open again, because the answer waits for you: ' || title, 500), 'handoff', id
from changed where was = 'done';

update growth.settings set updated_at = now(),
  value = value #- '{agents,outreach,autonomy}' #- '{agents,inbox,autonomy}' #- '{outreach,draftsPerRun}'
where key = 'main';

alter table growth.emails add constraint emails_person_approval
  check (status <> 'approved' or coalesce(approved_by, '') = 'person');
`,
  },
  {
    id: 5,
    sql: `
-- Until when no follow-up may go to a person whatever anybody asks for: they are away, or a server sent the last email
-- back. next_step_at cannot say it, because it is also moved when the agent finds nothing to write.
alter table growth.contacts add column hold_until timestamptz;
update growth.contacts k set hold_until = k.next_step_at
where k.status = 'in_sequence' and k.next_step_at > now() and (
  exists (select 1 from growth.emails e where e.contact_id = k.id and e.direction = 'in'
    and e.classification = 'out_of_office' and coalesce(e.received_at, e.created_at) >= k.last_contacted_at)
  or exists (select 1 from growth.events v where v.type = 'contact.refused' and v.ref_type = 'contact'
    and v.ref_id = k.id and v.created_at >= k.last_contacted_at));
`,
  },
];
