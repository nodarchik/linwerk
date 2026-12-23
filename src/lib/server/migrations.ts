import "server-only";

/**
 * The database's schema, one step at a time. Steps only ever get added at the end: a step that has run is never
 * edited. Each must be safe while the previous release is still serving (add first, remove in a later release).
 */
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    // the table as the first releases made it, so an existing database passes through unchanged
    id: 1,
    sql: `
      create table if not exists contact_messages (
        id bigint generated always as identity primary key,
        name text not null,
        email text not null,
        topic text not null,
        message text not null,
        created_at timestamptz not null default now(),
        read boolean not null default false,
        emailed boolean not null default false
      );
      alter table contact_messages add column if not exists cv_name text;
      alter table contact_messages add column if not exists cv bytea;`,
  },
  {
    id: 2,
    sql: `
      create index contact_messages_created_at on contact_messages (created_at desc);
      create index contact_messages_email on contact_messages (lower(email));
      create table rate_limits (
        key text primary key,
        hits int not null,
        expires_at timestamptz not null
      );
      create table admin_sessions (
        token_hash text primary key,
        expires_at timestamptz not null
      );`,
  },
  {
    // details: the form's answers as [label, value] pairs; the rest drives the email queue and deletion.
    // Rows from before this step keep next_attempt_at null, so their emails are never sent again.
    id: 3,
    sql: `
      alter table contact_messages
        add column details jsonb,
        add column email_attempts int not null default 0,
        add column next_attempt_at timestamptz,
        add column last_error text,
        add column consent_at timestamptz,
        add column consent_text text,
        add column delete_after timestamptz;
      create index contact_messages_due on contact_messages (next_attempt_at)
        where next_attempt_at is not null;
      update contact_messages set delete_after = created_at + interval '2 years'
        where topic <> 'application';`,
  },
  {
    id: 4,
    sql: `
      create table admin_log (
        id bigint generated always as identity primary key,
        at timestamptz not null default now(),
        event text not null,
        session text,
        message_id bigint
      );
      create index admin_log_at on admin_log (at desc);`,
  },
];
