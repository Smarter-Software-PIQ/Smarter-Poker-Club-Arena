-- @install-window: daily-maintenance
-- @locks: public.chip_ledger
-- @live-proof: to_regclass('public.idx_chip_ledger_cashier_direction_totals') IS NULL AND to_regclass('public.idx_chip_ledger_risk_out_window') IS NULL AND to_regclass('public.idx_chip_ledger_risk_in_window') IS NULL AND to_regclass('public.idx_chip_ledger_cashier_totals_cover') IS NOT NULL AND to_regclass('public.idx_chip_ledger_risk_out_player_window') IS NOT NULL AND to_regclass('public.idx_chip_ledger_risk_in_player_window') IS NOT NULL
--
-- 20261226170802_ledger_indexes_that_serve_nothing_are_dropped.sql
--
-- public.chip_ledger writes every chip movement into
-- every index that covers it. Three of them, 813 MB, answer nothing another index does not already answer
-- (read on production 2026-12-26):
--
--   idx_chip_ledger_cashier_direction_totals  591 MB  the same key and the same rows as idx_chip_ledger_cashier_totals_cover,
--                                                     which also carries every column it includes, plus id
--   idx_chip_ledger_risk_out_window           150 MB  never read; the risk report has asked per player since
--   idx_chip_ledger_risk_in_window             72 MB  20261004221303, through the two _player_window indexes
--
-- The two _player_window indexes also show no reads, and stay: the union risk report needs them to open inside its eight
-- seconds, and nobody has opened it in the 13 days on record. A count of zero is not by itself a reason to drop.
--
-- A drop holds the ledger for an instant, so it is made in the daily break. No row changes.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $still_covered$
DECLARE v_keep text;
BEGIN
  FOREACH v_keep IN ARRAY ARRAY['idx_chip_ledger_cashier_totals_cover', 'idx_chip_ledger_risk_out_player_window',
                                'idx_chip_ledger_risk_in_player_window'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = to_regclass('public.' || v_keep)
                      AND i.indrelid = 'public.chip_ledger'::regclass AND i.indisvalid AND i.indisready) THEN
      RAISE EXCEPTION 'LEDGER_INDEX_NOT_COVERED: % is not there to answer instead', v_keep;
    END IF;
  END LOOP;
  -- The duplicate really is one: same rows, same two keys in the same order, no column the other lacks.
  IF to_regclass('public.idx_chip_ledger_cashier_direction_totals') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_index a JOIN pg_index b ON b.indexrelid = 'public.idx_chip_ledger_cashier_totals_cover'::regclass
     WHERE a.indexrelid = to_regclass('public.idx_chip_ledger_cashier_direction_totals')
       AND a.indnkeyatts = b.indnkeyatts
       AND (a.indkey::smallint[])[0:a.indnkeyatts - 1] = (b.indkey::smallint[])[0:b.indnkeyatts - 1]
       AND a.indoption::text = b.indoption::text AND a.indclass::text = b.indclass::text
       AND (a.indkey::smallint[])::integer[] <@ (b.indkey::smallint[])::integer[]
       AND pg_get_expr(a.indpred, a.indrelid) = pg_get_expr(b.indpred, b.indrelid)) THEN
    RAISE EXCEPTION 'LEDGER_INDEX_NOT_COVERED: the cashier pair no longer matches';
  END IF;
END
$still_covered$;

DROP INDEX IF EXISTS public.idx_chip_ledger_cashier_direction_totals;
DROP INDEX IF EXISTS public.idx_chip_ledger_risk_out_window;
DROP INDEX IF EXISTS public.idx_chip_ledger_risk_in_window;
COMMIT;
