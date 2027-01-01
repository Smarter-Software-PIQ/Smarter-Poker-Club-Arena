-- Promo grants are found by the payment that made them (owner order, 2026-12-31: every
-- weekly money check works before it is called done).
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE i.relnamespace = 'public'::regnamespace AND i.relname = 'idx_ca_promo_grants_source_ledger' AND x.indisvalid AND x.indisready AND x.indislive)
-- @large-table-index-ok: Concurrent index on public.ca_promo_play_through_grants (120,586 rows); nothing is blocked while it builds.
--
-- Root cause: fn_ca_promo_untracked_leak_check asks, for every prize and promo credit, whether
-- a grant names it (source_ledger_id), and no index answers that. Each of about 22,000
-- credits in a week read all 120,586 grants. Measured on production 2026-12-31: a week to
-- date passed the 2 minute limit. Two jobs added on 2026-12-28 ask it for a whole week, the
-- Sunday night preview and the Monday owner summary; neither had run yet, and both would
-- have been cancelled at their first run with nobody told.
-- LOCKS: SHARE UPDATE EXCLUSIVE on ca_promo_play_through_grants while the index builds.
-- MONEY: none moved. ENGINE: not used by it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_grants_source_ledger
  ON public.ca_promo_play_through_grants (source_ledger_id);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indisvalid AND x.indisready AND x.indislive
       AND i.relnamespace = 'public'::regnamespace
       AND i.relname = 'idx_ca_promo_grants_source_ledger'
  ) THEN
    RAISE EXCEPTION 'idx_ca_promo_grants_source_ledger is missing or invalid';
  END IF;
END
$verify$;
COMMIT;
