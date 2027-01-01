-- 20270101030935_an_add_on_batch_writes_each_clubs_event_total_once_at_its_en.sql
--
-- WHAT HAPPENED. In the Nightly 35K's add-on break on January 1, 2027 (02:53Z, alert rows 466877 and 466870) the database
-- broke about 30 deadlocks in a minute, each after a one-second wait, and every one was two add-on batches of that event
-- writing ca_club_data_game_ct. It was the first large break after 20261231203646 let an event's batches sell side by side.
--
-- WHY. That file collects the rows a whole event shares and writes them once, at the end of a batch, in one order. It missed
-- this one: the event's Club Data total for each club. A batch took it at a club's first purchase and held it to the end.
-- Batches go table by table, and a table seats several clubs, so two batches took the same clubs' rows in different orders.
-- The losing purchase was refused, the batch went on to its next Horse still holding its first club, and met the other batch
-- again a second later.
--
-- NOW. Inside an add-on batch of the event, and only there, that total is added up with the other shared rows and written
-- once, at the end, in club order, under the same 900 ms wait that makes a batch give way before the deadlock check. A
-- purchase that fails takes its part back out with its subtransaction. The same numbers reach the same rows.
--
-- Everything else is unchanged: who pays, how much, each player's own Club Data rows, cash games, prizes, refunds, rebuys,
-- and every single purchase outside a batch. Both bodies are the installed ones with only the lines named here added.
-- @replaces-md5: public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)=975012c3c54380bd3e1390fcae7bf666
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=8929dacb042c1e8041439ec6049c68d3
-- @live-proof: position('game_winnings:' in pg_get_functiondef('public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamp with time zone)'::regprocedure)) > 0 AND position('ca_club_data_game_ct' in pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_club_data_fact_put_pre_pacific(p_club uuid, p_day date, p_kind text, p_game uuid, p_user uuid, p_fee numeric, p_buyins numeric, p_cashouts numeric, p_winnings numeric, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_key text;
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
  -- 20270101030935: every player of a club in an event shares this one row. Inside an add-on pass of the event it is added up
  -- and written once, at the end of the pass, in club order. Taken here, at the first purchase, and held until the pass
  -- ended, it made two passes that met the same two clubs in different order deadlock until the break was over.
  IF p_kind = 'TOURNAMENT' AND COALESCE(p_at, now()) >= public.fn_ca_club_data_ct_live_from() AND public.fn_ca_addon_pass_is_open(p_game) THEN
    v_key := public.fn_ca_chicago_day(COALESCE(p_at, now()))::text || ':' || p_club::text;
    PERFORM public.fn_ca_addon_pass_collect(p_game, 'game_fee:' || v_key, p_fee), public.fn_ca_addon_pass_collect(p_game, 'game_buyins:' || v_key, p_buyins),
      public.fn_ca_addon_pass_collect(p_game, 'game_cashouts:' || v_key, p_cashouts), public.fn_ca_addon_pass_collect(p_game, 'game_winnings:' || v_key, p_winnings);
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
REVOKE ALL ON FUNCTION public.fn_ca_club_data_fact_put_pre_pacific(uuid,date,text,uuid,uuid,numeric,numeric,numeric,numeric,timestamptz) FROM PUBLIC, anon, authenticated, service_role;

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
    -- THE EVENT'S OWN ROWS, ONCE, LAST, IN THE PURCHASE'S OWN ORDER: event, escrow, club day, club game total, wake. A pass waits here less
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
    -- Each club's Club Data total for the event (fn_ca_club_data_fact_put_pre_pacific added these up), clubs in order.
    FOR v_day IN SELECT split_part(e.key, ':', 2)::date AS stat_date, split_part(e.key, ':', 3)::uuid AS club_id, COALESCE(sum(e.value::numeric) FILTER (WHERE e.key LIKE 'game\_fee:%'), 0) AS fee,
        COALESCE(sum(e.value::numeric) FILTER (WHERE e.key LIKE 'game\_buyins:%'), 0) AS buyins, COALESCE(sum(e.value::numeric) FILTER (WHERE e.key LIKE 'game\_cashouts:%'), 0) AS cashouts,
        COALESCE(sum(e.value::numeric) FILTER (WHERE e.key LIKE 'game\_winnings:%'), 0) AS winnings FROM jsonb_each_text(v_pass) e WHERE e.key LIKE 'game\_%' GROUP BY 1, 2 ORDER BY 2, 1 LOOP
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

-- @probe-for: public.fn_ca_club_data_fact_put_pre_pacific
DO $probe$
DECLARE
  v_event uuid := '00000000-0000-4000-8000-000000000099'; v_club uuid := '00000000-0000-4000-8000-000000000097'; v_key text := public.fn_ca_chicago_day(now())::text || ':00000000-0000-4000-8000-000000000097'; v_pass jsonb;
BEGIN
  PERFORM set_config('ca.addon_pass_pool', jsonb_build_object('event', v_event, 'txid', txid_current()::text)::text, true);
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(v_club, CURRENT_DATE, 'TOURNAMENT', v_event, '00000000-0000-4000-8000-000000000098'::uuid, 1, 10, 0, -10, now());
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(v_club, CURRENT_DATE, 'TOURNAMENT', v_event, '00000000-0000-4000-8000-000000000096'::uuid, 1, 10, 0, -10, now());
  v_pass := current_setting('ca.addon_pass_pool', true)::jsonb;
  IF (v_pass->>('game_buyins:' || v_key))::numeric IS DISTINCT FROM 20 OR (v_pass->>('game_winnings:' || v_key))::numeric IS DISTINCT FROM -20 OR (v_pass->>('game_fee:' || v_key))::numeric IS DISTINCT FROM 2
     OR EXISTS (SELECT 1 FROM public.ca_club_data_game_ct g WHERE g.club_id = v_club) THEN
    RAISE EXCEPTION 'inside a batch the club total was not collected: %', v_pass USING ERRCODE = '55000';
  END IF;
  PERFORM set_config('ca.addon_pass_pool', '', true);
  PERFORM public.fn_ca_club_data_fact_put_pre_pacific(v_club, CURRENT_DATE, 'TOURNAMENT', v_event, '00000000-0000-4000-8000-000000000098'::uuid, 1, 10, 0, -10, now());
  IF (SELECT g.buyins FROM public.ca_club_data_game_ct g WHERE g.club_id = v_club AND g.game_id = v_event) IS DISTINCT FROM 10::numeric THEN
    RAISE EXCEPTION 'outside a batch the club total was not written' USING ERRCODE = '55000';
  END IF;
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
