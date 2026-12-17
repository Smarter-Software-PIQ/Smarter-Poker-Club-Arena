-- A freezeout with four humans and two horses, every entry paid from its own
-- wallet through production's registration doors. Player 4 unregisters
-- (fn_unregister_from_tournament refunds that entitlement) and registers again,
-- so the cancellation meets one disposed and one live entitlement for the same
-- player. The engine then cancels the event (atomic_cancel_tournament), and the
-- same call is replayed: the second answer comes from the stored receipt.
\set ON_ERROR_STOP 1
\ir _lib.sql
SELECT set_config('request.jwt.claims', :'owner_claims', false) \g /dev/null
SELECT public.fn_create_tournament(:'club', jsonb_build_object(
  'name', 'Verify Cancel Freezeout', 'type', 'freezeout', 'gameVariant', 'NLH', 'buyIn', 20, 'rake', 2,
  'startingStack', 1000, 'maxPlayers', 100, 'minPlayers', 2, 'startTime', (now() + interval '30 minutes')::text,
  'blindStructure', '[{"level":1,"smallBlind":50,"bigBlind":100,"ante":0,"durationMinutes":8}]'::jsonb,
  'payoutStructure', '[{"place":1,"percentage":100}]'::jsonb, 'lateRegistrationLevels', 0, 'payoutPercent', 15))
  ->> 'tournament_id' AS tid \gset
\ir _register.sql
\ir _cancel.sql
