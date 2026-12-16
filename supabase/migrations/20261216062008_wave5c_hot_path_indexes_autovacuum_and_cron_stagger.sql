-- 20261216062008_wave5c_hot_path_indexes_autovacuum_and_cron_stagger.sql
--
-- Wave 5C: Hot-path concurrent indexes, high-churn autovacuum/fillfactor
-- hygiene, and hourly cron stagger off the :32-:46 I/O collision window
-- (2026-12-16).
--
-- Root causes measured on production Postgres 2XL (kuklfnapbkmacvwxktbh):
--   1. Twelve missing hot-path indexes drove repeated sequential scans on
--      tables, cron_execution_log, cash_game_waitlist,
--      operational_alert_events, venue_live_tables, and hand_history
--      (including 23s avg / 153s max tournament hand_history JSONB exports).
--      All twelve are built CONCURRENTLY before BEGIN; so no table write is
--      ever blocked during creation, then verified indisvalid AND indisready
--      AND indislive inside the transaction.
--   2. Seven high-churn tables not yet tuned by 20261216021153 or
--      20261216022100 carried 50%-80% dead tuples or hundreds of MB of dead
--      heap bloat (tournament_manager_wakes 80.4%, table_waitlist 65.4%,
--      audit_trail 58.6%, tournament_bounty_obligations 50.6%,
--      accounting_tournament_recognized_sources 686 MB / 4,640 rows,
--      tournament_seat_move_receipts 187 MB / 9,497 rows, and
--      cash_game_waitlist). Tightening autovacuum thresholds + fillfactor=80
--      takes SHARE UPDATE EXCLUSIVE only (non-blocking).
--   3. Five heavy hourly / 30-minute jobs stacked inside the :32-:46 window
--      (union-integrity-sweep :33, rake-bbj-invariant-audit-hourly :38,
--      club-tournament-leaderboard-fold :07/:37, ca-ratchet-watch-hourly :32,
--      ca-conservation-sweep-hourly :42). Rescheduling them via
--      cron.alter_job into quiet minutes (:03, :06, :11/:41, :56, :19) spaces
--      every heavy hourly audit strictly > 2 minutes apart while staying
--      >= 5 minutes clear of spin_unpaid_check (:27) and leaving active job
--      count (191) and job commands untouched.
--
-- @live-proof: (SELECT count(*) = 12 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_tables_open_cash_status_id', 'idx_tables_opening_feeders', 'idx_cron_execution_log_job_status_started', 'idx_cash_game_waitlist_active_status_hb', 'idx_cash_game_waitlist_active_game_fifo', 'idx_operational_alert_events_firing_source_alert', 'idx_operational_alert_events_received_at', 'idx_operational_alert_events_source_last_received', 'idx_operational_alert_events_open_last_received', 'idx_venue_live_tables_slug_source_kind_ts', 'idx_venue_live_tables_quality_kind_ts', 'idx_hand_history_tourn_variant_created')) AND (SELECT count(*) = 7 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('tournament_manager_wakes', 'tournament_bounty_obligations', 'table_waitlist', 'audit_trail', 'accounting_tournament_recognized_sources', 'tournament_seat_move_receipts', 'cash_game_waitlist') AND c.reloptions @> ARRAY['autovacuum_vacuum_scale_factor=0.02', 'autovacuum_vacuum_threshold=200', 'autovacuum_analyze_scale_factor=0.01', 'autovacuum_analyze_threshold=100', 'autovacuum_vacuum_cost_delay=2', 'fillfactor=80']) AND (CASE WHEN to_regclass('cron.job') IS NULL THEN true ELSE (SELECT count(*) = 5 FROM cron.job WHERE active AND ((jobname = 'union-integrity-sweep' AND schedule = '3 * * * *') OR (jobname = 'rake-bbj-invariant-audit-hourly' AND schedule = '6 * * * *') OR (jobname = 'club-tournament-leaderboard-fold' AND schedule = '11,41 * * * *') OR (jobname = 'ca-ratchet-watch-hourly' AND schedule = '56 * * * *') OR (jobname = 'ca-conservation-sweep-hourly' AND schedule = '19 * * * *'))) END)

-- 1. Pre-transaction concurrent hot-path index preamble (12 indexes)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_open_cash_status_id
  ON public.tables (status, id)
  WHERE tournament_id IS NULL AND status IN ('waiting', 'running', 'active');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_opening_feeders
  ON public.tables (cluster_id, id)
  WHERE cluster_id IS NOT NULL
    AND role = 'feeder'
    AND lifecycle = 'opening'
    AND tournament_id IS NULL
    AND status IN ('waiting', 'running', 'active');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cron_execution_log_job_status_started
  ON public.cron_execution_log (job_name, started_at DESC, status);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_game_waitlist_active_status_hb
  ON public.cash_game_waitlist (status, last_heartbeat_at, updated_at)
  WHERE status IN ('waiting', 'notified');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_game_waitlist_active_game_fifo
  ON public.cash_game_waitlist (game_id, status, created_at, id)
  WHERE status IN ('waiting', 'notified');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_alert_events_firing_source_alert
  ON public.operational_alert_events (source, alertname, received_at DESC)
  WHERE status = 'firing';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_alert_events_received_at
  ON public.operational_alert_events (received_at DESC, severity)
  WHERE investigation_status IS DISTINCT FROM 'informational';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_alert_events_source_last_received
  ON public.operational_alert_events (source, last_received_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_operational_alert_events_open_last_received
  ON public.operational_alert_events (last_received_at DESC)
  WHERE status <> 'resolved';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_live_tables_slug_source_kind_ts
  ON public.venue_live_tables (bravo_slug, source, observation_kind, scrape_timestamp DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_live_tables_quality_kind_ts
  ON public.venue_live_tables (data_quality, observation_kind, scrape_timestamp DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hand_history_tourn_variant_created
  ON public.hand_history (game_variant, created_at)
  WHERE tournament_id IS NOT NULL;

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 2. Verify all 12 concurrently built indexes are valid, ready, and live
DO $verify_indexes$
DECLARE
  v_expected constant text[] := ARRAY[
    'idx_tables_open_cash_status_id',
    'idx_tables_opening_feeders',
    'idx_cron_execution_log_job_status_started',
    'idx_cash_game_waitlist_active_status_hb',
    'idx_cash_game_waitlist_active_game_fifo',
    'idx_operational_alert_events_firing_source_alert',
    'idx_operational_alert_events_received_at',
    'idx_operational_alert_events_source_last_received',
    'idx_operational_alert_events_open_last_received',
    'idx_venue_live_tables_slug_source_kind_ts',
    'idx_venue_live_tables_quality_kind_ts',
    'idx_hand_history_tourn_variant_created'
  ];
  v_missing text[];
BEGIN
  SELECT array_agg(e.idx_name ORDER BY e.idx_name)
    INTO v_missing
    FROM unnest(v_expected) AS e(idx_name)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_catalog.pg_index i
       JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = e.idx_name
        AND i.indisvalid
        AND i.indisready
        AND i.indislive
   );

  IF v_missing IS NOT NULL AND array_length(v_missing, 1) > 0 THEN
    RAISE EXCEPTION 'wave5c concurrent indexes missing or invalid: %', array_to_string(v_missing, ', ')
      USING ERRCODE = '55000';
  END IF;
END
$verify_indexes$;

-- 3. Aggressive autovacuum + fillfactor=80 on 7 high-churn / bloated tables
--    (SHARE UPDATE EXCLUSIVE only; non-blocking to concurrent reads/writes)
ALTER TABLE public.tournament_manager_wakes SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

ALTER TABLE public.tournament_bounty_obligations SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

ALTER TABLE public.table_waitlist SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

ALTER TABLE public.audit_trail SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

ALTER TABLE public.accounting_tournament_recognized_sources SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

ALTER TABLE public.tournament_seat_move_receipts SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

ALTER TABLE public.cash_game_waitlist SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 200,
  autovacuum_analyze_scale_factor = 0.01,
  autovacuum_analyze_threshold = 100,
  autovacuum_vacuum_cost_delay = 2,
  fillfactor = 80
);

-- 4. Break up the :32-:46 hourly audit pileup via sanctioned cron.alter_job
DO $stagger_crons$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('union-integrity-sweep',            '3 * * * *'),
        ('rake-bbj-invariant-audit-hourly',  '6 * * * *'),
        ('club-tournament-leaderboard-fold', '11,41 * * * *'),
        ('ca-ratchet-watch-hourly',          '56 * * * *'),
        ('ca-conservation-sweep-hourly',     '19 * * * *')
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
$stagger_crons$;

COMMIT;
