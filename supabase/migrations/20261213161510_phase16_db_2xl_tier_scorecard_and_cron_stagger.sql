-- 20261213161510_phase16_db_2xl_tier_scorecard_and_cron_stagger.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- Phase 16 Tier-Aware 2XL Compute Scorecard & Heavy Audit Cron Stagger:
--   1. Staggers two active non-tournament hourly audit pg_cron jobs out of the
--      06:50-06:55 CST collision window observed on 2XL (2026-12-13) via
--      cron.alter_job (preserving active job count and leaving job commands
--      and statement_timeout budgets untouched):
--        * spin_unpaid_check             ('50 * * * *' -> '27 * * * *')
--        * ca-conservation-sweep-hourly  ('52 * * * *' -> '42 * * * *')
--      Ordering check: neither job has a financial ordering constraint pinning
--      it to :50 or :52. Both :27 and :42 have zero competing hourly audit or
--      rollup jobs, stay clear of the 04:00-04:05 CST maintenance window and
--      :50/:55 bursts, finish ~15 minutes apart, and complete ca-conservation-
--      sweep-hourly ~8 minutes before ca-escalate-reconcile-criticals-hourly
--      (:52) and ~11 minutes before reconcile-ledger-integrity-6h and
--      union-rake-rollup-catchup (:55).
--   2. Upgrades Law-10.5-safe read-only public.fn_ops_db_headroom_scorecard(uuid)
--      to be compute-tier-aware for live ci_2xlarge (32 GB / 380 max_connections)
--      while preserving pre-cutover ci_4xlarge gating, adding ready_for_xl_compute
--      (next step-down gate for 2XL -> XL, 16 GB), and exposing additive tier
--      telemetry (compute_id, compute_name, compute_memory_gb, iops_provisioned,
--      rw_iops_peak, on_2xl_or_smaller, ready_for_xl_compute) alongside all
--      Phase 3, Phase 4, and Phase 7 keys, operator authorization, and redaction.
--
-- @live-proof: position('on_2xl_or_smaller' in pg_get_functiondef('public.fn_ops_db_headroom_scorecard(uuid)'::regprocedure)) > 0 AND position('ready_for_xl_compute' in pg_get_functiondef('public.fn_ops_db_headroom_scorecard(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') AND NOT EXISTS (SELECT 1 FROM cron.job WHERE active AND ((jobname = 'spin_unpaid_check' AND schedule <> '27 * * * *') OR (jobname = 'ca-conservation-sweep-hourly' AND schedule <> '42 * * * *')))

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. Stagger active non-tournament hourly audit cron collisions via cron.alter_job
DO $alter$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('spin_unpaid_check',            '27 * * * *'),
        ('ca-conservation-sweep-hourly', '42 * * * *')
      ) AS t(jobname, new_schedule)
    LOOP
      SELECT j.jobid INTO v_job_id
        FROM cron.job j
       WHERE j.jobname = v_pair.jobname
         AND j.active IS TRUE
       LIMIT 1;
      IF v_job_id IS NOT NULL THEN
        PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
      END IF;
    END LOOP;
  END IF;
END
$alter$;

