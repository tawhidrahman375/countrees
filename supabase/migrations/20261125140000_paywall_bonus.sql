-- Paywall bonus game: leave an email, get one more free play today.
--
-- streak_saves.bonus_claimed: one bonus per email address, claimed atomically by claim_streak_bonus() so two requests cannot both win.
-- daily_plays.bonus: one bonus per signed-in account per UTC day. grant_day_bonus() takes one play off today's count (so the player gets one more
-- under the existing limit) and sets bonus = 1, so a second email on the same account the same day gives nothing.
alter table public.streak_saves add column bonus_claimed boolean not null default false;
alter table public.streak_saves add column bonus_claimed_at timestamptz;

alter table public.daily_plays add column bonus integer not null default 0 check (bonus between 0 and 1);

create or replace function public.claim_streak_bonus(p_email text, p_streak integer)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v boolean;
begin
  insert into public.streak_saves (email, streak_count, source, bonus_claimed, bonus_claimed_at)
    values (p_email, greatest(p_streak, 0), 'paywall_bonus', true, now())
  on conflict (email) do update
    set streak_count = excluded.streak_count, source = 'paywall_bonus', bonus_claimed = true, bonus_claimed_at = now()
    where public.streak_saves.bonus_claimed = false
  returning true into v;
  return coalesce(v, false);
end;
$$;

create or replace function public.grant_day_bonus(p_user uuid, p_day date)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v boolean;
begin
  insert into public.daily_plays (user_id, day, count) values (p_user, p_day, 0) on conflict (user_id, day) do nothing;
  update public.daily_plays d set count = greatest(d.count - 1, 0), bonus = 1
    where d.user_id = p_user and d.day = p_day and d.bonus = 0
    returning true into v;
  return coalesce(v, false);
end;
$$;

revoke execute on function public.claim_streak_bonus(text, integer) from public, anon, authenticated;
grant execute on function public.claim_streak_bonus(text, integer) to service_role;
revoke execute on function public.grant_day_bonus(uuid, date) from public, anon, authenticated;
grant execute on function public.grant_day_bonus(uuid, date) to service_role;
