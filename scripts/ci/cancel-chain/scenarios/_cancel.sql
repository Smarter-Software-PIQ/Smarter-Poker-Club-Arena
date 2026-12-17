-- The engine cancels (the lifecycle guard admits a cancellation with
-- registrants only from the engine identity), then replays the same call.
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT public.atomic_cancel_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-0000000000f0') AS cancelled;
SELECT public.atomic_cancel_tournament(:'tid'::uuid, 'a0000000-0000-0000-0000-0000000000f0') AS replayed;
-- Every wallet is whole again and the escrow closed at zero.
DO $whole$
BEGIN
  IF EXISTS (SELECT 1 FROM public.club_members m WHERE m.role = 'player' AND m.chip_balance <> 1000) THEN
    RAISE EXCEPTION 'SCENARIO FAILED: a wallet is not whole after the cancellation: %',
      (SELECT jsonb_agg(jsonb_build_object('user', m.user_id, 'balance', m.chip_balance)) FROM public.club_members m WHERE m.role = 'player');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_escrow e WHERE e.closed_at IS NULL OR e.prize_balance <> 0 OR e.bounty_balance <> 0 OR e.fee_balance <> 0) THEN
    RAISE EXCEPTION 'SCENARIO FAILED: an escrow did not close at zero';
  END IF;
END $whole$;
