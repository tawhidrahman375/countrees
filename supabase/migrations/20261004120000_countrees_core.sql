-- Countrees: accounts, server-side player state, billing events, free-tier counters, leaderboard and run receipts.
--
-- Every table has row level security ON and NO policies. The anon and authenticated roles can read and write nothing here.
-- The browser never touches a table. All access is from the /api functions with the service role key, which bypasses RLS.
-- Table privileges are revoked from anon and authenticated as well, so a mistake in RLS alone could not expose anything.
-- Every table that holds a user's rows references auth.users with ON DELETE CASCADE, so deleting the sign-in deletes the data.

-- the player: the economy json (coins, xp, trophies, bests, streak, owned skins, daily records), plus the billing columns.
-- subscriber is written only by the Stripe webhook. It is never read from the json.
create table public.players (
  user_id uuid primary key references auth.users (id) on delete cascade,
  username text,
  player jsonb not null default '{}'::jsonb,
  subscriber boolean not null default false,
  subscription_status text,
  stripe_customer_id text unique,
  stripe_subscription_id text,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  merged_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- every coin and xp change, appended by the server
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('coins', 'xp')),
  amount integer not null,
  reason text not null,
  run_id text,
  balance integer not null,
  created_at timestamptz not null default now()
);
create index transactions_user_created_idx on public.transactions (user_id, created_at desc);

-- Stripe event ids, so each event is handled once. A row without processed_at is retried.
create table public.stripe_events (
  event_id text primary key,
  type text not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

-- plays started per account per UTC day, for the free tier
create table public.daily_plays (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  count integer not null default 0 check (count >= 0),
  primary key (user_id, day)
);

-- the online leaderboard. One row per settled run (run_id is unique).
create table public.leaderboard (
  id uuid primary key default gen_random_uuid(),
  board_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  username text not null,
  score integer not null check (score >= 0),
  tie double precision,
  skin_id text,
  meta jsonb,
  run_id text unique,
  created_at timestamptz not null default now()
);
create index leaderboard_board_idx on public.leaderboard (board_id, score desc, tie asc nulls last, created_at);
create index leaderboard_user_idx on public.leaderboard (user_id);

-- a run id can be settled once, by one account
create table public.run_receipts (
  run_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index run_receipts_user_idx on public.run_receipts (user_id);

-- RLS on, no policies, no grants
alter table public.players enable row level security;
alter table public.transactions enable row level security;
alter table public.stripe_events enable row level security;
alter table public.daily_plays enable row level security;
alter table public.leaderboard enable row level security;
alter table public.run_receipts enable row level security;

revoke all on table public.players, public.transactions, public.stripe_events, public.daily_plays, public.leaderboard, public.run_receipts from anon, authenticated;

-- Counts one play for a user and UTC day unless the limit is already reached. Atomic, so two requests cannot both take the last play.
-- Called only by the service role.
create or replace function public.consume_play(p_user uuid, p_day date, p_limit integer)
returns table (allowed boolean, used integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v integer;
begin
  insert into public.daily_plays (user_id, day, count) values (p_user, p_day, 0) on conflict (user_id, day) do nothing;
  update public.daily_plays d set count = d.count + 1
    where d.user_id = p_user and d.day = p_day and d.count < p_limit
    returning d.count into v;
  if v is null then
    select d.count into v from public.daily_plays d where d.user_id = p_user and d.day = p_day;
    return query select false, v;
  else
    return query select true, v;
  end if;
end;
$$;

revoke execute on function public.consume_play(uuid, date, integer) from public, anon, authenticated;
grant execute on function public.consume_play(uuid, date, integer) to service_role;
