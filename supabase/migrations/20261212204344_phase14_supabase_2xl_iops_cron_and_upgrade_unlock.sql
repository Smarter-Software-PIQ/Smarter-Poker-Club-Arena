-- 20261212204344_phase14_supabase_2xl_iops_cron_and_upgrade_unlock.sql
--
-- PHASE 14 SUPABASE 2XL COMPUTE & POSTGRES 17.12 UPGRADE / DISK-SHRINK UNLOCK
--
-- WHAT WAS MEASURED (production, 2026-12-12, read-only):
--   1. Supabase Management API /upgrade/eligibility reported exactly two
--      upgrade and disk-shrink blockers (eligible: false -> true once dropped):
--        * public.v_system_health_cron (0 pg_proc refs, 0 pg_views refs,
--          0 pg_depend dependents, 0 active repo callers; replaced by
--          fn_ca_cron_health())
--        * ops.cron_health (0 pg_proc refs, 0 pg_views refs, 0 pg_depend
--          dependents, 0 active repo callers; replaced by fn_ca_cron_health())
--   2. Five large idx_scan = 0 non-unique indexes (3.58 GB total since the
--      2026-10-04 00:09 UTC postmaster start; pg_stat_database.stats_reset is
--      NULL) were audited against migrations, fixtures, and law tests:
--        * DROP: public.idx_ca_union_rake_attr_basis on retired table
--          public.ca_union_rake_attribution (168,648,704 bytes / ~161 MiB;
--          idx_scan = 0, idx_tup_read = 0, idx_tup_fetch = 0; table has
--          n_tup_ins = 0, n_tup_upd = 0, n_tup_del = 0 for >69 days;
--          max(played_at) = 2026-09-24 02:19:47+00; writer
--          ca-union-rake-attribution-hourly retired in 20260922155223;
--          not in smarter_private.ca_live_tables; zero tests or preimage
--          guards pin it; guarded pre-drop below against any scan, write,
--          definition drift, or constraint backing).
--        * KEPT (4 pinned indexes, 3.42 GB):
--          - idx_rake_attributions_union_gap_record_player (1.63 GB, pinned
--            by 20261030161425 & union-ops-financial-admin assertions)
--          - union_pnl_cash_outcomes_shape_gate_window (775 MB, pinned by
--            20261029071236, 20261029084451 & shaped-cash postgres proofs)
--          - idx_rake_records_union_gap_hand_window (602 MB, pinned by
--            20261029180415 & union-ops-financial-admin assertions)
--          - idx_managed_game_contract_versions_hash (414 MB, pinned by
--            tableManagementPhase2Recertification & archived-spin fixture)
--   3. Live cron.job_run_details (2026-12-12 02:18:00 UTC / 20:18 CST) showed
--      23 pg_cron jobs firing at the same instant, causing 6 job startup
--      timeout failures at 10.1s while spiking connections to 144 and RAM to
--      41.7 GiB. Minute-of-hour burst peaks stood at :00 (49), :30 (48),
--      :20 (41), :10/:40/:50 (40), :15/:45 (38-39), and :18 (24).
--      Additionally:
--        * Phase 3 (20261207020500) moved daily-missions-outbox-minute to
--          0-58/2 * * * * but misspelled shards 1-3 as daily-missions-outbox-s1/s2/s3
--          instead of daily-missions-outbox-minute-s1/s2/s3, leaving shards
--          1-3 running every minute (* * * * *).
--        * ca-horse-claim-due-minute burned 1,144.4s/day (33.8s peak, failed
--          at 02:18:00); fn_ca_diamond_health() requires >= 1 success in 10m
--          and 5m overdue threshold, so 1-59/2 * * * * cuts 720 runs/day
--          (~572s/day DB time) and removes it from :00/:18/:30.
--        * ca-free-buy-funding-watch-15m burned 2,591.3s/day (26.99s avg,
--          55.42s peak; EXPLAIN ANALYZE proved early_prize_promo/voucher_send
--          spends 19.6s reading idx_chip_ledger_to_entity per run). Moving
--          11,26,41,56 * * * * -> 1,31 * * * * preserves the full 14-day
--          financial coverage window, avoids :26 (db-saturation-selftest) and
--          :41 (prune-ca-hand-facts), and cuts ~1,295s/day DB time and 50% of
--          its chip_ledger read IOPS without touching tournament money logic.
--        * ca-payout-guarantee-check-hourly (18 * * * *, failed at 02:18:00)
--          moves to quiet off-break minute 29 * * * *.
--        * 19 additional verified non-tournament */2, */5, */10, */15, */30,
--          and hourly :00 jobs stagger onto quiet off-boundary minutes
--          (training_leaderboard_refresh_every_5m widened to 7-57/10 * * * *).
--
-- WHAT THIS CHANGES (zero online MTT tournament schedule/engine changes, zero
-- auth/login changes, zero human hand history deletion, zero money/ledger
-- changes, preserves 190 active pg_cron job count via cron.alter_job):
--   * Drops public.v_system_health_cron and ops.cron_health.
--   * Safely guards and drops public.idx_ca_union_rake_attr_basis (~161 MiB).
--   * Alters 24 active non-tournament pg_cron schedules (-3,072 runs/day,
--     ~1,900+ sec/day DB time saved; :00 burst 49 -> 28, :30 burst 48 -> 28,
--     :18 burst 24 -> 17).
--
-- @live-proof: to_regclass('public.v_system_health_cron') IS NULL AND to_regclass('ops.cron_health') IS NULL AND to_regclass('public.idx_ca_union_rake_attr_basis') IS NULL AND to_regclass('cron.job') IS NOT NULL AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-free-buy-funding-watch-15m' AND active IS TRUE AND schedule = '1,31 * * * *') AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ca-horse-claim-due-minute' AND active IS TRUE AND schedule = '1-59/2 * * * *') AND NOT EXISTS (SELECT 1 FROM cron.job j JOIN (VALUES ('daily-missions-outbox-minute-s1','1-59/2 * * * *'),('daily-missions-outbox-minute-s2','0-58/2 * * * *'),('daily-missions-outbox-minute-s3','1-59/2 * * * *'),('ca-horse-claim-due-minute','1-59/2 * * * *'),('ca-free-buy-funding-watch-15m','1,31 * * * *'),('ca-payout-guarantee-check-hourly','29 * * * *'),('ca-bust-backlog-page-2m','1-59/2 * * * *'),('reliability-controller-runbooks','1-59/2 * * * *'),('commander-test-week-auto-runner','1-59/2 * * * *'),('ca-cash-cluster-events-retention','2-57/5 * * * *'),('ca-bbj-threshold-notify-5m','4-59/5 * * * *'),('ca-union-treasury-log-5m','1-56/5 * * * *'),('cashout-overdue-owner-notify','4-59/5 * * * *'),('training_leaderboard_refresh_every_5m','7-57/10 * * * *'),('ca-rabbit-hunt-offers-prune','3-53/10 * * * *'),('ca-negative-balance-watch-10m','6-56/10 * * * *'),('ca-suspense-regression-15m','8,23,38,53 * * * *'),('home-game-reminders-6h-1h','9,24,39,54 * * * *'),('home-trending-refresh','14,29,44,59 * * * *'),('resolve-friend-challenges','4,19,34,49 * * * *'),('sp-announcement-award-15m','6,21,36,51 * * * *'),('sp-relaunch-award-15m','12,27,42,57 * * * *'),('pnm-locations-refresh','19,49 * * * *'),('prune_idempotency_keys','31 * * * *')) AS e(jobname, expected_schedule) ON j.jobname = e.jobname WHERE j.active IS TRUE AND j.schedule IS DISTINCT FROM e.expected_schedule)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. Drop the two obsolete cron health views blocking Postgres 17.12 upgrade
--    and Supabase disk-shrink eligibility (both replaced by fn_ca_cron_health()).
DROP VIEW IF EXISTS public.v_system_health_cron;
DROP VIEW IF EXISTS ops.cron_health;

