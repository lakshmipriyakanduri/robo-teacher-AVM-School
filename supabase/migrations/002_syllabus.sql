-- Phase 3: syllabus helpers. Run AFTER 001_init.sql.
-- These run as a single transaction each, so a reorder, copy or delete can never be left half-done.
-- Only the service key (Netlify Functions) can call them.

create index if not exists subjects_class_pos on subjects (class_id, position);
create index if not exists topics_subject_pos on topics (subject_id, position);

-- Put the given subject ids first, in the given order; any others in the class keep their relative order after them.
create or replace function reorder_subjects(p_class uuid, p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
  with ranked as (
    select s.id, row_number() over (order by a.ord nulls last, s.position, s.id) - 1 as n
    from subjects s
    left join unnest(p_ids) with ordinality as a(id, ord) on a.id = s.id
    where s.class_id = p_class and s.deleted_at is null
  )
  update subjects s set position = r.n from ranked r where s.id = r.id;
$$;

create or replace function reorder_topics(p_subject uuid, p_ids uuid[]) returns void
language sql security definer set search_path = public as $$
  with ranked as (
    select t.id, row_number() over (order by a.ord nulls last, t.position, t.id) - 1 as n
    from topics t
    left join unnest(p_ids) with ordinality as a(id, ord) on a.id = t.id
    where t.subject_id = p_subject and t.deleted_at is null
  )
  update topics t set position = r.n from ranked r where t.id = r.id;
$$;

-- Soft-delete a subject and its topics with one shared timestamp (so restore can find them together).
create or replace function delete_subject(p_id uuid) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare ts timestamptz := now();
begin
  update subjects set deleted_at = ts where id = p_id and deleted_at is null;
  if not found then return null; end if;
  update topics set deleted_at = ts where subject_id = p_id and deleted_at is null;
  return ts;
end $$;

-- Copy every live subject + topic of one class into another. Subjects whose name already exists in the
-- target class are skipped, so running it twice never duplicates anything. Extensions are NOT copied.
create or replace function copy_syllabus(p_from uuid, p_to uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s record;
  new_id uuid;
  base int;
  n int;
  subjects_copied int := 0;
  subjects_skipped int := 0;
  topics_copied int := 0;
begin
  select coalesce(max(position), -1) + 1 into base from subjects where class_id = p_to and deleted_at is null;
  for s in select * from subjects where class_id = p_from and deleted_at is null order by position, id loop
    if exists (select 1 from subjects where class_id = p_to and deleted_at is null and lower(name) = lower(s.name)) then
      subjects_skipped := subjects_skipped + 1;
      continue;
    end if;
    insert into subjects (class_id, name, icon, position, is_active)
      values (p_to, s.name, s.icon, base + subjects_copied, s.is_active)
      returning id into new_id;
    insert into topics (subject_id, title, position, is_active)
      select new_id, title, position, is_active from topics where subject_id = s.id and deleted_at is null;
    get diagnostics n = row_count;
    topics_copied := topics_copied + n;
    subjects_copied := subjects_copied + 1;
  end loop;
  return jsonb_build_object('subjects_copied', subjects_copied, 'subjects_skipped', subjects_skipped, 'topics_copied', topics_copied);
end $$;

revoke all on function reorder_subjects(uuid, uuid[]), reorder_topics(uuid, uuid[]), delete_subject(uuid), copy_syllabus(uuid, uuid)
  from public, anon, authenticated;
