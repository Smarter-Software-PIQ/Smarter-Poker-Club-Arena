-- Phase 2 of 2. Requires the delta triggers installed by 20261213125848.
-- In ONE statement snapshot subtract every already-visible signed delta from
-- the authoritative ledger sum. Commits on either side of this snapshot are
-- therefore counted exactly once. A concurrent writer sees the old query or
-- the new query, never a partially seeded projection. No writer lock is
-- required for the scan. CTAS permits the same parallel index-only scan as
-- the source SELECT. Only the private opening balance is persisted.
-- The supply stamp is informational and retains its observed-snapshot
-- semantics. fn_ca_mint_supply and the independent checks still sum the
-- original ledger. Do not substitute this projection into those checks.
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_register_diamond_journal_row(uuid)'::regprocedure)) = '0a7681386664bc0d3bb737d8db046e27' AND EXISTS (SELECT 1 FROM smarter_private.diamond_supply_parts WHERE writer_pid=0)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_register_diamond_journal_row(uuid)'::regprocedure))
     IS DISTINCT FROM '0f64c74772d556971760abc3962e7a6a' THEN
    RAISE EXCEPTION 'diamond journal writer changed; requalify';
  END IF;
  IF (SELECT count(*) FROM pg_trigger
      WHERE tgrelid = 'public.ca_mint_ledger'::regclass AND tgenabled = 'O'
        AND tgfoid = 'smarter_private.capture_diamond_supply_delta()'::regprocedure
        AND tgname IN ('ca_diamond_supply_delta','ca_diamond_supply_reset')) <> 2 THEN
    RAISE EXCEPTION 'diamond supply capture missing';
  END IF;
END;
$guard$;

CREATE TEMP TABLE diamond_supply_opening ON COMMIT DROP AS
SELECT COALESCE(sum(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
       - (SELECT COALESCE(sum(net), 0) FROM smarter_private.diamond_supply_parts) AS opening_net
FROM public.ca_mint_ledger WHERE asset = 'diamonds';
INSERT INTO smarter_private.diamond_supply_parts (writer_pid, net)
SELECT 0, opening_net FROM pg_temp.diamond_supply_opening;

CREATE OR REPLACE FUNCTION public.fn_ca_register_diamond_journal_row(p_tx_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t record; v_origin text; v_action text; v_label text; v_actorlb text;
  v_before numeric; v_after numeric; v_supply numeric; v_reason text; v_op text;
  v_actor uuid := auth.uid();
BEGIN
  SELECT * INTO t FROM public.diamond_transactions WHERE id = p_tx_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.ca_mint_ledger m WHERE m.diamond_tx_id = t.id) THEN
    RETURN false;
  END IF;
  v_origin := public.fn_ca_diamond_journal_origin(t.type, t.transaction_type, t.source, t.issuance_class, t.amount);
  IF v_origin IS NULL THEN RETURN false; END IF;

  v_action := CASE WHEN t.amount > 0 THEN 'mint' ELSE 'burn' END;
  v_after  := COALESCE(t.balance_after, 0);
  v_before := v_after - t.amount;
  SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text)
    INTO v_label FROM public.profiles p WHERE p.id = t.user_id;
  v_label := COALESCE(v_label, t.user_id::text);
  SELECT COALESCE(NULLIF(btrim(p.username), ''), p.full_name, p.id::text)
    INTO v_actorlb FROM public.profiles p WHERE p.id = v_actor;
  v_op := 'diamond-journal:' || v_origin || ':' || t.id::text;
  v_reason := CASE v_action
                WHEN 'mint' THEN 'The Mint issued ' || abs(t.amount)::text || ' diamonds (' || v_origin || '): '
                ELSE 'The Mint retired ' || abs(t.amount)::text || ' diamonds (' || v_origin || '): '
              END
              || COALESCE(NULLIF(btrim(t.description), ''), COALESCE(t.transaction_type, t.type, 'diamond movement'));

  -- NO GLOBAL LOCK ON THIS PATH. It used to hold pg_advisory_xact_lock('ca_mint_ledger:diamonds')
  -- to make supply_after an exact running total. An xact-scoped lock is held until the CALLER
  -- commits, so every diamond movement serialised the whole economy behind whatever transaction
  -- happened to be moving diamonds - and on 2026-09-08, once one transaction could claim several
  -- challenges at once, twenty-four movements died on lock_timeout and went unrecorded.
  --
  -- supply_after is therefore the supply OBSERVED as this row was written, not a serialised
  -- running total: two simultaneous movements may each omit the other. Nothing reads it. The
  -- authority on supply is fn_ca_mint_supply(), which sums the movements, and the identity that
  -- matters - that sum equals what players hold - does not depend on this column at all.
  SELECT sum(net) INTO v_supply FROM smarter_private.diamond_supply_parts
    HAVING bool_or(writer_pid = 0);
  -- A pre-install repeatable-read transaction may not see the opening row.
  -- Preserve its exact original snapshot instead of treating absence as zero.
  IF v_supply IS NULL THEN
    SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
      INTO v_supply FROM public.ca_mint_ledger WHERE asset = 'diamonds';
  END IF;
  v_supply := v_supply + CASE WHEN v_action = 'mint' THEN abs(t.amount) ELSE -abs(t.amount) END;

  INSERT INTO public.ca_mint_ledger
    (op_id, action, asset, holder_type, holder_id, holder_label, amount,
     balance_before, balance_after, supply_after, reason,
     performed_by, performed_by_label, chip_ledger_id, diamond_tx_id, created_at)
  VALUES
    (v_op, v_action, 'diamonds', 'player', t.user_id, v_label, abs(t.amount),
     v_before, v_after, v_supply, v_reason,
     v_actor, v_actorlb, NULL, t.id, COALESCE(t.created_at, now()))
  ON CONFLICT (op_id) DO NOTHING;
  RETURN true;
END $function$;
-- Preserve the installed service-only boundary explicitly on replacement.
REVOKE ALL ON FUNCTION public.fn_ca_register_diamond_journal_row(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_register_diamond_journal_row(uuid) TO service_role;

-- Probe the writer's missing-input refusal and the new read against this
-- transaction's opening receipt without issuing or replaying any movement.
-- @probe-for: public.fn_ca_register_diamond_journal_row
DO $probe$
DECLARE
  observed numeric;
BEGIN
  IF public.fn_ca_register_diamond_journal_row(NULL::uuid) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'journal accepted a missing transaction';
  END IF;
  SELECT sum(net) INTO observed FROM smarter_private.diamond_supply_parts
    HAVING bool_or(writer_pid = 0);
  IF observed IS NULL OR (SELECT net FROM smarter_private.diamond_supply_parts WHERE writer_pid = 0)
       IS DISTINCT FROM (SELECT opening_net FROM pg_temp.diamond_supply_opening) THEN
    RAISE EXCEPTION 'missing or inconsistent supply baseline';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
