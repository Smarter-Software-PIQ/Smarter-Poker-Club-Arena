-- @live-proof: (SELECT count(*) = 2 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('idx_chip_ledger_member_deposits', 'idx_chip_ledger_member_claims') AND i.indisvalid AND i.indisready AND i.indislive)
-- @large-table-index-ok: two partial indexes holding under 1 percent of rows; the December 15 pair on this same table (20261215162309) took 13 min 9 s for both, about 6.5 min each against the 10 min limit
-- 20261226071135_a_members_deposits_and_claims_are_read_by_index.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- WHAT WAS SLOW. fn_ca_net_deposits answers "what did this member buy": the
-- chips sold to him less the chips taken back. Both reads name the club, the
-- member and a short list of categories, and no index knew the categories, so
-- each read fetched every ledger row the member ever had and threw nearly all
-- of them away. Production, December 26 2026 about 1:10 AM CST, one member:
--
--   sold to him     1,749 rows read to keep 2     4,273 ms   1,496 disk reads
--   taken back      4,198 rows read to keep 2     2,528 ms   3,587 disk reads
--
-- The cost grows with every hand and entry he plays, for ever.
--
-- WHO WAITED. fn_ca_is_promo_only_player calls it, and that is asked inside a
-- cash buy-in above the promo stake limit, a tournament entry above the promo
-- entry limit, a cashout request, the cashout screen and the promo report. On
-- December 25 from 10:11 PM CST it was also asked inside tournament add-ons,
-- once per promo that closed: 137 Mystery Bounty add-ons took 59 s
-- (20261226052222 stopped asking it for a notice nobody receives).
--
-- WHAT CHANGES. Two partial indexes whose predicates are exactly those two
-- reads, carrying every column they use. fn_ca_unplayed_cashouts and
-- fn_ca_net_deposits use them as they are; no function text, answer or grant
-- changes. The category lists here are copies of lists inside those functions:
-- tests/a-members-deposits-are-read-by-index.law.test.ts fails when a function
-- list grows past its index, because PostgreSQL would then quietly go back to
-- reading the whole history.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_member_deposits
  ON public.chip_ledger (club_id, to_entity_id, created_at)
  INCLUDE (amount, to_type, from_type, from_entity_id)
  WHERE (to_type IN ('player_wallet', 'agent_wallet') AND amount > 0
         AND category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit')
         AND COALESCE(status, 'posted') = 'posted');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_member_claims
  ON public.chip_ledger (club_id, from_entity_id, created_at)
  INCLUDE (amount)
  WHERE (from_type = 'player_wallet' AND to_type IN ('club_treasury', 'agent_wallet')
         AND category IN ('club_bank_claim', 'agent_claim', 'cashier_claim_back', 'transfer')
         AND COALESCE(status, 'posted') = 'posted');

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $index_is_valid$
DECLARE
  v_valid integer;
BEGIN
  SELECT count(*) INTO v_valid
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('idx_chip_ledger_member_deposits', 'idx_chip_ledger_member_claims')
     AND i.indisvalid AND i.indisready AND i.indislive;
  IF v_valid IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'member deposit indexes missing or invalid (valid=%)', v_valid;
  END IF;
END $index_is_valid$;

COMMIT;
