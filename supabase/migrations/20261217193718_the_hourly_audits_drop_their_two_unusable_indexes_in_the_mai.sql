-- @install-window: daily-maintenance
-- @locks: public.tournament_payouts, public.user_daily_challenges
-- @live-proof: to_regclass('public.idx_tournament_payouts_paid_money') IS NULL AND to_regclass('public.idx_user_daily_challenges_daily_streak') IS NULL AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relname = 'idx_tournament_payouts_paid_positive' AND i.indisvalid AND i.indisready AND i.indislive)
--
-- 20261217193718_the_hourly_audits_drop_their_two_unusable_indexes_in_the_mai.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE HOURLY AUDITS DROP THEIR TWO UNUSABLE INDEXES IN THE MAINTENANCE WINDOW
-- (2026-12-17, Lane E of the 2XL swarm; companion of 20261217184639).
--
-- 20261217184639_hourly_audits_read_their_rows_by_index found two indexes no
-- query can use (production catalog, 2026-12-17, both idx_scan 0, neither
-- unique, primary, replica identity or constraint-backed):
--   * idx_tournament_payouts_paid_money (24 MB): (paid_at) WHERE amount > 0
--     AND user_id IS NOT NULL. user_id is NOT NULL, PostgreSQL 17 drops that
--     qual before it proves a partial index, so nothing matches the predicate.
--     20261217184639 builds idx_tournament_payouts_paid_positive (paid_at)
--     WHERE amount > 0, the same rows, and this file refuses to run without it.
--   * idx_user_daily_challenges_daily_streak (9.6 MB): its predicate requires
--     assigned_date ~ '^\d{4}-\d{2}-\d{2}$', which no function or client query
--     carries. It only cost a write per completed challenge.
--
-- WHY HERE AND NOT IN 20261217184639: a plain DROP INDEX takes ACCESS
-- EXCLUSIVE on its table (scripts/ci/migration-table-size-and-lock-guard.mjs
-- refuses it in an ordinary migration), and the applier accepts nothing but
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS before BEGIN
-- (scripts/ci/migration-concurrent-preamble.mjs), so DROP INDEX CONCURRENTLY
-- cannot be installed at all. The only admitted route is the 04:00 Chicago
-- daily maintenance break, when no hand is being written. Dropping an index
-- removes catalog entries only: no row and no read result changes.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $verify_unusable_indexes$
DECLARE
  v_name text;
  v_idx oid;
  v_rec record;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname = 'idx_tournament_payouts_paid_positive'
       AND i.indrelid = 'public.tournament_payouts'::regclass
       AND i.indisvalid AND i.indisready AND i.indislive
  ) THEN
    RAISE EXCEPTION 'idx_tournament_payouts_paid_positive_missing_or_invalid: refusing to drop idx_tournament_payouts_paid_money'
      USING ERRCODE = '55000';
  END IF;

  FOREACH v_name IN ARRAY ARRAY[
    'public.idx_tournament_payouts_paid_money',
    'public.idx_user_daily_challenges_daily_streak'
  ] LOOP
    v_idx := to_regclass(v_name);
    IF v_idx IS NOT NULL THEN
      SELECT i.indrelid, i.indisunique, i.indisprimary, i.indisreplident
        INTO v_rec
        FROM pg_index i
       WHERE i.indexrelid = v_idx;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_an_index: %', v_name USING ERRCODE = '55000';
      END IF;
      IF v_rec.indrelid NOT IN ('public.tournament_payouts'::regclass, 'public.user_daily_challenges'::regclass) THEN
        RAISE EXCEPTION 'wrong_table: % on %', v_name, v_rec.indrelid::regclass USING ERRCODE = '55000';
      END IF;
      IF v_rec.indisunique OR v_rec.indisprimary OR v_rec.indisreplident
         OR EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = v_idx) THEN
        RAISE EXCEPTION 'refusing_to_drop_constraint_or_identity_index: %', v_name USING ERRCODE = '55000';
      END IF;
    END IF;
  END LOOP;
END $verify_unusable_indexes$;

DROP INDEX IF EXISTS public.idx_tournament_payouts_paid_money;
DROP INDEX IF EXISTS public.idx_user_daily_challenges_daily_streak;

COMMIT;