-- 2. Upgrade public.fn_ops_db_headroom_scorecard(uuid) to tier-aware 2XL/XL evaluation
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
  v_compute_id text := NULL;
  v_compute_name text := NULL;
  v_compute_memory_gb numeric := NULL;
  v_mem_total_gb numeric := NULL;
  v_iops_provisioned integer := NULL;
  v_rw_iops_peak integer := NULL;
  v_read_iops_limit integer := 4800;
  v_is_2xl_or_smaller boolean := false;
  v_ready_for_2xl_compute boolean := NULL;
  v_ready_for_xl_compute boolean := NULL;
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
      v_compute_id := nullif(btrim(coalesce(v_infra_metrics ->> 'compute_id', '')), '');
      v_compute_name := nullif(btrim(coalesce(v_infra_metrics ->> 'compute_name', '')), '');
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'compute_memory_gb', 'numeric') THEN
        v_compute_memory_gb := (v_infra_metrics ->> 'compute_memory_gb')::numeric;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'mem_total_gb', 'numeric') THEN
        v_mem_total_gb := (v_infra_metrics ->> 'mem_total_gb')::numeric;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'iops_provisioned', 'numeric') THEN
        v_iops_provisioned := round((v_infra_metrics ->> 'iops_provisioned')::numeric)::integer;
      END IF;
      IF pg_catalog.pg_input_is_valid(v_infra_metrics ->> 'rw_iops_peak', 'numeric') THEN
        v_rw_iops_peak := round((v_infra_metrics ->> 'rw_iops_peak')::numeric)::integer;
      END IF;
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
    END IF;
  END IF;

  v_is_2xl_or_smaller := coalesce(
    v_compute_id IN (
      'ci_2xlarge', 'ci_xlarge', 'ci_large', 'ci_medium', 'ci_small', 'ci_micro', 'ci_nano'
    )
    OR (
      v_compute_id IS NULL
      AND coalesce(v_compute_memory_gb, v_mem_total_gb) IS NOT NULL
      AND coalesce(v_compute_memory_gb, v_mem_total_gb) <= 36
    )
    OR (
      v_compute_id IS NULL
      AND v_compute_memory_gb IS NULL
      AND v_mem_total_gb IS NULL
      AND v_max_conn <= 400
    ),
    false
  );

  IF v_mem_peak IS NOT NULL
     AND v_read_iops_peak IS NOT NULL
     AND v_conns_peak IS NOT NULL THEN
    IF v_is_2xl_or_smaller THEN
      v_read_iops_limit := CASE
        WHEN v_iops_provisioned IS NOT NULL AND v_iops_provisioned > 0
          THEN round(v_iops_provisioned * 0.8)::integer
        ELSE 4800
      END;
      v_ready_for_2xl_compute := (
        v_mem_peak <= 85
        AND coalesce(v_swap_peak_mb, 0) <= 1024
        AND v_read_iops_peak <= v_read_iops_limit
        AND v_conns_peak <= least(floor(v_max_conn * 0.5)::integer, 190)
      );
      IF coalesce(v_compute_id, '') NOT IN (
           'ci_xlarge', 'ci_large', 'ci_medium', 'ci_small', 'ci_micro', 'ci_nano'
         )
         AND coalesce(v_compute_memory_gb, v_mem_total_gb, 32) > 20 THEN
        v_ready_for_xl_compute := (
          v_mem_peak <= 45
          AND coalesce(v_swap_peak_mb, 0) <= 256
          AND v_read_iops_peak <= 2400
          AND v_conns_peak <= 90
        );
      END IF;
    ELSE
      v_ready_for_2xl_compute := (
        v_mem_peak <= 45
        AND v_read_iops_peak <= 4800
        AND v_conns_peak <= 90
      );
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
        'ready_for_2xl_compute', v_ready_for_2xl_compute,
        'compute_id', v_compute_id,
        'compute_name', v_compute_name,
        'compute_memory_gb', coalesce(v_compute_memory_gb, v_mem_total_gb),
        'iops_provisioned', v_iops_provisioned,
        'rw_iops_peak', v_rw_iops_peak,
        'on_2xl_or_smaller', v_is_2xl_or_smaller,
        'ready_for_xl_compute', v_ready_for_xl_compute
      ),
      'top_dead_tuple_tables', v_top_dead,
      'unused_large_indexes', v_unused_indexes
    )
  );
END $fn$;

REVOKE ALL ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ops_db_headroom_scorecard(uuid) IS
  'Law-10.5-safe read-only operator RPC surfacing Postgres connection headroom, idle-in-transaction and lock wait telemetry, buffer cache hit %, database size, cron.job_run_details estimate, non-PK/non-unique unused large index breakdown, top dead-tuple tables with bloat ratio, and tier-aware 24h infra_metric_days 2XL/XL compute readiness.';

DO $verify$
DECLARE
  v_def text;
BEGIN
  IF to_regprocedure('public.fn_ops_db_headroom_scorecard(uuid)') IS NULL THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_MISSING';
  END IF;
  IF has_function_privilege('anon', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ops_db_headroom_scorecard(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_PRIVILEGES';
  END IF;
  v_def := pg_get_functiondef('public.fn_ops_db_headroom_scorecard(uuid)'::regprocedure);
  IF position('on_2xl_or_smaller' in v_def) = 0 OR position('ready_for_xl_compute' in v_def) = 0 THEN
    RAISE EXCEPTION 'OPS_DB_HEADROOM_SCORECARD_TIER_AWARE_MISSING';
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
