-- A private match that its game ends, not its creator (December 31, 2026: both refunded Spins stayed
-- 'open' with their friends' seats still 'holding'). Opened, swept and refunded by production's own
-- functions, with every trigger and commit-time receipt check in force.
--   1. The 160 minute timeout refunds the Private Spin, and the nightly close the Private Heads-Up.
--   2. Each match is then 'cancelled' and its hold 'ended', in the sweep's own transaction.
--   3. The creator's close answers already_closed and pays nothing; another sweep finds nothing.
\set ON_ERROR_STOP 1
\ir _lib.sql
\set p1_claims '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000001"}'
SELECT md5(prosrc) = '2f4231e226b824ca4af8a29efc629f68' AS unfixed FROM pg_proc
 WHERE oid = 'public.fn_tournament_record_conclusion()'::regprocedure \gset
\if :unfixed
\ir ../../../../supabase/migrations/20270101063924_a_private_match_ends_with_its_game.sql
\endif
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT 'c0000000-0000-0000-0000-000000000001' AS spin_board, 'c0000000-0000-0000-0000-000000000002' AS hu_board \gset
SELECT public.fn_create_seat_first_game_atomic(:'spin_board'::uuid, jsonb_build_object(
  'club_id', :'club', 'name', '5 Chip Spin NLH', 'game_type', 'NLH', 'variant', 'spin', 'tournament_type', 'SPIN',
  'buy_in_amount', 5, 'buy_in_fee', 0, 'starting_chips', 300, 'max_players', 3, 'min_players', 3, 'table_size', 3,
  'blind_structure', '[{"level":1,"smallBlind":10,"bigBlind":20,"ante":0,"durationMinutes":3}]'::jsonb,
  'payout_structure', '[{"place":1,"percentage":100}]'::jsonb, 'start_time', (now() + interval '1 hour')::text)) ->> 'ok' AS spin_offered;
SELECT public.fn_create_seat_first_game_atomic(:'hu_board'::uuid, jsonb_build_object(
  'club_id', :'club', 'name', '1 Chip Heads Up NLH', 'game_type', 'NLH', 'variant', 'sng', 'tournament_type', 'SNG',
  'buy_in_amount', 0.95, 'buy_in_fee', 0.05, 'starting_chips', 1500, 'max_players', 2, 'min_players', 2, 'table_size', 2,
  'blind_structure', '[{"level":1,"smallBlind":10,"bigBlind":20,"ante":0,"durationMinutes":3}]'::jsonb,
  'payout_structure', '[{"place":1,"percentage":100}]'::jsonb, 'start_time', (now() + interval '1 hour')::text)) ->> 'ok' AS hu_offered;
SELECT set_config('request.jwt.claims', :'p1_claims', false) \g /dev/null
SELECT public.fn_create_private_seat_first_match(:'spin_board'::uuid) ->> 'tournament_id' AS spin_id \gset
SELECT public.fn_create_private_seat_first_match(:'hu_board'::uuid) ->> 'tournament_id' AS hu_id \gset
SELECT set_config('scenario.spin', :'spin_id', false), set_config('scenario.hu', :'hu_id', false) \g /dev/null
DO $bought$
BEGIN
  IF (SELECT chip_balance FROM public.club_members WHERE user_id = 'a0000000-0000-0000-0000-000000000001') <> 994
     OR (SELECT string_agg(m.status || ' ' || h.status, ',') FROM public.private_seat_first_matches m
           JOIN public.private_game_holds h USING (tournament_id)) IS DISTINCT FROM 'open holding,open holding' THEN
    RAISE EXCEPTION 'SCENARIO FAILED: two open matches should have cost the creator 6.00';
  END IF;
END $bought$;

-- 1. Both sweeps, as the engine runs them.
SET session_replication_role = replica;
INSERT INTO public.spin_fill_policy (id, unfilled_timeout_minutes) VALUES (true, 160)
  ON CONFLICT (id) DO UPDATE SET unfilled_timeout_minutes = 160;
UPDATE public.table_seats s SET joined_at = now() - interval '161 minutes'
  FROM public.tables t WHERE t.id = s.table_id AND t.tournament_id = :'spin_id'::uuid;
SET session_replication_role = origin;
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT r ->> 'expired' AS timed_out, r ->> 'failed' AS failed FROM public.fn_spin_expire_unfilled(50) r;
SELECT r ->> 'closed' AS nightly, r ->> 'failed' AS failed
  FROM public.fn_daily_window_close_seat_first_lobbies(10, (SELECT (((now() AT TIME ZONE p.time_zone)::date + p.spin_sng_stop)
         + interval '5 minutes') AT TIME ZONE p.time_zone FROM smarter_private.daily_window_policy p WHERE p.singleton)) r;

-- 3. The creator, and the sweeps again.
SELECT set_config('request.jwt.claims', :'p1_claims', false) \g /dev/null
SELECT r - 'tournament_id' AS spin_close_after FROM public.fn_close_private_seat_first_match(:'spin_id'::uuid) r;
SELECT r - 'tournament_id' AS hu_close_after FROM public.fn_close_private_seat_first_match(:'hu_id'::uuid) r;
SELECT set_config('request.jwt.claims', :'engine_claims', false) \g /dev/null
SELECT r ->> 'expired' AS timed_out_again FROM public.fn_spin_expire_unfilled(50) r;

-- 2. What is left.
DO $whole$
DECLARE v_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.club_members m WHERE m.role = 'player' AND m.chip_balance <> 1000) THEN
    RAISE EXCEPTION 'SCENARIO FAILED: a wallet is not whole: %',
      (SELECT jsonb_agg(jsonb_build_object('user', m.user_id, 'balance', m.chip_balance)) FROM public.club_members m WHERE m.role = 'player');
  END IF;
  FOREACH v_id IN ARRAY ARRAY[current_setting('scenario.spin')::uuid, current_setting('scenario.hu')::uuid] LOOP
    IF (SELECT t.status FROM public.tournaments t WHERE t.id = v_id) IS DISTINCT FROM 'CANCELLED'
       OR (SELECT r.refunded_count FROM public.tournament_cancellation_receipts r WHERE r.tournament_id = v_id) IS DISTINCT FROM 1
       OR (SELECT m.status FROM public.private_seat_first_matches m WHERE m.tournament_id = v_id) IS DISTINCT FROM 'cancelled'
       OR (SELECT h.status FROM public.private_game_holds h WHERE h.tournament_id = v_id) IS DISTINCT FROM 'ended' THEN
      RAISE EXCEPTION 'SCENARIO FAILED: match % did not end with its game: % %', v_id,
        (SELECT m.status FROM public.private_seat_first_matches m WHERE m.tournament_id = v_id),
        (SELECT h.status FROM public.private_game_holds h WHERE h.tournament_id = v_id);
    END IF;
  END LOOP;
  IF public.fn_private_game_live_holds() <> '[]'::jsonb THEN
    RAISE EXCEPTION 'SCENARIO FAILED: the engine is still told of a hold on a finished game';
  END IF;
END $whole$;
