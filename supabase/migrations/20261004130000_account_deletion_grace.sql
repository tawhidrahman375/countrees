-- Account deletion that waits for the paid period to end, and the past_due grace period.
--
-- past_due_since: when the subscription first went past_due. Access is derived from it (api/_lib/players.js hasAccess), so it ends after
--   cfg.billing.graceDays without needing a job to flip a flag.
-- pending_deletion / deletion_date: the player asked to delete the account while a subscription was paid up. The subscription is set to cancel at
--   period end, the player keeps access, and every row is deleted at deletion_date (by the Stripe webhook when the subscription ends, or by the
--   daily /api/cron/purge job if that was missed).
-- Written only by the /api functions with the service role key. The table keeps RLS on and no policies.
alter table public.players
  add column past_due_since timestamptz,
  add column pending_deletion boolean not null default false,
  add column deletion_date timestamptz;

create index players_pending_deletion_idx on public.players (deletion_date) where pending_deletion;