-- 2. Guard and drop the single provably dead, unpinned 161 MiB index on the
--    retired public.ca_union_rake_attribution table (refuses whole transaction
--    if the index has any scan, changed definition, backs a constraint, or if
--    ca_union_rake_attribution has any writes).
DO $guard_idx$
DECLARE
  v_target oid := to_regclass('public.idx_ca_union_rake_attr_basis');
  v_table  oid := to_regclass('public.ca_union_rake_attribution');
BEGIN
  IF v_target IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_stat_all_indexes s
     WHERE s.indexrelid = v_target AND s.idx_scan > 0
  ) THEN
    RAISE EXCEPTION 'phase14_union_rake_attr_index_now_used: idx_ca_union_rake_attr_basis has scans; re-judge before dropping';
  END IF;

  IF pg_get_indexdef(v_target) IS DISTINCT FROM
     'CREATE INDEX idx_ca_union_rake_attr_basis ON public.ca_union_rake_attribution USING btree (union_id, played_at) INCLUDE (club_id, rake_share) WHERE (club_id IS NOT NULL)' THEN
    RAISE EXCEPTION 'phase14_union_rake_attr_index_changed: definition is not the one measured: %', pg_get_indexdef(v_target);
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = v_target
       AND (i.indisunique OR i.indisprimary OR i.indisexclusion OR i.indisreplident)
  ) OR EXISTS (
    SELECT 1 FROM pg_constraint c WHERE c.conindid = v_target
  ) THEN
    RAISE EXCEPTION 'phase14_union_rake_attr_index_backs_constraint: refusing to drop';
  END IF;

  IF v_table IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_stat_all_tables t
     WHERE t.relid = v_table
       AND (t.n_tup_ins > 0 OR t.n_tup_upd > 0 OR t.n_tup_del > 0)
  ) THEN
    RAISE EXCEPTION 'phase14_union_rake_attr_table_has_writes: ca_union_rake_attribution is no longer write-idle; re-judge before dropping';
  END IF;
