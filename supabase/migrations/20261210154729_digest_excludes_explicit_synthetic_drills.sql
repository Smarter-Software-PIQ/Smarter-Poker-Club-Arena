-- A reviewed drill is not a production outage or a verified repair.
--
-- Dec 9 inbox 455204/455208 explicitly carry JSON drill=true and a substantive
-- test review, yet the Dec 10 owner digest counted them as two critical engine
-- failures and showed no reviewed explanation. Generic alert counting excluded
-- informational rows only, while original-alert proof ignored the test state.
--
-- This changes the owning metrics, comparison and proof functions. All four
-- generic alert counts, verified-fix count and outside-break restart count
-- exclude only explicit test status or JSON boolean drill=true. Alert names,
-- strings such as "true", unknown payloads and ordinary recoveries stay real.
-- The seven-day production baseline excludes synthetic observations. New
-- cohorts contain production failures; old stored counts retain their original
-- IDs, including drills and resolution twins. A substantive current test review
-- is reported as reviewed synthetic_drill, never verified/recovered. No alert,
-- investigation, financial row or stored daily metric is changed.
--
-- Exact captured production preimages refuse concurrent changes and replay.
-- Existing max_degraded_run measurement/run rules are retained byte-for-byte.
-- Native PG17 qualification executes these actual functions/subqueries against
-- mixed synthetic/real cohorts, malformed/stale reviews, recovered outages and
-- historical cohorts, preserving ACLs, OIDs, history and transaction atomicity.

