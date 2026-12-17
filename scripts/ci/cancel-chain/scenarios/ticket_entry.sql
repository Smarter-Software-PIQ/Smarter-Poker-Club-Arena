-- A freezeout where player 3 enters on a tournament entry ticket the club owner
-- issued from his own wallet (fn_issue_tournament_entry_ticket, then
-- fn_register_for_tournament_with_ticket): the cancellation meets a
-- tournament_ticket entitlement beside the wallet charges of the others.
\set ON_ERROR_STOP 1
\ir _lib.sql
SELECT set_config('request.jwt.claims', :'owner_claims', false) \g /dev/null
SELECT public.fn_create_tournament(:'club', jsonb_build_object(
  'name', 'Verify Cancel Ticket', 'type', 'freezeout', 'gameVariant', 'NLH', 'buyIn', 20, 'rake', 2,
  'startingStack', 1000, 'maxPlayers', 100, 'minPlayers', 2, 'startTime', (now() + interval '30 minutes')::text,
  'blindStructure', '[{"level":1,"smallBlind":50,"bigBlind":100,"ante":0,"durationMinutes":8}]'::jsonb,
  'payoutStructure', '[{"place":1,"percentage":100}]'::jsonb, 'lateRegistrationLevels', 0, 'payoutPercent', 15))
  ->> 'tournament_id' AS tid \gset
SELECT public.fn_issue_tournament_entry_ticket(:'club', 'a0000000-0000-0000-0000-000000000003', :'tid'::uuid,
  'Verify entry ticket', 'verify-ticket-3', 20) AS issued \gset
SELECT :'issued';
SELECT id AS ticket FROM public.tournament_tickets WHERE holder_id = 'a0000000-0000-0000-0000-000000000003' \gset
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000003","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000003"}', false) \g /dev/null
SELECT public.fn_register_for_tournament_with_ticket(:'tid'::uuid, :'ticket'::uuid) AS ticket_entry;
SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000001"}', false) \g /dev/null
SELECT public.fn_register_for_tournament(:'tid'::uuid) ->> 'ok' AS registered_1;
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT public.fn_register_horse_for_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-000000000005') ->> 'ok' AS horse_5;
SELECT entitlement_kind, user_id, gross FROM public.tournament_refund_entitlements ORDER BY entitlement_kind, user_id;
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT public.atomic_cancel_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-0000000000f0') AS cancelled;
SELECT public.atomic_cancel_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-0000000000f0') AS replayed;
SELECT user_id, chip_balance FROM public.club_members ORDER BY user_id;
SELECT status, holder_id, value FROM public.tournament_tickets ORDER BY created_at;
