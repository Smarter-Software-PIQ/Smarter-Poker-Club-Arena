-- @live-proof: EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated' AND 'idle_in_transaction_session_timeout=60s' = ANY(COALESCE(rolconfig, ARRAY[]::text[]))) AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'ca_club_data_game_ct' AND 'autovacuum_vacuum_scale_factor=0.02' = ANY(COALESCE(c.reloptions, ARRAY[]::text[]))) AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'fn_ca_ratchet_watch' AND 'work_mem=64MB' = ANY(COALESCE(p.proconfig, ARRAY[]::text[])))
--
-- 20261215144351_autovacuum_idle_timeout_and_cron_work_mem.sql
--
-- Version reserved by scripts/reserve-migration-version.sh.
--
-- ROOT-CAUSE 2XL MEMORY, BLOAT, AND TEMP-SPILL HARDENING (2026-12-15):
--
-- Live 2XL telemetry (32 GB RAM, 8 GB shared_buffers, 20 MB global work_mem)
-- identified three systemic causes dragging heap_hit_pct down to 92.21%:
--
-- 1. Autovacuum starvation on high-churn tables (last_autovacuum = NULL):
--      - public.data_audit_log: 5.68 GB for 9,337 live rows (87.8% dead)
--      - public.ca_hand_financial_facts: 2.30 GB for 36,824 live rows (83.9% dead)
--      - public.ca_club_data_game_ct: 522 MB for 531 live rows (99.3% dead)
--      - public.horse_brain_flush_receipts (3.40 GB), public.game_management_events
--        (3.29 GB), public.engine_maintenance_thaw_targets (664 MB),
--        public.lightning_integrity_engine_window (636 MB),
--        public.ca_hand_fact_projection_receipts (5.52 GB).
--    Setting per-table autovacuum_vacuum_scale_factor = 0.02,
--    autovacuum_analyze_scale_factor = 0.01, and autovacuum_vacuum_cost_limit = 1000
--    acquires only SHARE UPDATE EXCLUSIVE (non-blocking) and lets autovacuum keep
--    pace with high churn on 2XL SSDs.
--
-- 2. idle_in_transaction_session_timeout was 0 (disabled) for browser roles:
--    Any stalled client transaction left open pins Postgres's global xmin horizon
--    and blocks autovacuum database-wide. Setting 60s for `authenticated` and 30s
--    for `anon` eliminates indefinite xmin pinning permanently.
--
-- 3. 58+ GB of temp-disk spills from four serialized single-writer analytical crons
--    running under 2XL's 20 MB global work_mem:
--      - smarter_private.weekly_union_books_due() (44.9 GB temp)
--      - public.fn_ca_ratchet_watch() (7.6 GB temp)
--      - public.fn_spin_unpaid_check(integer) (3.4 GB temp)
--      - public.fn_ca_supply_snapshot() (2.6 GB temp)
--    Scoping `work_mem = '64MB'` via ALTER FUNCTION gives only these serialized
--    background jobs enough sort/hash memory without raising global work_mem
--    across 380 concurrent user connections.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Tune autovacuum on starved/bloated high-churn tables (SHARE UPDATE EXCLUSIVE only)
DO $tune_autovacuum$
DECLARE
  v_tbl text;
  v_tables text[] := ARRAY[
    'public.data_audit_log',
    'public.ca_hand_financial_facts',
    'public.ca_club_data_game_ct',
    'public.horse_brain_flush_receipts',
    'public.game_management_events',
    'public.engine_maintenance_thaw_targets',
    'public.lightning_integrity_engine_window',
    'public.ca_hand_fact_projection_receipts'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF to_regclass(v_tbl) IS NOT NULL THEN
      EXECUTE format(
        'ALTER TABLE %s SET (autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.01, autovacuum_vacuum_cost_limit = 1000)',
        v_tbl
      );
    END IF;
  END LOOP;
END $tune_autovacuum$;

-- 2. Bound idle-in-transaction duration for browser roles so stalled clients
--    cannot pin Postgres's global xmin horizon and starve autovacuum.
DO $tune_idle_timeout$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    ALTER ROLE authenticated SET idle_in_transaction_session_timeout = '60s';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    ALTER ROLE anon SET idle_in_transaction_session_timeout = '30s';
  END IF;
END $tune_idle_timeout$;

-- 3. Scope work_mem = '64MB' on the four heaviest serialized analytical crons
--    to curb multi-gigabyte temp-disk spills without risking global OOM.
DO $tune_cron_work_mem$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'smarter_private' AND p.proname = 'weekly_union_books_due' AND p.pronargs = 0
  ) THEN
    ALTER FUNCTION smarter_private.weekly_union_books_due() SET work_mem = '64MB';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'fn_ca_ratchet_watch' AND p.pronargs = 0
  ) THEN
    ALTER FUNCTION public.fn_ca_ratchet_watch() SET work_mem = '64MB';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'fn_spin_unpaid_check' AND p.pronargs = 1
  ) THEN
    ALTER FUNCTION public.fn_spin_unpaid_check(integer) SET work_mem = '64MB';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'fn_ca_supply_snapshot' AND p.pronargs = 0
  ) THEN
    ALTER FUNCTION public.fn_ca_supply_snapshot() SET work_mem = '64MB';
    IF EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'fn_ca_declare_guard_redefinition'
    ) THEN
      PERFORM public.fn_ca_declare_guard_redefinition(
        'fn_ca_supply_snapshot',
        '20261215144351_autovacuum_idle_timeout_and_cron_work_mem'
      );
    END IF;
  END IF;
END $tune_cron_work_mem$;

COMMIT;
