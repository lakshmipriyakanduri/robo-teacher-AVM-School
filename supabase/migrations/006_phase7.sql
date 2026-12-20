-- Phase 7: restore from the activity log, class management, login limit for shared Wi-Fi.
-- Run once, after 005_student.sql.

-- 1. Mark an audit row as "already restored" so one delete can only be undone once.
alter table audit_log add column if not exists restored_at timestamptz;
alter table audit_log add column if not exists restored_by uuid references users(id) on delete set null;

-- 2. Read a rate counter WITHOUT counting a hit (used for the per-IP login limit, which only counts failures).
create or replace function rate_peek(p_key text)
returns int language sql security definer set search_path = public as $$
  select coalesce((select count from rate_limits where key = p_key and expires_at >= now()), 0);
$$;

-- 3. Undo delete_subject(): bring the subject back, plus only the topics that were deleted with it
--    (same timestamp). Topics deleted earlier on their own stay deleted.
create or replace function restore_subject(p_id uuid, p_ts timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update subjects set deleted_at = null where id = p_id and deleted_at is not null;
  if not found then return false; end if;
  update topics set deleted_at = null where subject_id = p_id and deleted_at = p_ts;
  return true;
end $$;

revoke all on function rate_peek(text), restore_subject(uuid, timestamptz) from public, anon, authenticated;

create index if not exists audit_log_action_idx on audit_log (action, created_at desc);
