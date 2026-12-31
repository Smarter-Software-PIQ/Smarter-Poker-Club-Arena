-- The creator of a Private Spin and of a Private Heads-Up presses Unregister & Close
-- (December 31, 2026: 14 presses, 14 refusals). Each match is opened by production's own
-- fn_create_private_seat_first_match from an offered board, so the buy-in, the hold, the
-- lifecycle guards, the refund and the cancellation receipt are all production's.
--   1. Before 20261231042409 the close is refused and nothing moves.
--   2. With it, the match is cancelled with its receipt and the wallet is whole.
--   3. A second press answers already_closed and pays nothing.
--   4. A stranger, and a club operator who did not open it, are answered not_creator.
-- Each statement below is its own transaction, so the commit-time receipt check runs.
\set ON_ERROR_STOP 1
\ir _lib.sql
\set p1_claims '{"sub":"a0000000-0000-0000-0000-000000000001","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000001"}'
\set p2_claims '{"sub":"a0000000-0000-0000-0000-000000000002","role":"authenticated","session_id":"b0000000-0000-0000-0000-000000000002"}'
-- Seat-first games close from 3 to 6 AM Chicago. This proof is not about that clock.
SET session_replication_role = replica;
UPDATE smarter_private.daily_window_policy
   SET time_zone = CASE WHEN (now() AT TIME ZONE 'UTC')::time BETWEEN '02:00' AND '07:00' THEN 'Asia/Tokyo' ELSE 'UTC' END;
SET session_replication_role = origin;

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
SELECT public.fn_create_private_seat_first_match(:'spin_board'::uuid) AS spin_match \gset
SELECT public.fn_create_private_seat_first_match(:'hu_board'::uuid) AS hu_match \gset
SELECT :'spin_match'::jsonb ->> 'ok' AS spin_opened, :'spin_match'::jsonb ->> 'reason' AS spin_reason,
       :'hu_match'::jsonb ->> 'ok' AS hu_opened, :'hu_match'::jsonb ->> 'reason' AS hu_reason;
SELECT :'spin_match'::jsonb ->> 'tournament_id' AS spin_id, :'hu_match'::jsonb ->> 'tournament_id' AS hu_id \gset
SELECT set_config('scenario.spin', :'spin_id', false), set_config('scenario.hu', :'hu_id', false) \g /dev/null
DO $bought$
BEGIN
  IF (SELECT chip_balance FROM public.club_members WHERE user_id = 'a0000000-0000-0000-0000-000000000001') <> 994 THEN
    RAISE EXCEPTION 'SCENARIO FAILED: the creator should have paid 6.00 for the two matches';
  END IF;
END $bought$;

-- 1. Today's function, where it is still installed.
SELECT md5(pg_get_functiondef('public.fn_close_private_seat_first_match(uuid)'::regprocedure))
         = '0b18540a403a33dd0a99c864a76e0263' AS unfixed \gset
\if :unfixed
DO $refused$
BEGIN
  BEGIN
    PERFORM public.fn_close_private_seat_first_match(current_setting('scenario.spin')::uuid);
    RAISE EXCEPTION 'SCENARIO FAILED: the unfixed close was expected to be refused';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Tournament lifecycle changes must use fn_close_managed_game' THEN RAISE; END IF;
  END;
  IF (SELECT chip_balance FROM public.club_members WHERE user_id = 'a0000000-0000-0000-0000-000000000001') <> 994 THEN
    RAISE EXCEPTION 'SCENARIO FAILED: a refused close moved chips';
  END IF;
END $refused$;
SELECT set_config('request.jwt.claims', '', false) \g /dev/null
\ir ../../../../supabase/migrations/20261231042409_a_private_match_closes_through_the_receipted_cancellation.sql
\endif

-- 4. Not the creator.
SELECT set_config('request.jwt.claims', :'p2_claims', false) \g /dev/null
SELECT public.fn_close_private_seat_first_match(:'spin_id'::uuid) ->> 'reason' AS stranger;
SELECT set_config('request.jwt.claims', :'owner_claims', false) \g /dev/null
SELECT public.fn_close_private_seat_first_match(:'spin_id'::uuid) ->> 'reason' AS operator;

-- 2 and 3. The creator, twice each.
SELECT set_config('request.jwt.claims', :'p1_claims', false) \g /dev/null
SELECT r - 'tournament_id' AS spin_closed, auth.uid() AS still_signed_in
  FROM public.fn_close_private_seat_first_match(:'spin_id'::uuid) r;
SELECT r - 'tournament_id' AS spin_again FROM public.fn_close_private_seat_first_match(:'spin_id'::uuid) r;
SELECT r - 'tournament_id' AS hu_closed FROM public.fn_close_private_seat_first_match(:'hu_id'::uuid) r;
SELECT r - 'tournament_id' AS hu_again FROM public.fn_close_private_seat_first_match(:'hu_id'::uuid) r;

DO $whole$
DECLARE v_id uuid; v_receipt jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM 'a0000000-0000-0000-0000-000000000001'::uuid THEN
    RAISE EXCEPTION 'SCENARIO FAILED: the close did not put the caller''s identity back';
  END IF;
  IF COALESCE(current_setting('app.managed_game_lifecycle', true), '') <> '' THEN
    RAISE EXCEPTION 'SCENARIO FAILED: the close left the lifecycle guard open';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members m WHERE m.role = 'player' AND m.chip_balance <> 1000) THEN
    RAISE EXCEPTION 'SCENARIO FAILED: a wallet is not whole after the close: %',
      (SELECT jsonb_agg(jsonb_build_object('user', m.user_id, 'balance', m.chip_balance)) FROM public.club_members m WHERE m.role = 'player');
  END IF;
  FOREACH v_id IN ARRAY ARRAY[current_setting('scenario.spin')::uuid, current_setting('scenario.hu')::uuid] LOOP
    v_receipt := public.fn_ca_tournament_cancellation_receipt(v_id, 'a0000000-0000-0000-0000-000000000001');
    IF v_receipt ->> 'fully_settled' IS DISTINCT FROM 'true'
       OR (SELECT t.status FROM public.tournaments t WHERE t.id = v_id) IS DISTINCT FROM 'CANCELLED'
       OR (SELECT m.status FROM public.private_seat_first_matches m WHERE m.tournament_id = v_id) IS DISTINCT FROM 'closed'
       OR EXISTS (SELECT 1 FROM public.tables tb WHERE tb.tournament_id = v_id AND tb.status <> 'closed')
       OR EXISTS (SELECT 1 FROM public.tournament_escrow e WHERE e.tournament_id = v_id
                     AND (e.closed_at IS NULL OR e.prize_balance <> 0 OR e.bounty_balance <> 0 OR e.fee_balance <> 0)) THEN
      RAISE EXCEPTION 'SCENARIO FAILED: match % did not close whole', v_id;
    END IF;
  END LOOP;
END $whole$;
