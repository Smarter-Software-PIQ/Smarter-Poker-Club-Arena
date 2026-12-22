-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND i.relnamespace = 'public'::regnamespace AND i.relname IN ('idx_trivia_second_chance_awards_entrant_id', 'idx_trivia_second_chance_awards_redeemed_tournament_id'))
-- 20261222012525_index_trivia_second_chance_awards_foreign_keys.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- public.trivia_second_chance_awards was created by a direct apply on
-- 2026-12-19 (recorded byte-exact as 20261219153324_trivia_second_chance_awards_table.sql)
-- with two foreign-key columns that no index leads on:
--   public.trivia_second_chance_awards.entrant_id
--   public.trivia_second_chance_awards.redeemed_tournament_id
-- (trivia_second_chance_awards_one_per_entry leads on user_id).
-- A delete or update of the referenced trivia_tournament_entrants or
-- trivia_tournaments row would otherwise scan the child relation sequentially,
-- and tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts requires
-- every recorded direct apply's unindexed foreign keys to be indexed by a
-- follow-up concurrent migration.
--
-- Built CONCURRENTLY before the transaction via the sanctioned preamble
-- (scripts/ci/migration-concurrent-preamble.mjs) and verified valid inside the
-- transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_trivia_second_chance_awards_entrant_id
  ON public.trivia_second_chance_awards (entrant_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_trivia_second_chance_awards_redeemed_tournament_id
  ON public.trivia_second_chance_awards (redeemed_tournament_id);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify$
DECLARE
  v_valid integer;
BEGIN
  SELECT count(*) INTO v_valid
    FROM pg_catalog.pg_index x
    JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
   WHERE x.indisvalid
     AND i.relnamespace = 'public'::regnamespace
     AND i.relname IN (
       'idx_trivia_second_chance_awards_entrant_id',
       'idx_trivia_second_chance_awards_redeemed_tournament_id'
     );
  IF v_valid <> 2 THEN
    RAISE EXCEPTION 'expected 2 valid Trivia Second Chance foreign-key indexes, found %', v_valid;
  END IF;
END
$verify$;

COMMIT;
