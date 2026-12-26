-- @install-window: daily-maintenance
-- @locks: public.ca_hand_facts, public.wallet_transactions
-- @live-proof: (SELECT to_regclass('public.idx_ca_hand_facts_user_cash_opportunities') IS NULL AND to_regclass('public.idx_wallet_tx_club_data_tournament_user_window') IS NULL AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('public.ca_hand_facts_cash_member_time_cover') AND indisvalid) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('public.idx_ca_hand_facts_user_time') AND indisvalid) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('public.idx_wallet_tx_club_data_player_window') AND indisvalid))
--
-- Drop two proven-redundant, zero-scan (idx_scan = 0) non-unique indexes on hot
-- write tables (~5.62 GB of WAL/write amplification reclaimed):
-- 1. public.idx_ca_hand_facts_user_cash_opportunities (5.04 GB): partial predicate
--    (three_bet_opportunity IS NOT NULL) is unmatchable by ca_player_cash_opportunity_stats
--    (which counts NULLs) and dynamic CASE in ca_player_stats_hand_evidence; covered by
--    ca_hand_facts_cash_member_time_cover and idx_ca_hand_facts_user_time.
-- 2. public.idx_wallet_tx_club_data_tournament_user_window (584 MB): superseded by
--    ca_club_tournament_daily rollups and strict subset of idx_wallet_tx_club_data_player_window.
--
-- Safety: refuses if any covering replacement index is missing/invalid or if either
-- drop target is unique, primary, exclusion, or constraint-backed.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $$
DECLARE
  v_cover text;
  v_target text;
  v_oid oid;
BEGIN
  IF current_user IN ('postgres', 'supabase_admin') THEN
    FOREACH v_cover IN ARRAY ARRAY[
      'public.ca_hand_facts_cash_member_time_cover',
      'public.idx_ca_hand_facts_user_time',
      'public.idx_wallet_tx_club_data_player_window'
    ] LOOP
      v_oid := to_regclass(v_cover);
      IF v_oid IS NULL OR NOT EXISTS (
        SELECT 1 FROM pg_index i
         WHERE i.indexrelid = v_oid AND i.indisvalid AND i.indisready AND i.indislive
      ) THEN
        RAISE EXCEPTION 'covering_index_missing_or_invalid: %', v_cover;
      END IF;
    END LOOP;
  END IF;

  FOREACH v_target IN ARRAY ARRAY[
    'public.idx_ca_hand_facts_user_cash_opportunities',
    'public.idx_wallet_tx_club_data_tournament_user_window'
  ] LOOP
    v_oid := to_regclass(v_target);
    IF v_oid IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM pg_index i
         WHERE i.indexrelid = v_oid
           AND (i.indisunique OR i.indisprimary OR i.indisexclusion)
      ) OR EXISTS (
        SELECT 1 FROM pg_constraint c WHERE c.conindid = v_oid
      ) THEN
        RAISE EXCEPTION 'refusing_drop_unique_or_constraint_index: %', v_target;
      END IF;
    END IF;
  END LOOP;
END $$;

DROP INDEX IF EXISTS public.idx_ca_hand_facts_user_cash_opportunities;
DROP INDEX IF EXISTS public.idx_wallet_tx_club_data_tournament_user_window;

COMMIT;
