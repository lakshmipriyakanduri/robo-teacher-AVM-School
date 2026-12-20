-- Phase 8: 500-student scale, suspension, reports and moderation. Run AFTER 006_phase7.sql.
-- Safe to run twice (every statement is idempotent).

-- 1. Account state -----------------------------------------------------------------------------------------------
-- Status shown in the UI is derived:  deleted_at set -> deleted | is_active=false -> deactivated |
-- suspended_until > now() -> suspended | otherwise active. A suspension ends by itself when the time passes.
alter table users add column if not exists suspended_until timestamptz;
alter table users add column if not exists status_reason text;           -- last suspend / deactivate / delete reason
alter table users add column if not exists last_login_at timestamptz;
-- Bumped on password reset / deactivation. The JWT carries it, so every old session dies at once.
alter table users add column if not exists session_version int not null default 0;

-- 2. Reports (a student reports misbehaviour) ----------------------------------------------------------------------
do $$ begin
  create type report_status as enum ('open', 'reviewed', 'dismissed', 'actioned');
exception when duplicate_object then null; end $$;

create table if not exists reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references users(id),
  reported_user_id uuid references users(id),        -- null when the student did not name anybody / name not found
  reported_text text check (reported_text is null or char_length(reported_text) <= 60),  -- what the student typed
  category text not null check (category in ('bullying','inappropriate_language','cheating','unsafe_content','other')),
  details text not null check (char_length(details) between 5 and 1000),
  status report_status not null default 'open',
  reviewed_by uuid references users(id) on delete set null,
  reviewed_at timestamptz,
  resolution_note text check (resolution_note is null or char_length(resolution_note) <= 500),
  created_at timestamptz not null default now(),
  constraint no_self_report check (reported_user_id is null or reported_user_id <> reporter_id)
);
create index if not exists reports_status_created on reports (status, created_at desc);
create index if not exists reports_reported on reports (reported_user_id) where reported_user_id is not null;
create index if not exists reports_reporter on reports (reporter_id, created_at desc);

-- 3. Moderation history (warn / suspend / ...) -----------------------------------------------------------------------
create table if not exists moderation_actions (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id),
  admin_id uuid references users(id) on delete set null,
  action text not null check (action in ('warn','suspend','unsuspend','deactivate','reactivate','delete')),
  reason text not null check (char_length(reason) between 3 and 500),
  until timestamptz,                                  -- suspensions only
  report_id uuid references reports(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists moderation_user on moderation_actions (user_id, created_at desc);

-- 4. Indexes for 500+ rows and the search / filter / pagination the People screen does -------------------------------
create extension if not exists pg_trgm;
create index if not exists users_name_trgm on users using gin (name gin_trgm_ops);
create index if not exists users_username_trgm on users using gin (username gin_trgm_ops);
create index if not exists users_list on users (role, class_id, name) where deleted_at is null;
create index if not exists users_suspended on users (suspended_until) where suspended_until is not null;
create index if not exists audit_user_action on audit_log (user_id, action, created_at desc);

-- 5. Lock the new tables down exactly like the old ones (service key only; RLS on, no policies) ----------------------
alter table reports enable row level security;
alter table moderation_actions enable row level security;
revoke all on reports, moderation_actions from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- 6. Dashboard numbers in ONE round trip ----------------------------------------------------------------------------
create or replace function admin_stats() returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'students',    (select count(*) from users where role = 'student' and deleted_at is null),
    'active',      (select count(*) from users where role = 'student' and deleted_at is null and is_active
                      and (suspended_until is null or suspended_until <= now())),
    'suspended',   (select count(*) from users where role = 'student' and deleted_at is null and is_active
                      and suspended_until > now()),
    'deactivated', (select count(*) from users where role = 'student' and deleted_at is null and not is_active),
    'classes',     (select count(*) from classes where deleted_at is null),
    'open_reports',(select count(*) from reports where status = 'open')
  );
$$;
revoke all on function admin_stats() from public, anon, authenticated;