-- @live-proof: md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) = 'e6e191c11b0057f41c3b9f6e1b673e6a'
-- @live-proof: md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) = '9d45377b9e3f63942ca4f9724944b8ba'
-- @live-proof: md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) = '38d4cbbf199fb6d12bec10a713f8c72a'
-- @probe-exempt: public.fn_sp_daily_metrics_compute the full cross-product daily assembler historically measured 238-264 seconds, beyond the 8s install budget; exact postimage and actual alert subqueries are qualified in isolated PG17
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE v text;
BEGIN
  v := pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure);
  IF md5(v) IS DISTINCT FROM '3d96a4be7c870c05501dd5a74b4dd473' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_PREIMAGE_CHANGED: fn_sp_daily_metrics_compute';
  END IF;
  IF (length(v)-length(replace(v,$a00$investigation_status IS DISTINCT FROM 'informational'$a00$,'')))/length($a00$investigation_status IS DISTINCT FROM 'informational'$a00$) <> 4 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_daily_metrics_compute 0';
  END IF;
  v := replace(v,$a00$investigation_status IS DISTINCT FROM 'informational'$a00$,$a00n$investigation_status IS DISTINCT FROM 'informational' AND NOT (COALESCE(investigation_status='test',false) OR COALESCE(payload->'drill'='true'::jsonb,false))$a00n$);
  IF (length(v)-length(replace(v,$a01$AND investigation_status = 'verified_fixed'$a01$,'')))/length($a01$AND investigation_status = 'verified_fixed'$a01$) <> 1 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_daily_metrics_compute 1';
  END IF;
  v := replace(v,$a01$AND investigation_status = 'verified_fixed'$a01$,$a01n$AND investigation_status = 'verified_fixed' AND NOT (COALESCE(investigation_status='test',false) OR COALESCE(payload->'drill'='true'::jsonb,false))$a01n$);
  IF (length(v)-length(replace(v,$a02$WHERE alertname = 'EngineRestartedOutsideTheBreak' AND status = 'firing'$a02$,'')))/length($a02$WHERE alertname = 'EngineRestartedOutsideTheBreak' AND status = 'firing'$a02$) <> 1 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_daily_metrics_compute 2';
  END IF;
  v := replace(v,$a02$WHERE alertname = 'EngineRestartedOutsideTheBreak' AND status = 'firing'$a02$,$a02n$WHERE alertname = 'EngineRestartedOutsideTheBreak' AND status = 'firing' AND NOT (COALESCE(investigation_status='test',false) OR COALESCE(payload->'drill'='true'::jsonb,false))$a02n$);
  EXECUTE v;
  IF md5(pg_get_functiondef('public.fn_sp_daily_metrics_compute(date)'::regprocedure)) IS DISTINCT FROM 'e6e191c11b0057f41c3b9f6e1b673e6a' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_POSTIMAGE_MISMATCH: fn_sp_daily_metrics_compute';
  END IF;

  v := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  IF md5(v) IS DISTINCT FROM '04eb6674f185bf73fffde755373cbe1d' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_PREIMAGE_CHANGED: fn_sp_digest_attention';
  END IF;
  IF (length(v)-length(replace(v,$a10$SELECT id,alertname,received_at,investigation_status,$a10$,'')))/length($a10$SELECT id,alertname,received_at,investigation_status,$a10$) <> 1 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_digest_attention 0';
  END IF;
  v := replace(v,$a10$SELECT id,alertname,received_at,investigation_status,$a10$,$a10n$SELECT id,alertname,received_at,investigation_status,
           NOT (COALESCE(investigation_status='test',false) OR COALESCE(payload->'drill'='true'::jsonb,false)) AS production_observation,$a10n$);
  IF (length(v)-length(replace(v,$a11$WHERE received_at < s AND failure_observation$a11$,'')))/length($a11$WHERE received_at < s AND failure_observation$a11$) <> 1 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_digest_attention 1';
  END IF;
  v := replace(v,$a11$WHERE received_at < s AND failure_observation$a11$,$a11n$WHERE received_at < s AND failure_observation AND production_observation$a11n$);
  IF (length(v)-length(replace(v,$a12$      -- Old immutable metrics counted every delivery; retain their exact
      -- original cohort for status proof, while new metrics count failures.
      CASE WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation)$a12$,'')))/length($a12$      -- Old immutable metrics counted every delivery; retain their exact
      -- original cohort for status proof, while new metrics count failures.
      CASE WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation)$a12$) <> 1 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_digest_attention 2';
  END IF;
  v := replace(v,$a12$      -- Old immutable metrics counted every delivery; retain their exact
      -- original cohort for status proof, while new metrics count failures.
      CASE WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation)$a12$,$a12n$      -- Prefer the exact production-failure cohort for new metrics. Older
      -- immutable metrics may include drills or resolution deliveries: keep
      -- their original IDs so a reviewed drill remains review, never a fix.
      CASE WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation AND production_observation)
           THEN COALESCE(jsonb_agg(id ORDER BY id) FILTER(WHERE failure_observation AND production_observation),'[]'::jsonb)
           WHEN (p_metrics#>>ARRAY['health','alert_names',COALESCE(alertname,'unknown')])::numeric
                    = count(*) FILTER(WHERE failure_observation)$a12n$);
  EXECUTE v;
  IF md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) IS DISTINCT FROM '9d45377b9e3f63942ca4f9724944b8ba' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_POSTIMAGE_MISMATCH: fn_sp_digest_attention';
  END IF;

  v := pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure);
  IF md5(v) IS DISTINCT FROM '16ff998693e6b46df2f4cf3930f9f064' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_PREIMAGE_CHANGED: fn_sp_original_alert_proof';
  END IF;
  IF (length(v)-length(replace(v,$a20$  IF original.source IN ('financial-alerts-backfill','financial-alerts-updates') THEN$a20$,'')))/length($a20$  IF original.source IN ('financial-alerts-backfill','financial-alerts-updates') THEN$a20$) <> 1 THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_ANCHOR_CHANGED: fn_sp_original_alert_proof 0';
  END IF;
  v := replace(v,$a20$  IF original.source IN ('financial-alerts-backfill','financial-alerts-updates') THEN$a20$,$a20n$  -- explicit_synthetic_drill_v1: a typed producer drill or recorded test is
  -- not a production outage. Its recovery twin cannot verify a real repair.
  -- A historical drill is reviewed only when its substantive classification
  -- was recorded at/after the last firing; a bare flag is not review evidence.
  IF COALESCE(original.investigation_status='test',false)
     OR COALESCE(original.payload->'drill'='true'::jsonb,false) THEN
    reviewed := COALESCE(original.investigation_status='test'
      AND jsonb_typeof(original.investigation)='object'
      AND length(btrim(COALESCE(original.investigation->>'root_cause','')))>=40
      AND length(btrim(COALESCE(original.investigation->>'evidence','')))>=40
      AND NULLIF(btrim(original.investigation->>'closed_by'),'') IS NOT NULL
      AND original.investigation_touched_at>=v_last_firing_at
      AND original.investigation_touched_at<=now()
      AND CASE WHEN pg_input_is_valid(original.investigation->>'verified_at','timestamp with time zone')
        THEN (original.investigation->>'verified_at')::timestamptz
          BETWEEN v_last_firing_at AND now() ELSE false END,false);
    RETURN jsonb_build_object('reviewed',reviewed,'verified',false,
      'kind','synthetic_drill','synthetic',true,
      'reference',CASE WHEN reviewed THEN 'Reviewed synthetic drill: '||btrim(original.investigation->>'root_cause') END,
      'recovered',false,'recovered_at',NULL,'recovery',NULL);
  END IF;
  IF original.source IN ('financial-alerts-backfill','financial-alerts-updates') THEN$a20n$);
  EXECUTE v;
  IF md5(pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure)) IS DISTINCT FROM '38d4cbbf199fb6d12bec10a713f8c72a' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_POSTIMAGE_MISMATCH: fn_sp_original_alert_proof';
  END IF;

END $edit$;

-- @probe-for: public.fn_sp_original_alert_proof
DO $probe$
DECLARE v jsonb;
BEGIN
  v := public.fn_sp_original_alert_proof(-1);
  IF v->>'reviewed' IS DISTINCT FROM 'false' OR v->>'verified' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'SYNTHETIC_DRILL_MISSING_EVENT_PROBE: %',v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_sp_digest_attention
DO $probe_attention$
BEGIN
  PERFORM public.fn_sp_digest_attention(DATE '2001-01-01', '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_attention$;

COMMIT;
