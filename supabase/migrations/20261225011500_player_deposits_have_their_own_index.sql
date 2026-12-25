-- Whether a player ever deposited is asked on every promo cashout, table buy-in
-- and 15-minute promo tick. It read the player's whole ledger history: 263 ms a
-- wallet, measured 2026-12-25 on 20 production wallets. Only deposit rows are
-- in this index, so the answer is one probe.
--
-- @live-proof: COALESCE((SELECT i.indisvalid AND i.indisready FROM pg_index i WHERE i.indexrelid = to_regclass('public.idx_chip_ledger_player_deposits')), false)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_player_deposits
  ON public.chip_ledger (club_id, to_entity_id, created_at)
  INCLUDE (amount, to_type, from_type, from_entity_id)
  WHERE to_type IN ('player_wallet', 'agent_wallet')
    AND category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
    AND amount > 0
    AND COALESCE(status, 'posted') = 'posted';

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT COALESCE((SELECT i.indisvalid AND i.indisready FROM pg_index i
                    WHERE i.indexrelid = to_regclass('public.idx_chip_ledger_player_deposits')), false) THEN
    RAISE EXCEPTION 'idx_chip_ledger_player_deposits is missing or invalid';
  END IF;
END $verify$;
COMMIT;
