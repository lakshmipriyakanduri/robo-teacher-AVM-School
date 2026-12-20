-- Robo Teacher: Phase 1 schema.
-- SECURITY MODEL: all access goes through Netlify Functions using the service key (which bypasses RLS).
-- RLS is enabled with NO policies and all public grants are revoked, so the public anon key can read nothing.
-- Role rules are enforced in function code (netlify/functions/_lib/auth.ts), not in RLS.

create type user_role as enum ('admin', 'teacher', 'student');
create type extension_kind as enum ('note', 'example', 'reference_text', 'file');
create type ext_language as enum ('en', 'te', 'hi', 'all');
create type test_kind as enum ('weekly', 'monthly');

create table classes (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  position int not null,
  deleted_at timestamptz
);

create table users (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  username text not null unique check (username ~ '^[a-z0-9._-]{3,32}$'),
  password_hash text not null,
  role user_role not null,
  class_id uuid references classes(id),
  is_active boolean not null default true,          -- added: needed for "deactivate"
  must_change_password boolean not null default true,
  deleted_at timestamptz,                            -- added: soft delete so "restore" is possible
  created_at timestamptz not null default now(),
  constraint student_has_class check ((role = 'student') = (class_id is not null))
);

create table subjects (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references classes(id),
  name text not null,
  icon text not null default '📘',
  position int not null default 0,
  is_active boolean not null default true,
  deleted_at timestamptz
);

create table topics (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references subjects(id),
  title text not null,
  position int not null default 0,
  is_active boolean not null default true,
  deleted_at timestamptz
);

create table topic_extensions (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references topics(id),
  kind extension_kind not null,
  content text not null,
  language ext_language not null default 'all',
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table lesson_cache (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references topics(id),
  extensions_hash text not null,
  language_json jsonb not null,
  approved boolean not null default false,           -- added: teacher reviews Telugu/Hindi before students see it
  created_at timestamptz not null default now(),
  unique (topic_id, extensions_hash)
);

create table progress (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references users(id),
  topic_id uuid not null references topics(id),
  completed_at timestamptz not null default now(),
  quiz_score int check (quiz_score between 0 and 100),
  unique (student_id, topic_id)
);

create table tests (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references users(id),
  kind test_kind not null,
  score int not null check (score between 0 and 100),
  taken_at timestamptz not null default now()
);

create table audit_log (
  id bigint generated always as identity primary key,
  user_id uuid references users(id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  before_json jsonb,
  after_json jsonb,
  created_at timestamptz not null default now()
);

-- Rate limiting (functions are stateless, so counters live in Postgres)
create table rate_limits (
  key text primary key,
  count int not null default 0,
  expires_at timestamptz not null
);

create or replace function rate_hit(p_key text, p_window_seconds int)
returns int language plpgsql security definer set search_path = public as $$
declare v int;
begin
  insert into rate_limits as r (key, count, expires_at)
  values (p_key, 1, now() + make_interval(secs => p_window_seconds))
  on conflict (key) do update set
    count = case when r.expires_at < now() then 1 else r.count + 1 end,
    expires_at = case when r.expires_at < now() then now() + make_interval(secs => p_window_seconds) else r.expires_at end
  returning r.count into v;
  return v;
end $$;
revoke all on function rate_hit(text, int) from public, anon, authenticated;

-- Indexes on foreign keys / common filters
create index on users (class_id);
create index on subjects (class_id);
create index on topics (subject_id);
create index on topic_extensions (topic_id);
create index on progress (student_id);
create index on tests (student_id);
create index on audit_log (user_id, created_at desc);
create index on audit_log (created_at desc);

-- Lock everything down: RLS on, no policies, no grants for the public keys.
alter table classes enable row level security;
alter table users enable row level security;
alter table subjects enable row level security;
alter table topics enable row level security;
alter table topic_extensions enable row level security;
alter table lesson_cache enable row level security;
alter table progress enable row level security;
alter table tests enable row level security;
alter table audit_log enable row level security;
alter table rate_limits enable row level security;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- Seed classes
insert into classes (name, position) values
  ('Nursery',0),('LKG',1),('UKG',2),('1',3),('2',4),('3',5),('4',6),('5',7),('6',8),('7',9),('8',10),('9',11),('10',12);
