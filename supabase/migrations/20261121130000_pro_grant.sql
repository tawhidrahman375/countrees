-- Free Pro claims unlock real access.
--
-- players.pro_granted_at: set once, by POST /api/proclaim (service role), when someone takes one of the free launch spots. api/_lib/players.js
-- hasAccess() treats it like a live subscription, so the claimant plays unlimited and gets the premium skins. The Stripe webhook never touches it.
alter table public.players add column pro_granted_at timestamptz;

-- claim_pro_spot() used to be callable by the browser. Now only /api/proclaim (service role) may take a spot, so a script cannot drain the count
-- without an email, and one email takes at most one spot.
revoke execute on function public.claim_pro_spot() from anon, authenticated;
grant execute on function public.claim_pro_spot() to service_role;
