CREATE OR REPLACE FUNCTION public.fn_publish_tournament_blind_level(p_tournament_id uuid, p_lease_generation uuid, p_previous_level integer, p_next_level integer, p_small_blind numeric, p_big_blind numeric, p_ante numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t public.tournaments%ROWTYPE;
  v_state jsonb;
  v_rows integer;
  v_started_at timestamptz;
BEGIN
  IF p_tournament_id IS NULL OR p_lease_generation IS NULL
     OR p_previous_level IS NULL OR p_previous_level<0
     OR p_next_level IS NULL OR p_next_level<=p_previous_level
     OR p_small_blind IS NULL OR p_small_blind<0 OR p_small_blind>10000000
     OR p_big_blind IS NULL OR p_big_blind<=0 OR p_big_blind>10000000
     OR p_small_blind>p_big_blind
     OR p_ante IS NULL OR p_ante<0 OR p_ante>10000000 THEN
    RAISE EXCEPTION 'Invalid tournament blind transition' USING ERRCODE='22023';
  END IF;

  /* A PUBLISHED ANTE NEVER EXCEEDS ITS BIG BLIND (2026-09-21). The block
     above bounds the ante on its own and relates only the small blind to the
     big blind, so ante = 500 against big blind = 200 reached the lease fence
     as a well-formed level. Across production - 370 authored levels in 21
     structures, 2,176 commander levels, 37,286 published blind_level_state
     rows and 273,161 tables rows - the ante:bigBlind ratio has NEVER exceeded
     1.0.

     The ceiling is one big blind and not less: two structures (978824ab,
     4f8ff2b0) are genuine big blind antes authoring ante = bigBlind on 30 of
     32 levels, and AnteMath.ts reads `ante >= bigBlind` as "this structure
     authored a TOTAL". Equality is legal and untouched; only a strictly
     larger ante is refused. Stated separately from the bounds above so the
     refusal names the rule that was broken. */
  IF p_ante>p_big_blind THEN
    RAISE EXCEPTION 'Invalid tournament blind transition: ante % exceeds big blind %',
      p_ante, p_big_blind USING ERRCODE='22023';
  END IF;

  IF current_setting('app.smarter_data_actor',true) IS DISTINCT FROM 'tournament-manager'
     OR nullif(current_setting('app.smarter_tournament_id',true),'') IS DISTINCT FROM p_tournament_id::text
     OR nullif(current_setting('app.smarter_tournament_lease_generation',true),'') IS DISTINCT FROM p_lease_generation::text THEN
    RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED: blind transition authority does not match request'
      USING ERRCODE='42501';
  END IF;

  -- Same maintenance admission barrier and scoped settlement ordering as the
  -- existing tournament authorities. Heartbeats remain free to renew; a
  -- generation takeover waits for this short transaction to finish.
  PERFORM pg_advisory_xact_lock_shared(530090,1);
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id,NULL);
  PERFORM 1 FROM public.engine_tournament_leases l
   WHERE l.tournament_id=p_tournament_id AND l.protocol_version=2
     AND l.lease_generation=p_lease_generation
     AND l.heartbeat_at>=clock_timestamp()-interval '30 seconds'
   FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED: blind transition lease is stale'
      USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_t FROM public.tournaments
   WHERE id=p_tournament_id FOR UPDATE;
  IF NOT FOUND OR v_t.status IS DISTINCT FROM 'RUNNING' THEN
    RETURN jsonb_build_object('ok',false,'reason','tournament_not_running');
  END IF;
  IF COALESCE(v_t.on_break,false) OR public.fn_platform_frozen()
     OR (COALESCE(v_t.add_on_available,false)
         AND COALESCE(v_t.addon_period_triggered,false)
         AND NOT COALESCE(v_t.prize_pool_finalized,false)
         AND v_t.addon_period_ends_at>clock_timestamp()
         AND clock_timestamp()>=v_t.addon_period_ends_at-make_interval(mins =>
           LEAST(10,GREATEST(1,COALESCE(v_t.addon_break_minutes,1))))) THEN
    RETURN jsonb_build_object('ok',false,'reason','paused');
  END IF;
  v_state:=jsonb_build_object('index',p_next_level,
    'small_blind',p_small_blind,'big_blind',p_big_blind,'ante',p_ante);

  IF v_t.current_level=p_next_level AND v_t.blind_level_state=v_state THEN
    -- A lost response may be retried after a break has shifted the clock.
    -- Return the current durable anchor; never restore the old request time.
    RETURN jsonb_build_object('ok',true,'replayed',true,
      'tournament_id',p_tournament_id,'current_level',v_t.current_level,
      'level_started_at',v_t.level_started_at,'blind_level_state',v_state);
  END IF;
  IF v_t.current_level IS DISTINCT FROM p_previous_level THEN
    RAISE EXCEPTION 'Tournament blind transition does not follow its committed level'
      USING ERRCODE='55000';
  END IF;

  -- Parent-first table birth locking makes this a complete, stable field.
  PERFORM 1 FROM public.tables t
   WHERE t.tournament_id=p_tournament_id AND NOT COALESCE(t.is_deleted,false)
     AND lower(COALESCE(t.status::text,'')) NOT IN('closed','deleted','completed','cancelled','finished')
   ORDER BY t.id FOR UPDATE;
  UPDATE public.tables SET small_blind=p_small_blind,big_blind=p_big_blind,
    ante=p_ante,stakes=trim_scale(p_small_blind)::text||'/'||trim_scale(p_big_blind)::text
   WHERE tournament_id=p_tournament_id AND NOT COALESCE(is_deleted,false)
     AND lower(COALESCE(status::text,'')) NOT IN('closed','deleted','completed','cancelled','finished');
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  v_started_at:=clock_timestamp();
  UPDATE public.tournaments SET current_level=p_next_level,
    level_started_at=v_started_at,blind_level_state=v_state
   WHERE id=p_tournament_id;

  -- A trigger may suppress or alter a write without raising an SQL error.
  -- A successful receipt must describe the state that actually survived it.
  SELECT * INTO v_t FROM public.tournaments WHERE id=p_tournament_id;
  IF v_t.current_level IS DISTINCT FROM p_next_level
     OR v_t.level_started_at IS DISTINCT FROM v_started_at
     OR v_t.blind_level_state IS DISTINCT FROM v_state
     OR EXISTS (
       SELECT 1 FROM public.tables t WHERE t.tournament_id=p_tournament_id
        AND NOT COALESCE(t.is_deleted,false)
        AND lower(COALESCE(t.status::text,'')) NOT IN('closed','deleted','completed','cancelled','finished')
        AND (t.small_blind IS DISTINCT FROM p_small_blind
          OR t.big_blind IS DISTINCT FROM p_big_blind OR t.ante IS DISTINCT FROM p_ante
          OR t.stakes IS DISTINCT FROM trim_scale(p_small_blind)::text||'/'||trim_scale(p_big_blind)::text)
     ) THEN
    RAISE EXCEPTION 'Tournament blind publication was not fully acknowledged' USING ERRCODE='55000';
  END IF;

  RETURN jsonb_build_object('ok',true,'replayed',false,
    'tournament_id',p_tournament_id,'current_level',p_next_level,
    'level_started_at',v_started_at,'blind_level_state',v_state,'tables_updated',v_rows);
END;
$function$
