-- Phase 5: AI lessons. Run AFTER 003_extensions.sql.
-- Writing a lesson in three languages takes longer than a normal Netlify function may run, so it runs in a
-- background function. This table tracks each run; the finished lesson is stored in lesson_cache.
create type lesson_job_status as enum ('pending', 'running', 'done', 'failed');

create table lesson_jobs (
  id uuid primary key default gen_random_uuid(),
  topic_id uuid not null references topics(id),
  extensions_hash text not null,
  requested_by uuid references users(id) on delete set null,
  status lesson_job_status not null default 'pending',
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- At most ONE active job per topic+content, so ten students opening the same topic cost one AI call.
create unique index lesson_jobs_one_active on lesson_jobs (topic_id, extensions_hash) where status in ('pending', 'running');
create index lesson_jobs_lookup on lesson_jobs (topic_id, extensions_hash, created_at desc);

alter table lesson_jobs enable row level security;
revoke all on lesson_jobs from anon, authenticated;
