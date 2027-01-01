-- 20270101030616_add_on_batches_write_the_club_report_row_once.sql
--
-- ADD-ON BATCHES WRITE THE CLUB REPORT ROW ONCE, AT THEIR END (operational alerts 466877 and 466870).
--
-- WHAT WAS TRUE. Since 20261231203646 two batches of Horse add-ons of one event sell at once. Each adds up what it owes
-- the rows the whole event shares and writes them once, at its end, in one order. One shared row was missed:
-- ca_club_data_game_ct, one row per club, day and event, written by the Club Data trigger on every wallet row. A batch that
-- had sold to a player of club A held A's row to its end and then wanted club B's; the other batch held B's and wanted A's.
-- On 2027-01-01 at 02:53Z, in the 60-second add-on break of the Nightly 35K, that was about thirty deadlocks. Each one
-- costs a second of the break, and the Horse it refused has to be asked for again. The last add-on sold 0.9 seconds before
-- the break ended. The books stayed right: the club rows equal the sum of their players.
--
-- NOW. Inside an add-on batch of the event, and only there, that row is added up with the others and written once, in club
-- order, just before the wake. Every other writer writes it exactly as before: cash, entries, rebuys, prizes, bounties, a
-- person's add-on. What is paid, by whom, and what the reports add up to do not change.
-- @replaces-md5: public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)=975012c3c54380bd3e1390fcae7bf666
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=8929dacb042c1e8041439ec6049c68d3
-- @live-proof: position('fn_ca_addon_pass_collect' in pg_get_functiondef('public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)'::regprocedure)) > 0 AND position('ca_club_data_game_ct' in pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('service_role', 'public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)'::regprocedure)) IS DISTINCT FROM '975012c3c54380bd3e1390fcae7bf666'
     OR md5(pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) IS DISTINCT FROM '8929dacb042c1e8041439ec6049c68d3' THEN
    RAISE EXCEPTION 'ADD_ON_CLUB_ROW_20270101: the installed functions are not the ones this file was written against';
  END IF;
END $pre$;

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
  -- One row a club for the whole event. Inside an add-on batch of this event it is added up and written once at the
  -- batch's end: two batches that each held one club's row and wanted the other's locked each other (alert 466877).
  IF p_kind = 'TOURNAMENT' AND public.fn_ca_addon_pass_is_open(p_game) THEN
    IF COALESCE(p_at, now()) >= public.fn_ca_club_data_ct_live_from() THEN
      PERFORM public.fn_ca_addon_pass_collect(p_game, 'game:' || public.fn_ca_chicago_day(COALESCE(p_at, now()))::text || ':' || p_club::text || ':' || v.what, v.amount)
        FROM (VALUES ('fee', p_fee), ('buyins', p_buyins), ('cashouts', p_cashouts), ('winnings', p_winnings)) v(what, amount);
    END IF;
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
  v_pass jsonb;
  v_rows integer;
  v_held boolean := false;
  v_day record;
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
    FOR v_day IN SELECT split_part(e.key, ':', 2)::date AS stat_date, split_part(e.key, ':', 3)::uuid AS club_id,
        sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'fee') AS fee, sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'buyins') AS buyins,
        sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'cashouts') AS cashouts, sum(e.value::numeric) FILTER (WHERE split_part(e.key, ':', 4) = 'winnings') AS winnings
        FROM jsonb_each_text(v_pass) e WHERE e.key LIKE 'game:%' GROUP BY 1, 2 ORDER BY 2, 1 LOOP
      INSERT INTO public.ca_club_data_game_ct AS g (club_id, stat_date, kind, game_id, fee, buyins, cashouts, winnings, last_at)
      VALUES (v_day.club_id, v_day.stat_date, 'TOURNAMENT', p_tournament_id, v_day.fee, v_day.buyins, v_day.cashouts, v_day.winnings, now())
      ON CONFLICT (club_id, stat_date, game_id, src) DO UPDATE SET fee = g.fee + EXCLUDED.fee, buyins = g.buyins + EXCLUDED.buyins, cashouts = g.cashouts + EXCLUDED.cashouts,
        winnings = g.winnings + EXCLUDED.winnings, last_at = GREATEST(g.last_at, EXCLUDED.last_at);
    END LOOP;
    PERFORM public.fn_emit_tournament_manager_wake(p_tournament_id, 'addon');
    PERFORM set_config('lock_timeout', COALESCE(NULLIF(v_lock_timeout, ''), '0'), true);
  END IF;
  RETURN jsonb_build_object( 'ok', true, 'taken', v_taken, 'completed', v_completed, 'results', v_results );
END;
$fn_horse_addons_batch$;

REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer) TO service_role;

-- Made-up club and event, so no real row is read or written, and all of it is undone.
-- @probe-for: public.fn_ca_club_data_fact_put_pre_pacific
DO $probe$
DECLARE
  c_club constant uuid := '00000000-0000-4000-8000-000000000097';
  c_event constant uuid := '00000000-0000-4000-8000-000000000099';
  v_pass jsonb;
  v_rows integer;
BEGIN
  PERFORM set_config('ca.addon_pass_pool', jsonb_build_object('event', c_event, 'txid', txid_current()::text)::text, true);
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(c_club, current_date, 'TOURNAMENT', c_event, NULL, 0, 35, 0, -35, now());
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(c_club, current_date, 'TOURNAMENT', c_event, NULL, 0, 35, 0, -35, now());
  v_pass := current_setting('ca.addon_pass_pool', true)::jsonb;
  SELECT count(*) INTO v_rows FROM public.ca_club_data_game_ct g WHERE g.club_id = c_club AND g.game_id = c_event;
  IF v_rows <> 0 OR (SELECT sum(e.value::numeric) FROM jsonb_each_text(v_pass) e WHERE e.key LIKE 'game:%:buyins') IS DISTINCT FROM 70 THEN
    RAISE EXCEPTION 'inside a batch the club report row was not added up: % rows, %', v_rows, v_pass;
  END IF;
  PERFORM set_config('ca.addon_pass_pool', '', true);
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(c_club, current_date, 'TOURNAMENT', c_event, NULL, 0, 35, 0, -35, now());
  IF (SELECT sum(g.buyins) FROM public.ca_club_data_game_ct g WHERE g.club_id = c_club AND g.game_id = c_event) IS DISTINCT FROM 35 THEN
    RAISE EXCEPTION 'outside a batch the club report row was not written at once';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- An event and a Horse that do not exist: nothing is bought.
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
