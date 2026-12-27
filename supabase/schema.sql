-- Run this once in the Supabase SQL editor.
-- It stores the filters of answered questions from the public demo. No patients and no counts.
create table if not exists public.released_queries (
  id bigint generated always as identity primary key,
  plan jsonb not null,
  created_at timestamptz not null default now()
);

-- Row level security with no policies: only the server's secret key can read or write.
alter table public.released_queries enable row level security;
grant select, insert on public.released_queries to service_role;
