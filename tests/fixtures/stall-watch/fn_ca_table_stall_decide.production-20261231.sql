CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_decide(p_facts jsonb, p_ms bigint, p_now timestamp with time zone, p_maintenance boolean, p_engine_paused boolean)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE c_pause_bound CONSTANT bigint := 600000; v_week_boundary timestamptz;
BEGIN
  IF p_maintenance THEN RETURN 'maintenance_break'; END IF;
  -- Measured from the thaw (20261107032642): a table whose last hand predates
  -- the latest maintenance thaw is not stopped until 60 s after that thaw.
  IF (p_facts->>'maintenance_thawed_at')::timestamptz > p_now - interval '60 seconds'
     AND p_now - make_interval(secs => p_ms / 1000.0) < (p_facts->>'maintenance_thawed_at')::timestamptz THEN
    RETURN 'resuming_after_maintenance';
  END IF;
  IF COALESCE(p_engine_paused, false) AND p_ms < 60000 THEN RETURN 'engine_paused'; END IF;
  IF (p_facts->>'closed_arena')::boolean THEN RETURN 'diamond_arena_closed'; END IF;
  IF (p_facts->>'operator_halt')::boolean THEN RETURN 'operator_halt'; END IF;
  IF (p_facts->>'floor_park')::boolean THEN RETURN 'floor_park'; END IF;
  IF (p_facts->>'cash_break_started_at')::timestamptz > p_now - interval '15 minutes' THEN RETURN 'cash_break'; END IF;
  v_week_boundary := date_trunc('week', (p_now + interval '5 minutes') AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '8 hours';
  IF v_week_boundary > p_now + interval '5 minutes' THEN v_week_boundary := v_week_boundary - interval '7 days'; END IF;
  IF p_now BETWEEN v_week_boundary - interval '5 minutes' AND v_week_boundary + interval '30 minutes' THEN RETURN 'weekly_payout_window'; END IF;
  IF p_facts->>'tournament_id' IS NOT NULL THEN
    IF p_facts->>'stop_requested_at' IS NOT NULL THEN RETURN 'stop_requested'; END IF;
    IF p_facts->>'tournament_status' IS DISTINCT FROM 'RUNNING' THEN RETURN 'tournament_not_running'; END IF;
    IF (p_facts->>'started_at')::timestamptz > p_now - interval '1 minute' THEN RETURN 'before_start'; END IF;
    IF (p_facts->>'on_break')::boolean AND COALESCE((p_facts->>'break_ends_at')::timestamptz + interval '1 minute',
                    (p_facts->>'break_started_at')::timestamptz + interval '10 minutes') > p_now THEN RETURN 'tournament_break'; END IF;
    -- Synchronized break resume boundary (2026-11-28): clearPersistedBreak()
    -- commits on_break=false before engine.resumeDealing() resets ms_since_progress,
    -- so a /metrics scrape captured just before release (paused="1") and ingested
    -- just after the DB clear sees on_break=false with 300-365 s of break silence.
    -- Honor that bounded boundary only while the engine sample itself still says
    -- paused="1", within 8 minutes of break_started_at (5 m break + 2 m last-hand
    -- grace + 1 m margin), and only if the table was progressing up to the break.
    IF COALESCE(p_engine_paused, false)
       AND (p_facts->>'break_started_at')::timestamptz <= p_now
       AND (p_facts->>'break_started_at')::timestamptz > p_now - interval '8 minutes'
       AND p_now - make_interval(secs => p_ms / 1000.0) >= (p_facts->>'break_started_at')::timestamptz - interval '2 minutes' THEN
      RETURN 'tournament_break_resuming';
    END IF;
    IF (p_facts->>'addon_period_ends_at')::timestamptz + interval '1 minute' > p_now THEN RETURN 'add_on'; END IF;
    IF (p_facts->>'final_table_deal_open')::boolean THEN RETURN 'final_table_deal'; END IF;
    IF COALESCE((p_facts->>'sibling_tables')::int, 0) > COALESCE((p_facts->>'sibling_tables_silent')::int, 0)
       AND p_ms < c_pause_bound THEN RETURN 'waiting_on_other_tables'; END IF;
  END IF;
  RETURN NULL;
END;
$function$

