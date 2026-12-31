-- @install-window: daily-maintenance
-- @locks: public.wallet_transactions
-- @nullable: wallet_transactions.table_id
-- @nullable: wallet_transactions.related_entity_id
-- @live-proof: to_regclass('public.idx_wallet_transactions_user') IS NULL AND to_regclass('public.idx_wallet_tx_club_data_player_window') IS NULL AND to_regclass('public.idx_wallet_tx_table_cat') IS NULL AND to_regclass('public.idx_wallet_transactions_user_created') IS NOT NULL AND to_regclass('public.idx_wallet_tx_club_data_cash_user_window') IS NOT NULL AND to_regclass('public.idx_wallet_tx_table_created') IS NOT NULL
--
-- 20261231203517_wallet_indexes_another_index_already_answers_are_dropped.sql
--
-- THREE WALLET INDEXES THAT REPEAT ANOTHER ONE STOP BEING WRITTEN (2026-12-31, tournament hand delays).
--
-- public.wallet_transactions writes every buy-in, add-on, prize and cash-out into each index whose rows it meets. Three of
-- its sixteen, about 1,040 MB, answer nothing another index does not (production, 2026-12-31 20:30 UTC, read-only):
--
--   idx_wallet_transactions_user            74 MB  (user_id) is the first column of idx_wallet_transactions_user_created.
--                                                  It is READ (474k scans); those reads move to that index.
--   idx_wallet_tx_club_data_player_window  939 MB  built 2026-08-30 for the one-pass Players report, which no longer reads
--                                                  this table. No function in the database asks with its predicate now. Its
--                                                  cash half is idx_wallet_tx_club_data_cash_user_window; anything else by
--                                                  player and time is idx_wallet_transactions_user_created. 0 scans since
--                                                  2026-12-13, 49 in the ten weeks before.
--   idx_wallet_tx_table_cat                 27 MB  (table_id, category) on the same rows as idx_wallet_tx_table_created
--                                                  (table_id, created_at): one table's rows are found there and filtered.
--                                                  0 scans since 2026-12-13, 496 in the ten weeks before.
--
-- Reads are not a reason to refuse here: the index that stays gives the same rows. What must still be true at install is
-- checked first, and anything else rolls the whole file back: each dropped index is exactly the one measured and enforces
-- nothing, and the one that stays is valid and still covers it.
--
-- A drop holds the table for an instant and scans nothing, so it is made in the daily break. No row changes. The installer
-- sets the time limits.

BEGIN;

DO $still_covered$
DECLARE
  v_drop text;
  v_keep text;
  v_drop_def text;
  v_keep_def text;
  v_d regclass;
  v_k regclass;
BEGIN
  FOR v_drop, v_keep, v_drop_def, v_keep_def IN
    SELECT * FROM (VALUES
      ('idx_wallet_transactions_user', 'idx_wallet_transactions_user_created',
       'CREATE INDEX idx_wallet_transactions_user ON public.wallet_transactions USING btree (user_id)',
       NULL),
      ('idx_wallet_tx_club_data_player_window', 'idx_wallet_tx_club_data_cash_user_window',
       'CREATE INDEX idx_wallet_tx_club_data_player_window ON public.wallet_transactions USING btree (user_id, created_at) INCLUDE (category, type, amount, table_id, related_entity_id) WHERE (((category = ANY (ARRAY[''buyin''::text, ''cashout''::text])) AND (table_id IS NOT NULL)) OR ((category = ANY (ARRAY[''tournament_buyin''::text, ''prize''::text, ''bounty''::text])) AND (related_entity_id IS NOT NULL)))',
       'CREATE INDEX idx_wallet_tx_club_data_cash_user_window ON public.wallet_transactions USING btree (user_id, created_at) INCLUDE (type, amount, table_id) WHERE ((category = ANY (ARRAY[''buyin''::text, ''cashout''::text])) AND (table_id IS NOT NULL))'),
      ('idx_wallet_tx_table_cat', 'idx_wallet_tx_table_created',
       'CREATE INDEX idx_wallet_tx_table_cat ON public.wallet_transactions USING btree (table_id, category) WHERE (table_id IS NOT NULL)',
       'CREATE INDEX idx_wallet_tx_table_created ON public.wallet_transactions USING btree (table_id, created_at) WHERE (table_id IS NOT NULL)')
    ) AS t(dropped, kept, dropped_def, kept_def)
  LOOP
    v_d := to_regclass('public.' || v_drop);
    v_k := to_regclass('public.' || v_keep);
    CONTINUE WHEN v_d IS NULL;

    IF pg_get_indexdef(v_d) IS DISTINCT FROM v_drop_def THEN
      RAISE EXCEPTION 'MONEY_INDEX_CHANGED: % is now %', v_drop, pg_get_indexdef(v_d);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_index i WHERE i.indexrelid = v_d
                  AND (i.indisunique OR i.indisprimary OR i.indisexclusion OR i.indisreplident))
       OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = v_d) THEN
      RAISE EXCEPTION 'MONEY_INDEX_ENFORCES: % enforces a rule', v_drop;
    END IF;
    IF v_k IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_index i WHERE i.indexrelid = v_k AND i.indrelid = 'public.wallet_transactions'::regclass
         AND i.indisvalid AND i.indisready AND i.indislive) THEN
      RAISE EXCEPTION 'MONEY_INDEX_NOT_COVERED: % is not there to answer instead of %', v_keep, v_drop;
    END IF;

    IF v_keep_def IS NOT NULL THEN
      IF pg_get_indexdef(v_k) IS DISTINCT FROM v_keep_def THEN
        RAISE EXCEPTION 'MONEY_INDEX_NOT_COVERED: % is now %', v_keep, pg_get_indexdef(v_k);
      END IF;
    ELSIF NOT EXISTS (
      -- One plain column, and it leads the index that stays, over the same rows.
      SELECT 1 FROM pg_index d JOIN pg_index k ON k.indexrelid = v_k
       WHERE d.indexrelid = v_d AND d.indrelid = k.indrelid
         AND d.indnatts = 1 AND d.indkey[0] > 0 AND k.indnkeyatts > 1
         AND k.indkey[0] = d.indkey[0] AND k.indclass[0] = d.indclass[0] AND k.indcollation[0] = d.indcollation[0]
         AND pg_get_expr(k.indpred, k.indrelid) IS NOT DISTINCT FROM pg_get_expr(d.indpred, d.indrelid)) THEN
      RAISE EXCEPTION 'MONEY_INDEX_NOT_COVERED: % no longer starts with the column of %', v_keep, v_drop;
    END IF;
  END LOOP;
END
$still_covered$;

DROP INDEX IF EXISTS public.idx_wallet_transactions_user;
DROP INDEX IF EXISTS public.idx_wallet_tx_club_data_player_window;
DROP INDEX IF EXISTS public.idx_wallet_tx_table_cat;

COMMIT;
