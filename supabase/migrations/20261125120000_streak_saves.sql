-- Soft capture on the paywall: someone who is about to leave can leave an email to get a streak reminder.
-- Written only by POST /api/player/streak-save (service role). No browser access: RLS is on and there are no policies.
create table public.streak_saves (
  email        text primary key check (email = lower(email) and length(email) <= 254),
  streak_count integer not null default 0 check (streak_count >= 0),
  source       text not null default 'paywall',
  created_at   timestamptz not null default now()
);
alter table public.streak_saves enable row level security;
revoke all on public.streak_saves from anon, authenticated;
grant all on public.streak_saves to service_role;
