-- 20261217171731_a_guarantee_overlay_is_journaled_once.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT WAS WRONG. Every guarantee overlay funded at the entry close is refused
-- at COMMIT, so a short pool never finalizes. fn_close_tournament_entry_window
-- -> fn_finalize_tournament_entry_pool_locked -> fn_apply_prize_guarantee ->
-- fn_ca_apply_prize_guarantee_core calls fn_apply_prize_guarantee_before_atomic_proof,
-- which debits the bank (clubs.chip_treasury, or union_wallets.chip_balance)
-- with the ledger counterparty set to prize_liability and NO autoskip, so the
-- bank's autoledger trigger (fn_ca_autoledger) journals the debit. The core
-- then writes the canonical keyed leg itself
-- ('tourney:<id>:guarantee_overlay', which fn_apply_prize_guarantee requires
-- to be the one exact journaled credit). Two ledger legs, one balance move:
-- fn_ca_balance_has_its_ledger_row refuses the transaction
-- (balance_delta = -overlay, ledger_net = -2 x overlay).
--
-- Found 2026-12-17 by the funded multi-day settlement rehearsal through
-- production's triggers (guarantee 1,000, pool 540, overlay 460 from the club
-- treasury: "REFUSED: balance_moved_without_its_ledger_row ... balance_delta=-460.00
-- ledger_net=-920.00"). Production has funded no overlay since 2026-11-05; since
-- 20261114161610 every overlay moves at the entry close through this path.
--
-- WHAT THIS CHANGES. One function body, patched in place over its pinned
-- production source: the bank debit runs with app.ledger_autoskip_clubs and
-- app.ledger_autoskip_union_wallets on, exactly as fn_ca_fund_overlay_on_lock
-- does, so the core's keyed leg is the debit's only journal row. Nothing else
-- changes: the claim row, the fallback from the union bank to the club
-- treasury, the missing-bank refusal, the union wallet transaction and the
-- core's escrow and pool proofs are untouched. No row is written here.
--
-- ROLLBACK: restore the previous body (md5 4fae411484fe9f2071947e0fe924ebb0).
--
-- @live-proof: (SELECT prosrc LIKE '%app.ledger_autoskip_clubs%' AND prosrc LIKE '%app.ledger_autoskip_union_wallets%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_apply_prize_guarantee_before_atomic_proof(uuid,text)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $install$
DECLARE
  definition text;
  open_old constant text := $o$
    if v_bank_type = 'union' then
      update public.union_wallets$o$;
  open_new constant text := $n$
    -- The core writes this debit's one keyed journal leg; the banks' own
    -- autoledger stands down for it (20261217171731), as in
    -- fn_ca_fund_overlay_on_lock.
    perform set_config('app.ledger_autoskip_clubs', '1', true);
    perform set_config('app.ledger_autoskip_union_wallets', '1', true);
    if v_bank_type = 'union' then
      update public.union_wallets$n$;
  close_old constant text := $o$
    -- A missing bank must not manufacture an overlay or finalize the pool.$o$;
  close_new constant text := $n$
    perform set_config('app.ledger_autoskip_clubs', '0', true);
    perform set_config('app.ledger_autoskip_union_wallets', '0', true);

    -- A missing bank must not manufacture an overlay or finalize the pool.$n$;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'public.fn_apply_prize_guarantee_before_atomic_proof(uuid,text)'::regprocedure)
     IS DISTINCT FROM '4fae411484fe9f2071947e0fe924ebb0' THEN
    RAISE EXCEPTION 'GUARANTEE_FUNDING_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  definition := pg_get_functiondef('public.fn_apply_prize_guarantee_before_atomic_proof(uuid,text)'::regprocedure);
  IF (length(definition) - length(replace(definition, open_old, ''))) / length(open_old) <> 1
     OR (length(definition) - length(replace(definition, close_old, ''))) / length(close_old) <> 1 THEN
    RAISE EXCEPTION 'GUARANTEE_FUNDING_ANCHORS_CHANGED' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(replace(definition, open_old, open_new), close_old, close_new);
END
$install$;

-- A tournament that does not exist is refused before anything moves.
-- @probe-for: public.fn_apply_prize_guarantee_before_atomic_proof
DO $probe$
BEGIN
  IF (public.fn_apply_prize_guarantee_before_atomic_proof(gen_random_uuid(), 'probe') ->> 'reason') IS DISTINCT FROM 'not_found' THEN
    RAISE EXCEPTION 'fn_apply_prize_guarantee_before_atomic_proof answered for a tournament that does not exist';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
