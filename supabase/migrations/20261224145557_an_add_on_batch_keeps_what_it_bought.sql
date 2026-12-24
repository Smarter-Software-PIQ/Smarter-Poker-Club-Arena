-- 20261224145557_an_add_on_batch_keeps_what_it_bought.sql
--
-- At 08:46 CST on 2026-12-24 a Satellite Into Nightly 35K add-on period lasted 90 seconds. Six batch calls in a row
-- reached the 8 s statement limit part way through their inserts. Each limit undid every purchase already made in its
-- call, so 48 s of the 90 bought nothing, and 4 Horses were left unserved.
--
-- The batch now stops starting purchases 4 s after its statement began and returns the ones it made. Everything else
-- in the body is unchanged: same order, same lane, same per-Horse receipt, so a repeated ask can never charge twice.
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=0e6f8f5c947bc7521a69a83bda5bcf20
-- @live-proof: position('interval ''4 seconds''' in pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch( p_tournament_id uuid, p_horse_ids uuid[], p_current_level integer DEFAULT NULL ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn_horse_addons_batch$
DECLARE
  v_trn_club_id uuid;
  v_rec record;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_taken integer := 0;
  v_completed integer := 0;
  v_ok_flag boolean;
  v_sqlstate text;
  v_sqlerrm text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch is engine-only' USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL THEN RAISE EXCEPTION 'p_tournament_id is required' USING ERRCODE = '22004';
  END IF;
  IF p_horse_ids IS NULL OR cardinality(p_horse_ids) = 0 THEN RETURN jsonb_build_object( 'ok', true, 'taken', 0, 'completed', 0, 'results', '[]'::jsonb );
  END IF;
  SELECT trn.club_id INTO v_trn_club_id FROM public.tournaments trn WHERE trn.id = p_tournament_id;
  FOR v_rec IN WITH dedup AS ( SELECT DISTINCT u.horse_id FROM unnest(p_horse_ids) AS u(horse_id) WHERE u.horse_id IS NOT NULL ), bounded AS (
      SELECT d.horse_id FROM dedup d JOIN public.profiles pr ON pr.id = d.horse_id AND pr.is_horse IS TRUE ORDER BY d.horse_id ASC LIMIT 32 ),
    eligible AS ( SELECT b.horse_id, COALESCE( tp.tp_club_id, seat.seat_club_id, CASE WHEN seat.table_id IS NOT NULL THEN public.fn_seat_club_for_user(b.horse_id, seat.table_id, v_trn_club_id) END, v_trn_club_id ) AS paying_club_id
        FROM bounded b LEFT JOIN LATERAL ( SELECT x.club_id AS tp_club_id FROM public.tournament_players x WHERE x.tournament_id = p_tournament_id AND x.user_id = b.horse_id LIMIT 1 ) tp ON true LEFT JOIN LATERAL (
          SELECT ts.table_id, ts.club_id AS seat_club_id FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
           WHERE tb.tournament_id = p_tournament_id AND ts.user_id = b.horse_id AND ts.left_at IS NULL ORDER BY ts.table_id ASC LIMIT 1
        ) seat ON true ) SELECT e.horse_id FROM eligible e ORDER BY e.paying_club_id ASC NULLS LAST, e.horse_id ASC LOOP
    -- Return what is bought before the 8 s limit cancels the call and undoes all of it. A Horse not in the answer has
    -- not been served, and the engine asks for it again at once.
    EXIT WHEN jsonb_array_length(v_results) > 0 AND clock_timestamp() - statement_timestamp() > interval '4 seconds';
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
    BEGIN
      v_res := public.process_tournament_rebuy( p_tournament_id, v_rec.horse_id, 'addon', NULL, NULL, p_current_level, NULL );
      v_ok_flag := COALESCE((v_res->>'success')::boolean, false);
      v_completed := v_completed + 1;
      IF v_ok_flag THEN v_taken := v_taken + 1;
      END IF;
      v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', true, 'success', v_ok_flag, 'result', v_res, 'sqlstate', NULL, 'error', NULL ) );
    EXCEPTION WHEN query_canceled THEN PERFORM set_config('ca.tournament_rebuy_lane', '', true);
        RAISE;
      WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
        v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', false, 'success', false, 'result', NULL, 'sqlstate', v_sqlstate, 'error', v_sqlerrm ) );
    END;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
  END LOOP;
  RETURN jsonb_build_object( 'ok', true, 'taken', v_taken, 'completed', v_completed, 'results', v_results );
END;
$fn_horse_addons_batch$;
REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) TO service_role;

-- @probe-for: public.fn_process_tournament_horse_addons_batch
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := public.fn_process_tournament_horse_addons_batch(
    '00000000-0000-4000-8000-000000000099'::uuid, ARRAY['00000000-0000-4000-8000-000000000098'::uuid], 1);
  IF v_res->>'ok' IS DISTINCT FROM 'true' OR jsonb_array_length(v_res->'results') <> 0 THEN
    RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch probe mismatch: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
