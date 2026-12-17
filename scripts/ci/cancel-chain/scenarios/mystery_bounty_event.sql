-- A mystery bounty event (buy-in 30, bounty 10, fee 3): the bounty rail is paid in
-- and returned per entry. Same field, unregistration and replay as the freezeout.
\set ON_ERROR_STOP 1
\ir _lib.sql
SELECT set_config('request.jwt.claims', :'owner_claims', false) \g /dev/null
SELECT public.fn_create_tournament(:'club', jsonb_build_object(
  'name', 'Verify Cancel mystery_bounty', 'type', 'mystery_bounty', 'gameVariant', 'NLH', 'buyIn', 30, 'rake', 3, 'bountyAmount', 10,
  'startingStack', 1000, 'maxPlayers', 100, 'minPlayers', 2, 'startTime', (now() + interval '30 minutes')::text,
  'blindStructure', '[{"level":1,"smallBlind":50,"bigBlind":100,"ante":0,"durationMinutes":8}]'::jsonb,
  'payoutStructure', '[{"place":1,"percentage":100}]'::jsonb, 'lateRegistrationLevels', 0, 'payoutPercent', 15, 'mysteryBountyMin', 1, 'mysteryBountyMax', 10, 'mysteryBountyPoolPercent', 100))
  AS created \gset
SELECT :'created'::jsonb ->> 'tournament_id' AS tid \gset
SELECT is_bounty, is_mystery_bounty, bounty_amount FROM public.tournaments WHERE id = :'tid'::uuid;
\ir _register.sql
SELECT round(sum(bounty_pool), 2) AS bounty_pool_before_cancel FROM public.tournaments WHERE id = :'tid'::uuid;
\ir _cancel.sql
