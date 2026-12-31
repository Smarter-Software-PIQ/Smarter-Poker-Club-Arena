CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_tick(p_threshold_ms bigint DEFAULT 60000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '15s'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_status integer;
  v_body text;
  v_prev_timeout text;
BEGIN
  IF public.fn_platform_frozen() AND ( EXISTS ( SELECT 1 FROM public.engine_maintenance_break b WHERE b.enforce_freeze AND b.phase = 'counting_down' AND b.break_started_at <= v_now AND b.break_ends_at > v_now
         AND b.break_ends_at > b.break_started_at AND b.break_ends_at <= b.break_started_at + interval '12 minutes' ) OR EXISTS (
      SELECT 1 FROM public.engine_maintenance_thaws t WHERE t.contract_version = 3 AND COALESCE((t.shifted->>'complete')::boolean, false) AND t.freeze_started_at <= v_now AND t.release_target_at > v_now AND t.release_target_at > t.freeze_started_at
         AND t.release_target_at <= t.freeze_started_at + interval '12 minutes' ) ) THEN RETURN jsonb_build_object('skipped', 'bounded_maintenance_freeze');
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('ca-table-stall-watch')) THEN RETURN jsonb_build_object('skipped', 'overlap');
  END IF;
  BEGIN
    SELECT c.value INTO v_prev_timeout FROM extensions.http_list_curlopt() c WHERE c.curlopt = 'CURLOPT_TIMEOUT_MS' LIMIT 1;
    PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000');
    SELECT h.status, h.content INTO v_status, v_body FROM extensions.http_get('https://engine.smarter.poker/metrics') h;
    IF v_prev_timeout IS NOT NULL THEN PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_prev_timeout);
    ELSE PERFORM extensions.http_reset_curlopt();
    END IF;
  EXCEPTION WHEN OTHERS THEN
    BEGIN
      IF v_prev_timeout IS NOT NULL THEN PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', v_prev_timeout);
      ELSE PERFORM extensions.http_reset_curlopt();
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RETURN public.fn_ca_table_stall_watch_failed(v_now, SQLERRM, NULL);
  END;
  IF v_status IS DISTINCT FROM 200 THEN RETURN public.fn_ca_table_stall_watch_failed(v_now, 'metrics returned HTTP ' || COALESCE(v_status::text, 'none'), v_status);
  END IF;
  v_now := clock_timestamp();
  IF public.fn_platform_frozen() AND ( EXISTS ( SELECT 1 FROM public.engine_maintenance_break b WHERE b.enforce_freeze AND b.phase = 'counting_down' AND b.break_started_at <= v_now AND b.break_ends_at > v_now
         AND b.break_ends_at > b.break_started_at AND b.break_ends_at <= b.break_started_at + interval '12 minutes' ) OR EXISTS (
      SELECT 1 FROM public.engine_maintenance_thaws t WHERE t.contract_version = 3 AND COALESCE((t.shifted->>'complete')::boolean, false) AND t.freeze_started_at <= v_now AND t.release_target_at > v_now AND t.release_target_at > t.freeze_started_at
         AND t.release_target_at <= t.freeze_started_at + interval '12 minutes' ) ) THEN RETURN jsonb_build_object('skipped', 'bounded_maintenance_freeze');
  END IF;
  RETURN public.fn_ca_table_stall_watch_ingest(v_body, v_now, p_threshold_ms);
END;
$function$

