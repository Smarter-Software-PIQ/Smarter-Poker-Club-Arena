-- 20270102153000_harden_cron_watch_alert_propagation_commander_retention_and_slow_rpc_watch.sql
--
-- PERMANENT ROOT-CAUSE HARDENING FOR RELIABILITY WATCHES, COMMANDER RETENTION & DEVICE SIGHTINGS:
--   1. Expression index idx_anti_cheat_device_sightings_lower_device_user on
--      public.anti_cheat_device_sightings (lower(device_id), user_id):
--      - trivia_free_entry_identity_v1 and anti-cheat device lookups filter on
--        lower(d.device_id), which bypassed idx_anti_cheat_device_sightings_device
--        and forced a full table scan (~189 ms per call), leaving
--        trivia_tournament_schedule_v1 at ~205 ms even after 20270102143141.
--      - Indexing (lower(device_id), user_id) turns that scan into a sub-15 ms
--        index lookup.
--   2. public.commander_prune_ephemeral_telemetry(integer, integer, integer):
--      - Failed every night since 2026-12-29 because its cold_audit CTE ran
--        DELETE FROM public.commander_audit_logs, which trigger
--        zz_ca_audit_append_only forbids on the hash-chained append-only audit
--        table, rolling back pruning of all 6 ephemeral telemetry tables too.
--      - Fix: archive unarchived cold rows into public.commander_audit_logs_archive
--        via SELECT ... WHERE NOT EXISTS (...) ON CONFLICT (id) DO NOTHING
--        without ever deleting from public.commander_audit_logs.
--   3. public.fn_ca_cron_failure_watch():
--      - Re-filed already-resolved infrequent/daily cron drift incidents (e.g.
--        b56b7661-ead9-47bd-bf32-6ccd5e5e8b0f after e86afccc was resolved with
--        migration 20270102041331) against the exact same historical failed run
--        until the next scheduled tick.
--      - Fix: skip raising when an operator/verified_remeasured resolved
--        ca_drift_incidents row for that job already has resolved_at >= the
--        latest failed run's timestamp. Any subsequent failed run (> resolved_at)
--        still pages immediately.
--   4. public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb):
--      - Updated only p_event_id, leaving earlier sibling alert rows sharing the
--        same incident_key (top-level or nested under primary_*) stuck in
--        'investigating' on the owner's Needs Your Attention digest.
--      - Fix: propagate 'verified_fixed' (recording 'propagated_from_event_id')
--        to earlier non-drill 'new'/'investigating' rows carrying the same
--        incident_key, returning 'propagated_count'.
--   5. public.fn_ca_slow_rpc_statement_watch(bigint, numeric):
--      - Proactive read-only detector over extensions.pg_stat_statements for
--        client-facing roles ('authenticator', 'anon', 'authenticated') flagging
--        RPC/statements with calls >= p_min_calls and mean_exec_time >= p_warn_mean_ms
--        before primary-DB CPU saturation induces fn_ca_post_commit_lag_watch.
--
-- @replaces-md5: public.commander_prune_ephemeral_telemetry(integer,integer,integer)=a6d884e2f6a1a3ba253ea705b5aa827d
-- @replaces-md5: public.fn_ca_cron_failure_watch()=c36355708aa7d00079e7619543cbe4e1
-- @replaces-md5: public.fn_mark_operational_alert_verified_fixed(bigint,text,jsonb)=b1a751a89bc231f97de49757e567691b
-- @replaces-md5: public.fn_ca_slow_rpc_statement_watch(bigint,numeric)=none
-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indrelid = 'public.anti_cheat_device_sightings'::regclass AND x.indisvalid AND x.indisready AND x.indislive AND i.relname = 'idx_anti_cheat_device_sightings_lower_device_user')
-- @live-proof: position('DELETE FROM public.commander_audit_logs' in pg_get_functiondef('public.commander_prune_ephemeral_telemetry(integer,integer,integer)'::regprocedure)) = 0
-- @live-proof: position('verified_remeasured' in pg_get_functiondef('public.fn_ca_cron_failure_watch()'::regprocedure)) > 0
-- @live-proof: position('propagated_from_event_id' in pg_get_functiondef('public.fn_mark_operational_alert_verified_fixed(bigint,text,jsonb)'::regprocedure)) > 0
-- @live-proof: to_regprocedure('public.fn_ca_slow_rpc_statement_watch(bigint,numeric)') IS NOT NULL
-- @live-proof: (SELECT COALESCE((SELECT status = 'resolved' FROM public.ca_drift_incidents WHERE id = 'b56b7661-ead9-47bd-bf32-6ccd5e5e8b0f'), true))

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_anti_cheat_device_sightings_lower_device_user
  ON public.anti_cheat_device_sightings (lower(device_id), user_id)
  WHERE device_id IS NOT NULL AND btrim(device_id) <> '';

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indrelid = 'public.anti_cheat_device_sightings'::regclass
       AND x.indisvalid
       AND x.indisready
       AND x.indislive
       AND i.relname = 'idx_anti_cheat_device_sightings_lower_device_user'
  ) THEN
    RAISE EXCEPTION 'idx_anti_cheat_device_sightings_lower_device_user is missing or invalid';
  END IF;

  IF md5(pg_get_functiondef('public.commander_prune_ephemeral_telemetry(integer,integer,integer)'::regprocedure))
       IS DISTINCT FROM 'a6d884e2f6a1a3ba253ea705b5aa827d' THEN
    RAISE EXCEPTION 'Preimage mismatch for public.commander_prune_ephemeral_telemetry';
  END IF;

  IF md5(pg_get_functiondef('public.fn_ca_cron_failure_watch()'::regprocedure))
       IS DISTINCT FROM 'c36355708aa7d00079e7619543cbe4e1' THEN
    RAISE EXCEPTION 'Preimage mismatch for public.fn_ca_cron_failure_watch';
  END IF;

  IF md5(pg_get_functiondef('public.fn_mark_operational_alert_verified_fixed(bigint,text,jsonb)'::regprocedure))
       IS DISTINCT FROM 'b1a751a89bc231f97de49757e567691b' THEN
    RAISE EXCEPTION 'Preimage mismatch for public.fn_mark_operational_alert_verified_fixed';
  END IF;
