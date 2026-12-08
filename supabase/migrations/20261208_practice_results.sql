-- practice_results: private results log written by the public practice site (anon = INSERT only).
create table public.practice_results (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  set_id text not null,
  set_title text,
  score_correct int,
  score_total int,
  score_pct numeric,
  domain_scores jsonb,
  guessed_count int,
  guessed_correct int,
  flagged_count int,
  time_taken_seconds int,
  timer_enabled boolean,
  time_limit_minutes int,
  answers jsonb,
  client_attempt_id text unique,
  user_agent text,
  app_version text,
  constraint pr_text_len check (
    char_length(set_id) between 1 and 100 and char_length(set_title) <= 200
    and char_length(client_attempt_id) between 1 and 100
    and char_length(user_agent) <= 300 and char_length(app_version) <= 50),
  constraint pr_scores check (
    score_total between 0 and 500 and score_correct between 0 and score_total
    and score_pct between 0 and 100
    and guessed_count between 0 and 500 and guessed_correct between 0 and guessed_count
    and flagged_count between 0 and 500
    and time_taken_seconds between 0 and 86400 * 2
    and (time_limit_minutes is null or time_limit_minutes between 1 and 1440)),
  constraint pr_answers check (
    jsonb_typeof(answers) = 'array' and jsonb_array_length(answers) <= 200
    and pg_column_size(answers) <= 100000),
  constraint pr_domains check (
    jsonb_typeof(domain_scores) = 'array' and jsonb_array_length(domain_scores) <= 50
    and pg_column_size(domain_scores) <= 10000),
  constraint pr_completed check (completed_at is null or completed_at between now() - interval '2 days' and now() + interval '1 day')
);
create index practice_results_completed_idx on public.practice_results (completed_at desc);

alter table public.practice_results enable row level security;
revoke all on table public.practice_results from anon, authenticated;
grant insert on table public.practice_results to anon;
create policy practice_results_insert_anon on public.practice_results
  for insert to anon with check (true);  -- row limits are enforced by the CHECK constraints above