END
$guard_idx$;

DROP INDEX IF EXISTS public.idx_ca_union_rake_attr_basis;

-- 3. Stagger and widen 24 verified active non-tournament pg_cron schedules
--    via cron.alter_job (preserves active pg_cron job count; zero new crons).
DO $alter$
DECLARE
  v_job_id bigint;
  v_pair record;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NOT NULL THEN
    FOR v_pair IN
      SELECT * FROM (VALUES
        ('daily-missions-outbox-minute-s1',       '1-59/2 * * * *'),
        ('daily-missions-outbox-minute-s2',       '0-58/2 * * * *'),
        ('daily-missions-outbox-minute-s3',       '1-59/2 * * * *'),
        ('ca-horse-claim-due-minute',             '1-59/2 * * * *'),
        ('ca-free-buy-funding-watch-15m',         '1,31 * * * *'),
        ('ca-payout-guarantee-check-hourly',      '29 * * * *'),
        ('ca-bust-backlog-page-2m',               '1-59/2 * * * *'),
        ('reliability-controller-runbooks',       '1-59/2 * * * *'),
        ('commander-test-week-auto-runner',       '1-59/2 * * * *'),
        ('ca-cash-cluster-events-retention',      '2-57/5 * * * *'),
        ('ca-bbj-threshold-notify-5m',            '4-59/5 * * * *'),
        ('ca-union-treasury-log-5m',              '1-56/5 * * * *'),
        ('cashout-overdue-owner-notify',          '4-59/5 * * * *'),
        ('training_leaderboard_refresh_every_5m', '7-57/10 * * * *'),
        ('ca-rabbit-hunt-offers-prune',           '3-53/10 * * * *'),
        ('ca-negative-balance-watch-10m',         '6-56/10 * * * *'),
        ('ca-suspense-regression-15m',            '8,23,38,53 * * * *'),
        ('home-game-reminders-6h-1h',             '9,24,39,54 * * * *'),
        ('home-trending-refresh',                 '14,29,44,59 * * * *'),
        ('resolve-friend-challenges',             '4,19,34,49 * * * *'),
        ('sp-announcement-award-15m',             '6,21,36,51 * * * *'),
        ('sp-relaunch-award-15m',                 '12,27,42,57 * * * *'),
        ('pnm-locations-refresh',                 '19,49 * * * *'),
        ('prune_idempotency_keys',                '31 * * * *')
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

-- 4. Post-apply catalog verification inside the same transaction.
DO $verify$
BEGIN
  IF to_regclass('public.v_system_health_cron') IS NOT NULL THEN
    RAISE EXCEPTION 'phase14_verify_failed: public.v_system_health_cron still exists';
  END IF;
  IF to_regclass('ops.cron_health') IS NOT NULL THEN
    RAISE EXCEPTION 'phase14_verify_failed: ops.cron_health still exists';
  END IF;
  IF to_regclass('public.idx_ca_union_rake_attr_basis') IS NOT NULL THEN
    RAISE EXCEPTION 'phase14_verify_failed: public.idx_ca_union_rake_attr_basis still exists';
  END IF;
END
$verify$;

COMMIT;
