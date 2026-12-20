-- Phase 6: student screens. Run AFTER 004_lessons.sql.

-- Records a PASSED topic quiz. Keeps the best score, never moves completed_at, and says whether the topic was
-- completed for the first time. One statement, so two quick submissions cannot double-count.
create or replace function record_progress(p_student uuid, p_topic uuid, p_score int) returns boolean
language plpgsql security definer set search_path = public as $$
declare was_new boolean;
begin
  insert into progress (student_id, topic_id, quiz_score) values (p_student, p_topic, p_score)
  on conflict (student_id, topic_id) do update
    set quiz_score = greatest(coalesce(progress.quiz_score, 0), excluded.quiz_score)
  returning (xmax = 0) into was_new;
  return was_new;
end $$;
revoke all on function record_progress(uuid, uuid, int) from public, anon, authenticated;

-- A weekly or monthly test in progress. `questions` is a private snapshot WITH the answer keys; it is never sent
-- to the browser as stored. The snapshot means a lesson being rewritten mid-test cannot change the marking.
create table test_sessions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references users(id),
  kind test_kind not null,
  questions jsonb not null,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  score int check (score between 0 and 100)
);
-- A student can have only ONE open test of each kind.
create unique index test_sessions_one_open on test_sessions (student_id, kind) where submitted_at is null;
create index test_sessions_student on test_sessions (student_id, created_at desc);
create index on lesson_cache (topic_id, created_at desc);
create index on progress (topic_id);

alter table test_sessions enable row level security;
revoke all on test_sessions from anon, authenticated;
