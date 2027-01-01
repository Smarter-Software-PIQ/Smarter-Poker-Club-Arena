-- 20270101030100_an_add_on_batch_writes_each_club_total_once_at_its_end.sql
--
-- The first big break after 20261231203646 let an event's add-on batches sell side by side (Nightly 35K, December 31, 8:53 PM
-- Chicago): 27 purchases were refused with "deadlock detected" and two Horses who had ordered an add-on did not get one.
-- Nobody was charged for an add-on they did not get.
--
-- CAUSE. Every purchase also adds to ca_club_data_game_ct, one row for each club in each event. That row was not among the
-- shared rows a batch writes once at its end. Two batches that reached players of two clubs in opposite orders each held one
-- club's row and waited for the other's, a second at a time, until the deadlock check refused one of them. The stress runs did
-- not see it: that row is only written once a one-row settings table is filled, and the copy they ran on had it empty.
--
-- FIX. Inside a batch the club's total is added up like the event's other shared rows and written once, at the end, in club
-- order. Outside a batch, and for cash games, prizes, refunds and single purchases, the row is written exactly as before. The
-- sums are the same. A Horse refused only because another writer was in the way for a moment is left out of the batch's answer,
-- so the engine asks for it again at once instead of counting it as declined.
-- @replaces-md5: public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)=975012c3c54380bd3e1390fcae7bf666
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=8929dacb042c1e8041439ec6049c68d3
-- @live-proof: position('fn_ca_addon_pass_collect' in pg_get_functiondef('public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)'::regprocedure)) > 0 AND position('ca_club_data_game_ct' in pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_club_data_fact_put_pre_pacific(p_club uuid, p_day date, p_kind text, p_game uuid, p_user uuid, p_fee numeric, p_buyins numeric, p_cashouts numeric, p_winnings numeric, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.ca_club_data_fact AS f
    (club_id, stat_date, kind, game_id, user_id, fee, buyins, cashouts, winnings, last_at)
  VALUES (p_club, p_day, p_kind, p_game,
          COALESCE(p_user, '00000000-0000-0000-0000-000000000000'::uuid),
          COALESCE(p_fee, 0), COALESCE(p_buyins, 0), COALESCE(p_cashouts, 0),
          COALESCE(p_winnings, 0), COALESCE(p_at, now()))
  ON CONFLICT (club_id, stat_date, game_id, user_id) DO UPDATE
     SET fee = f.fee + EXCLUDED.fee,
         buyins = f.buyins + EXCLUDED.buyins,
         cashouts = f.cashouts + EXCLUDED.cashouts,
         winnings = f.winnings + EXCLUDED.winnings,
         last_at = GREATEST(f.last_at, EXCLUDED.last_at);
  -- 20261022103651: the same event, keyed by its America/Chicago day, from the
  -- Chicago cutover on (the one-time load owns everything before it).
  INSERT INTO public.ca_club_data_fact_ct AS c
    (club_id, stat_date, kind, game_id, user_id, fee, buyins, cashouts, winnings, last_at)
  SELECT p_club, public.fn_ca_chicago_day(COALESCE(p_at, now())), p_kind, p_game,
         COALESCE(p_user, '00000000-0000-0000-0000-000000000000'::uuid),
         COALESCE(p_fee, 0), COALESCE(p_buyins, 0), COALESCE(p_cashouts, 0),
         COALESCE(p_winnings, 0), COALESCE(p_at, now())
   WHERE COALESCE(p_at, now()) >= public.fn_ca_club_data_ct_live_from()
  ON CONFLICT (club_id, stat_date, game_id, user_id, src) DO UPDATE
     SET fee = c.fee + EXCLUDED.fee,
         buyins = c.buyins + EXCLUDED.buyins,
         cashouts = c.cashouts + EXCLUDED.cashouts,
         winnings = c.winnings + EXCLUDED.winnings,
         last_at = GREATEST(c.last_at, EXCLUDED.last_at);
  -- THE CLUB'S TOTAL OF THE GAME IS ONE ROW FOR EVERY PLAYER OF THE CLUB (20270101030100). Inside an add-on batch of this
  -- event it is added up and written once, at the batch's end, in club order. Written here, two batches that met two clubs
  -- in opposite orders each held the row the other waited for.
  IF p_kind = 'TOURNAMENT' AND COALESCE(p_at, now()) = now() AND now() >= public.fn_ca_club_data_ct_live_from()
     AND public.fn_ca_addon_pass_collect(p_game, 'game:' || public.fn_ca_chicago_day(now()) || ':' || p_club || ':buyins', p_buyins) THEN
    PERFORM public.fn_ca_addon_pass_collect(p_game, 'game:' || public.fn_ca_chicago_day(now()) || ':' || p_club || ':' || x.k, x.n)
      FROM (VALUES ('fee', p_fee), ('cashouts', p_cashouts), ('winnings', p_winnings)) x(k, n) WHERE COALESCE(x.n, 0) <> 0;
    RETURN;
  END IF;
  INSERT INTO public.ca_club_data_game_ct AS g
    (club_id, stat_date, kind, game_id, fee, buyins, cashouts, winnings, last_at)
  SELECT p_club, public.fn_ca_chicago_day(COALESCE(p_at, now())), p_kind, p_game,
         COALESCE(p_fee, 0), COALESCE(p_buyins, 0), COALESCE(p_cashouts, 0),
         COALESCE(p_winnings, 0), COALESCE(p_at, now())
   WHERE COALESCE(p_at, now()) >= public.fn_ca_club_data_ct_live_from()
  ON CONFLICT (club_id, stat_date, game_id, src) DO UPDATE
     SET fee = g.fee + EXCLUDED.fee,
         buyins = g.buyins + EXCLUDED.buyins,
         cashouts = g.cashouts + EXCLUDED.cashouts,
         winnings = g.winnings + EXCLUDED.winnings,
         last_at = GREATEST(g.last_at, EXCLUDED.last_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch(p_tournament_id uuid, p_horse_ids uuid[], p_current_level integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  v_pass jsonb;
  v_rows integer;
  v_held boolean := false;
  v_day record;
  v_game record;
  v_lock_timeout text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch is engine-only' USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL THEN RAISE EXCEPTION 'p_tournament_id is required' USING ERRCODE = '22004';
  END IF;
  IF p_horse_ids IS NULL OR cardinality(p_horse_ids) = 0 THEN RETURN jsonb_build_object( 'ok', true, 'taken', 0, 'completed', 0, 'results', '[]'::jsonb );
  END IF;
  SELECT trn.club_id INTO v_trn_club_id FROM public.tournaments trn WHERE trn.id = p_tournament_id;
  -- The pool this pass collects is written once, below, instead of once a Horse: every write of the event row runs its
  -- twenty-odd guards, its management event and its own index entries.
  PERFORM set_config('ca.addon_pass_pool', jsonb_build_object( 'event', p_tournament_id, 'txid', txid_current()::text, 'prize', 0, 'bounty', 0, 'purchases', 0 )::text, true);
  FOR v_rec IN WITH dedup AS ( SELECT DISTINCT u.horse_id FROM unnest(p_horse_ids) AS u(horse_id) WHERE u.horse_id IS NOT NULL ), bounded AS (
      SELECT d.horse_id FROM dedup d JOIN public.profiles pr ON pr.id = d.horse_id AND pr.is_horse IS TRUE ORDER BY d.horse_id ASC LIMIT 32 ),
    eligible AS ( SELECT b.horse_id, COALESCE( tp.tp_club_id, seat.seat_club_id, CASE WHEN seat.table_id IS NOT NULL THEN public.fn_seat_club_for_user(b.horse_id, seat.table_id, v_trn_club_id) END, v_trn_club_id ) AS paying_club_id, seat.table_id
        FROM bounded b LEFT JOIN LATERAL ( SELECT x.club_id AS tp_club_id FROM public.tournament_players x WHERE x.tournament_id = p_tournament_id AND x.user_id = b.horse_id LIMIT 1 ) tp ON true LEFT JOIN LATERAL (
          SELECT ts.table_id, ts.club_id AS seat_club_id FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
           WHERE tb.tournament_id = p_tournament_id AND ts.user_id = b.horse_id AND ts.left_at IS NULL ORDER BY ts.table_id ASC LIMIT 1
        ) seat ON true ) SELECT e.horse_id, e.table_id FROM eligible e ORDER BY e.table_id ASC NULLS LAST, e.paying_club_id ASC NULLS LAST, e.horse_id ASC LOOP
    -- Return what is bought before the 8 s limit cancels the call and undoes all of it. A Horse not in the answer has
    -- not been served, and the engine asks for it again at once.
    EXIT WHEN jsonb_array_length(v_results) > 0 AND clock_timestamp() - statement_timestamp() > interval '4 seconds';
    -- One table belongs to one pass at a time. The first is waited for while nothing else is held; any later one that is
    -- busy is left out of the answer, so two passes can never each hold a table the other waits for.
    IF v_rec.table_id IS NOT NULL THEN
      IF v_held THEN
        CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('atomic-table:' || v_rec.table_id::text, 0));
      ELSE
        PERFORM pg_advisory_xact_lock(hashtextextended('atomic-table:' || v_rec.table_id::text, 0));
        v_held := true;
      END IF;
    END IF;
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
      WHEN deadlock_detected OR lock_not_available OR serialization_failure THEN
        -- Another writer was in the way for a moment. That is no answer about this Horse, so it is left out of the answer and
        -- the engine asks for it again in the same break.
        PERFORM set_config('ca.tournament_rebuy_lane', '', true);
        CONTINUE;
      WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
        v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', false, 'success', false, 'result', NULL, 'sqlstate', v_sqlstate, 'error', v_sqlerrm ) );
    END;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
  END LOOP;
  v_pass := current_setting('ca.addon_pass_pool', true)::jsonb;
  PERFORM set_config('ca.addon_pass_pool', '', true);
  IF (v_pass->>'purchases')::integer > 0 THEN
    -- THE EVENT'S OWN ROWS, ONCE, LAST, IN THE PURCHASE'S OWN ORDER: event, escrow, club day, club game, wake. A pass waits here less
    -- than the one-second deadlock check, so against a hand save it is always the pass that gives way and is asked again.
    v_lock_timeout := current_setting('lock_timeout', true);
    PERFORM set_config('lock_timeout', '900ms', true);
    PERFORM 1 FROM public.tournaments t WHERE t.id = p_tournament_id AND t.status IN ('RUNNING', 'REGISTERING', 'ANNOUNCED') AND NOT COALESCE(t.prize_pool_finalized, false) FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'the event closed while its add-on pass was open' USING ERRCODE = '55000';
    END IF;
    UPDATE public.tournaments SET prize_pool = COALESCE(prize_pool, 0) + (v_pass->>'prize')::numeric, bounty_pool = COALESCE(bounty_pool, 0) + (v_pass->>'bounty')::numeric
     WHERE id = p_tournament_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Tournament vanished during add-on pass pool booking' USING ERRCODE = '55000';
    END IF;
    IF COALESCE((v_pass->>'escrow_gross')::numeric, 0) <> 0 THEN
      PERFORM public.fn_ca_escrow_apply( p_tournament_id, 'addon', p_gross_in => (v_pass->>'escrow_gross')::numeric, p_bounty_in => COALESCE((v_pass->>'escrow_bounty')::numeric, 0) );
    END IF;
    FOR v_day IN SELECT split_part(e.key, ':', 2)::date AS stat_date, split_part(e.key, ':', 3)::uuid AS club_id, e.value::numeric AS winnings FROM jsonb_each_text(v_pass) e WHERE e.key LIKE 'day:%' ORDER BY 2, 1 LOOP
      INSERT INTO public.ca_club_tournament_daily AS d (club_id, tournament_id, stat_date, winnings, updated_at) VALUES (v_day.club_id, p_tournament_id, v_day.stat_date, v_day.winnings, now())
      ON CONFLICT (club_id, tournament_id, stat_date) DO UPDATE SET winnings = d.winnings + EXCLUDED.winnings, updated_at = now();
    END LOOP;
    FOR v_game IN SELECT split_part(e.key, ':', 3)::uuid AS club_id, split_part(e.key, ':', 2)::date AS stat_date, COALESCE(sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'fee'), 0) AS fee,
        COALESCE(sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'buyins'), 0) AS buyins, COALESCE(sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'cashouts'), 0) AS cashouts,
        COALESCE(sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'winnings'), 0) AS winnings FROM jsonb_each_text(v_pass) e WHERE e.key LIKE 'game:%' GROUP BY 1, 2 ORDER BY 1, 2 LOOP
      INSERT INTO public.ca_club_data_game_ct AS g (club_id, stat_date, kind, game_id, fee, buyins, cashouts, winnings, last_at)
      VALUES (v_game.club_id, v_game.stat_date, 'TOURNAMENT', p_tournament_id, v_game.fee, v_game.buyins, v_game.cashouts, v_game.winnings, now())
      ON CONFLICT (club_id, stat_date, game_id, src) DO UPDATE SET fee = g.fee + EXCLUDED.fee, buyins = g.buyins + EXCLUDED.buyins, cashouts = g.cashouts + EXCLUDED.cashouts,
        winnings = g.winnings + EXCLUDED.winnings, last_at = GREATEST(g.last_at, EXCLUDED.last_at);
    END LOOP;
    PERFORM public.fn_emit_tournament_manager_wake(p_tournament_id, 'addon');
    PERFORM set_config('lock_timeout', COALESCE(NULLIF(v_lock_timeout, ''), '0'), true);
  END IF;
  RETURN jsonb_build_object( 'ok', true, 'taken', v_taken, 'completed', v_completed, 'results', v_results );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer) TO service_role;

-- @probe-for: public.fn_ca_club_data_fact_put_pre_pacific
DO $probe$
DECLARE v_event uuid := '00000000-0000-4000-8000-000000000099'; v_club uuid := '00000000-0000-4000-8000-000000000098'; v_pass jsonb;
BEGIN
  PERFORM set_config('ca.addon_pass_pool', jsonb_build_object('event', v_event, 'txid', txid_current()::text)::text, true);
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(v_club, (now() AT TIME ZONE 'UTC')::date, 'TOURNAMENT', v_event, v_club, 0, 35, 0, -35, now());
  v_pass := current_setting('ca.addon_pass_pool')::jsonb;
  IF public.fn_ca_club_data_ct_live_from() IS NOT NULL AND (EXISTS (SELECT 1 FROM public.ca_club_data_game_ct g WHERE g.club_id = v_club AND g.game_id = v_event)
     OR (v_pass->>('game:' || public.fn_ca_chicago_day(now()) || ':' || v_club || ':winnings'))::numeric IS DISTINCT FROM -35) THEN
    RAISE EXCEPTION 'a batch wrote the club total before its end: %', v_pass USING ERRCODE = '55000'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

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
