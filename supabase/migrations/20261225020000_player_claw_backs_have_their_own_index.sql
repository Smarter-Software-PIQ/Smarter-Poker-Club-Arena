-- A deposit an agent or the club took back is not a deposit. This finds a
-- player's claw-backs in one probe instead of reading his ledger history.
--
-- @live-proof: COALESCE((SELECT i.indisvalid AND i.indisready FROM pg_index i WHERE i.indexrelid = to_regclass('public.idx_chip_ledger_player_claw_backs')), false)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_player_claw_backs
  ON public.chip_ledger (club_id, from_entity_id, created_at)
  INCLUDE (amount)
  WHERE from_type = 'player_wallet'
    AND to_type IN ('club_treasury', 'agent_wallet')
    AND category IN ('club_bank_claim', 'agent_claim', 'cashier_claim_back', 'transfer')
    AND COALESCE(status, 'posted') = 'posted';

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT COALESCE((SELECT i.indisvalid AND i.indisready FROM pg_index i
                    WHERE i.indexrelid = to_regclass('public.idx_chip_ledger_player_claw_backs')), false) THEN
    RAISE EXCEPTION 'idx_chip_ledger_player_claw_backs is missing or invalid';
  END IF;
END $verify$;
COMMIT;
