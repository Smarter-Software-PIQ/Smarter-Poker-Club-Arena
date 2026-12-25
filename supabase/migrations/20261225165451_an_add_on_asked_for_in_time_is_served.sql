-- 20261225165451_an_add_on_asked_for_in_time_is_served.sql
--
-- One event's add-ons are bought one at a time, so when the break ends a large field can still be standing in line. The
-- purchase judged each buyer by the clock when its turn came: a player who asked with seconds to spare was refused for
-- the length of the line in front of them. On December 24 the Nightly 35K closed on 113 waiting Horses that way.
--
-- WHAT CHANGES. The deadline does not move and nobody who asks after it is served.
--  1. process_tournament_rebuy judges an add-on by when the request reached the database (statement_timestamp), not by
--     when its turn came. A Horse is also in time when the engine recorded it during the break (2), for at most 60 s
--     after the end. Every other rule is untouched: a finalized pool, a lost seat or a second add-on still refuses.
--  2. fn_ca_order_tournament_horse_addons, for the engine only, records the Horses of one offer while the break is
--     open. It moves no chips. The engine sends purchases one batch at a time, so without the record a Horse's request
--     would count from its batch. A person needs no record: their own request is it.
--  3. fn_close_tournament_addon_period joins the event's purchase line before it takes the settlement lane, so it
--     closes the pool behind the requests already waiting, not in front of them. Nothing that holds the settlement
--     lane waits for that line, so the order of locks stays one-way.
-- @replaces-md5: public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)=4fb1efabc14c8cefd9030ddf044a3e1e
-- @replaces-md5: public.fn_close_tournament_addon_period(uuid,text)=d5e0ba63cb0540f4fbfa5b84563b7ca4
-- @live-proof: md5(pg_get_functiondef('public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure)) = '9b314911999c681b20bd7bbf561021c4'
-- @live-proof: md5(pg_get_functiondef('public.fn_close_tournament_addon_period(uuid,text)'::regprocedure)) = 'c85656de7e6244ba23ccb6261ee40b1b'
-- @live-proof: NOT has_table_privilege('authenticated', 'public.tournament_addon_orders', 'SELECT') AND NOT has_function_privilege('authenticated', 'public.fn_ca_order_tournament_horse_addons(uuid,uuid[])', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_ca_order_tournament_horse_addons(uuid,uuid[])', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.tournament_addon_orders (
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL,
  ordered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tournament_id, user_id)
);
COMMENT ON TABLE public.tournament_addon_orders IS
  'Horses the engine recorded as asking for their add-on while the add-on break was open. No chips. Kept two days.';
CREATE INDEX tournament_addon_orders_ordered_at ON public.tournament_addon_orders (ordered_at);
ALTER TABLE public.tournament_addon_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tournament_addon_orders FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_ca_addon_was_asked_in_time(p_tournament_id uuid, p_user_id uuid, p_ends_at timestamptz)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $asked$
BEGIN
  IF p_ends_at IS NULL THEN RETURN false; END IF;
  IF statement_timestamp() < p_ends_at THEN RETURN true; END IF;
  RETURN clock_timestamp() < p_ends_at + interval '60 seconds'
     AND EXISTS (SELECT 1 FROM public.tournament_addon_orders o
                  WHERE o.tournament_id = p_tournament_id AND o.user_id = p_user_id AND o.ordered_at < p_ends_at);
END;
$asked$;
REVOKE ALL ON FUNCTION public.fn_ca_addon_was_asked_in_time(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.fn_ca_order_tournament_horse_addons(p_tournament_id uuid, p_user_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $order$
DECLARE
  v_t record;
  v_now timestamptz;
  v_ordered integer;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_order_tournament_horse_addons is engine-only' USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL OR p_user_ids IS NULL OR cardinality(p_user_ids) > 10000 THEN
    RAISE EXCEPTION 'a tournament and at most 10000 players are required' USING ERRCODE = '22023';
  END IF;
  SELECT t.status, t.add_on_available, t.addon_period_triggered, t.prize_pool_finalized,
         t.addon_period_started_at, t.addon_period_ends_at
    INTO v_t FROM public.tournaments t WHERE t.id = p_tournament_id;
  v_now := clock_timestamp();
  IF NOT FOUND OR upper(COALESCE(v_t.status::text, '')) <> 'RUNNING'
     OR v_t.add_on_available IS NOT TRUE OR v_t.addon_period_triggered IS NOT TRUE
     OR v_t.prize_pool_finalized IS TRUE
     OR v_t.addon_period_started_at IS NULL OR v_t.addon_period_ends_at IS NULL
     OR v_now < v_t.addon_period_started_at OR v_now >= v_t.addon_period_ends_at
     OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'addon_period_not_open');
  END IF;
  DELETE FROM public.tournament_addon_orders o WHERE o.ordered_at < v_now - interval '2 days';
  INSERT INTO public.tournament_addon_orders (tournament_id, user_id, ordered_at)
  SELECT p_tournament_id, tp.user_id, v_now
    FROM public.tournament_players tp
    JOIN public.profiles pr ON pr.id = tp.user_id AND pr.is_horse IS TRUE
   WHERE tp.tournament_id = p_tournament_id AND tp.user_id = ANY (p_user_ids)
     AND tp.status = 'playing' AND tp.chips > 0 AND tp.add_on IS NOT TRUE
  ON CONFLICT (tournament_id, user_id) DO NOTHING;
  GET DIAGNOSTICS v_ordered = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'ordered', v_ordered, 'ends_at', v_t.addon_period_ends_at);
END;
$order$;
REVOKE ALL ON FUNCTION public.fn_ca_order_tournament_horse_addons(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_order_tournament_horse_addons(uuid, uuid[]) TO service_role;

DO $edit$
DECLARE
  v_buy text := pg_get_functiondef('public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure);
  v_close text := pg_get_functiondef('public.fn_close_tournament_addon_period(uuid,text)'::regprocedure);
  v_late constant text := 'OR clock_timestamp()>=v_t.addon_period_ends_at THEN';
BEGIN
  IF md5(v_buy) IS DISTINCT FROM '4fb1efabc14c8cefd9030ddf044a3e1e'
     OR md5(v_close) IS DISTINCT FROM 'd5e0ba63cb0540f4fbfa5b84563b7ca4' THEN
    RAISE EXCEPTION 'add-on-asked-in-time: pre-image drift: % %', md5(v_buy), md5(v_close);
  END IF;
  IF (length(v_buy) - length(replace(v_buy, v_late, ''))) / length(v_late) <> 1 THEN
    RAISE EXCEPTION 'add-on-asked-in-time: the line to change is not there once';
  END IF;
  -- ADDON_ASKED_IN_TIME_20261225
  EXECUTE replace(v_buy, v_late,
    'OR NOT public.fn_ca_addon_was_asked_in_time(p_tournament_id,p_user_id,v_t.addon_period_ends_at) THEN');
END $edit$;

-- Written out whole, from the body checked above, with the purchase line added.
CREATE OR REPLACE FUNCTION public.fn_close_tournament_addon_period(p_tournament_id uuid, p_source text DEFAULT 'engine.addon_period_end'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_result jsonb;
BEGIN
  /* THE LANE BEFORE THE ROW (2026-10-25). G shared, then T(id) exclusive,
     then the tournaments row: the order of every other writer of this
     event. Finalizing the pool here fires the deferred payer, which asks
     for T(id) exclusive at COMMIT; holding the row without the lane made
     that a deadlock with any rebuy, add-on or hand that holds T(id) and
     waits for the row. Taken first, the payer's request is re-entrant. */
  IF p_tournament_id IS NOT NULL THEN
    -- ADDON_ASKED_IN_TIME_20261225: behind every purchase already waiting for this event, not in front of it.
    PERFORM pg_advisory_xact_lock(hashtextextended('ca:tournament-rebuy-lane:v1:'||p_tournament_id::text,0));
    PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
  END IF;
  SELECT * INTO v_t
    FROM public.tournaments
   WHERE id=p_tournament_id
   -- @lifecycle-exclusive-lock: the pool closes for good here; the same lock since 20261025030526.
   FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reason','not_found'); END IF;
  IF v_t.addon_period_started_at IS NULL OR v_t.addon_period_ends_at IS NULL THEN
    RETURN jsonb_build_object('ok',false,'reason','addon_period_not_started');
  END IF;
  IF clock_timestamp()<v_t.addon_period_ends_at
     AND NOT COALESCE(v_t.prize_pool_finalized,false) THEN
    RETURN jsonb_build_object(
      'ok',false,'reason','addon_period_open','ends_at',v_t.addon_period_ends_at);
  END IF;

  v_result := public.fn_finalize_tournament_entry_pool_locked(
    p_tournament_id,p_source,'addon');
  IF COALESCE((v_result->>'ok')::boolean,false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Add-on close could not fund/finalize its prize pool: %',
      COALESCE(v_result->>'reason','unknown') USING ERRCODE='55000';
  END IF;
  RETURN v_result || jsonb_build_object(
    'closed',true,'ends_at',v_t.addon_period_ends_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_close_tournament_addon_period(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_close_tournament_addon_period(uuid, text) TO service_role;

-- @probe-for: public.fn_ca_order_tournament_horse_addons
-- @probe-for: public.fn_ca_addon_was_asked_in_time
DO $probe$
BEGIN
  IF (public.fn_ca_order_tournament_horse_addons('00000000-0000-4000-8000-000000000000'::uuid, ARRAY[]::uuid[])->>'ok')::boolean IS NOT FALSE
     OR public.fn_ca_addon_was_asked_in_time(gen_random_uuid(), gen_random_uuid(), now() + interval '1 hour') IS NOT TRUE
     OR public.fn_ca_addon_was_asked_in_time(gen_random_uuid(), gen_random_uuid(), now() - interval '1 second') IS NOT FALSE THEN
    RAISE EXCEPTION 'an add-on deadline is judged wrongly';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.process_tournament_rebuy
DO $probe$
BEGIN
  BEGIN
    PERFORM public.process_tournament_rebuy(NULL, NULL, 'addon', 0, 0, NULL, NULL);
    RAISE EXCEPTION 'process_tournament_rebuy expected 22023 or 28000 on NULL inputs';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN NULL;
    WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_close_tournament_addon_period
DO $probe$
BEGIN
  IF public.fn_close_tournament_addon_period(gen_random_uuid(), 'migration probe')->>'reason' IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'an add-on period is closed for a tournament that does not exist';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
