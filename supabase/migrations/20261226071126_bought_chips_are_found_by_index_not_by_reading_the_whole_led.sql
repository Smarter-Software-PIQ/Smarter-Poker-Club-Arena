-- BOUGHT CHIPS ARE FOUND BY INDEX, NOT BY READING A PLAYER'S WHOLE LEDGER.
--
-- fn_ca_net_deposits answers "how many chips did he really buy". Every promo rule asks it
-- (the stake limit when he sits down, the entry limit, the cashout, the words of a notice).
-- No index held only purchases or claims, so it read every chip that ever reached him and
-- threw the rest away: for one Horse on December 26, 2026, 1,129 rows and 953 disk pages
-- (0.58 s) to find 2 purchases, and 5,385 rows to find 2 claims. Since 20261226023818 the
-- notice of a paid promo asked it inside the charge that paid the promo; that held a
-- tournament's add-on line for up to 6.3 s. 20261226052222 stopped asking for Horses. This
-- removes the cost for everybody who asks.
--
-- Both indexes hold only the few rows these questions want, so a hand, a buy-in or a prize
-- writes to neither. No function changes and no chips move.
--
-- @large-table-index-ok: measured on this table through this same applier on 2026-12-15 (run 49624253924): idx_chip_ledger_prize_liability_to_cover (now 354 MB) built in 276 s and _from_cover (187 MB) in 287 s, each under half of the 600 s each build gets; these two scan the same heap and keep far fewer rows.
--
-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_chip_ledger_bought_by_player', 'idx_chip_ledger_claimed_from_player') AND i.indisvalid AND i.indisready AND i.indislive)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_bought_by_player
  ON public.chip_ledger (club_id, to_entity_id, created_at)
  INCLUDE (amount, to_type, from_type, from_entity_id)
  WHERE (category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit') AND COALESCE(status, 'posted') = 'posted');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_claimed_from_player
  ON public.chip_ledger (club_id, from_entity_id, created_at)
  INCLUDE (amount, to_type)
  WHERE (from_type = 'player_wallet' AND category IN ('club_bank_claim', 'agent_claim', 'cashier_claim_back', 'transfer') AND COALESCE(status, 'posted') = 'posted');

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
     AND c.relname IN ('idx_chip_ledger_bought_by_player', 'idx_chip_ledger_claimed_from_player')
     AND i.indisvalid
     AND i.indisready
     AND i.indislive;

  IF v_valid_count IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'bought and claimed chip indexes missing or invalid (valid_count=%)', v_valid_count;
  END IF;
END $index_is_valid$;

COMMIT;