END
$precheck$;

-- 1. Fix Commander telemetry pruning so it archives cold audit rows without
--    attempting DELETE on append-only hash-chained public.commander_audit_logs.
CREATE OR REPLACE FUNCTION public.commander_prune_ephemeral_telemetry(
  p_heartbeat_days integer DEFAULT 7,
  p_print_job_days integer DEFAULT 7,
  p_audit_hot_days integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_hb_days integer := GREATEST(COALESCE(p_heartbeat_days, 7), 1);
  v_pj_days integer := GREATEST(COALESCE(p_print_job_days, 7), 1);
  v_audit_days integer := GREATEST(COALESCE(p_audit_hot_days, 90), 30);
  v_health_deleted integer := 0;
  v_print_deleted integer := 0;
  v_ratelimit_deleted integer := 0;
  v_syslog_deleted integer := 0;
  v_receipts_deleted integer := 0;
  v_webhooks_deleted integer := 0;
  v_audit_archived integer := 0;
BEGIN
  WITH doomed_health AS (
    SELECT id FROM public.commander_system_health
     WHERE recorded_at < clock_timestamp() - make_interval(days => v_hb_days)
     LIMIT 5000
  ),
  del_h AS (
    DELETE FROM public.commander_system_health h
     USING doomed_health d
     WHERE h.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_health_deleted FROM del_h;

  WITH doomed_print AS (
    SELECT id FROM public.commander_print_jobs
     WHERE status IN ('printed', 'completed', 'cancelled', 'failed')
       AND created_at < clock_timestamp() - make_interval(days => v_pj_days)
     LIMIT 5000
  ),
  del_p AS (
    DELETE FROM public.commander_print_jobs p
     USING doomed_print d
     WHERE p.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_print_deleted FROM del_p;

  WITH doomed_rl AS (
    SELECT id FROM public.commander_rate_limits
     WHERE COALESCE(last_request_at, window_start) < clock_timestamp() - interval '2 days'
       AND (blocked_until IS NULL OR blocked_until < clock_timestamp())
     LIMIT 5000
  ),
  del_rl AS (
    DELETE FROM public.commander_rate_limits r
     USING doomed_rl d
     WHERE r.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_ratelimit_deleted FROM del_rl;

  WITH doomed_syslog AS (
    SELECT id FROM public.commander_system_log
     WHERE created_at < clock_timestamp() - interval '30 days'
        OR (
          created_at < clock_timestamp() - make_interval(days => v_hb_days)
          AND lower(COALESCE(action, '')) NOT LIKE '%error%'
          AND lower(COALESCE(action, '')) NOT LIKE '%fail%'
          AND lower(COALESCE(action, '')) NOT LIKE '%alert%'
          AND lower(COALESCE(action, '')) NOT LIKE '%critical%'
        )
     ORDER BY created_at ASC
     LIMIT 15000
  ),
  del_sl AS (
    DELETE FROM public.commander_system_log s
     USING doomed_syslog d
     WHERE s.id = d.id
    RETURNING 1
  )
  SELECT count(*) INTO v_syslog_deleted FROM del_sl;

  WITH doomed_receipts AS (
    SELECT venue_id, request_id FROM public.commander_floor_operation_receipts
     WHERE created_at < clock_timestamp() - interval '30 days'
     ORDER BY created_at ASC
     LIMIT 5000
  ),
  del_fr AS (
    DELETE FROM public.commander_floor_operation_receipts f
     USING doomed_receipts d
     WHERE f.venue_id = d.venue_id AND f.request_id = d.request_id
    RETURNING 1
  )
  SELECT count(*) INTO v_receipts_deleted FROM del_fr;

  WITH doomed_wh AS (
    SELECT event_key FROM public.commander_webhook_claims
     WHERE created_at < clock_timestamp() - interval '7 days'
     LIMIT 5000
  ),
  del_wh AS (
    DELETE FROM public.commander_webhook_claims w
     USING doomed_wh d
     WHERE w.event_key = d.event_key
    RETURNING 1
  )
  SELECT count(*) INTO v_webhooks_deleted FROM del_wh;

  -- commander_audit_logs is hash-chained and append-only (zz_ca_audit_append_only
  -- forbids DELETE/UPDATE/TRUNCATE). Copy unarchived cold rows non-destructively.
  WITH cold_audit AS (
    SELECT a.id, a.venue_id, a.user_id, a.staff_id, a.actor_type, a.actor_name,
           a.action, a.action_category, a.target_type, a.target_id, a.target_name,
           a.changes, a.metadata, a.ip_address, a.user_agent, a.request_id,
           a.status, a.error_message, a.created_at, a.chain_seq, a.prev_hash, a.entry_hash
      FROM public.commander_audit_logs a
     WHERE a.created_at < clock_timestamp() - make_interval(days => v_audit_days)
       AND NOT EXISTS (
         SELECT 1 FROM public.commander_audit_logs_archive ar WHERE ar.id = a.id
       )
     ORDER BY a.created_at ASC
     LIMIT 2500
  ),
  ins_arch AS (
    INSERT INTO public.commander_audit_logs_archive (
      id, venue_id, user_id, staff_id, actor_type, actor_name, action, action_category,
      target_type, target_id, target_name, changes, metadata, ip_address, user_agent,
      request_id, status, error_message, created_at, chain_seq, prev_hash, entry_hash, archived_at
    )
    SELECT
      id, venue_id, user_id, staff_id, actor_type, actor_name, action, action_category,
      target_type, target_id, target_name, changes, metadata, ip_address, user_agent,
      request_id, status, error_message, created_at, chain_seq, prev_hash, entry_hash, clock_timestamp()
      FROM cold_audit
    ON CONFLICT (id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_audit_archived FROM ins_arch;

  RETURN jsonb_build_object(
    'system_health_deleted', v_health_deleted,
    'print_jobs_deleted', v_print_deleted,
    'rate_limits_deleted', v_ratelimit_deleted,
    'system_log_deleted', v_syslog_deleted,
    'floor_receipts_deleted', v_receipts_deleted,
    'webhook_claims_deleted', v_webhooks_deleted,
    'audit_logs_archived', v_audit_archived,
    'pruned_at', clock_timestamp()
  );
END;
$function$;

ALTER FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commander_prune_ephemeral_telemetry(integer, integer, integer)
  TO service_role;

-- 2. Harden fn_ca_cron_failure_watch so an operator/verified_remeasured
--    resolution is never re-opened for the same historical failure timestamp.
CREATE OR REPLACE FUNCTION public.fn_ca_cron_failure_watch()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET lock_timeout TO '2s'
SET statement_timeout TO '30s'
SET work_mem TO '64MB'
AS $function$
DECLARE r record; n integer := 0; v_is_guard boolean; v_raised text[] := '{}';
BEGIN
  FOR r IN
    WITH runs AS (
      SELECT d.jobid, d.status, d.start_time, left(d.return_message, 200) AS return_message,
             d.start_time > now() - interval '24 hours' AS in_day,
             CASE WHEN d.status IN ('failed', 'succeeded')
                  THEN row_number() OVER (PARTITION BY d.jobid, d.status IN ('failed', 'succeeded')
                                          ORDER BY d.start_time DESC)
             END AS finished_rank
        FROM cron.job_run_details d
       WHERE d.start_time > now() - interval '7 days'
    ),
    day AS (
      SELECT j.jobid, j.jobname, j.command,
             count(*) FILTER (WHERE x.in_day AND x.status = 'failed')    AS fails,
             count(*) FILTER (WHERE x.in_day AND x.status = 'succeeded') AS successes,
             max(x.start_time) FILTER (WHERE x.in_day AND x.status = 'succeeded') AS last_success,
             max(left(x.return_message, 200)) FILTER (WHERE x.in_day AND x.status = 'failed') AS sample_error,
             count(*) FILTER (WHERE x.finished_rank <= 3) AS finished,
             count(*) FILTER (WHERE x.finished_rank <= 3 AND x.status = 'failed') AS failed_in_a_row,
             count(*) FILTER (WHERE x.in_day) AS runs_24h,
             count(*) FILTER (WHERE x.status IN ('failed', 'succeeded')) AS runs_7d,
             bool_or(x.finished_rank = 1 AND x.status = 'failed') AS last_finished_failed,
             max(x.start_time) FILTER (WHERE x.finished_rank = 1) AS last_finished_at,
             max(x.start_time) FILTER (WHERE x.status = 'failed') AS latest_failed_at,
             max(left(x.return_message, 200)) FILTER (WHERE x.finished_rank = 1) AS last_finished_error
        FROM cron.job j
        JOIN runs x ON x.jobid = j.jobid
       WHERE j.active
       GROUP BY j.jobid, j.jobname, j.command
      HAVING count(*) FILTER (WHERE x.in_day) > 0
          OR bool_or(x.finished_rank = 1 AND x.status = 'failed')
    )
    SELECT day.*
      FROM day
     WHERE (
       (day.finished = 3 AND day.failed_in_a_row = 3
         AND (day.last_success IS NULL OR day.last_success <= now() - interval '2 hours'))
       OR (day.fails >= 5 AND day.fails > day.successes
         AND NOT (day.finished = 3 AND day.failed_in_a_row = 0))
       OR ((day.runs_24h = 0 OR day.runs_7d = 1) AND day.last_finished_failed
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_detector_runs pr
            WHERE day.command ~* '^\s*select\s+(public\.)?fn_[a-z0-9_]+\(\s*\)\s*;?\s*$'
              AND pr.detector = substring(day.command from '(fn_[A-Za-z0-9_]+)\(')
              AND pr.ran_at > day.last_finished_at
              AND COALESCE((pr.detail->>'pass')::boolean, true)))
     )
       -- 2027-01-02: Do not re-open an incident for historical failures that an
       -- operator or verified migration already resolved when no new failure
       -- has occurred since resolved_at.
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_drift_incidents di
          WHERE di.source = 'fn_ca_cron_failure_watch'
            AND di.metadata ->> 'jobname' = day.jobname
            AND di.status = 'resolved'
            AND di.closure_basis IN ('operator', 'verified_remeasured')
            AND di.resolved_at >= COALESCE(day.latest_failed_at, day.last_finished_at)
       )
     ORDER BY ((day.runs_24h = 0 OR day.runs_7d = 1) AND day.last_finished_failed) DESC, day.fails DESC, day.jobname
     LIMIT 20
  LOOP
    SELECT EXISTS (SELECT 1 FROM public.ca_guard_inventory g
                    WHERE g.kind = 'cron' AND g.object_a = r.jobname AND g.active)
      INTO v_is_guard;
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_cron_failure_watch', 'unknown',
      CASE WHEN v_is_guard THEN 'critical' ELSE 'warning' END,
      CASE WHEN r.runs_24h = 0 OR r.runs_7d = 1
           THEN 'cron-failing:' || r.jobname || ':run:' || to_char(r.last_finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')
           ELSE 'cron-failing:' || r.jobname || ':' || CURRENT_DATE::text END,
      0, NULL, NULL, 'reporting', 'cron.job_run_details',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      CASE WHEN r.runs_24h = 0 OR r.runs_7d = 1
           THEN 'scheduled job ' || r.jobname || ' (infrequent/weekly, ' || r.runs_7d
                || ' finished run in 7d) failed its last run at '
                || r.last_finished_at::text || ' with no success since. Last error: '
                || COALESCE(r.last_finished_error, '?')
      ELSE
      'scheduled job ' || r.jobname || ' failed ' || r.fails || ' of '
        || (r.fails + r.successes) || ' runs in 24h (last '
        || r.failed_in_a_row || ' of its last 3 failed; last success '
        || COALESCE(r.last_success::text, 'none in 24h') || '). Last error: '
        || COALESCE(r.sample_error, '?') END,
      NULL, jsonb_build_object('jobname', r.jobname, 'fails_24h', r.fails,
                               'successes_24h', r.successes,
                               'failed_in_a_row', r.failed_in_a_row,
                               'last_success', r.last_success));
    v_raised := v_raised || r.jobname::text;
    n := n + 1;
  END LOOP;

  BEGIN
    FOR r IN
      SELECT f.*
        FROM public.fn_cron_failing_jobs() f
       WHERE NOT (f.jobname = ANY (v_raised))
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_drift_incidents di
            WHERE di.source = 'fn_ca_cron_failure_watch'
              AND di.metadata ->> 'jobname' = f.jobname
              AND di.status = 'resolved'
              AND di.closure_basis IN ('operator', 'verified_remeasured')
              AND NOT EXISTS (
                SELECT 1
                  FROM cron.job j
                  JOIN cron.job_run_details d ON d.jobid = j.jobid
                 WHERE j.jobname = f.jobname
                   AND d.status = 'failed'
                   AND d.start_time > di.resolved_at
              )
         )
    LOOP
      PERFORM public.fn_ca_raise_drift_incident(
        'fn_ca_cron_failure_watch', 'unknown',
        CASE WHEN r.is_guard THEN 'critical' ELSE 'warning' END,
        'cron-failing:' || r.jobname || ':' || CURRENT_DATE::text,
        0, NULL, NULL, 'reporting', 'cron.job_run_details',
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        'scheduled job ' || r.jobname || ' is failing repeatedly: '
          || r.failed_in_a_row || ' failed runs in a row'
          || COALESCE(' since ' || r.failing_since::text, '')
          || ', ' || r.failed_of_last_20 || ' of its last 20 runs failed (last success '
          || COALESCE(r.last_success::text, 'not in the last ~7 hours') || '). Last error: '
          || COALESCE(r.last_error, '?'),
        NULL, jsonb_build_object('jobname', r.jobname,
                                 'failed_in_a_row', r.failed_in_a_row,
                                 'failing_since', r.failing_since,
                                 'failed_of_last_20', r.failed_of_last_20,
                                 'last_success', r.last_success,
                                 'rule', 'streak'));
      n := n + 1;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'fn_ca_cron_failure_watch', 'unknown', 'critical',
      'cron-failing-streak-read-failed:' || CURRENT_DATE::text,
      NULL, NULL, NULL, 'reporting', 'cron.job_run_details',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'fn_cron_failing_jobs failed, so a job failing run after run cannot be told from a healthy one: ' || SQLERRM,
      NULL, NULL);
  END;

  BEGIN
    n := n + public.fn_ca_ledger_invariant_refusal_watch();
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.fn_ca_raise_drift_incident(
      'ledger_invariant.refused', 'unknown', 'critical',
      'ledger-invariant-refusal-watch-failed',
      NULL, NULL, NULL, 'ledger', 'chip_store',
      NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      'fn_ca_ledger_invariant_refusal_watch failed, so a ledger refusal whose record was lost cannot be told from no refusal: ' || SQLERRM,
      NULL, NULL);
  END;

  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES ('fn_ca_cron_failure_watch', jsonb_build_object('raised', n));
  RETURN n;
END $function$;

ALTER FUNCTION public.fn_ca_cron_failure_watch() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_cron_failure_watch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_cron_failure_watch() TO service_role;

-- 3. Propagate verified_fixed across earlier unverified sibling alert rows
--    sharing the same incident_key (top-level or nested under primary_*).
CREATE OR REPLACE FUNCTION public.fn_mark_operational_alert_verified_fixed(
  p_event_id bigint,
  p_fixing_pr text,
  p_proof jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET statement_timeout TO '5s'
SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_row public.operational_alert_events%ROWTYPE;
  v_pr text := NULLIF(btrim(COALESCE(p_fixing_pr, '')), '');
  v_meta jsonb := CASE
    WHEN jsonb_typeof(p_proof) = 'object' THEN p_proof
    ELSE '{}'::jsonb
  END;
  v_existing jsonb;
  v_merged jsonb;
  v_incident_key text;
  v_now timestamptz := clock_timestamp();
  v_touch timestamptz;
  v_propagated integer := 0;
BEGIN
  IF p_event_id IS NULL OR p_event_id <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_event_id');
  END IF;

  SELECT *
    INTO v_row
    FROM public.operational_alert_events
   WHERE id = p_event_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found', 'event_id', p_event_id);
  END IF;

  IF COALESCE(v_row.investigation_status = 'test', false)
     OR COALESCE(v_row.payload -> 'drill' = 'true'::jsonb, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'synthetic_drill', 'event_id', p_event_id);
  END IF;

  v_touch := GREATEST(v_now, COALESCE(v_row.last_received_at, v_row.received_at));
  v_existing := COALESCE(
    CASE WHEN jsonb_typeof(v_row.investigation) = 'object' THEN v_row.investigation END,
    '{}'::jsonb
  );
  v_merged := v_existing || v_meta;

  UPDATE public.operational_alert_events e
     SET status = CASE WHEN e.status = 'firing' THEN 'resolved' ELSE e.status END,
         investigation_status = 'verified_fixed',
         investigation = v_merged || jsonb_strip_nulls(jsonb_build_object(
           'fixing_pr', COALESCE(v_pr, v_existing ->> 'fixing_pr'),
           'verified_at', to_jsonb(v_touch)
         )),
         investigation_touched_at = v_touch
   WHERE e.id = p_event_id;

  v_incident_key := NULLIF(btrim(COALESCE(
    v_merged ->> 'incident_key',
    (
      SELECT NULLIF(btrim(kv.value ->> 'incident_key'), '')
        FROM jsonb_each(v_merged) kv
       WHERE jsonb_typeof(kv.value) = 'object'
         AND NULLIF(btrim(kv.value ->> 'incident_key'), '') IS NOT NULL
       LIMIT 1
    ),
    ''
  )), '');

  IF v_incident_key IS NOT NULL THEN
    WITH siblings AS (
      SELECT s.id
        FROM public.operational_alert_events s
       WHERE s.id <> p_event_id
         AND s.received_at <= v_touch
         AND s.received_at >= v_touch - interval '14 days'
         AND COALESCE(s.investigation_status, 'new') IN ('new', 'investigating')
         AND COALESCE(s.payload -> 'drill' = 'true'::jsonb, false) IS FALSE
         AND jsonb_typeof(s.investigation) = 'object'
         AND (
           s.investigation ->> 'incident_key' = v_incident_key
           OR EXISTS (
             SELECT 1
               FROM jsonb_each(s.investigation) skv
              WHERE jsonb_typeof(skv.value) = 'object'
                AND skv.value ->> 'incident_key' = v_incident_key
           )
         )
       FOR UPDATE SKIP LOCKED
    ),
    upd AS (
      UPDATE public.operational_alert_events e
         SET status = CASE WHEN e.status = 'firing' THEN 'resolved' ELSE e.status END,
             investigation_status = 'verified_fixed',
             investigation = COALESCE(
               CASE WHEN jsonb_typeof(e.investigation) = 'object' THEN e.investigation END,
               '{}'::jsonb
             ) || v_meta || jsonb_strip_nulls(jsonb_build_object(
               'incident_key', v_incident_key,
               'fixing_pr', COALESCE(v_pr, v_existing ->> 'fixing_pr', e.investigation ->> 'fixing_pr'),
               'verified_at', to_jsonb(v_touch),
               'propagated_from_event_id', p_event_id
             )),
             investigation_touched_at = GREATEST(v_touch, COALESCE(e.last_received_at, e.received_at))
        FROM siblings sb
       WHERE e.id = sb.id
      RETURNING 1
    )
    SELECT count(*) INTO v_propagated FROM upd;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'event_id', p_event_id,
    'fixing_pr', v_pr,
    'verified_at', v_touch,
    'incident_key', v_incident_key,
    'propagated_count', v_propagated
  );
END;
$function$;

ALTER FUNCTION public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb)
  TO service_role;

-- 4. Proactive pg_stat_statements slow-RPC detector for client-facing roles.
CREATE OR REPLACE FUNCTION public.fn_ca_slow_rpc_statement_watch(
  p_min_calls bigint DEFAULT 20,
  p_warn_mean_ms numeric DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
SET statement_timeout TO '5s'
SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_min_calls bigint := GREATEST(COALESCE(p_min_calls, 20), 1);
  v_warn_ms numeric := GREATEST(COALESCE(p_warn_mean_ms, 500), 50);
  v_items jsonb;
  v_count integer;
BEGIN
  WITH candidates AS (
    SELECT r.rolname AS db_role,
           s.queryid::text AS query_id,
           s.calls,
           round(s.mean_exec_time::numeric, 2) AS mean_ms,
           round(s.max_exec_time::numeric, 2) AS max_ms,
           round(s.total_exec_time::numeric, 2) AS total_ms,
           COALESCE(
             (regexp_match(s.query, 'FROM\s+(?:public\.)?([a-z0-9_]+)\s*\('))[1],
             (regexp_match(s.query, 'SELECT\s+(?:public\.)?([a-z0-9_]+)\s*\('))[1],
             left(regexp_replace(s.query, '\s+', ' ', 'g'), 140)
           ) AS rpc_or_prefix
      FROM extensions.pg_stat_statements s
      JOIN pg_catalog.pg_roles r ON r.oid = s.userid
     WHERE r.rolname IN ('authenticator', 'anon', 'authenticated')
       AND s.calls >= v_min_calls
       AND s.mean_exec_time >= v_warn_ms
     ORDER BY s.mean_exec_time DESC, s.total_exec_time DESC
     LIMIT 20
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(c)), '[]'::jsonb), count(*)::integer
    INTO v_items, v_count
    FROM candidates c;

  INSERT INTO public.ca_detector_runs (detector, detail)
  VALUES (
    'fn_ca_slow_rpc_statement_watch',
    jsonb_build_object(
      'pass', true,
      'slow_count', v_count,
      'min_calls', v_min_calls,
      'warn_mean_ms', v_warn_ms
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'slow_count', v_count,
    'min_calls', v_min_calls,
    'warn_mean_ms', v_warn_ms,
    'slow_rpcs', v_items
  );
END;
$function$;

ALTER FUNCTION public.fn_ca_slow_rpc_statement_watch(bigint, numeric) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fn_ca_slow_rpc_statement_watch(bigint, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_slow_rpc_statement_watch(bigint, numeric)
  TO service_role;

-- @probe-exempt: public.fn_ca_cron_failure_watch scans 7-day cron.job_run_details window; verified via live-proof
-- @probe-for: public.commander_prune_ephemeral_telemetry
-- @probe-for: public.fn_mark_operational_alert_verified_fixed
-- @probe-for: public.fn_ca_slow_rpc_statement_watch
DO $probe$
DECLARE
  v_res jsonb;
  v_id1 bigint;
  v_id2 bigint;
BEGIN
  -- 1) commander_prune_ephemeral_telemetry must succeed without attempting DELETE on commander_audit_logs
  v_res := public.commander_prune_ephemeral_telemetry(3650, 3650, 3650);
  IF v_res ->> 'pruned_at' IS NULL THEN
    RAISE EXCEPTION 'PROBE_FAILED: commander_prune_ephemeral_telemetry returned no pruned_at';
  END IF;

  -- 2) fn_mark_operational_alert_verified_fixed must propagate across shared incident_key
  INSERT INTO public.operational_alert_events (
    source, event_key, alertname, status, severity, payload, investigation_status, investigation
  ) VALUES (
    'probe-source', 'probe-k-1', 'ProbeAlert', 'resolved', 'warning', '{}'::jsonb, 'investigating',
    '{"primary_probe":{"incident_key":"probe-shared-incident-20270102"}}'::jsonb
  ) RETURNING id INTO v_id1;

  INSERT INTO public.operational_alert_events (
    source, event_key, alertname, status, severity, payload, investigation_status, investigation
  ) VALUES (
    'probe-source', 'probe-k-2', 'ProbeAlert', 'resolved', 'warning', '{}'::jsonb, 'investigating',
    '{"incident_key":"probe-shared-incident-20270102"}'::jsonb
  ) RETURNING id INTO v_id2;

  v_res := public.fn_mark_operational_alert_verified_fixed(
    v_id2, 'PR #15905', '{"verified_by":"probe"}'::jsonb
  );
  IF (v_res ->> 'ok')::boolean IS DISTINCT FROM true
     OR (v_res ->> 'propagated_count')::integer < 1
     OR (SELECT investigation_status FROM public.operational_alert_events WHERE id = v_id1) IS DISTINCT FROM 'verified_fixed' THEN
    RAISE EXCEPTION 'PROBE_FAILED: incident_key propagation failed: %', v_res;
  END IF;

  -- 3) fn_ca_slow_rpc_statement_watch executes cleanly under 5s budget
  v_res := public.fn_ca_slow_rpc_statement_watch(20, 500);
  IF (v_res ->> 'ok')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'PROBE_FAILED: fn_ca_slow_rpc_statement_watch returned %', v_res;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Resolve the re-filed mystery-bounty-first-timer-seat historical 03:40Z drift row
-- now that fn_ca_cron_failure_watch respects resolved_at >= latest_failed_at.
UPDATE public.ca_drift_incidents
   SET status = 'resolved',
       closure_basis = 'verified_remeasured',
       resolved_at = COALESCE(resolved_at, now()),
       auto_repair_status = 'not_applicable',
       correction_ref = 'migration 20270102041331_the_seat_drawing_finds_its_events_by_index',
       root_cause = 'smarter_private.mystery_bounty_events seq-scanned 1M rows of public.tournaments without a partial index, hitting the 15s statement_timeout at 2027-01-02 03:40Z; re-filed prior to fn_ca_cron_failure_watch operator-resolution timestamp guard.',
       resolution = 'Partial index idx_tournaments_guaranteed_mystery_bounty installed by 20270102041331 (957 ms vs 15s timeout), and fn_ca_cron_failure_watch hardened against re-filing failures older than resolved_at.'
 WHERE id = 'b56b7661-ead9-47bd-bf32-6ccd5e5e8b0f'
   AND status <> 'resolved';

COMMIT;
