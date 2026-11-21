-- Free Pro launch spots: one row that the landing page reads and counts down.
--
-- pro_spots has a single row (id = 1). Anyone may read it (the landing page shows the live count). Nobody can write it directly:
-- RLS has a select policy and no write policies. The only way to take a spot is claim_pro_spot(), which decrements atomically in one
-- statement, so two people claiming the last spot at the same moment cannot both get it and the count never goes below zero.
create table public.pro_spots (
  id integer primary key check (id = 1),
  remaining integer not null check (remaining >= 0)
);
insert into public.pro_spots (id, remaining) values (1, 10);

alter table public.pro_spots enable row level security;
create policy "pro_spots are public to read" on public.pro_spots for select to anon, authenticated using (true);

-- Returns the spots left after the claim, or -1 when none were left.
create function public.claim_pro_spot() returns integer
language plpgsql security definer set search_path = '' as $$
declare left_after integer;
begin
  update public.pro_spots set remaining = remaining - 1 where id = 1 and remaining > 0 returning remaining into left_after;
  return coalesce(left_after, -1);
end $$;

revoke all on function public.claim_pro_spot() from public;
grant execute on function public.claim_pro_spot() to anon, authenticated;
