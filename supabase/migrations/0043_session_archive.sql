-- 0043_session_archive.sql
-- A finished masterclass's registrations move to Mindbird and off this site
-- (src/lib/archive.ts; design in docs/superpowers/specs/2026-11-30-masterclass-archive-to-mindbird-design.md).
-- Safe to run repeatedly.

set search_path = excel_to_ai, public;

-- Where each session's move stands, and what it held (the Sessions list keeps
-- showing these numbers after the rows are gone).
alter table excel_to_ai.webinar_sessions add column if not exists archive_state text
  check (archive_state in ('running', 'done', 'failed'));
alter table excel_to_ai.webinar_sessions add column if not exists archive_started_at timestamptz;
alter table excel_to_ai.webinar_sessions add column if not exists archived_at timestamptz;
alter table excel_to_ai.webinar_sessions add column if not exists archived_count integer;
alter table excel_to_ai.webinar_sessions add column if not exists archive_summary jsonb;
alter table excel_to_ai.webinar_sessions add column if not exists archive_error text;

-- The automatic move (daily), off until an admin switches it on.
alter table excel_to_ai.settings add column if not exists auto_archive_sessions boolean not null default false;

-- Meta click ids of moved registrations, kept 90 days from registration so a
-- later conversion (LeadSquared → Meta) still matches the ad click
-- (db.getLatestFbcForContact). Purged by the daily job.
create table if not exists excel_to_ai.contact_click_ids (
  id          bigserial primary key,
  email       text not null default '',
  phone       text not null default '',
  fbc         text,
  fbp         text,
  fbclid      text,
  created_at  timestamptz not null
);
create index if not exists contact_click_ids_email_idx on excel_to_ai.contact_click_ids (email);
create index if not exists contact_click_ids_phone_idx on excel_to_ai.contact_click_ids (phone);
create index if not exists contact_click_ids_created_idx on excel_to_ai.contact_click_ids (created_at);
alter table excel_to_ai.contact_click_ids enable row level security;
grant all on excel_to_ai.contact_click_ids to service_role;
grant all on sequence excel_to_ai.contact_click_ids_id_seq to service_role;

notify pgrst, 'reload schema';
