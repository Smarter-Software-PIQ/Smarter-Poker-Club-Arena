-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_indexes pi ON pi.schemaname = n.nspname AND pi.indexname = c.relname WHERE n.nspname = 'public' AND pi.tablename = 'commander_member_comp_log' AND c.relname IN ('idx_commander_member_comp_log_venue_created', 'idx_commander_member_comp_log_venue_member_created') AND i.indisvalid)
-- 20261213014445_commander_comp_log_indexes
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-13 01:44:45 UTC.
--
-- Why:
--   public.commander_member_comp_log only carried its primary key, a partial
--   unique index on idempotency_key, and a partial void-ref index where
--   type = 'void'. Venue-scoped chronological queries (comp totals, expiry
--   aging, recent venue activity) and per-member latest-activity lookups
--   (fn_commander_comp_liability_aging) had to scan the table.
--
-- What this changes:
--   1. Builds two btree indexes CONCURRENTLY outside the transaction block
--      per the Migration Hygiene Law:
--      - idx_commander_member_comp_log_venue_created ON (venue_id, created_at DESC)
--      - idx_commander_member_comp_log_venue_member_created ON (venue_id, member_id, created_at DESC)
--   2. Runs a bounded post-build transaction confirming both indexes exist in
--      public and have indisvalid = true so an INVALID partial build can never
--      commit silently.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_member_comp_log_venue_created
  ON public.commander_member_comp_log (venue_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_member_comp_log_venue_member_created
  ON public.commander_member_comp_log (venue_id, member_id, created_at DESC);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $verify$
DECLARE
  v_valid_count integer;
BEGIN
  SELECT count(*)
    INTO v_valid_count
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN (
       'idx_commander_member_comp_log_venue_created',
       'idx_commander_member_comp_log_venue_member_created'
     )
     AND i.indisvalid;

  IF v_valid_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'commander_member_comp_log indexes missing or invalid (valid_count=%)', v_valid_count;
  END IF;
END $verify$;

COMMIT;
