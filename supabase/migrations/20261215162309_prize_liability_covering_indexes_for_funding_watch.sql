-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_chip_ledger_prize_liability_to_cover', 'idx_chip_ledger_prize_liability_from_cover') AND i.indisvalid AND i.indisready AND i.indislive)
-- 20261215162309_prize_liability_covering_indexes_for_funding_watch.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 16:23:09 UTC.
--
-- ROOT-CAUSE PARTIAL COVERING INDEXES FOR fn_ca_free_buy_funding_watch() & fn_ca_guarantee_funding():
--   EXPLAIN (ANALYZE, BUFFERS) on live production (32.17M-row chip_ledger) proved that
--   gtd_to (idx_chip_ledger_to_entity) reads 49,598 random heap buffers across 331 guaranteed
--   tournaments and gtd_from (idx_chip_ledger_from_entity_created) reads 18,014 random heap
--   buffers (10.14s on 2,748 disk reads alone). Under peak daytime cache eviction, those
--   67,600+ random heap fetches clip the 60s statement_timeout on ca-free-buy-funding-watch-15m
--   (re-opening drift incident 09930ae9-e6ef-44d0-89b3-d31772d03bf1).
--
--   1. idx_chip_ledger_prize_liability_to_cover:
--      Partial covering index on (to_entity_id) INCLUDE (amount, from_type, from_entity_id, category)
--      WHERE (to_type = 'prize_liability' AND COALESCE(status, 'posted') = 'posted').
--      Turns gtd_to into an Index-Only Scan with zero chip_ledger heap fetches.
--   2. idx_chip_ledger_prize_liability_from_cover:
--      Partial covering index on (from_entity_id) INCLUDE (amount, to_type, category)
--      WHERE (from_type = 'prize_liability' AND COALESCE(status, 'posted') = 'posted').
--      Turns gtd_from into an Index-Only Scan with zero chip_ledger heap fetches.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_prize_liability_to_cover
  ON public.chip_ledger (to_entity_id)
  INCLUDE (amount, from_type, from_entity_id, category)
  WHERE (to_type = 'prize_liability' AND COALESCE(status, 'posted') = 'posted');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_prize_liability_from_cover
  ON public.chip_ledger (from_entity_id)
  INCLUDE (amount, to_type, category)
  WHERE (from_type = 'prize_liability' AND COALESCE(status, 'posted') = 'posted');

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $index_is_valid$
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
       'idx_chip_ledger_prize_liability_to_cover',
       'idx_chip_ledger_prize_liability_from_cover'
     )
     AND i.indisvalid
     AND i.indisready
     AND i.indislive;

  IF v_valid_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'prize_liability covering indexes missing or invalid (valid_count=%)', v_valid_count;
  END IF;
END $index_is_valid$;

COMMIT;
