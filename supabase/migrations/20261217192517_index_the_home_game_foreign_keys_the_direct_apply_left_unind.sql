-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND i.relnamespace = 'public'::regnamespace AND i.relname IN ('idx_hg_reports_group_id', 'idx_hg_reports_resolved_by', 'idx_hg_trust_events_actor_id'))
-- 20261217192517_index_the_home_game_foreign_keys_the_direct_apply_left_unind.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The Home Games trust and safety relations were created by a direct apply
-- through the Supabase MCP (recorded byte-exact on 2026-12-17 as
-- 20261217171640_home_game_trust_safety_schema) with three foreign-key
-- columns that no index leads on:
--   public.hg_reports.group_id     (hg_reports_one_open leads on reporter)
--   public.hg_reports.resolved_by  (no index at all)
--   public.hg_trust_events.actor   (hg_trust_events_actor leads on kind)
-- Read on production 2026-12-17 13:24 Chicago: none of the three indexed,
-- every relation empty. A delete of the referenced group or user row would
-- then scan the whole child relation under its lock, and
-- tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts refuses the
-- recording until production carries the index. The recording cannot gain a
-- line, so the index arrives here.
--
-- Built CONCURRENTLY before the transaction (the sanctioned preamble,
-- scripts/ci/migration-concurrent-preamble.mjs). IF NOT EXISTS lets a
-- re-dispatch skip what is already built; the transaction below refuses an
-- INVALID leftover by name. No Club Arena hot relation is touched; no money
-- or seat row is written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hg_reports_group_id
  ON public.hg_reports (group_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hg_reports_resolved_by
  ON public.hg_reports (resolved_by);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_hg_trust_events_actor_id
  ON public.hg_trust_events (actor);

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
     AND i.relname IN ('idx_hg_reports_group_id',
                       'idx_hg_reports_resolved_by',
                       'idx_hg_trust_events_actor_id');
  IF v_valid <> 3 THEN
    RAISE EXCEPTION 'expected 3 valid Home Games foreign-key indexes, found %', v_valid;
  END IF;
END
$verify$;
COMMIT;
