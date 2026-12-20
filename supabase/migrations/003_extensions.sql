-- Phase 4: topic extensions. Run AFTER 002_syllabus.sql.
-- For uploaded files, `content` holds the text extracted on the server and source_name keeps the original file name.
alter table topic_extensions add column if not exists source_name text;
create index if not exists topic_ext_live on topic_extensions (topic_id) where deleted_at is null;
