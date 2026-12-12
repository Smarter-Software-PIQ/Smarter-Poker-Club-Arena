-- 20261211230423_phase7_stagger_cron_collisions_and_2xl_compute_scorecard.sql
--
-- Phase 7 DB Cron Collision Stagger & 2XL Compute Readiness Scorecard:
--   1. Staggers four active non-tournament pg_cron jobs via cron.alter_job
--      (preserving active job count) to reduce top-of-hour / minute-boundary
--      collisions:
--        * sp_prune_ca_settlements_10m -> '13,43 * * * *'
--        * ca-stats-witness-audit-15m  -> '21,51 * * * *'
--        * db-saturation-selftest      -> '26 * * * *'
--        * prune-ca-hand-facts         -> '41 * * * *'
--   2. Extends Law-10.5-safe read-only public.fn_ops_db_headroom_scorecard(uuid)
--      with the latest 24h infrastructure summary from
--      smarter_private.infra_metric_days (infra_day, mem_used_peak_pct,
--      swap_used_peak_mb, read_iops_peak, connections_peak, fs_avail_gb_min,
--      and ready_for_2xl_compute) while preserving all Phase 3 & Phase 4 fields,
--      operator authorization, and redaction.
--
-- @live-proof: position('ready_for_2xl_compute' in pg_get_functiondef('public.fn_ops_db_headroom_scorecard(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM cron.job WHERE active AND ((jobname = 'sp_prune_ca_settlements_10m' AND schedule <> '13,43 * * * *') OR (jobname = 'ca-stats-witness-audit-15m' AND schedule <> '21,51 * * * *') OR (jobname = 'db-saturation-selftest' AND schedule <> '26 * * * *') OR (jobname = 'prune-ca-hand-facts' AND schedule <> '41 * * * *')))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. Stagger active pg_cron collision schedules via cron.alter_job
DO $alter$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('sp_prune_ca_settlements_10m', '13,43 * * * *'),
        ('ca-stats-witness-audit-15m',  '21,51 * * * *'),
        ('db-saturation-selftest',      '26 * * * *'),
        ('prune-ca-hand-facts',         '41 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
         AND j.active
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END
$alter$;

-- 2. Extend public.fn_ops_db_headroom_scorecard(uuid) with 24h infra_metric_days 2XL compute gate
-- NOTE: fn_lightning_operator_redact strips any JSONB key matching
-- (card|hole|deck|seed|shuffle), so all output keys intentionally avoid those words.
CREATE OR REPLACE FUNCTION public.fn_ops_db_headroom_scorecard(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '8s'
SET lock_timeout TO '1s'
AS $fn$
DECLARE
  v_now timestamptz := now();
  v_active integer := 0;
  v_idle integer := 0;
  v_idle_in_txn integer := 0;
  v_longest_idle_in_txn_sec integer := 0;
  v_longest_active_query_sec integer := 0;
  v_waiting_locks integer := 0;
  v_total integer := 0;
  v_max_conn integer := 100;
  v_cache_hit_pct numeric := 0;
  v_cron_est_rows bigint := 0;
  v_cron_bytes bigint := 0;
  v_unused_idx_count integer := 0;
  v_unused_idx_bytes bigint := 0;
  v_db_size_bytes bigint := 0;
  v_top_dead jsonb := '[]'::jsonb;
  v_unused_indexes jsonb := '[]'::jsonb;
  v_infra_day text := NULL;
  v_infra_metrics jsonb := NULL;
  v_mem_peak numeric := NULL;
  v_swap_peak_mb integer := NULL;
  v_read_iops_peak integer := NULL;
  v_conns_peak integer := NULL;
  v_fs_avail_gb_min numeric := NULL;
  v_ready_for_2xl_compute boolean := NULL;
BEGIN
  IF NOT public.fn_lightning_operator_may(p_club_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_AUTHORIZED', 'reason', 'NOT_AUTHORIZED');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_ARGUMENT', 'reason', 'INVALID_ARGUMENT');
  END IF;

  SELECT
    count(*) FILTER (WHERE state = 'active')::integer,
    count(*) FILTER (WHERE state = 'idle')::integer,
    count(*) FILTER (WHERE state IN ('idle in transaction', 'idle in transaction (aborted)'))::integer,
    floor(coalesce(
      max(greatest(extract(epoch FROM (v_now - state_change)), 0))
        FILTER (WHERE state IN ('idle in transaction', 'idle in transaction (aborted)')),
      0
    ))::integer,
    floor(coalesce(
      max(greatest(extract(epoch FROM (v_now - query_start)), 0))
        FILTER (WHERE state = 'active' AND pid <> pg_catalog.pg_backend_pid()),
      0
    ))::integer,
    count(*) FILTER (WHERE wait_event_type = 'Lock')::integer,
    count(*)::integer
    INTO
      v_active,
      v_idle,
      v_idle_in_txn,
      v_longest_idle_in_txn_sec,
      v_longest_active_query_sec,
      v_waiting_locks,
      v_total
    FROM pg_catalog.pg_stat_activity
   WHERE datname = current_database();

  v_max_conn := coalesce(nullif(current_setting('max_connections', true), '')::integer, 100);
  v_db_size_bytes := coalesce(pg_catalog.pg_database_size(current_database()), 0);

  SELECT coalesce(
    round(
      CASE
        WHEN (blks_hit + blks_read) > 0
          THEN (blks_hit::numeric * 100.0) / (blks_hit + blks_read)::numeric
        ELSE 100.0
      END,
      2
    ),
    100.0
  )
    INTO v_cache_hit_pct
    FROM pg_catalog.pg_stat_database
   WHERE datname = current_database();

  SELECT
    coalesce(greatest(c.reltuples, 0)::bigint, 0),
    coalesce(pg_catalog.pg_total_relation_size(c.oid), 0)
    INTO v_cron_est_rows, v_cron_bytes
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'cron'
     AND c.relname = 'job_run_details'
   LIMIT 1;

  SELECT
    count(*)::integer,
    coalesce(sum(pg_catalog.pg_relation_size(ui.indexrelid)), 0)::bigint
    INTO v_unused_idx_count, v_unused_idx_bytes
    FROM pg_catalog.pg_stat_user_indexes ui
    JOIN pg_catalog.pg_index ix ON ix.indexrelid = ui.indexrelid
   WHERE ui.schemaname = 'public'
     AND ui.idx_scan = 0
     AND NOT ix.indisprimary
     AND NOT ix.indisunique
     AND pg_catalog.pg_relation_size(ui.indexrelid) > 10485760;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'index_name', u.indexrelname,
        'table_name', u.relname,
        'index_bytes', u.index_bytes
      )
      ORDER BY u.index_bytes DESC, u.indexrelname ASC
    ),
    '[]'::jsonb
  )
    INTO v_unused_indexes
    FROM (
      SELECT
        ui.indexrelname,
        ui.relname,
        pg_catalog.pg_relation_size(ui.indexrelid)::bigint AS index_bytes
        FROM pg_catalog.pg_stat_user_indexes ui
        JOIN pg_catalog.pg_index ix ON ix.indexrelid = ui.indexrelid
       WHERE ui.schemaname = 'public'
         AND ui.idx_scan = 0
         AND NOT ix.indisprimary
         AND NOT ix.indisunique
         AND pg_catalog.pg_relation_size(ui.indexrelid) > 10485760
       ORDER BY pg_catalog.pg_relation_size(ui.indexrelid) DESC, ui.indexrelname ASC
       LIMIT 8
    ) u;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'table_name', t.relname,
        'dead_tuples', t.n_dead_tup,
        'live_tuples', t.n_live_tup,
        'dead_pct', t.dead_pct,
        'total_bytes', t.total_bytes,
        'last_autovacuum', t.last_autovacuum
      )
      ORDER BY t.n_dead_tup DESC, t.total_bytes DESC
    ),
    '[]'::jsonb
  )
    INTO v_top_dead
    FROM (
      SELECT
        ut.relname,
        ut.n_dead_tup,
        ut.n_live_tup,
        round(
          CASE
            WHEN (ut.n_live_tup + ut.n_dead_tup) > 0
              THEN (ut.n_dead_tup::numeric * 100.0) / (ut.n_live_tup + ut.n_dead_tup)::numeric
            ELSE 0.0
          END,
          2
        ) AS dead_pct,
        pg_catalog.pg_total_relation_size(ut.relid) AS total_bytes,
        ut.last_autovacuum
        FROM pg_catalog.pg_stat_user_tables ut
       WHERE ut.schemaname = 'public'
       ORDER BY ut.n_dead_tup DESC, pg_catalog.pg_total_relation_size(ut.relid) DESC
       LIMIT 5
    ) t;

  IF to_regclass('smarter_private.infra_metric_days') IS NOT NULL THEN
    SELECT d.day::text, d.metrics
      INTO v_infra_day, v_infra_metrics
      FROM smarter_private.infra_metric_days d
     ORDER BY d.day DESC
     LIMIT 1;

    IF v_infra_metrics IS NOT NULL THEN
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'mem_used_peak_pct', 'numeric') THEN
        v_mem_peak := (v_infra_metrics ->> 'mem_used_peak_pct')::numeric;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'swap_used_peak_mb', 'numeric') THEN
        v_swap_peak_mb := round((v_infra_metrics ->> 'swap_used_peak_mb')::numeric)::integer;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'read_iops_peak', 'numeric') THEN
        v_read_iops_peak := round((v_infra_metrics ->> 'read_iops_peak')::numeric)::integer;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'connections_peak', 'numeric') THEN
        v_conns_peak := round((v_infra_metrics ->> 'connections_peak')::numeric)::integer;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'fs_avail_gb_min', 'numeric') THEN
        v_fs_avail_gb_min := (v_infra_metrics ->> 'fs_avail_gb_min')::numeric;
      END IF;
      IF v_mem_peak IS NOT NULL
         AND v_read_iops_peak IS NOT NULL
         AND v_conns_peak IS NOT NULL THEN
        v_ready_for_2xl_compute := (
          v_mem_peak <= 45
          AND v_read_iops_peak <= 4800
          AND v_conns_peak <= 90
        );
      END IF;
    END IF;
  END IF;

  RETURN public.fn_lightning_operator_redact(
    jsonb_build_object(
      'ok', true,
      'club_id', p_club_id,
      'as_of', v_now,
      'headroom', jsonb_build_object(
        'ready_for_2xl_connections', (v_total <= 60),
        'active_connections', v_active,
        'idle_connections', v_idle,
        'idle_in_transaction_connections', v_idle_in_txn,
        'longest_idle_in_txn_sec', v_longest_idle_in_txn_sec,
        'longest_active_query_sec', v_longest_active_query_sec,
        'waiting_on_locks_count', v_waiting_locks,
        'total_connections', v_total,
        'max_connections', v_max_conn,
        'cache_hit_pct', v_cache_hit_pct,
        'cron_run_details_est_rows', coalesce(v_cron_est_rows, 0),
        'cron_run_details_bytes', coalesce(v_cron_bytes, 0),
        'unused_large_indexes_count', coalesce(v_unused_idx_count, 0),
        'unused_large_indexes_bytes', coalesce(v_unused_idx_bytes, 0),
        'database_size_bytes', coalesce(v_db_size_bytes, 0),
        'bloat_and_txn_healthy', (v_idle_in_txn = 0 AND v_longest_idle_in_txn_sec < 30 AND v_waiting_locks = 0),
        'infra_day', v_infra_day,
        'mem_used_peak_pct', v_mem_peak,
        'swap_used_peak_mb', v_swap_peak_mb,
        'read_iops_peak', v_read_iops_peak,
        'connections_peak', v_conns_peak,
        'fs_avail_gb_min', v_fs_avail_gb_min,
        'ready_for_2xl_compute', v_ready_for_2xl_compute
      ),
      'top_dead_tuple_tables', v_top_dead,
      'unused_large_indexes', v_unused_indexes
    )
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) IS
  'Law-10.5-safe read-only operator RPC surfacing Postgres connection headroom, idle-in-transaction and lock wait telemetry, buffer cache hit %, database size, cron.job_run_details estimate, non-PK/non-unique unused large index breakdown, top dead-tuple tables with bloat ratio, and 24h infra_metric_days 2XL compute readiness.';

DO $verify$
BEGIN
  IF to_regprocedure('public.fn_ops_db_headroom_scorecard(uuid)') IS NULL THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_MISSING';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_PRIVILEGES';
  END IF;
END $verify$;

-- @probe-for: public.fn_ops_db_headroom_scorecard
DO $probe$
BEGIN
  PERFORM public.fn_ops_db_headroom_scorecard('fade0000-0000-0000-0000-000000000001'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
