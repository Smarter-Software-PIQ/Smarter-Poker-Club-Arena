-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND i.relnamespace = 'public'::regnamespace AND i.relname IN ('idx_commander_sms_inbound_receipts_venue_id', 'idx_commander_reward_point_adjustments_member_id', 'idx_commander_reward_tier_events_member_id'))
-- 20261217154244_index_the_commander_foreign_keys_the_direct_applies_left_uni.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Three Commander tables were created by direct applies through the Supabase
-- management API (recorded byte-exact on 2026-12-17 as 20261213103347 and
-- 20261213203934) with a foreign-key column that no index leads on:
--   public.commander_sms_inbound_receipts.venue_id
--   public.commander_reward_point_adjustments.member_id
--   public.commander_reward_tier_events.member_id
-- Read on production 2026-12-17 09:45 Chicago: no index on any of the three,
-- every table empty. A delete on the referenced venue or member row then
-- scans the whole child table under its lock, and
-- tests/unit/newMigrationsSecurityDefinerAndFkIndex.law.test.ts refuses the
-- recordings until production carries the index. The recordings cannot gain a
-- line, so the index arrives here.
--
-- Built CONCURRENTLY before the transaction (the sanctioned preamble,
-- scripts/ci/migration-concurrent-preamble.mjs), so no SHARE lock is held on
-- a table a Commander venue writes. IF NOT EXISTS lets a re-dispatch skip what
-- is already built; the transaction below refuses an INVALID leftover by name.
-- No hot Club Arena table is touched; no money or seat row is written.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_sms_inbound_receipts_venue_id
  ON public.commander_sms_inbound_receipts (venue_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_reward_point_adjustments_member_id
  ON public.commander_reward_point_adjustments (member_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_reward_tier_events_member_id
  ON public.commander_reward_tier_events (member_id);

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
     AND i.relname IN ('idx_commander_sms_inbound_receipts_venue_id',
                       'idx_commander_reward_point_adjustments_member_id',
                       'idx_commander_reward_tier_events_member_id');
  IF v_valid <> 3 THEN
    RAISE EXCEPTION 'expected 3 valid Commander foreign-key indexes, found %', v_valid;
  END IF;
END
$verify$;
COMMIT;
