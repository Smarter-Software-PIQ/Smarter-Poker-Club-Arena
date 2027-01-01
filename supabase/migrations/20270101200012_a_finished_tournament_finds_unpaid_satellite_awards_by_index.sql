-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND x.indisready AND x.indislive AND i.relnamespace = 'public'::regnamespace AND i.relname IN ('ca_promo_profit_unpaid_award_entry', 'ca_promo_profit_slices_earning'))
-- @large-table-index-ok: Concurrent builds on public.ca_promo_profit_obligation_earnings (211,776 rows, 47 MB; 12,314 in the partial index) and public.ca_promo_profit_earning_source_slices (176,936 rows, 34 MB); nothing is blocked while they build.
--
-- A FINISHED TOURNAMENT FINDS UNPAID SATELLITE AWARDS BY INDEX (2027-01-01).
--
-- WHAT WAS WRONG. When a tournament finishes, fn_ca_promo_profit_cleanup_settled_event
-- retires the promo chips its players lost there, one leftover lot at a time, and asks
-- fn_ca_promo_profit_event_charge_is_owed about each lot. The second half of that
-- question looks for an unpaid satellite award. Neither the event and player of an
-- earning nor the earning of a slice is indexed, so each call read every slice on the
-- platform: 4,190 pages, about 30 ms, also for an event that is no satellite.
--
-- MEASURED on production, Prime Time Free Buy, 2027-01-01 05:25Z: 143 grants closed
-- one after another from 05:25:43.9 to 05:25:49, 31 to 34 ms apart, while the finish
-- held the rows of its players and its club. A bounty pick and a bounty reveal of that
-- event failed at their 8 second limit. The table grows with every prize, so the cost
-- per lot does too.
--
-- WHAT CHANGES. Two indexes. The same question gets the same answer. No function, row,
-- grant or amount is changed.
--
-- MONEY: none moved. LOCKS: SHARE UPDATE EXCLUSIVE on the two tables while they build.
-- Regression: tests/a-finished-tournament-finds-unpaid-awards-by-index.pg.law.test.ts.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ca_promo_profit_unpaid_award_entry
  ON public.ca_promo_profit_obligation_earnings (tournament_id, user_id)
  WHERE obligation_id IS NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS ca_promo_profit_slices_earning
  ON public.ca_promo_profit_earning_source_slices (earning_receipt_id);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF (
    SELECT count(*)
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indisvalid AND x.indisready AND x.indislive
       AND (x.indrelid, i.relname) IN (
         ('public.ca_promo_profit_obligation_earnings'::regclass, 'ca_promo_profit_unpaid_award_entry'),
         ('public.ca_promo_profit_earning_source_slices'::regclass, 'ca_promo_profit_slices_earning'))
  ) <> 2 THEN
    RAISE EXCEPTION 'an unpaid award index is missing or invalid';
  END IF;
END
$verify$;
COMMIT;
